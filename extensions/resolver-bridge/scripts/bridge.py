# Resolver Bridge: progress for Resolver (it began as forge-neo-progress-bridge). ADetailer detection counts and
# tiled-upscaler progress at GET /forge-neo-progress-bridge/status (the old address, so every Resolver version finds
# it). The rest of the bridge is rb_models.py, rb_system.py and rb_files.py beside it.
#
# print(), not logging: Forge Neo's logging setup swallowed this extension's logger output.

import sys
import threading
import time
import traceback

try:
    from modules import script_callbacks
except Exception:
    print("[resolver-bridge] FAILED to import modules.script_callbacks:")
    print(traceback.format_exc())
    raise

_state_lock = threading.Lock()
_state = {
    "adetailer": {
        "active": False,
        "count": None,
        "detector": None,
        "unit_index": None,
        "batch_index": None,
    },
    "upscale": {"active": False, "current": None, "total": None, "desc": None},
}

# Problems by name, so one that's fixed later (a patch attaching on a retry) leaves "errors".
_issues_lock = threading.Lock()
_issues = {
    "adetailer": None,
    "adetailer_reset": None,
    "adetailer_unit_index": None,
    "adetailer_batch_index": None,
    "adetailer_extras_reset": None,
    "tqdm": None,
}

# Which ADetailer unit is running (set by the _postprocess_image_inner patch, read by the predict wrappers).
_current_unit_index = None


def _set_current_unit_index(n):
    global _current_unit_index
    with _state_lock:
        _current_unit_index = n


def _get_current_unit_index():
    with _state_lock:
        return _current_unit_index


# The image's place in its batch: counted up per image (postprocess_image), back to 0 per batch (process_batch).
# Without the process_batch patch it's never reset, so it's reported as null rather than a wrong number.
_batch_index_counter = 0
_current_batch_index = None
_batch_index_patch_ok = False


def _reset_batch_index_counter():
    global _batch_index_counter
    with _state_lock:
        _batch_index_counter = 0


def _consume_batch_index():
    global _batch_index_counter, _current_batch_index
    with _state_lock:
        _current_batch_index = _batch_index_counter
        _batch_index_counter += 1


def _get_current_batch_index():
    with _state_lock:
        if not _batch_index_patch_ok:
            return None
        return _current_batch_index


def _set_issue(key, msg):
    with _issues_lock:
        was_set = _issues.get(key) is not None
        _issues[key] = msg
    if not was_set:
        print(f"[resolver-bridge] WARNING: {msg}")


def _clear_issue(key, ok_msg=None):
    with _issues_lock:
        was_set = _issues.get(key) is not None
        _issues[key] = None
    if was_set and ok_msg:
        print(f"[resolver-bridge] {ok_msg}")


def _set_adetailer(count, detector, unit_index, batch_index):
    with _state_lock:
        _state["adetailer"] = {
            "active": True,
            "count": count,
            "detector": detector,
            "unit_index": unit_index,
            "batch_index": batch_index,
        }


def _clear_adetailer():
    with _state_lock:
        _state["adetailer"] = {
            "active": False,
            "count": None,
            "detector": None,
            "unit_index": None,
            "batch_index": None,
        }


def _set_upscale(current, total, desc):
    with _state_lock:
        _state["upscale"] = {"active": True, "current": current, "total": total, "desc": desc}


def _clear_upscale():
    with _state_lock:
        _state["upscale"] = {"active": False, "current": None, "total": None, "desc": None}


# --------------------------------------------------------------------------
# ADetailer detection counts
#
# adetailer.py binds ultralytics_predict / mediapipe_predict at import, so they're patched in its own module. Forge
# loads extension scripts without putting them in sys.modules, so the module is found through
# modules.scripts.scripts_data (by its __file__), with sys.modules as a first look.
# --------------------------------------------------------------------------

def _is_adetailer_module(mod):
    f = getattr(mod, "__file__", None)
    if not f:
        return False
    norm = f.replace("\\", "/")
    return norm.endswith("/scripts/adetailer.py") and "adetailer" in norm.lower()


def _iter_candidate_modules():
    for mod in list(sys.modules.values()):
        yield mod

    try:
        from modules import scripts as forge_scripts
    except Exception:
        return

    for entry in list(getattr(forge_scripts, "scripts_data", [])):
        mod = getattr(entry, "module", None)
        if mod is not None:
            yield mod


def _find_adetailer_module():
    for mod in _iter_candidate_modules():
        if _is_adetailer_module(mod):
            return mod
    return None


def _find_adetailer_script_class(mod):
    """The Script subclass in adetailer.py (whatever it's called)."""
    try:
        from modules import scripts as forge_scripts
    except Exception:
        return None

    base = getattr(forge_scripts, "Script", None)
    if base is None:
        return None

    for value in list(vars(mod).values()):
        if isinstance(value, type) and value is not base and issubclass(value, base):
            return value
    return None


def _wrap_predict(orig_fn, detector_label):
    def wrapped(*args, **kwargs):
        pred = orig_fn(*args, **kwargs)
        try:
            _set_adetailer(
                len(pred.bboxes),
                detector_label,
                _get_current_unit_index(),
                _get_current_batch_index(),
            )
        except Exception:
            print(
                f"[resolver-bridge] WARNING: couldn't read .bboxes off "
                f"{detector_label}'s return value:"
            )
            print(traceback.format_exc())
        return pred

    return wrapped


_adetailer_fully_patched = False
_adetailer_looked = 0.0
LOOK_EVERY = 30  # seconds between looks for ADetailer while it isn't found (it's polled during every generation)


def _ensure_adetailer_patched():
    """Tried on every /status poll until all four patches are on; then a single check."""
    global _adetailer_fully_patched, _adetailer_looked
    if _adetailer_fully_patched:
        return True
    now = time.monotonic()
    if _adetailer_looked and now - _adetailer_looked < LOOK_EVERY:
        return False
    _adetailer_looked = now

    mod = _find_adetailer_module()
    if mod is None:
        msg = (
            "Could not find ADetailer-Neo's adetailer.py module - face/hand "
            "counts won't be reported. Is ADetailer-Neo installed and "
            "enabled?"
        )
        _set_issue("adetailer", msg)
        _set_issue("adetailer_reset", msg)
        return False

    predict_ok = getattr(mod, "_forge_neo_progress_bridge_patched", False)
    if predict_ok:
        _clear_issue("adetailer")
    else:
        orig_ultralytics = getattr(mod, "ultralytics_predict", None)
        orig_mediapipe = getattr(mod, "mediapipe_predict", None)
        if orig_ultralytics is None or orig_mediapipe is None:
            _set_issue(
                "adetailer",
                "adetailer.py no longer has ultralytics_predict/mediapipe_predict "
                "at module scope - ADetailer-Neo's internals changed, this patch "
                "needs updating.",
            )
        else:
            mod.ultralytics_predict = _wrap_predict(orig_ultralytics, "ultralytics")
            mod.mediapipe_predict = _wrap_predict(orig_mediapipe, "mediapipe")
            mod._forge_neo_progress_bridge_patched = True
            _clear_issue("adetailer", f"ADetailer hook installed on {mod.__file__}")
            predict_ok = True

    script_class = _find_adetailer_script_class(mod)

    reset_ok = _ensure_adetailer_reset_patched(script_class)
    unit_index_ok = _ensure_adetailer_unit_index_patched(script_class)
    batch_index_ok = _ensure_adetailer_batch_index_patched(script_class)

    _adetailer_fully_patched = predict_ok and reset_ok and unit_index_ok and batch_index_ok
    if _adetailer_fully_patched:
        _adetailer_looked = 0.0
    return _adetailer_fully_patched


def _ensure_adetailer_reset_patched(script_class):
    """postprocess_image (once per image): the last image's count cleared, the batch place counted on."""
    if script_class is None:
        _set_issue(
            "adetailer_reset",
            "Could not find ADetailer-Neo's Script class - stale "
            "adetailer.active values from a previous run may persist into "
            "generations with no ADetailer units configured.",
        )
        return False

    if getattr(script_class, "_forge_neo_progress_bridge_reset_patched", False):
        _clear_issue("adetailer_reset")
        return True

    orig_postprocess_image = getattr(script_class, "postprocess_image", None)
    if orig_postprocess_image is None:
        _set_issue(
            "adetailer_reset",
            f"{script_class.__name__} has no postprocess_image method - "
            "ADetailer-Neo's internals changed, this patch needs updating.",
        )
        return False

    def patched_postprocess_image(self, *args, **kwargs):
        _clear_adetailer()
        _consume_batch_index()
        return orig_postprocess_image(self, *args, **kwargs)

    script_class.postprocess_image = patched_postprocess_image
    script_class._forge_neo_progress_bridge_reset_patched = True
    _clear_issue(
        "adetailer_reset",
        f"ADetailer reset hook installed on {script_class.__name__}.postprocess_image",
    )
    return True


def _ensure_adetailer_unit_index_patched(script_class):
    """_postprocess_image_inner: which unit (n). Without it, unit_index is null."""
    if script_class is None:
        _set_issue(
            "adetailer_unit_index",
            "Could not find ADetailer-Neo's Script class - adetailer.unit_index "
            "won't be reported (count/active are unaffected).",
        )
        return False

    if getattr(script_class, "_forge_neo_progress_bridge_unit_index_patched", False):
        _clear_issue("adetailer_unit_index")
        return True

    orig_postprocess_image_inner = getattr(script_class, "_postprocess_image_inner", None)
    if orig_postprocess_image_inner is None:
        _set_issue(
            "adetailer_unit_index",
            f"{script_class.__name__} has no _postprocess_image_inner method - "
            "ADetailer-Neo's internals changed, this patch needs updating "
            "(count/active are unaffected).",
        )
        return False

    def patched_postprocess_image_inner(self, *args, **kwargs):
        _set_current_unit_index(kwargs.get("n", 0))
        return orig_postprocess_image_inner(self, *args, **kwargs)

    script_class._postprocess_image_inner = patched_postprocess_image_inner
    script_class._forge_neo_progress_bridge_unit_index_patched = True
    _clear_issue(
        "adetailer_unit_index",
        f"ADetailer unit-index hook installed on {script_class.__name__}._postprocess_image_inner",
    )
    return True


def _ensure_adetailer_batch_index_patched(script_class):
    """process_batch: the batch place back to 0."""
    global _batch_index_patch_ok

    if script_class is None:
        _set_issue(
            "adetailer_batch_index",
            "Could not find ADetailer-Neo's Script class - adetailer.batch_index "
            "won't be reported (count/active/unit_index are unaffected).",
        )
        with _state_lock:
            _batch_index_patch_ok = False
        return False

    if getattr(script_class, "_forge_neo_progress_bridge_batch_index_patched", False):
        _clear_issue("adetailer_batch_index")
        with _state_lock:
            _batch_index_patch_ok = True
        return True

    orig_process_batch = getattr(script_class, "process_batch", None)
    if orig_process_batch is None:
        _set_issue(
            "adetailer_batch_index",
            f"{script_class.__name__} has no process_batch method - Forge Neo's "
            "Script base class API doesn't match what this patch expects "
            "(count/active/unit_index are unaffected).",
        )
        with _state_lock:
            _batch_index_patch_ok = False
        return False

    def patched_process_batch(self, *args, **kwargs):
        _reset_batch_index_counter()
        return orig_process_batch(self, *args, **kwargs)

    script_class.process_batch = patched_process_batch
    script_class._forge_neo_progress_bridge_batch_index_patched = True
    _clear_issue(
        "adetailer_batch_index",
        f"ADetailer batch-index hook installed on {script_class.__name__}.process_batch",
    )
    with _state_lock:
        _batch_index_patch_ok = True
    return True


# --------------------------------------------------------------------------
# Tiled upscaler progress: Forge's tile loop runs a tqdm bar whose desc holds "CPU Composite" / "GPU Composite", so
# tqdm itself is patched and only those bars are followed (update() runs for every bar: kept to one attribute look).
# --------------------------------------------------------------------------

def _ensure_tqdm_patched():
    try:
        import tqdm as tqdm_module
    except Exception:
        _set_issue("tqdm", "Could not import tqdm - upscale progress won't be reported.")
        return False

    tqdm_cls = tqdm_module.tqdm
    if getattr(tqdm_cls, "_forge_neo_progress_bridge_patched", False):
        _clear_issue("tqdm")
        return True

    orig_init = tqdm_cls.__init__
    orig_update = tqdm_cls.update
    orig_close = tqdm_cls.close

    def patched_init(self, *args, **kwargs):
        orig_init(self, *args, **kwargs)
        desc = kwargs.get("desc", getattr(self, "desc", None))
        track = bool(desc) and "Composite" in str(desc)
        self._forge_neo_progress_bridge_track = track
        if track:
            _set_upscale(current=getattr(self, "n", 0), total=getattr(self, "total", None), desc=str(desc))

    def patched_update(self, n=1):
        result = orig_update(self, n)
        if getattr(self, "_forge_neo_progress_bridge_track", False):
            _set_upscale(current=self.n, total=self.total, desc=getattr(self, "desc", None))
        return result

    def patched_close(self):
        was_tracked = getattr(self, "_forge_neo_progress_bridge_track", False)
        result = orig_close(self)
        if was_tracked:
            _clear_upscale()
        return result

    tqdm_cls.__init__ = patched_init
    tqdm_cls.update = patched_update
    tqdm_cls.close = patched_close
    tqdm_cls._forge_neo_progress_bridge_patched = True
    _clear_issue("tqdm", "tqdm hook installed")
    return True


# --------------------------------------------------------------------------
# The Extras tab doesn't run ADetailer's postprocess_image, so the last generation's count stayed through an Extras
# upscale: cleared when run_postprocessing starts.
# --------------------------------------------------------------------------

def _ensure_extras_reset_patched():
    try:
        from modules import postprocessing as forge_postprocessing
    except Exception:
        _set_issue(
            "adetailer_extras_reset",
            "Could not import modules.postprocessing - adetailer state may go "
            "stale during an Extras-tab job that follows a generation with an "
            "ADetailer unit active.",
        )
        return False

    orig_run_postprocessing = getattr(forge_postprocessing, "run_postprocessing", None)
    if orig_run_postprocessing is None:
        _set_issue(
            "adetailer_extras_reset",
            "modules.postprocessing has no run_postprocessing function - "
            "Forge Neo's Extras-tab entry point doesn't match what this patch "
            "expects, needs updating.",
        )
        return False

    if getattr(orig_run_postprocessing, "_forge_neo_progress_bridge_patched", False):
        _clear_issue("adetailer_extras_reset")
        return True

    def patched_run_postprocessing(*args, **kwargs):
        _clear_adetailer()
        return orig_run_postprocessing(*args, **kwargs)

    patched_run_postprocessing._forge_neo_progress_bridge_patched = True
    forge_postprocessing.run_postprocessing = patched_run_postprocessing
    _clear_issue(
        "adetailer_extras_reset",
        "Extras-tab adetailer reset hook installed on "
        "modules.postprocessing.run_postprocessing",
    )
    return True


# --------------------------------------------------------------------------
# The route
# --------------------------------------------------------------------------

def _status_payload():
    _ensure_adetailer_patched()
    _ensure_tqdm_patched()
    _ensure_extras_reset_patched()

    with _issues_lock:
        errors = [msg for msg in _issues.values() if msg]

    with _state_lock:
        return {
            "adetailer": dict(_state["adetailer"]),
            "upscale": dict(_state["upscale"]),
            "errors": errors,
        }


def bridge_api(_demo, app):
    try:
        _ensure_adetailer_patched()
        _ensure_tqdm_patched()
        _ensure_extras_reset_patched()

        @app.get("/forge-neo-progress-bridge/status")
        async def _status():
            return _status_payload()

        print("[resolver-bridge] route registered: /forge-neo-progress-bridge/status")
    except Exception:
        print("[resolver-bridge] bridge_api() raised an exception:")
        print(traceback.format_exc())
        raise


try:
    script_callbacks.on_app_started(bridge_api)
except Exception:
    print("[resolver-bridge] FAILED to register on_app_started callback:")
    print(traceback.format_exc())
    raise

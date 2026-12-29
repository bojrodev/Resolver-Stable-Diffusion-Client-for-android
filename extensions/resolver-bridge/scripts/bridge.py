# Resolver Bridge: progress for Resolver (it began as forge-neo-progress-bridge). ADetailer detection counts and
# tiled-upscaler progress at GET /forge-neo-progress-bridge/status (the old address, so every Resolver version finds
# it). The rest of the bridge is rb_models.py, rb_system.py and rb_files.py beside it.
#
# print() (through _log, clear of the progress bar), not logging: Forge Neo's logging setup swallowed this extension's logger output.

import sys
import threading
import time
import traceback


def _log(*a, **k):
    """print(), clear of Forge's progress bars: tqdm.write takes the bar off its line, prints, then puts it back, so the
    message doesn't land over the bar (Ollie 2026-12-20)."""
    msg = k.get("sep", " ").join(str(x) for x in a)
    # A finished bar can leave the cursor at the start of its line (tqdm only moves bars still running): that line is
    # cleared first, on a console only.
    try:
        import shutil
        import sys
        fp = k.get("file") or sys.stdout
        if fp.isatty():
            msg = "\r" + " " * max(0, shutil.get_terminal_size((80, 20)).columns - 1) + "\r" + msg
    except Exception:
        pass
    try:
        from tqdm import tqdm
        tqdm.write(msg, file=k.get("file"), end=k.get("end", "\n"))
    except Exception:
        print(msg, file=k.get("file"), end=k.get("end", "\n"))


try:
    from modules import script_callbacks
except Exception:
    _log("[resolver-bridge] FAILED to import modules.script_callbacks:")
    _log(traceback.format_exc())
    raise

_state_lock = threading.Lock()
_state = {
    "adetailer": {
        "active": False,
        "count": None,
        "detector": None,
        "unit_index": None,
        "batch_index": None,
        "seq": 0,
        "classes": None,
        "order": None,
        "box": None,
        "counts": None,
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
        _log(f"[resolver-bridge] WARNING: {msg}")


def _clear_issue(key, ok_msg=None):
    with _issues_lock:
        was_set = _issues.get(key) is not None
        _issues[key] = None
    if was_set and ok_msg:
        _log(f"[resolver-bridge] {ok_msg}")


# seq: one more for every detection, so a pass that detects several times (ADetailer Ultimate's one class at a time)
# reports each run. classes: the class name of each box found (ADetailer Ultimate), or None.
def _set_adetailer(count, detector, unit_index, batch_index, classes=None):
    with _state_lock:
        _state["adetailer"] = {
            "active": True,
            "count": count,
            "detector": detector,
            "unit_index": unit_index,
            "batch_index": batch_index,
            "seq": (_state["adetailer"].get("seq") or 0) + 1,
            "classes": classes,
            "order": None,
            "box": None,
            "counts": None,
        }


# ADetailer Ultimate: the classes of the areas it will redraw, in the order it redraws them (after its filters and
# sort; a merged area has every class in it), and which of them is being redrawn now (0 = the first).
# counts: per area, how many of each class it holds (a merged area: all of them, after ADetailer's filters), or None.
def _set_adetailer_order(order, counts=None):
    with _state_lock:
        _state["adetailer"]["order"] = order
        _state["adetailer"]["counts"] = counts
        _state["adetailer"]["box"] = None


def _next_adetailer_box():
    with _state_lock:
        a = _state["adetailer"]
        if a.get("active"):
            a["box"] = (a["box"] + 1) if isinstance(a.get("box"), int) else 0


def _clear_adetailer():
    with _state_lock:
        _state["adetailer"] = {
            "active": False,
            "count": None,
            "detector": None,
            "unit_index": None,
            "batch_index": None,
            "seq": _state["adetailer"].get("seq") or 0,
            "classes": None,
            "order": None,
            "box": None,
            "counts": None,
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
    # ADetailer-Neo's scripts/adetailer.py, or ADetailer Ultimate's scripts/!adetailer.py (Ollie 2026-12-20).
    return norm.endswith(("/scripts/adetailer.py", "/scripts/!adetailer.py"))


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
            names = getattr(pred, "class_names", None)
            names = [str(n) for n in names] if isinstance(names, (list, tuple)) and len(names) == len(pred.bboxes) else None
            _set_adetailer(
                len(pred.bboxes),
                detector_label,
                _get_current_unit_index(),
                _get_current_batch_index(),
                names or None,
            )
        except Exception:
            _log(
                f"[resolver-bridge] WARNING: couldn't read .bboxes off "
                f"{detector_label}'s return value:"
            )
            _log(traceback.format_exc())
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
    # Optional (the area being redrawn; the redraw size kept within the picture): not needed for the rest, so not in
    # the check below.
    _ensure_adetailer_box_patched(mod, script_class)
    _ensure_adetailer_fit_patched(script_class)

    reset_ok = _ensure_adetailer_reset_patched(script_class)
    unit_index_ok = _ensure_adetailer_unit_index_patched(script_class)
    batch_index_ok = _ensure_adetailer_batch_index_patched(script_class)

    _adetailer_fully_patched = predict_ok and reset_ok and unit_index_ok and batch_index_ok
    if _adetailer_fully_patched:
        _adetailer_looked = 0.0
    return _adetailer_fully_patched


def _ensure_adetailer_box_patched(mod, script_class):
    """process_images (one call per area redrawn) and pred_preprocessing (the areas, in order). Best effort."""
    try:
        if not getattr(mod, "_resolver_bridge_box_patched", False) and callable(getattr(mod, "process_images", None)):
            orig_pi = mod.process_images

            def patched_process_images(*args, **kwargs):
                try:
                    _next_adetailer_box()
                except Exception:
                    pass
                return orig_pi(*args, **kwargs)

            mod.process_images = patched_process_images
            mod._resolver_bridge_box_patched = True
        if script_class is not None and not getattr(script_class, "_resolver_bridge_order_patched", False):
            orig_pp = getattr(script_class, "pred_preprocessing", None)
            orig_sort = getattr(script_class, "sort_bboxes", None)
            if callable(orig_sort):
                # Called after ADetailer's filters and before the masks are merged: the classes that go on.
                def patched_sort_bboxes(self, pred, *args, **kwargs):
                    out = orig_sort(self, pred, *args, **kwargs)
                    try:
                        self._resolver_kept = list(getattr(out, "class_names", None) or [])
                    except Exception:
                        pass
                    return out

                script_class.sort_bboxes = patched_sort_bboxes
            if callable(orig_pp):
                def patched_pred_preprocessing(self, p, pred, *args, **kwargs):
                    try:
                        self._resolver_kept = None
                    except Exception:
                        pass
                    masks = orig_pp(self, p, pred, *args, **kwargs)
                    try:
                        order = _area_classes(pred, masks)
                        _set_adetailer_order(order, _area_counts(order, getattr(self, "_resolver_kept", None)))
                    except Exception:
                        pass
                    return masks

                script_class.pred_preprocessing = patched_pred_preprocessing
                script_class._resolver_bridge_order_patched = True
    except Exception:
        _log("[resolver-bridge] WARNING: couldn't hook ADetailer's areas:")
        _log(traceback.format_exc())


def _area_classes(pred, masks):
    """Per area to redraw, its classes (a merged area: all of them), or None when not every area has one."""
    n = len(masks or [])
    names = list(getattr(pred, "class_names", None) or [])
    groups = getattr(pred, "group_classes", None)
    if not n:
        return None
    out = []
    for j in range(n):
        g = groups[j] if isinstance(groups, (list, tuple)) and j < len(groups) and groups[j] else None
        if g and len(g) > 1:
            out.append([str(x) for x in g])
        elif j < len(names) and names[j]:
            out.append([str(names[j])])
        elif g:
            out.append([str(x) for x in g])
        else:
            return None
    return out


def _area_counts(order, kept):
    """Per area {class: n}: one each when every kept box is its own area; all of them when they became one area."""
    if not order or not kept or not all(kept):
        return None
    if len(order) == len(kept):
        return [{str(c): 1} for c in kept] if all(len(a) == 1 and a[0] == str(c) for a, c in zip(order, kept)) else None
    if len(order) == 1:
        counts = {}
        for c in kept:
            counts[str(c)] = counts.get(str(c), 0) + 1
        return [counts]
    return None


# ---------------------------------------------------------------------------
# Redraw size kept within the picture (Ollie 2026-12-20)
#
# With Inpaint only masked, Forge cuts out the area (its mask plus Padding, inside the picture) and widens it to the
# redraw size's shape (expand_crop_region). When that would need more than the picture's width or height (an area as
# wide or tall as the picture: a world model's large classes, merged areas), Forge fills the rest by stretching the
# edge pixels ("resize and fill"), which the model then sees. The redraw size is reshaped to what fits, same pixels,
# so nothing needs filling. A width / height set by hand is left alone.
# ---------------------------------------------------------------------------

def _fit_size(w, h, region, image):
    """(w, h) reshaped so region can be widened to it inside image, keeping w * h; None when it already can."""
    x1, y1, x2, y2 = region
    W, H = image
    rw, rh = max(1, x2 - x1), max(1, y2 - y1)
    want = w / h
    if rw / rh > want:
        if rw / want <= H:
            return None
        ratio = rw / H
    else:
        if rh * want <= W:
            return None
        ratio = W / rh
    area = w * h
    nw = (area * ratio) ** 0.5
    nh = area / nw
    nw, nh = max(64, int(round(nw / 8)) * 8), max(64, int(round(nh / 8)) * 8)
    return (nw, nh) if (nw, nh) != (w, h) else None


def _ensure_adetailer_fit_patched(script_class):
    try:
        if script_class is None or getattr(script_class, "_resolver_bridge_fit_patched", False):
            return
        orig = getattr(script_class, "fix_p2", None)
        if not callable(orig):
            return

        def patched_fix_p2(self, p, p2, pp, args, pred, j, *rest, **kw):
            base = getattr(p2, "_resolver_bridge_base_size", None)
            if base is not None:
                p2.width, p2.height = base
            else:
                try:
                    p2._resolver_bridge_base_size = (int(p2.width), int(p2.height))
                except Exception:
                    pass
            out = orig(self, p, p2, pp, args, pred, j, *rest, **kw)
            try:
                if getattr(args, "ad_inpaint_only_masked", False) and not getattr(args, "ad_use_inpaint_width_height", False):
                    image = pp.image.size
                    mask = getattr(p2, "image_mask", None)
                    box = mask.getbbox() if mask is not None else None
                    if not box:
                        box = pred.bboxes[j]
                    # Padding, and the Mask blur Forge spreads the mask by before it cuts the area out.
                    pad = int(getattr(args, "ad_inpaint_only_masked_padding", 0) or 0) + 3 * int(getattr(args, "ad_mask_blur", 0) or 0)
                    region = (max(0, box[0] - pad), max(0, box[1] - pad), min(image[0], box[2] + pad), min(image[1], box[3] + pad))
                    fit = _fit_size(int(p2.width), int(p2.height), region, image)
                    if fit:
                        _log(f"[resolver-bridge] ADetailer: redraw size {p2.width}x{p2.height} -> {fit[0]}x{fit[1]}, "
                             "so the area isn't stretched at the picture's edge")
                        p2.width, p2.height = fit
            except Exception:
                _log("[resolver-bridge] WARNING: couldn't check ADetailer's redraw size:")
                _log(traceback.format_exc())
            return out

        script_class.fix_p2 = patched_fix_p2
        script_class._resolver_bridge_fit_patched = True
    except Exception:
        _log("[resolver-bridge] WARNING: couldn't hook ADetailer's redraw size:")
        _log(traceback.format_exc())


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

        _log("[resolver-bridge] route registered: /forge-neo-progress-bridge/status")
    except Exception:
        _log("[resolver-bridge] bridge_api() raised an exception:")
        _log(traceback.format_exc())
        raise


try:
    script_callbacks.on_app_started(bridge_api)
except Exception:
    _log("[resolver-bridge] FAILED to register on_app_started callback:")
    _log(traceback.format_exc())
    raise

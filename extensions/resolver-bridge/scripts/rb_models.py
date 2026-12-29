# resolver-bridge: model management for Resolver (the Civitai tab, LoRA Manager, Checkpoint window).
#
# Routes (JSON unless noted), all under /resolver-bridge/, all require pairing and any configured Forge login (except discovery and pairing):
#   GET  info                        version, pairing status, what works (trash), free space on each root's drive
#   GET  models?kind=K               every model file of kind K (lora | checkpoint | adetailer | embedding | vae |
#                                    text_encoder | controlnet | upscaler): path (relative, "/"),
#                                    size, mtime, sha256 (from its info file or the hash cache; null until hashed),
#                                    info (the .json beside it: Civitai ids, base model, activation text...), preview
#   GET  preview?kind=K&path=P[&w=N]  the preview image beside a model (file response; w: a JPEG N px wide, 16-512)
#   POST download                    {kind, folder, filename, url, sha256?, size?, preview_url?, info?, api_info?}
#                                    name_from_download: true: the file takes the name Civitai's download gives
#                                    it (the API names some files generically, e.g. "LoRA.safetensors")
#                                    queues a download; X-Civitai-Key header (optional) is used for that download only;
#                                    Hugging Face (huggingface.co) too, with X-HF-Token (optional, gated models) sent as
#                                    a Bearer header to huggingface.co only (requests drops it on the redirect to storage)
#                                    alt_filename (optional): used when filename is taken, then "name (2)"...
#                                    a .zip (some models come zipped): its model files are unzipped beside each other and
#                                    the zip deleted; passwords? (from the model page) are tried on a locked one
#   POST download/name {kind, folder, url}   the name a Civitai download would get (name_from_download), asked of
#                                    Civitai without downloading it: from its redirect, else the first answer's headers
#                                    (closed before the file comes). -> {name, path} as it would be saved (a taken name:
#                                    " (2)"...), or nulls when Civitai doesn't give one. X-Civitai-Key as for download
#   GET  downloads                   the queue: id, name, state (queued|running|done|failed|cancelled|locked), bytes,
#                                    total, speed, error, path, files (what a zip gave); paused: unfinished before
#                                    a restart (kept in downloads.json beside this folder's hashes.json, without keys)
#   POST downloads/{id}/password {password}   a locked zip: unzipped with it, or 400 "wrong password" (never kept)
#   POST downloads/{id}/resume       a download paused by a restart, or one that failed (RETRY); keys sent
#                                    again as for download
#   POST downloads/{id}/cancel       (a failed one too: its .part goes)
#   POST downloads/clear             forgets finished, failed and cancelled ones (a failed one's .part goes)
#   POST move    {kind, path, folder}  the model and the files beside it, to another folder of the same kind
#   POST rename  {kind, path, name}    the same, a new name (the extension stays)
#   POST delete  {kind, path}          the same, to the Recycle Bin (send2trash, then PowerShell on Windows); never
#                                    deleted outright unless permanent: true; the model first (if it can't go, nothing does)
#   POST refresh {kind}            tells Forge to look at the folder again where its own API can't: VAE / text encoder
#                                    (Forge's module list), ControlNet, upscalers (ESRGAN), ADetailer (its model list:
#                                    new files added, gone ones taken out; the whole list back as names, exact: true);
#                                    lora, checkpoint and embedding have Forge API routes of their own
#   POST describe {kind, path, info?, api_info?, preview_url?}   Civitai's info for a model already there (one added by
#                                    hand, found on Civitai by its checksum): the .json (blanks filled, what's set kept),
#                                    .api_info.json, and a preview if it has none
#
# Safety: paths are relative to a model root and must stay inside it (no "..", no absolute paths, no drive letters);
# only model files are listed, moved or deleted; downloads only from Civitai over https (its storage redirects are
# followed); the Civitai key is used as ?token= on that one request and is never stored or logged.
#
# Files written beside a download, as Civitai Browser Neo writes them, so Forge, Neo and Resolver all read them:
#   name.json            Forge's user metadata: activation text, sd version, preferred weight, plus Civitai's ids
#   name.api_info.json   Civitai's model-version blob
#   name.preview.<ext>   the preview image
#
# Logging: print() through _log, as bridge.py (Forge's logging swallowed this extension's logger output).

import hashlib
import json
from concurrent.futures import Future, ThreadPoolExecutor
import os
import re
import shutil
import threading
import time
import traceback

import rb_security as security
import rb_desktop
import uuid
import urllib.parse
from urllib.parse import urlparse, urlencode, parse_qsl, urlunparse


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


VERSION = "1"
API_VERSION = "1.8.1"  # Feature compatibility is independent of the fork's release number.
# The app features this bridge has (the app reads it as featureLevel): those of Resolver Bridge 1.8.4.
FEATURE_LEVEL = "1.8.4"
TAG = "[resolver-bridge]"
KINDS = ("lora", "checkpoint", "adetailer", "embedding", "vae", "text_encoder", "controlnet", "upscaler")
MODEL_EXT = {
    "lora": (".safetensors", ".pt", ".ckpt"),
    "checkpoint": (".safetensors", ".ckpt", ".gguf", ".sft"),
    "adetailer": (".pt", ".tflite", ".task"),  # what ADetailer itself loads
    "embedding": (".safetensors", ".pt", ".bin"),
    "vae": (".safetensors", ".pt", ".ckpt", ".sft"),
    "text_encoder": (".safetensors", ".gguf", ".sft", ".bin"),
    "controlnet": (".safetensors", ".pth", ".pt", ".bin", ".ckpt"),
    "upscaler": (".pth", ".pt", ".safetensors"),
}
# Files that travel with a model when it's moved, renamed or deleted (name + suffix).
SIDE_SUFFIXES = (".json", ".api_info.json", ".civitai.info", ".preview.png", ".preview.jpg", ".preview.jpeg",
                 ".preview.webp", ".preview.gif", ".preview.mp4", ".png", ".jpg", ".jpeg", ".webp", ".txt", ".yaml")
PREVIEW_SUFFIXES = (".preview.png", ".preview.jpg", ".preview.jpeg", ".preview.webp", ".preview.gif", ".png", ".jpg", ".jpeg", ".webp")
UNZIP_MAX = 16 << 30  # bytes a zip may unzip to in all (a zip bomb stops here)
CHUNK = 1 << 20
HASH_CACHE = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "hashes.json")
# Unfinished downloads (no keys or tokens), so a restart pauses them rather than losing them.
DL_STATE = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "downloads.json")

# ---------------------------------------------------------------------------
# Forge: the model roots and the API password (tests replace these)
# ---------------------------------------------------------------------------

def forge_roots():
    from modules import shared, paths
    try:
        from modules import sd_models
        ckpt = sd_models.model_path
    except Exception:
        ckpt = os.path.join(paths.models_path, "Stable-diffusion")
    o, m = shared.cmd_opts, paths.models_path
    lora = getattr(o, "lora_dir", None) or os.path.join(m, "Lora")
    emb = getattr(o, "embeddings_dir", None) or os.path.join(m, "embeddings")
    esr = getattr(o, "esrgan_models_path", None) or os.path.join(m, "ESRGAN")
    cn = getattr(o, "controlnet_dir", None) or os.path.join(m, "ControlNet")
    return {"lora": os.path.abspath(lora), "checkpoint": os.path.abspath(ckpt),
            "adetailer": os.path.abspath(os.path.join(m, "adetailer")), "embedding": os.path.abspath(emb),
            "vae": os.path.abspath(os.path.join(m, "VAE")), "text_encoder": os.path.abspath(os.path.join(m, "text_encoder")),
            "controlnet": os.path.abspath(cn), "upscaler": os.path.abspath(esr)}


ROOTS = forge_roots


def roots():
    return ROOTS()

# ---------------------------------------------------------------------------
# Paths
# ---------------------------------------------------------------------------

class BadRequest(Exception):
    pass


BAD_NAME = re.compile(r'[<>:"|?*\x00-\x1f]')


def clean_rel(rel, allow_empty=False):
    """A path relative to a root: "/" separated, no "..", nothing absolute."""
    rel = str(rel or "").replace("\\", "/")
    if not rel:
        if allow_empty:
            return ""
        raise BadRequest("no path")
    parts = rel.split("/")
    for p in parts:
        if re.fullmatch(r"CON|PRN|AUX|NUL|COM[1-9\u00b9\u00b2\u00b3]|LPT[1-9\u00b9\u00b2\u00b3]", p.split(".")[0].rstrip(), re.I):
            raise BadRequest("Reserved file name")
        if p in ("", ".", "..") or BAD_NAME.search(p) or p != p.strip() or p.endswith("."):
            raise BadRequest(f"bad path: {rel}")
    return "/".join(parts)


def inside(kind, rel, allow_empty=False):
    if kind not in KINDS:
        raise BadRequest(f"bad kind: {kind}")
    root = roots()[kind]
    rel = clean_rel(rel, allow_empty)
    r = os.path.realpath(root)
    full = os.path.join(r, *rel.split("/")) if rel else r
    if not security.within(r, full) or not security.regular(full):
        raise BadRequest(f"outside the {kind} folder: {rel}")
    return full


def rel_of(kind, full):
    return os.path.relpath(full, os.path.realpath(roots()[kind])).replace(os.sep, "/")


def is_model(kind, name):
    n = name.lower()
    return n.endswith(MODEL_EXT[kind]) and not n.endswith((".part", ".aria2"))


def stem(full):
    base = os.path.basename(full)
    return base[: base.rfind(".")] if "." in base else base


def checked(path):
    if not security.regular(path):
        raise BadRequest("Refusing linked file")
    return path


def sidecars(full):
    """The files beside a model that belong to it."""
    d, s = os.path.dirname(full), stem(full)
    out = []
    for suf in SIDE_SUFFIXES:
        p = os.path.join(d, s + suf)
        if os.path.isfile(p) and p != full:
            out.append(checked(p))
    return out

# ---------------------------------------------------------------------------
# Hashes: from the .json beside a model (Neo / ours) or the cache; the rest worked out in the background
# ---------------------------------------------------------------------------

_hash_lock = threading.Lock()
_hash_cache = None
_hash_thread = None


def _load_cache():
    global _hash_cache
    if _hash_cache is None:
        try:
            with open(HASH_CACHE, "r", encoding="utf-8") as f:
                _hash_cache = json.load(f)
        except Exception:
            _hash_cache = {}
    return _hash_cache


def _save_cache():
    try:
        tmp = HASH_CACHE + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(_hash_cache, f)
        os.replace(tmp, HASH_CACHE)
    except Exception:
        _log(f"{TAG} couldn't save the hash cache:\n{traceback.format_exc()}")


def _key(full, st):
    return f"{os.path.normcase(full)}|{st.st_size}|{int(st.st_mtime)}"


def read_json(p):
    if not security.regular(p):
        return None
    try:
        with open(p, "r", encoding="utf-8") as f:
            v = json.load(f)
            return v if isinstance(v, dict) else None
    except Exception:
        return None


def sha256_of(full):
    h = hashlib.sha256()
    with open(full, "rb") as f:
        for b in iter(lambda: f.read(CHUNK), b""):
            h.update(b)
    return h.hexdigest().upper()


def _hash_worker(todo):
    global _hash_thread
    try:
        for full in todo:
            try:
                st = os.stat(full)
                k = _key(full, st)
                with _hash_lock:
                    if k in _load_cache():
                        continue
                h = sha256_of(full)
                with _hash_lock:
                    _load_cache()[k] = h
                    _save_cache()
            except Exception:
                _log(f"{TAG} couldn't hash {full}:\n{traceback.format_exc()}")
    finally:
        with _hash_lock:
            _hash_thread = None


def _hash_later(todo):
    global _hash_thread
    with _hash_lock:
        if _hash_thread is not None or not todo:
            return
        _hash_thread = threading.Thread(target=_hash_worker, args=(todo,), daemon=True, name="resolver-bridge-hash")
        _hash_thread.start()


def _orphans(root, kind, walk=None):
    """Info files with no model of their name beside them, by the checksum they hold (Civitai Browser Neo names its files
    after Civitai's file name, which isn't always the model's: adetailerNipples_v20Segm.json beside nipples_v2_yolov11s-seg.pt)."""
    found = {}
    for d, dirs, files in (walk if walk is not None else os.walk(root)):
        stems = {stem(n) for n in files if is_model(kind, n)}
        for n in files:
            if n.endswith(".json") and not n.endswith(".api_info.json") and n[:-5] not in stems:
                info = read_json(os.path.join(d, n))
                sha = info and info.get("sha256")
                if isinstance(sha, str) and len(sha) == 64:
                    found[sha.upper()] = info
    return found


# Network shares can need a round trip for each stat and each sidecar.
# Bound concurrency across all callers. Keep the same link checks on every file.
_scan_pool = ThreadPoolExecutor(max_workers=6, thread_name_prefix="resolver-list")
_scans = {}
_scan_history = {}


def scan_status():
    with _scan_lock:
        return {k: dict(v) for k, v in _scan_history.items()}
_scan_lock = threading.Lock()


def _model_entry(item):
    d, n, here = item
    full = os.path.join(d, n)
    if not security.regular(full):
        return None
    try:
        st = os.stat(full)
    except OSError:
        return None
    side = stem(full) + ".json"
    info = read_json(os.path.join(d, side)) if os.path.normcase(side) in here else None
    return full, st, info or {}, here


def _registered_checkpoints():
    """Use only Forge's existing registry. Do not open a symlink target or its sidecars."""
    try:
        from modules import sd_models
        checkpoints = list(sd_models.checkpoints_list.values())
    except (ImportError, AttributeError):
        return set()
    return {os.path.normcase(os.path.abspath(c.filename)) for c in checkpoints if getattr(c, "filename", None)}


def list_models(kind, folder_list=None):
    root = inside(kind, "", True)
    out, todo, seen = [], [], set()
    if not os.path.isdir(root):
        return out
    cache = None
    walk, items = [], []
    if kind == "checkpoint":
        registered = _registered_checkpoints()
        configured_root = roots()[kind]
    for d, dirs, files in os.walk(root):
        dirs[:] = sorted(n for n in dirs if security.regular(os.path.join(d, n)))
        walk.append((d, dirs, files))
        if folder_list is not None and d != root:
            folder_list.append(os.path.relpath(d, root).replace(os.sep, "/"))
        here = {os.path.normcase(n) for n in files}
        for name in sorted(files):
            if not is_model(kind, name):
                continue
            if kind == "checkpoint" and os.path.islink(os.path.join(d, name)):
                rel = os.path.relpath(os.path.join(d, name), root)
                path = os.path.normcase(os.path.abspath(os.path.join(configured_root, rel)))
                if path in registered:
                    out.append({"path": rel.replace(os.sep, "/"), "size": None, "mtime": None,
                                "sha256": None, "preview": False, "info": {}, "readOnly": True})
                continue
            items.append((d, name, here))
    orphans = _orphans(root, kind, walk)
    # Small folders must not queue behind a large scan on another drive.
    entries = map(_model_entry, items) if len(items) < 7 else _scan_pool.map(_model_entry, items)
    for entry in entries:
        if not entry:
            continue
        full, st, info, here = entry
        seen.add(_key(full, st))
        sha = info.get("sha256") if isinstance(info.get("sha256"), str) and len(info.get("sha256")) == 64 else None
        if not sha:
            if cache is None:
                with _hash_lock:
                    cache = dict(_load_cache())
            sha = cache.get(_key(full, st))
            if not sha:
                todo.append(full)
        if sha and not info.get("modelVersionId") and sha.upper() in orphans:
            info = orphans[sha.upper()]
        keep = {k: info[k] for k in ("modelId", "modelVersionId", "baseModel", "sd version", "activation text",
                                     "activation text groups", "preferred weight", "modelTags", "hfRepo", "hfFile") if k in info}
        out.append({"path": os.path.relpath(full, root).replace(os.sep, "/"), "size": st.st_size, "mtime": int(st.st_mtime),
                    "sha256": sha.upper() if sha else None, "info": keep,
                    "preview": any(os.path.normcase(stem(full) + s) in here for s in PREVIEW_SUFFIXES)})
    _hash_later(todo)
    _prune_hashes(root, seen)
    return out


def model_listing(kind):
    if kind not in KINDS:
        raise BadRequest("Unknown model type")
    # Reuse only an in-progress scan. A refresh after completion always scans again.
    with _scan_lock:
        scan = _scans.get(kind)
        owner = scan is None
        if owner:
            scan = _scans[kind] = Future()
            start = time.monotonic()
            _scan_history[kind] = {"state": "reading"}
    if not owner:
        return scan.result()
    try:
        dirs = []
        rows = list_models(kind, dirs)
        with _scan_lock:
            _scan_history[kind] = {"state": "done", "count": len(rows), "seconds": round(time.monotonic()-start, 1)}
        scan.set_result({"kind": kind, "models": rows, "folders": dirs})
    except BaseException as exc:
        with _scan_lock:
            _scan_history[kind] = {"state": "error"}
        scan.set_exception(exc)
        raise
    finally:
        with _scan_lock:
            del _scans[kind]
    return scan.result()


def _prune_hashes(root, keep):
    """The cache's entries under root that aren't one of the files just listed (moved, renamed, changed or gone)."""
    pre = os.path.normcase(root) + os.sep
    with _hash_lock:
        c = _load_cache()
        drop = [k for k in c if k.split("|", 1)[0].startswith(pre) and k not in keep]
        if drop:
            for k in drop:
                del c[k]
            _save_cache()


# ---------------------------------------------------------------------------
# Thumbnails: a preview at a given width (JPEG), kept in memory (last 400) while the file is unchanged
# ---------------------------------------------------------------------------

_thumbs = {}
_thumbs_lock = threading.Lock()


def _thumb(p, w):
    try:
        st = os.stat(p)
        key = (p, st.st_mtime_ns, st.st_size, w)
        with _thumbs_lock:
            if key in _thumbs:
                return _thumbs[key]
        from PIL import Image
        import io
        with Image.open(p) as im:
            im = im.convert("RGB")
            if im.width > w:
                im = im.resize((w, max(1, round(im.height * w / im.width))), Image.LANCZOS)
            b = io.BytesIO()
            im.save(b, "JPEG", quality=82)
        data = b.getvalue()
        with _thumbs_lock:
            if len(_thumbs) >= 400:
                _thumbs.pop(next(iter(_thumbs)))
            _thumbs[key] = data
        return data
    except Exception:
        return None

# ---------------------------------------------------------------------------
# Move, rename, delete (a model and the files beside it)
# ---------------------------------------------------------------------------

def _model_at(kind, path):
    full = inside(kind, path)
    if not os.path.isfile(full) or not is_model(kind, os.path.basename(full)):
        raise BadRequest(f"no {kind} model at {path}")
    return full


def _relocate(kind, full, dest_dir, new_stem):
    os.makedirs(dest_dir, exist_ok=True)
    old_stem, ext = stem(full), full[len(os.path.join(os.path.dirname(full), stem(full))):]
    pairs = [(full, os.path.join(dest_dir, new_stem + ext))]
    for s in sidecars(full):
        pairs.append((s, os.path.join(dest_dir, new_stem + os.path.basename(s)[len(old_stem):])))
    for a, b in pairs:
        checked(b)
        if os.path.exists(b) and os.path.normcase(os.path.abspath(a)) != os.path.normcase(os.path.abspath(b)):
            raise BadRequest(f"already there: {os.path.basename(b)}")
    done = []
    try:
        for a, b in pairs:
            os.replace(a, b)
            done.append((a, b))
    except Exception:
        for a, b in reversed(done):
            try:
                os.replace(b, a)
            except Exception:
                pass
        raise
    return rel_of(kind, pairs[0][1])


def move(kind, path, folder):
    full = _model_at(kind, path)
    dest = inside(kind, folder, True)
    return _relocate(kind, full, dest, stem(full))


def rename(kind, path, name):
    full = _model_at(kind, path)
    name = clean_rel(name)
    if "/" in name:
        raise BadRequest("a name, not a path")
    ext = full[len(os.path.join(os.path.dirname(full), stem(full))):]
    if name.lower().endswith(ext.lower()):
        name = name[: -len(ext)]
    return _relocate(kind, full, os.path.dirname(full), name)


def free_space():
    """Free bytes on each model folder's drive, and which drive (folders on one drive share their free space)."""
    out = {}
    for k, root in roots().items():
        p = root
        while p and not os.path.isdir(p):
            parent = os.path.dirname(p)
            if parent == p:
                p = ""
                break
            p = parent
        if not p:
            continue
        try:
            out[k] = {"bytes": shutil.disk_usage(p).free, "drive": str(os.stat(p).st_dev)}
        except Exception:
            pass
    return out


def aes_available():
    try:
        import pyzipper  # noqa: F401
        return True
    except Exception:
        return False


def trash_available():
    if os.name == "nt":
        return True
    try:
        import send2trash  # noqa: F401
        return True
    except Exception:
        return False


IS_WINDOWS = os.name == "nt"


def _ps_recycle(f):
    """Windows: the Recycle Bin through PowerShell (.NET's FileSystem.DeleteFile, SendToRecycleBin). The path goes in an
    environment variable, never into the command text."""
    import subprocess
    env = dict(os.environ, RB_RECYCLE=f)
    cmd = ("Add-Type -AssemblyName Microsoft.VisualBasic; "
           "[Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($env:RB_RECYCLE, 'OnlyErrorDialogs', 'SendToRecycleBin')")
    r = subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", cmd], env=env, capture_output=True,
                       text=True, timeout=60, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    if r.returncode != 0 or os.path.exists(f):
        msg = (r.stderr or r.stdout or "").strip().splitlines()
        raise OSError(next((l for l in msg if l.strip()), f"PowerShell exit {r.returncode}"))


def _recycle(f):
    """One file to the Recycle Bin: Send2Trash, then (Windows) PowerShell; never deleted outright."""
    try:
        from send2trash import send2trash
    except Exception:
        send2trash = None
    if send2trash:
        try:
            send2trash(f)
            if not os.path.exists(f):
                return
        except Exception as e:
            first = e
            _log(f"{TAG} Send2Trash couldn't recycle {os.path.basename(f)}: {e}")
    if IS_WINDOWS:
        try:
            _ps_recycle(f)
            return
        except Exception as e:
            _log(f"{TAG} PowerShell couldn't recycle {os.path.basename(f)}: {e}")
            raise BadRequest("Windows wouldn't put it in the Recycle Bin (is the file in use? Forge keeps a LoRA open "
                             "after using it: try again after a restart)")
    if send2trash is None:
        raise BadRequest("send2trash isn't installed, so nothing was deleted")
    raise BadRequest("Could not move the file to the trash.")


def _remove(f):
    """Deleted for good (Resolver's "Delete permanently")."""
    try:
        os.remove(f)
    except PermissionError:
        raise BadRequest("Windows refused deletion. Is the file in use?")


def delete(kind, path, permanent=False):
    """The model first: if it can't go, nothing does. Then the files beside it; any left are named. To the Recycle Bin,
    or (permanent, asked for by the app) deleted for good."""
    full = _model_at(kind, path)
    companions = sidecars(full)
    gone = _remove if permanent else _recycle
    gone(full)
    done, left = [os.path.basename(full)], []
    for f in companions:
        try:
            gone(f)
            done.append(os.path.basename(f))
        except Exception:
            left.append(os.path.basename(f))
    if left:
        _log(f"{TAG} deleted {done[0]}, but these stayed: {', '.join(left)}")
    return done

# ---------------------------------------------------------------------------
# Refresh: Forge's own lists, for the kinds its API has no refresh route for (tests replace REFRESHERS)
# ---------------------------------------------------------------------------

def _queue_lock():
    try:
        from modules.call_queue import queue_lock
        return queue_lock
    except Exception:
        return threading.Lock()


def _refresh_modules():
    from modules_forge import main_entry
    main_entry.refresh_models()
    return None


def _refresh_controlnet():
    import sys
    gs = sys.modules.get("lib_controlnet.global_state")
    if gs is None:
        raise BadRequest("Forge's ControlNet isn't loaded")
    gs.update_controlnet_filenames()
    return None


def _refresh_upscalers():
    from modules import modelloader
    modelloader.load_upscalers()
    return None


def _refresh_adetailer():
    """ADetailer reads its folder once, at start; this brings the list it uses up to date: files added, and files in its
    folder that are gone (renamed, moved, deleted) taken out. Entries for files elsewhere are left as they are."""
    from modules import scripts
    mapping = None
    for d in getattr(scripts, "scripts_data", []):
        fn = getattr(getattr(d, "script_class", None), "get_ad_model", None)
        g = getattr(fn, "__globals__", None)
        if isinstance(g, dict) and isinstance(g.get("model_mapping"), dict):
            mapping = g["model_mapping"]
            break
    if mapping is None:
        raise BadRequest("ADetailer isn't loaded")
    root = inside("adetailer", "", True)
    for n, p in list(mapping.items()):
        try:
            if isinstance(p, str) and (os.path.realpath(p) + os.sep).startswith(os.path.realpath(root) + os.sep) and not os.path.isfile(p):
                del mapping[n]
        except Exception:
            pass
    for d, dirs, files in os.walk(root):
        for n in sorted(files):
            if is_model("adetailer", n) and n not in mapping:
                mapping[n] = os.path.join(d, n)
    return sorted(mapping.keys())


def _refresh_checkpoints():
    from modules import shared
    shared.refresh_checkpoints()
    return None


def _refresh_loras():
    """Forge's LoRA list (what its refresh-loras route does): the loaded LoRA module's list_available_networks()."""
    import sys
    for name, m in list(sys.modules.items()):
        if name.split(".")[-1] == "networks" and callable(getattr(m, "list_available_networks", None)):
            m.list_available_networks()
            return None
    raise BadRequest("Forge's LoRA list isn't loaded")


def _refresh_embeddings():
    # Legacy Forge. Newer Neo instances own the database on the API object.
    from modules import sd_hijack
    sd_hijack.model_hijack.embedding_db.load_textual_inversion_embeddings(force_reload=True)
    return None


REFRESHERS = {"vae": _refresh_modules, "text_encoder": _refresh_modules, "controlnet": _refresh_controlnet,
              "upscaler": _refresh_upscalers, "adetailer": _refresh_adetailer}
# After a download: every kind, Forge's own lists too (so they're current whether or not the app is open).
AFTER_DOWNLOAD = dict(REFRESHERS, checkpoint=_refresh_checkpoints, lora=_refresh_loras, embedding=_refresh_embeddings)


def _refresh_after(kind):
    """In the background: Forge's list for that kind, as its own refresh button would. Never fails a download."""
    fn = AFTER_DOWNLOAD.get(kind)
    if not fn:
        return

    def go():
        try:
            with _queue_lock():
                fn()
            _log(f"{TAG} {kind} list refreshed after a download")
        except Exception as e:
            _log(f"{TAG} couldn't refresh the {kind} list after a download: {_say(e)}")
    threading.Thread(target=go, daemon=True).start()


def refresh(kind):
    if kind not in KINDS:
        raise BadRequest(f"unknown kind {kind!r}")
    fn = REFRESHERS.get(kind)
    if fn is None:
        return {"kind": kind, "refreshed": False, "note": "Forge's API refreshes this kind"}
    with _queue_lock():
        names = fn()
    _log(f"{TAG} {kind} list refreshed")
    out = {"kind": kind, "refreshed": True}
    if names is not None:
        out["names"] = names
        out["exact"] = True  # the whole list as it is now (1.6.3), not only what was added
    return out

# ---------------------------------------------------------------------------
# Describe: Civitai's info written beside a model that's already there
# ---------------------------------------------------------------------------

def describe(kind, path, info=None, api_info=None, preview_url=None):
    full = _model_at(kind, path)
    d, s = os.path.dirname(full), stem(full)
    jp = os.path.join(d, s + ".json")
    old = read_json(jp) or {}
    new = dict(old)
    for k, v in (info or {}).items():
        if v in (None, "", [], {}):
            continue
        if old.get(k) in (None, "", [], {}, "Model not found") or k in ("modelId", "modelVersionId", "modelPageURL", "baseModel", "modelTags", "sha256"):
            new[k] = v
    wrote = []
    if new != old:
        with open(checked(jp), "w", encoding="utf-8") as f:
            json.dump(new, f, indent=4, ensure_ascii=False)
        wrote.append(os.path.basename(jp))
    if isinstance(api_info, dict) and api_info:
        ap = os.path.join(d, s + ".api_info.json")
        with open(checked(ap), "w", encoding="utf-8") as f:
            json.dump(api_info, f, indent=4, ensure_ascii=False)
        wrote.append(os.path.basename(ap))
    has_preview = any(os.path.isfile(os.path.join(d, s + x)) for x in PREVIEW_SUFFIXES)
    if preview_url and not has_preview and (allowed_url(preview_url) or str(preview_url).startswith("https://image.civitai.com/")):
        got = _save_preview(preview_url, d, s, os.path.basename(full))
        if got:
            wrote.append(got)
    return wrote


# Unlink: the link describe() (or a download) wrote taken off again, the model file untouched. The keys it writes go
# from name.json (Forge's own ones stay; an emptied file is removed), and name.api_info.json and the preview go, since
# they came with that link. Used when a file was linked to the wrong page (an extra file in another model's download).
LINK_KEYS = ("activation text", "activation text groups", "sd version", "baseModel", "modelId", "modelVersionId", "modelPageURL", "modelTags", "sha256", "hfRepo", "hfFile")


def unlink(kind, path):
    full = _model_at(kind, path)
    d, s = os.path.dirname(full), stem(full)
    removed = []
    jp = os.path.join(d, s + ".json")
    old = read_json(jp)
    if isinstance(old, dict):
        new = {k: v for k, v in old.items() if k not in LINK_KEYS}
        if new != old:
            if any(v not in (None, "", [], {}, 0) for v in new.values()):
                with open(checked(jp), "w", encoding="utf-8") as f:
                    json.dump(new, f, indent=4, ensure_ascii=False)
            else:
                os.remove(jp)
            removed.append(os.path.basename(jp))
    for x in (".api_info.json",) + PREVIEW_SUFFIXES[:5]:
        q = os.path.join(d, s + x)
        if os.path.isfile(q):
            os.remove(checked(q))
            removed.append(os.path.basename(q))
    _log(f"{TAG} {kind} {path}: link removed ({', '.join(removed) or 'nothing to remove'})")
    return removed


PREVIEW_MAX = 20 << 20  # a preview bigger than this (a long animation) isn't kept


def _save_preview(url, d, s, label):
    r = None
    try:
        r = security.safe_get(url, {"User-Agent": "Resolver-Bridge/" + VERSION}, preview=True)
        ct = (r.headers.get("Content-Type") or "").lower()
        ext = ".jpeg" if "jpeg" in ct else ".webp" if "webp" in ct else ".gif" if "gif" in ct else ".png" if "png" in ct else None
        if r.status_code == 200 and ext:
            data = bytearray()
            for chunk in r.iter_content(CHUNK):
                data += chunk
                if len(data) > PREVIEW_MAX:
                    _log(f"{TAG} preview not saved for {label}: over {PREVIEW_MAX >> 20} MB")
                    return None
            if not data:
                return None
            name = s + ".preview" + ext
            with open(checked(os.path.join(d, name)), "wb") as f:
                f.write(data)
            return name
    except Exception:
        _log(f"{TAG} preview not saved for {label}: {_say(Exception(traceback.format_exc().splitlines()[-1]))}")
    finally:
        try:
            if r is not None:
                r.close()
        except Exception:
            pass
    return None

# ---------------------------------------------------------------------------
# Downloads: one at a time, resumable (.part), checked against Civitai's SHA256
# ---------------------------------------------------------------------------

_jobs = {}
_order = []
_jobs_lock = threading.Lock()
_queue_event = threading.Event()
_worker = None


def allowed_url(url):
    try:
        security.validate(url)
        return True
    except (TypeError, ValueError):
        return False


def _is_hf(url):
    host = (urlparse(url).hostname or "").lower()
    return host == "huggingface.co" or host.endswith(".huggingface.co")


def _with_token(url, key):
    if not key or _is_hf(url):
        return url
    u = urlparse(url)
    q = [(k, v) for k, v in parse_qsl(u.query, keep_blank_values=True) if k != "token"] + [("token", key)]
    return urlunparse(u._replace(query=urlencode(q)))


def _public(job):
    return {k: job.get(k) for k in ("id", "name", "kind", "folder", "state", "bytes", "total", "speed", "error", "path", "files", "added", "finished")}


# ---- downloads kept over a restart: unfinished ones come back paused (keys are never written; the app sends its key
# again to resume), locked zips locked, finished ones for a week (or until CLEAR) ----
_KEEP = ("id", "name", "kind", "folder", "state", "total", "bytes", "path", "files", "added", "finished", "error",
         "_url", "_final", "_sha", "_preview", "_info", "_api_info", "_zip", "_zip_path", "_rename")
_persist_lock = threading.Lock()


def _drop_part(j):
    """A failed download's .part (kept for RETRY) removed once the download is forgotten or cancelled, unless another
    download of that name is using it. Called with _jobs_lock held."""
    p = j.get("_final")
    if not p or any(o is not j and o["state"] in ACTIVE and os.path.normcase(o["_final"]) == os.path.normcase(p) for o in _jobs.values()):
        return
    try:
        os.remove(p + ".part")
    except OSError:
        pass


def _persist():
    with _jobs_lock:
        # A failed one leaves the kept list after a week: its .part goes then too.
        week = time.time() - 7 * 86400
        for i in _order:
            j = _jobs[i]
            if j["state"] == "failed" and (j.get("finished") or 0) <= week and not j.get("_part_gone"):
                _drop_part(j)
                j["_part_gone"] = True
        keep = [dict({k: _jobs[i].get(k) for k in _KEEP}, needkey=bool(_jobs[i].get("_key")))
                for i in _order if _jobs[i]["state"] in ("queued", "running", "paused", "locked")
                or (_jobs[i].get("finished") or 0) > time.time() - 7 * 86400]
    with _persist_lock:
        try:
            if keep:
                with open(DL_STATE + ".tmp", "w", encoding="utf-8") as f:
                    json.dump(keep, f)
                os.replace(DL_STATE + ".tmp", DL_STATE)
            elif os.path.exists(DL_STATE):
                os.remove(DL_STATE)
        except Exception as e:
            _log(f"{TAG} couldn't save the download list: {e}")


def _restore():
    """At start: the downloads left unfinished last time."""
    try:
        saved = json.load(open(DL_STATE, encoding="utf-8"))
    except Exception:
        return
    n = paused = 0
    with _jobs_lock:
        for d in saved if isinstance(saved, list) else []:
            if not isinstance(d, dict) or not d.get("id") or d["id"] in _jobs or not allowed_url(str(d.get("_url") or "")):
                continue
            try:
                # still inside a model folder, the file too (a damaged downloads.json is skipped, never stops loading)
                folder = inside(d.get("kind"), d.get("folder", ""), True)
                fin = os.path.realpath(str(d.get("_final") or ""))
                if not d.get("_final") or os.path.dirname(fin) != folder:
                    continue
                if d.get("_zip_path") and os.path.dirname(os.path.realpath(str(d["_zip_path"]))) != folder:
                    continue
            except Exception:
                continue
            n += 1
            j = dict(d, _passwords=[], speed=None, _key="", _cancel=False)
            j.setdefault("finished", None)
            if d.get("state") in ("done", "failed", "cancelled"):
                pass  # finished before the restart: listed as it was (until CLEAR, or a week)
            elif d.get("state") == "locked":
                if not d.get("_zip_path") or not os.path.isfile(d["_zip_path"]):
                    continue
                j["bytes"] = j.get("total") or 0
            else:
                part = d["_final"] + ".part"
                j.update(state="paused", error="Forge restarted", bytes=os.path.getsize(part) if os.path.isfile(part) else 0)
                paused += 1
            j.pop("needkey", None)
            _jobs[j["id"]] = j
            _order.append(j["id"])
    if n:
        _log(f"{TAG} {n} download(s) from before the restart" + (f", {paused} paused (unfinished)" if paused else ""))


def resume(jid, key):
    with _jobs_lock:
        j = _jobs.get(jid)
        if not j:
            raise BadRequest("no such download")
        if j["state"] not in ("paused", "failed"):
            raise BadRequest("that download isn't paused or failed")
        if j["state"] == "failed" and sum(x["state"] in ACTIVE for x in _jobs.values()) >= 50:
            raise BadRequest("Download queue full")
        # A failed one starts again where its .part left off (a checksum or unzip failure removed it: from the start).
        part = j["_final"] + ".part"
        j.update(state="queued", error=None, finished=None, _key=key or "", _cancel=False)
        j["bytes"] = os.path.getsize(part) if os.path.isfile(part) else 0
        pub = _public(j)
    _persist()
    _start_worker()
    _queue_event.set()
    return pub


def queue_download(req, key):
    kind = req.get("kind")
    folder = clean_rel(req.get("folder", ""), True)
    dest_dir = inside(kind, folder, True)
    filename = clean_rel(req.get("filename"))
    zipped = filename.lower().endswith(".zip")
    if "/" in filename or not (zipped or is_model(kind, filename)):
        raise BadRequest(f"not a {kind} file name: {filename}")
    url = str(req.get("url") or "")
    if any(k.lower() in ("token", "access_token") for k, _ in parse_qsl(urlparse(url).query)):
        raise BadRequest("Use a request header for download credentials.")
    if not allowed_url(url):
        raise BadRequest("downloads only come from Civitai or Hugging Face (https)")
    prev = req.get("preview_url")
    if prev and not allowed_url(prev) and not str(prev).startswith("https://image.civitai.com/"):
        prev = None
    final = os.path.join(dest_dir, filename)
    # A name that's taken (an update whose file is named as the version on the PC): alt_filename (the app's, e.g.
    # "name (v3).safetensors"), then "name (2)", "name (3)"... Without alt_filename a taken name is refused, as before.
    try:
        alt = clean_rel(req.get("alt_filename"), True)
    except BadRequest:
        alt = ""
    if alt and ("/" in alt or not is_model(kind, alt) or os.path.splitext(alt)[1].lower() != os.path.splitext(filename)[1].lower()):
        alt = ""
    def busy(f):
        return os.path.exists(f) or any(j["state"] in ACTIVE and os.path.normcase(j["_final"]) == os.path.normcase(f) for j in _jobs.values())
    with _jobs_lock:
        if sum(j["state"] in ACTIVE for j in _jobs.values()) >= 50:
            raise BadRequest("Download queue full")
        if not zipped and busy(final) and alt:
            final = os.path.join(dest_dir, alt)
            base, ext = os.path.splitext(alt)
            n = 2
            while busy(final) and n < 100:
                final = os.path.join(dest_dir, f"{base} ({n}){ext}")
                n += 1
        if os.path.exists(final) and not zipped:
            raise BadRequest(f"already there: {rel_of(kind, final)}")
        for j in _jobs.values():
            if j["state"] in ACTIVE and os.path.normcase(j["_final"]) == os.path.normcase(final):
                raise BadRequest("already downloading" if j["state"] in ("queued", "running") else f"a {j['state']} download has that name")
        job = {"id": uuid.uuid4().hex[:12], "name": req.get("name") or filename, "kind": kind, "folder": folder,
               "state": "queued", "bytes": 0, "total": _int(req.get("size")) or None, "speed": None, "error": None,
               "path": rel_of(kind, final), "added": int(time.time()), "finished": None,
               "_url": url, "_key": key or "", "_final": final, "_sha": (req.get("sha256") or "").upper() or None,
               "_preview": prev, "_info": req.get("info") if isinstance(req.get("info"), dict) else None,
               "_api_info": req.get("api_info") if isinstance(req.get("api_info"), dict) else None, "_cancel": False,
               "_zip": zipped, "_rename": bool(req.get("name_from_download")) and not zipped, "_passwords": [str(x)[:128] for x in (req.get("passwords") or []) if x][:8] if isinstance(req.get("passwords"), list) else []}
        _jobs[job["id"]] = job
        _order.append(job["id"])
    _persist()
    _start_worker()
    _queue_event.set()
    return _public(job)


ACTIVE = ("queued", "running", "paused", "locked")  # their file names are taken


def _int(v):
    try:
        return max(0, int(v or 0))
    except (TypeError, ValueError):
        return 0


def _start_worker():
    global _worker
    with _jobs_lock:
        if _worker is not None:
            return
        _worker = threading.Thread(target=_work, daemon=True, name="resolver-bridge-download")
        _worker.start()


def _next_job():
    with _jobs_lock:
        for i in _order:
            if _jobs[i]["state"] == "queued":
                _jobs[i]["state"] = "running"
                return _jobs[i]
    return None


def _work():
    global _worker
    while True:
        _queue_event.clear()
        if _halted:
            with _jobs_lock:
                _worker = None
            return
        job = _next_job()
        if job is None:
            if not _queue_event.wait(30):
                # Idle: stop, unless something was queued just now (it then starts another worker or finds this one).
                with _jobs_lock:
                    if not any(j["state"] == "queued" for j in _jobs.values()):
                        _worker = None
                        return
            continue
        _persist()
        try:
            _download(job)
        except Halted:
            with _jobs_lock:
                _worker = None
            return
        except Exception as e:
            with _jobs_lock:
                if job["state"] == "running":
                    job["state"] = "failed"
                    job["error"] = "Download failed. Check the Forge console." if isinstance(e, (OSError, ValueError)) else _say(e)
                    job["finished"] = int(time.time())
            _log(f"{TAG} download failed: {job['name']}: {_say(e)}")
        _persist()


def _say(e):
    t = str(e) or e.__class__.__name__
    return re.sub(r"token=[^&\s]+", "token=…", t)


class Cancelled(Exception):
    pass


# A UI reload (Forge's Settings > Reload UI, or Resolver's) loads the scripts again in this same process. This copy's
# download stops where it is (also from Forge's script-unloaded callback), left "running" in downloads.json: the new
# copy lists it paused, as after a restart.
class Halted(Exception):
    pass


_halted = False


def halt_downloads(wait=8.0):
    global _halted
    _halted = True
    _queue_event.set()
    t0 = time.time()
    while _worker is not None and time.time() - t0 < wait:
        time.sleep(0.1)


def _reload_ui():
    from modules import shared
    shared.state.request_restart()


def _no_ui():
    try:
        from modules import shared
        return bool(getattr(shared.cmd_opts, "nowebui", False))
    except Exception:
        return False


RELOAD_UI, NO_UI = _reload_ui, _no_ui


# Resolver's ADetailer Max Tabs: the UI is built again (no restart needed). Works however Forge was started, but not
# with --nowebui (no UI to reload). If the reload can't be asked for, downloads carry on.
def reload_ui():
    global _halted
    if not security.capabilities()["restart"]:
        raise BadRequest("Enable system actions in the Resolver Bridge tab on the PC.")
    if NO_UI():
        raise BadRequest("Forge runs without its UI (--nowebui), so there's no UI to reload. Restart Forge instead.")
    _log(f"{TAG} reloading Forge's UI for Resolver")
    halt_downloads()

    def go():
        global _halted
        try:
            RELOAD_UI()
        except Exception:
            _log(f"{TAG} couldn't reload Forge's UI:\n{traceback.format_exc()}")
            _halted = False
            _start_worker()
            _queue_event.set()
    threading.Timer(1.0, go).start()
    return {"reloading": True}


def _cd_name(cd):
    """The file name in a Content-Disposition header (filename*= first), or ""."""
    cd = str(cd or "")
    m = re.search(r"filename\*\s*=\s*([^']*)'[^']*'([^;]+)", cd, re.I)
    if m:
        try:
            return urllib.parse.unquote(m.group(2).strip().strip('"'), encoding=m.group(1) or "utf-8")
        except Exception:
            pass
    m = re.search(r'filename\s*=\s*"([^"]*)"', cd, re.I) or re.search(r"filename\s*=\s*([^;]+)", cd, re.I)
    return m.group(1).strip() if m else ""


def _free_name(d, n, job=None):
    """n in folder d, or "n (2)"... when a file or another active download has it (call with _jobs_lock held)."""
    base, ext = os.path.splitext(n)
    new, k = os.path.join(d, n), 2
    while k < 100 and (os.path.exists(new) or any(j is not job and j["state"] in ACTIVE and os.path.normcase(j["_final"]) == os.path.normcase(new) for j in _jobs.values())):
        new = os.path.join(d, f"{base} ({k}){ext}")
        k += 1
    return new


def _name_in_url(url):
    """The name in a storage link's response-content-disposition (Civitai's redirect to its files), or ""."""
    try:
        for k, v in parse_qsl(urlparse(url).query, keep_blank_values=True):
            if k.lower() == "response-content-disposition":
                return _cd_name(v)
    except Exception:
        pass
    return ""


def download_name(req, key=""):
    """The name a download with name_from_download would get, without downloading it: Civitai's redirect usually names
    the file; else the next answer's Content-Disposition, closed before the file comes."""
    if not isinstance(req, dict):
        raise BadRequest("expected a JSON object")
    kind = req.get("kind")
    dest_dir = inside(kind, req.get("folder"), True)
    url = str(req.get("url") or "")
    if not allowed_url(url) or _is_hf(url):
        raise BadRequest("names are only looked up on Civitai (https)")
    try:
        r = security.safe_get(_with_token(url, key), {"User-Agent": "Resolver-Bridge/" + VERSION}, timeout=15)
    except ValueError:
        # A redirect to plain http, another port or too many hops: no name, not an error (the download itself refuses it).
        return {"name": None, "path": None}
    try:
        if r.status_code in (401, 403):
            raise BadRequest("Civitai refused this download. Check your API key.")
        n = _cd_name(r.headers.get("Content-Disposition")) or _name_in_url(r.url)
    finally:
        r.close()
    n = os.path.basename(n.replace("\\", "/"))
    if not n or BAD_NAME.search(n) or n.startswith(".") or not is_model(kind, n):
        return {"name": None, "path": None}
    with _jobs_lock:
        full = _free_name(dest_dir, n)
    return {"name": os.path.basename(full), "path": rel_of(kind, full)}


def _name_from_download(job, r, have):
    """Civitai's API gives some files a generic name ("LoRA.safetensors"); its download carries the real one. With
    name_from_download the file takes that name once its first answer comes (a taken one gets " (2)"...). Returns the
    (final, part) paths to write to."""
    final = job["_final"]
    with _jobs_lock:
        job["_rename"] = False
        n = os.path.basename(_cd_name(r.headers.get("Content-Disposition")).replace("\\", "/"))
        if not n or BAD_NAME.search(n) or n.startswith(".") or not is_model(job["kind"], n) or n == os.path.basename(final):
            return final, final + ".part"
        new = _free_name(os.path.dirname(final), clean_rel(n), job)
        if have:
            try:
                os.replace(final + ".part", new + ".part")
            except OSError:
                return final, final + ".part"
        job["_final"] = new
        job["path"] = rel_of(job["kind"], new)
    _persist()
    return new, new + ".part"


def _download(job):
    final, part = job["_final"], job["_final"] + ".part"
    checked(part)
    if inside(job["kind"], job["path"]) != final:
        raise BadRequest("Model folder changed")
    os.makedirs(os.path.dirname(final), exist_ok=True)
    have = os.path.getsize(part) if os.path.isfile(part) else 0
    headers = {"User-Agent": "Resolver-Bridge/" + VERSION}
    hf = _is_hf(job["_url"])
    src = "Hugging Face" if hf else "Civitai"
    if hf and job["_key"]:
        headers["Authorization"] = "Bearer " + job["_key"]
    if have:
        headers["Range"] = f"bytes={have}-"
    r = security.safe_get(_with_token(job["_url"], job["_key"]), headers, timeout=60)
    whole = False
    h = None
    try:
        if r.status_code in (401, 403):
            if hf:
                raise Exception("Hugging Face refused the download (a gated model: accept its terms on the page and set a token)" if not job["_key"] else "Hugging Face refused the download with this token (accept the model's terms on its page?)")
            raise Exception("Civitai refused the download (needs an API key or sign-in)" if not job["_key"] else "Civitai refused the download with this API key")
        if r.status_code == 416:
            if not (job["total"] and have >= job["total"]):
                os.remove(part)
                raise Exception("couldn't resume; try again")
            whole = True
        if not whole and r.status_code not in (200, 206):
            raise Exception(f"{src} answered {r.status_code}")
        ctype = (r.headers.get("Content-Type") or "").lower()
        if not whole and "text/html" in ctype:
            raise Exception(f"{src} sent a web page instead of the file (sign-in needed?)")
        if r.status_code == 206:
            span = re.fullmatch(r"bytes (\d+)-(\d+)/(\d+)", r.headers.get("Content-Range", ""))
            if not span or int(span[1]) != have or int(span[2]) + 1 != int(span[3]):
                raise Exception("Server returned an unexpected download range.")
        if r.status_code == 200 and have:
            have = 0
        if _halted:
            raise Halted()
        if job.get("_rename") and not whole:
            final, part = _name_from_download(job, r, have or (os.path.getsize(part) if os.path.isfile(part) else 0))
        total = None if whole else r.headers.get("Content-Length")
        with _jobs_lock:
            job["total"] = (have + int(total)) if total and total.isdigit() else job["total"]
            job["bytes"] = have
        t0, b0 = time.time(), have
        # The checksum worked out as it comes in (a resumed one reads what it already has first).
        h = hashlib.sha256() if job["_sha"] else None
        if h and have:
            with open(checked(part), "rb") as g:
                for b in iter(lambda: g.read(CHUNK), b""):
                    h.update(b)
        with open(checked(part), "ab" if have else "wb") as f:
            for chunk in ([] if whole else r.iter_content(CHUNK)):
                if job["_cancel"]:
                    raise Cancelled()
                if _halted:
                    raise Halted()
                if not chunk:
                    continue
                f.write(chunk)
                if h:
                    h.update(chunk)
                have += len(chunk)
                now = time.time()
                with _jobs_lock:
                    job["bytes"] = have
                    if now - t0 >= 1:
                        job["speed"] = int((have - b0) / (now - t0))
                        t0, b0 = now, have
    except Cancelled:
        with _jobs_lock:
            job["state"] = "cancelled"
            job["finished"] = int(time.time())
        try:
            os.remove(part)
        except Exception:
            pass
        return
    finally:
        try:
            r.close()
        except Exception:
            pass
    if total and total.isdigit() and have != job["total"]:
        raise Exception("Download incomplete. Retry to resume.")
    if job["_sha"]:
        got = h.hexdigest().upper()
        if got != job["_sha"]:
            os.remove(part)
            raise Exception(f"the file's checksum didn't match {src}'s (removed; try again)")
    if job["_zip"]:
        try:
            _finish_zip(job, part, None)  # unzipped, or set aside as locked (the zip kept for a password)
        except Exception:
            try:
                os.remove(part)  # no model in it, one already there, too big: the zip isn't left in the folder
            except Exception:
                pass
            raise
        return
    if os.path.lexists(final):
        raise BadRequest("Destination now exists")
    os.replace(part, final)
    _write_sidecars(job)
    _refresh_after(job["kind"])
    with _jobs_lock:
        job["state"] = "done"
        job["finished"] = int(time.time())
        job["speed"] = None
        if job["_sha"]:
            try:
                st = os.stat(final)
                with _hash_lock:
                    _load_cache()[_key(final, st)] = job["_sha"]
                    _save_cache()
            except Exception:
                pass
    _log(f"{TAG} downloaded {job['path']}")


def _write_sidecars(job, final=None, sha=None):
    final = final or job["_final"]
    d, s = os.path.dirname(final), stem(final)
    info = dict(job["_info"] or {})
    sha = sha or (None if job["_zip"] else job["_sha"])
    if sha:
        info["sha256"] = sha
    if info:
        with open(checked(os.path.join(d, s + ".json")), "w", encoding="utf-8") as f:
            json.dump(info, f, indent=4, ensure_ascii=False)
    if job["_api_info"]:
        with open(checked(os.path.join(d, s + ".api_info.json")), "w", encoding="utf-8") as f:
            json.dump(job["_api_info"], f, indent=4, ensure_ascii=False)
    if job["_preview"]:
        _save_preview(job["_preview"], d, s, job["name"])


# ---- zips: the model files inside, unzipped into the download's folder ----

class WrongPassword(Exception):
    pass


def _open_zip(path):
    try:
        import pyzipper  # WinZip AES as well as the old ZipCrypto
        return pyzipper.AESZipFile(path)
    except ImportError:
        import zipfile
        return zipfile.ZipFile(path)


def _bad_password(e):
    t = str(e).lower()
    return "password" in t or "bad crc" in t or "crc-32" in t or "mac" in t or "decrypt" in t


def _unzip(job, path, password):
    """The zip's model files (by name only: folders inside it are ignored) into the download's folder, written next to
    it under a temporary name first and renamed only when all are whole. WrongPassword when it doesn't open them."""
    kind, dest = job["kind"], os.path.dirname(job["_final"])
    import zipfile
    with _open_zip(path) as z:
        items = [i for i in z.infolist() if not i.is_dir()]
        picks = []
        for i in items:
            n = os.path.basename(i.filename.replace("\\", "/"))
            if n and not n.startswith(".") and not BAD_NAME.search(n) and is_model(kind, n) and n not in [x[1] for x in picks]:
                picks.append((i, clean_rel(n)))
        if not picks:
            raise Exception(f"no {kind} model in the zip ({', '.join(os.path.basename(i.filename) for i in items[:5]) or 'empty'})")
        if len(picks) > 1024 or sum(i.file_size for i, _ in picks) > UNZIP_MAX:
            raise Exception("the zip unzips to more than 16 GB; not unzipped")
        locked = any(i.flag_bits & 1 for i, _ in picks)
        if locked and not password:
            raise WrongPassword()
        for i, n in picks:
            if os.path.exists(os.path.join(dest, n)):
                raise Exception(f"already there: {rel_of(kind, os.path.join(dest, n))}")
        done, shas = [], []
        try:
            for i, n in picks:
                tmp = os.path.join(dest, n + ".rbpart")
                got, limit, h = 0, i.file_size, hashlib.sha256()
                try:
                    src = z.open(i, pwd=password.encode("utf-8") if locked else None)
                except NotImplementedError:
                    raise Exception("this zip's encryption needs pyzipper (install pyzipper locally to read AES archives)")
                except RuntimeError as e:
                    if _bad_password(e):
                        raise WrongPassword()
                    raise
                with src, open(checked(tmp), "xb") as f:
                    done.append(tmp)
                    while True:
                        try:
                            b = src.read(CHUNK)
                        except (RuntimeError, zipfile.BadZipFile) as e:
                            if locked and _bad_password(e):
                                raise WrongPassword()
                            raise
                        if not b:
                            break
                        got += len(b)
                        if got > limit:
                            raise Exception("the zip lied about a file's size; not unzipped")
                        f.write(b)
                        h.update(b)
                if got != limit:
                    raise Exception("Incomplete zip entry")
                shas.append(h.hexdigest().upper())
        except Exception:
            for t in done:
                try:
                    os.remove(t)
                except Exception:
                    pass
            raise
    out = []
    for (i, n), tmp, sha in zip(picks, done, shas):
        fin = os.path.join(dest, n)
        os.replace(tmp, fin)
        out.append((fin, sha))
    return out


def _finish_zip(job, path, password):
    """Unzipped (sidecars beside each model, the zip deleted, the job done), or the job set aside as locked with the zip
    kept for a password."""
    tries = [password] if password else ([None] + job["_passwords"])
    files = None
    for pw in tries:
        try:
            files = _unzip(job, path, pw)
            break
        except WrongPassword:
            continue
    if files is None:
        if password:
            raise BadRequest("wrong password")
        with _jobs_lock:
            job["state"] = "locked"
            job["error"] = "the zip is locked with a password" + (" (the model page's didn't open it)" if job["_passwords"] else "")
            job["speed"] = None
            job["_zip_path"] = path
        _log(f"{TAG} {job['name']}: zip needs a password")
        return
    for fin, sha in files:
        _write_sidecars(job, fin, sha)
        try:
            st = os.stat(fin)
            with _hash_lock:
                _load_cache()[_key(fin, st)] = sha
                _save_cache()
        except Exception:
            pass
    try:
        os.remove(path)
    except Exception:
        pass
    with _jobs_lock:
        job["files"] = [rel_of(job["kind"], f) for f, _ in files]
        job["path"] = job["files"][0]
        job["state"] = "done"
        job["error"] = None
        job["speed"] = None
        job["finished"] = int(time.time())
        job.pop("_zip_path", None)
    _log(f"{TAG} unzipped {', '.join(job['files'])}")
    _refresh_after(job["kind"])


def unlock(jid, password):
    with _jobs_lock:
        j = _jobs.get(jid)
        if not j:
            raise BadRequest("no such download")
        if j["state"] != "locked" or not j.get("_zip_path"):
            raise BadRequest("that download isn't waiting for a password")
        path = j["_zip_path"]
    password = str(password or "")[:128]
    if not password:
        raise BadRequest("no password")
    _finish_zip(j, path, password)
    _persist()
    return _public(j)


def downloads():
    with _jobs_lock:
        return [_public(_jobs[i]) for i in _order]


def cancel(jid):
    with _jobs_lock:
        j = _jobs.get(jid)
        if not j:
            raise BadRequest("no such download")
        if j["state"] == "queued":
            j["state"] = "cancelled"
            j["finished"] = int(time.time())
        elif j["state"] == "running":
            j["_cancel"] = True
        elif j["state"] == "locked":
            try:
                os.remove(j["_zip_path"])
            except Exception:
                pass
            j["state"] = "cancelled"
            j["finished"] = int(time.time())
        elif j["state"] in ("paused", "failed"):
            _drop_part(j)
            j["state"] = "cancelled"
            j["finished"] = int(time.time())
        pub = _public(j)
    _persist()
    return pub


def clear_finished():
    with _jobs_lock:
        for i in list(_order):
            if _jobs[i]["state"] in ("done", "failed", "cancelled"):
                if _jobs[i]["state"] == "failed":
                    _drop_part(_jobs[i])
                _order.remove(i)
                del _jobs[i]
        out = [_public(_jobs[i]) for i in _order]
    _persist()
    return out

# ---------------------------------------------------------------------------
# The image before ADetailer: ADetailer-Neo's Script.save_image(condition="ad_save_images_before") is wrapped to keep a
# PNG of it by seed (the last AD_BEFORE_MAX, at most AD_BEFORE_BYTES), in memory only.
# ---------------------------------------------------------------------------
AD_BEFORE_MAX = 24
AD_BEFORE_BYTES = 160 * 1024 * 1024
_ad_before = {}  # seed -> PNG bytes, oldest first
_ad_lock = threading.Lock()
# ADetailer-Neo's script file, or ADetailer Ultimate's (Ollie 2026-12-20); both keep save_image / get_seed.
AD_FILES = ("/scripts/adetailer.py", "/scripts/!adetailer.py")
_ad_patched = False


def _ad_script_class():
    # Forge loads extension scripts without putting them in sys.modules: its own list of loaded scripts first.
    ok = lambda v: isinstance(v, type) and all(hasattr(v, a) for a in ("save_image", "postprocess_image", "get_seed"))
    try:
        from modules import scripts as forge_scripts
        for d in list(getattr(forge_scripts, "scripts_data", None) or []):
            f = (getattr(d, "path", "") or "").replace("\\", "/")
            c = getattr(d, "script_class", None)
            if f.endswith(AD_FILES) and ok(c):
                return c
    except Exception:
        pass
    import sys
    for mod in list(sys.modules.values()):
        f = (getattr(mod, "__file__", "") or "").replace("\\", "/")
        if not f.endswith(AD_FILES):
            continue
        for v in list(vars(mod).values()):
            if ok(v):
                return v
    return None


def _ad_keep(seed, image):
    import io
    buf = io.BytesIO()
    image.save(buf, format="PNG", compress_level=1)
    data = buf.getvalue()
    with _ad_lock:
        _ad_before.pop(seed, None)
        _ad_before[seed] = data
        while len(_ad_before) > AD_BEFORE_MAX or (len(_ad_before) > 1 and sum(len(v) for v in _ad_before.values()) > AD_BEFORE_BYTES):
            _ad_before.pop(next(iter(_ad_before)))


def _ad_kind():
    """"ultimate" or "neo": the ADetailer Forge loaded (by its script file), or None."""
    try:
        from modules import scripts as forge_scripts
        for d in list(getattr(forge_scripts, "scripts_data", None) or []):
            f = (getattr(d, "path", "") or "").replace("\\", "/")
            if f.endswith("/scripts/!adetailer.py"):
                return "ultimate"
            if f.endswith("/scripts/adetailer.py"):
                return "neo"
    except Exception:
        pass
    return None


def ad_before_patch():
    """Wraps ADetailer's Script.save_image once (ADetailer-Neo or ADetailer Ultimate). False while ADetailer isn't there (tried again on /info)."""
    global _ad_patched
    if _ad_patched:
        return True
    cls = _ad_script_class()
    if cls is None:
        return False
    if not getattr(cls, "_resolver_ad_before", False):
        orig = cls.save_image

        def save_image(self, p, image, *a, **kw):
            if kw.get("condition") == "ad_save_images_before":
                try:
                    seed, _ = self.get_seed(p)
                    _ad_keep(int(seed), image.copy())
                except Exception:
                    _log(f"{TAG} couldn't keep the image before ADetailer:\n{traceback.format_exc()}")
            return orig(self, p, image, *a, **kw)

        cls.save_image = save_image
        cls._resolver_ad_before = True
        _log(f"{TAG} keeping the last {AD_BEFORE_MAX} images before ADetailer")
    _ad_patched = True
    return True


# ---------------------------------------------------------------------------
# Group by class (ADetailer Ultimate): a pass sent with "_resolver_group": true redraws its boxes class by class, the
# class of the first box first, Mask filter's order kept within each class (the same boxes; only the order changes).
# Ultimate refuses a pass setting it doesn't know (it would skip the pass), so the marker is taken off in
# Script.process, before Ultimate reads the passes (EXCLUDE on World / YOLOE is rewritten there too, see below).
# Resolver sends it only when /info says "adGroup".
# ---------------------------------------------------------------------------
AD_GROUP_KEY = "_resolver_group"


def group_by_class(pred):
    """Reorders pred's boxes (and their masks, scores and class names) in place: class by class, first-seen first."""
    names = list(getattr(pred, "class_names", None) or [])
    n = len(getattr(pred, "bboxes", None) or [])
    if n < 2 or len(names) != n or len(set(names)) < 2:
        return pred
    first = {}
    for i, c in enumerate(names):
        first.setdefault(c, i)
    order = sorted(range(n), key=lambda i: (first[names[i]], i))
    if order == list(range(n)):
        return pred
    for f in ("bboxes", "masks", "confidences", "class_names"):
        xs = getattr(pred, f, None)
        if isinstance(xs, list) and len(xs) == n:
            setattr(pred, f, [xs[i] for i in order])
    return pred


# EXCLUDE with YOLO-World / YOLOE (ADetailer Ultimate): Ultimate reads the excluded classes only for models with fixed
# classes; an open-vocabulary model given no words detects the classes saved in it, excluded ones too. Such a pass is
# turned into an ordinary class filter here: the model's saved classes minus the excluded ones (a few plurals and other
# words count: "people" excludes "person"). Resolver sends EXCLUDE to these models only when /info says "adWorldExclude".
AD_EXCLUDE_WORDS = {"people": "person", "persons": "person", "humans": "person", "human": "person", "men": "man",
                    "women": "woman", "children": "child", "kids": "child", "teeth": "tooth", "feet": "foot",
                    "mice": "mouse", "knives": "knife", "leaves": "leaf", "faces": "face", "eyes": "eye"}


def _excluded_names(words, names):
    """The model's class names that the excluded words mean (case ignored; plurals and AD_EXCLUDE_WORDS)."""
    folded = {n.casefold(): n for n in names}
    out = set()
    for w in words:
        w = w.casefold()
        tries = [w, AD_EXCLUDE_WORDS.get(w, "")]
        if w.endswith("ies"):
            tries.append(w[:-3] + "y")
        if w.endswith("es"):
            tries.append(w[:-2])
        if w.endswith("s"):
            tries.append(w[:-1])
        for t in tries:
            if t and t in folded:
                out.add(folded[t])
                break
    return out


def ad_world_exclude(a):
    """A pass (dict) with EXCLUDE on an open-vocabulary model: rewritten in place as a filter of the other saved classes.
    Returns a line for the console, or None when nothing was changed."""
    if not isinstance(a, dict) or not a.get("ad_model_classes_exclude"):
        return None
    import sys
    cm = sys.modules.get("adetailer.classes")
    cls = _ad_script_class()
    g = getattr(getattr(cls, "get_ad_model", None), "__globals__", None) if cls is not None else None
    if cm is None or not isinstance(g, dict):
        return None
    model = str(a.get("ad_model") or "")
    path = (g.get("model_mapping") or {}).get(model)
    is_open, names_of, parse = (getattr(cm, f, None) for f in ("is_open_vocab_model", "get_model_class_names", "parse_csv"))
    if not path or not callable(is_open) or not is_open(str(path)) or not callable(names_of) or not callable(parse):
        return None
    words = parse(a.get("ad_model_classes_excluded") or "")
    if not words:
        return None
    names = [str(c) for c in (names_of(str(path)) or [])]
    # Ultimate's get_model_class_names gives nothing for an open-vocabulary model, so (1.8.2) its classes are read
    # from the file the way Ultimate reads a refused detector: its pickle read with inert stand-ins, nothing loaded or
    # run (adetailer.classes._names_from_checkpoint).
    from_file = getattr(cm, "_names_from_checkpoint", None)
    if not names and callable(from_file):
        try:
            from pathlib import Path
            names = [str(c) for c in (from_file(Path(str(path))) or [])]
        except Exception:
            names = []
    if not names:
        return f"{TAG} EXCLUDE on {model}: its saved classes couldn't be read, so nothing was excluded"
    gone = _excluded_names(words, names)
    keep = [n for n in names if n not in gone]
    if not gone or not keep:
        return f"{TAG} EXCLUDE on {model}: " + ("none of " + ", ".join(words) + " is one of its classes, nothing excluded" if not gone else "every class excluded, nothing excluded")
    a["ad_model_classes"] = ", ".join(keep)
    a["ad_model_classes_exclude"] = False
    a["ad_model_classes_excluded"] = ""
    return f"{TAG} EXCLUDE on {model}: {', '.join(sorted(gone))} left out, {len(keep)} of its {len(names)} classes detected"


def ad_group_patch():
    """Wraps ADetailer Ultimate's Script for Group by class: the class Forge has loaded now (a UI reload loads a new one,
    patched at the next /info). False without Ultimate."""
    if _ad_kind() != "ultimate":
        return False
    cls = _ad_script_class()
    if cls is None or not all(callable(getattr(cls, m, None)) for m in ("process", "sort_bboxes", "_postprocess_image_inner")):
        return False
    if not getattr(cls, "_resolver_ad_group", False):
        orig_process, orig_inner, orig_sort = cls.process, cls._postprocess_image_inner, cls.sort_bboxes

        def process(self, p, *args_):
            flags = []
            try:
                for a in args_:
                    if isinstance(a, dict):
                        flags.append(bool(a.pop(AD_GROUP_KEY, False)))
            except Exception:
                flags = []
            for i, a in enumerate(x for x in args_ if isinstance(x, dict)):
                try:
                    line = ad_world_exclude(a)
                    if line:
                        _log(f"{line} (pass {i + 1})")
                except Exception:
                    _log(f"{TAG} couldn't apply EXCLUDE to pass {i + 1}:\n{traceback.format_exc()}")
            self._resolver_group_flags = flags
            if any(flags):
                _log(f"{TAG} Group by class on for pass {', '.join(str(i + 1) for i, f in enumerate(flags) if f)}")
            return orig_process(self, p, *args_)

        def _postprocess_image_inner(self, *a, **kw):
            prev = getattr(self, "_resolver_group_n", None)
            self._resolver_group_n = kw.get("n", 0)
            try:
                return orig_inner(self, *a, **kw)
            finally:
                self._resolver_group_n = prev

        def sort_bboxes(self, pred, *a, **kw):
            out = orig_sort(self, pred, *a, **kw)
            try:
                flags = getattr(self, "_resolver_group_flags", None) or []
                n = getattr(self, "_resolver_group_n", None)
                if isinstance(n, int) and 0 <= n < len(flags) and flags[n]:
                    names = list(getattr(out, "class_names", None) or [])
                    boxes = len(getattr(out, "bboxes", None) or [])
                    out = group_by_class(out)
                    if len(names) != boxes:
                        _log(f"{TAG} Group by class: pass {n + 1} not grouped, {len(names)} class names for {boxes} boxes")
                    elif boxes > 1:
                        got = list(getattr(out, "class_names", None) or [])
                        _log(f"{TAG} Group by class: pass {n + 1}, {boxes} boxes: " + ", ".join(f"{c} x{got.count(c)}" for c in dict.fromkeys(got)))
            except Exception:
                _log(f"{TAG} couldn't group the boxes by class:\n{traceback.format_exc()}")
            return out

        cls.process, cls._postprocess_image_inner, cls.sort_bboxes = process, _postprocess_image_inner, sort_bboxes
        cls._resolver_ad_group = True
        _log(f"{TAG} Group by class ready for ADetailer Ultimate")
    return True


# ---------------------------------------------------------------------------
# Detection models' classes (ADetailer Ultimate): Resolver shows the Classes rows only for a model with more than one
# class, and suggests its class names. "open": a world / YOLOE model (any class typed). [] when not known.
# ---------------------------------------------------------------------------
def ad_model_classes():
    if _ad_kind() != "ultimate":
        return None
    import sys
    cls = _ad_script_class()
    g = getattr(getattr(cls, "get_ad_model", None), "__globals__", None) if cls is not None else None
    cm = sys.modules.get("adetailer.classes")
    if not isinstance(g, dict) or cm is None:
        return None
    names_of = getattr(cm, "get_model_class_names", None)
    is_open = getattr(cm, "is_open_vocab_model", None)
    feats = str(getattr(cm, "MEDIAPIPE_FACE_FEATURES_MODEL", "mediapipe_face_features"))
    feat_classes = [str(c) for c in (getattr(cm, "FACE_FEATURE_CLASSES", None) or [])]
    out = {}
    for name, path in list((g.get("model_mapping") or {}).items()):
        try:
            name = str(name)
            if name.startswith("mediapipe"):
                out[name] = {"classes": feat_classes if name == feats or feats in name else ["face"]}
            elif callable(is_open) and is_open(str(path)):
                out[name] = {"open": True}
            elif callable(names_of) and path and os.path.isfile(str(path)):
                out[name] = {"classes": [str(c) for c in (names_of(str(path)) or [])]}
        except Exception:
            _log(f"{TAG} couldn't read the classes of {name}:\n{traceback.format_exc()}")
    return out


# ---------------------------------------------------------------------------
# Forge's loaded-model list: an unloaded model can be left in current_loaded_models with real_model None, and the next
# cleanup_models_gc() then fails the image (error 500, "'NoneType' object is not callable"). Such entries go first.
# ---------------------------------------------------------------------------
_gc_patched = False


# What Forge is running with now (Resolver shows when a changed setting still waits for a restart or a UI reload).
# Resolution Step: read once when Forge starts (modules/ui.py). ADetailer's passes: its UI's tabs, built at start and
# at each UI reload (its arguments are enable, skip img2img, then one per tab). None when not known.
def running_res_step():
    import sys
    ui = sys.modules.get("modules.ui")
    try:
        return int(getattr(ui, "_STEP")) if ui is not None else None
    except Exception:
        return None


def saved_ad_tabs():
    """ADetailer's Max Tabs from Forge's settings (Forge's /sdapi/v1/options leaves extension settings out): what was
    saved, or ADetailer's default when it never was (Forge fills that in once ADetailer has added the setting). None
    while ADetailer isn't loaded."""
    try:
        from modules import shared
        v = shared.opts.data.get("ad_max_models")
        return int(v) if v is not None else None
    except Exception:
        return None


def running_ad_tabs():
    try:
        from modules import scripts
        for s in scripts.scripts_txt2img.alwayson_scripts:
            if s.title() == "ADetailer" and s.args_to is not None and s.args_from is not None:
                return max(0, s.args_to - s.args_from - 2)
    except Exception:
        pass
    return None


def saved_cn_units():
    """ControlNet's unit count from Forge's settings (control_net_unit_count, 3 when never saved). None while Forge's
    ControlNet isn't loaded."""
    try:
        from modules import scripts, shared
        if not any(s.title() == "ControlNet" for s in scripts.scripts_txt2img.alwayson_scripts):
            return None
        return int(shared.opts.data.get("control_net_unit_count", 3))
    except Exception:
        return None


def running_cn_units():
    """The ControlNet units Forge's UI was built with (one argument per unit; a UI reload builds them again)."""
    try:
        from modules import scripts
        for s in scripts.scripts_txt2img.alwayson_scripts:
            if s.title() == "ControlNet" and s.args_to is not None and s.args_from is not None:
                return max(0, s.args_to - s.args_from)
    except Exception:
        pass
    return None


def gc_patch():
    global _gc_patched
    if _gc_patched:
        return True
    try:
        from backend import memory_management as mm
    except Exception:
        return False
    if not getattr(mm, "_resolver_gc", False):
        orig = mm.cleanup_models_gc

        def cleanup_models_gc(*a, **kw):
            try:
                lst = mm.current_loaded_models
                stale = sum(1 for m in lst if getattr(m, "real_model", 1) is None)
                if stale:
                    lst[:] = [m for m in lst if getattr(m, "real_model", 1) is not None]
                    _log(f"{TAG} took {stale} unloaded model entr{'y' if stale == 1 else 'ies'} out of Forge's loaded list")
            except Exception:
                _log(f"{TAG} couldn't check Forge's loaded models:\n{traceback.format_exc()}")
            return orig(*a, **kw)

        mm.cleanup_models_gc = cleanup_models_gc
        mm._resolver_gc = True
        _log(f"{TAG} guarding Forge's loaded-model list")
    _gc_patched = True
    return True


def ad_before_get(seed):
    with _ad_lock:
        return _ad_before.get(int(seed))


# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------

def register(app):
    try:
        ad_group_patch()
    except Exception:
        pass
    from fastapi import HTTPException, Request
    from fastapi.responses import FileResponse, JSONResponse, Response
    from starlette.concurrency import run_in_threadpool

    # Neo's endpoint takes the queue lock itself. We already hold it in
    # _refresh_after, so refresh its database directly under the same lock.
    for route in app.routes:
        if getattr(route, "path", "") == "/sdapi/v1/refresh-embeddings":
            owner = getattr(route.endpoint, "__self__", None)
            db = getattr(owner, "embedding_db", None)
            if db is not None:
                def refresh_db():
                    db.load_textual_inversion_embeddings(force_reload=True, sync_with_sd_model=False)
                AFTER_DOWNLOAD["embedding"] = refresh_db
            break

    public, dep = security.dependencies()
    body = security.body

    def ok(fn):
        try:
            return fn()
        except BadRequest as e:
            return JSONResponse({"error": str(e)}, status_code=400)
        except Exception as e:
            _log(f"{TAG} error:\n{traceback.format_exc()}")
            return JSONResponse({"error": "Bridge operation failed. See the Forge console."}, status_code=500)

    P = "/resolver-bridge"

    @app.get(P + "/ad-classes", dependencies=dep)
    def _ad_classes():
        return ok(lambda: {"models": ad_model_classes()})

    @app.post(P + "/pair", dependencies=public)
    async def _pair(request: Request, response: Response):
        response.headers["Cache-Control"] = "no-store"
        data = await body(request)
        token = security.exchange(data.get("code"), data.get("device"), data.get("installId"))
        if not token:
            raise HTTPException(401, "Invalid or expired pairing code")
        return {"token": token}

    @app.get(P + "/info", dependencies=public)
    def _info(request: Request, response: Response):
        response.headers["Cache-Control"] = "no-store"
        info = {"version": VERSION, "authOk": security.paired(request), "tokenRequired": True,
                "pairingActive": security.active(security.read("pair"))}
        if not info["authOk"]:
            return info
        return ok(lambda: {**info, "apiVersion": API_VERSION, "featureLevel": FEATURE_LEVEL, "capabilities": security.capabilities(), "trash": trash_available(), "kinds": list(KINDS), "aes": aes_available(), "free": free_space(), "adBefore": ad_before_patch(), "gcGuard": gc_patch(), "resStep": running_res_step(), "adTabs": running_ad_tabs(), "adTabsSaved": saved_ad_tabs(), "adKind": _ad_kind(), "adGroup": ad_group_patch(), "adWorldExclude": ad_group_patch(), "cnUnits": running_cn_units(), "cnUnitsSaved": saved_cn_units()})

    # The image before ADetailer for an image's seed: PNG, or 404 when it isn't kept.
    @app.get(P + "/ad-before", dependencies=dep)
    def _ad_before_route(seed: int):
        def f():
            ad_before_patch()
            data = ad_before_get(seed)
            if not data:
                return JSONResponse({"error": "not kept"}, status_code=404)
            return Response(content=data, media_type="image/png", headers={"Cache-Control": "no-store"})
        return ok(f)

    @app.post(P + "/reload-ui", dependencies=dep)
    def _reload_ui_route():
        return ok(reload_ui)

    @app.get(P + "/models", dependencies=dep)
    def _models(kind: str):
        return ok(lambda: model_listing(kind))

    # A preview key for <img src> links (preview route only; see rb_security.preview_key).
    @app.get(P + "/preview-key", dependencies=dep)
    def _preview_key(request: Request, response: Response):
        response.headers["Cache-Control"] = "no-store"
        return security.preview_key(request) or JSONResponse({"error": "token_required"}, status_code=401)

    @app.get(P + "/preview", dependencies=security.preview_dependencies())
    def _preview(kind: str, path: str, w: int = 0, k: str = ""):
        # With a key the link changes when the key does, so the phone may keep the picture until then.
        cache = "private, max-age=600" if k else "private, no-store"
        def f():
            full = _model_at(kind, path)
            for s in PREVIEW_SUFFIXES:
                p = os.path.join(os.path.dirname(full), stem(full) + s)
                if os.path.isfile(p) and security.regular(p) and security.within(roots()[kind], p):
                    if w and 16 <= w <= 512:
                        data = _thumb(p, w)
                        if data:
                            return Response(content=data, media_type="image/jpeg", headers={"Cache-Control": cache})
                    return FileResponse(p, headers={"Cache-Control": cache})
            return JSONResponse({"error": "no preview"}, status_code=404)
        return ok(f)

    @app.post(P + "/download", dependencies=dep)
    async def _download_route(request: Request):
        b = await body(request)
        key = request.headers.get("X-HF-Token", "") if _is_hf(str(b.get("url") or "")) else request.headers.get("X-Civitai-Key", "")
        return await run_in_threadpool(ok, lambda: queue_download(b, key))

    @app.post(P + "/download/name", dependencies=dep)
    async def _download_name_route(request: Request):
        b = await body(request)
        return await run_in_threadpool(ok, lambda: download_name(b, request.headers.get("X-Civitai-Key", "")))

    @app.get(P + "/downloads", dependencies=dep)
    def _downloads():
        return ok(lambda: {"downloads": downloads()})

    @app.post(P + "/downloads/clear", dependencies=dep)
    def _clear():
        return ok(lambda: {"downloads": clear_finished()})

    @app.post(P + "/downloads/{jid}/password", dependencies=dep)
    async def _password(jid: str, request: Request):
        b = await body(request)
        return await run_in_threadpool(ok, lambda: unlock(jid, b.get("password")))

    @app.post(P + "/downloads/{jid}/resume", dependencies=dep)
    def _resume(jid: str, request: Request):
        def go():
            with _jobs_lock:
                j = _jobs.get(jid)
                hf = bool(j) and _is_hf(j["_url"])
            return resume(jid, request.headers.get("X-HF-Token", "") if hf else request.headers.get("X-Civitai-Key", ""))
        return ok(go)

    @app.post(P + "/downloads/{jid}/cancel", dependencies=dep)
    def _cancel(jid: str):
        return ok(lambda: cancel(jid))

    @app.post(P + "/move", dependencies=dep)
    async def _move(request: Request):
        b = await body(request)
        return await run_in_threadpool(ok, lambda: {"path": move(b.get("kind"), b.get("path"), b.get("folder", ""))})

    @app.post(P + "/rename", dependencies=dep)
    async def _rename(request: Request):
        b = await body(request)
        return await run_in_threadpool(ok, lambda: {"path": rename(b.get("kind"), b.get("path"), b.get("name"))})

    @app.post(P + "/refresh", dependencies=dep)
    async def _refresh(request: Request):
        b = await body(request)
        return await run_in_threadpool(ok, lambda: refresh(b.get("kind")))

    @app.post(P + "/describe", dependencies=dep)
    async def _describe(request: Request):
        b = await body(request)
        return await run_in_threadpool(ok, lambda: {"wrote": describe(b.get("kind"), b.get("path"), b.get("info"), b.get("api_info"), b.get("preview_url"))})

    @app.post(P + "/unlink", dependencies=dep)
    async def _unlink(request: Request):
        b = await body(request)
        return await run_in_threadpool(ok, lambda: {"removed": unlink(b.get("kind"), b.get("path"))})

    @app.post(P + "/delete", dependencies=dep)
    async def _delete(request: Request):
        b = await body(request)
        perm = b.get("permanent") is True
        if perm:
            security.require_permanent()
        # "permanent" in the answer: an older bridge leaves it out, so the app knows it went to the bin
        return await run_in_threadpool(ok, lambda: {"trashed": delete(b.get("kind"), b.get("path"), perm), "permanent": perm})

    rb_desktop.register(app, VERSION, downloads, cancel, scan_status)
    _log(f"{TAG} model routes registered under {P}/ (v{VERSION})")


def _on_app_started(_demo, app):
    try:
        security.start()
        _restore()
        register(app)
        ad_before_patch()
        gc_patch()
    except Exception:
        _log(f"{TAG} couldn't register the model routes:\n{traceback.format_exc()}")


try:
    from modules import script_callbacks
    script_callbacks.on_app_started(_on_app_started)
    script_callbacks.on_ui_tabs(rb_desktop.ui_tab)
    # Forge's own Reload UI too: this copy's download stops before the scripts are loaded again.
    script_callbacks.on_script_unloaded(lambda: halt_downloads(5.0))
except Exception:
    # Imported outside Forge (tests).
    pass

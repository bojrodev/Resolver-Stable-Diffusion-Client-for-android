# resolver-bridge: files on the PC for Resolver: Forge's styles file, and the images Forge saved.
#
# Routes (JSON), under /resolver-bridge/, require pairing and any configured Forge login (except discovery and pairing):
#   POST styles {styles: [{name, prompt, negative_prompt}]}   Forge's styles file (the first one it reads) replaced with
#                                these; the old file goes to the Recycle Bin first (if it can't, nothing changes); Forge
#                                reads its styles again. -> {count, file}
#   POST outputs/delete {items: [{params, seed}], permanent?}   the images Forge saved in its txt2img / img2img output
#                                folders with this generation info ("parameters"), recycled (deleted for good with
#                                permanent: true, when the PC allows permanent deletion), with a .txt of the same name
#                                beside one. Where Forge saves each image is noted as it saves it (outputs.jsonl beside
#                                this folder); images saved before are found by the seed in their file name, and only
#                                deleted when their generation info is the same. -> {deleted, files}
#
# Safety: only Forge's styles file is written; only image files (and their .txt) inside Forge's txt2img / img2img output
# folders (or its single output folder when one is set) are ever deleted, and only when their generation info matches.

import csv
import hashlib
import json
import os
import re
import threading
import traceback

import rb_security as security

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


TAG = "[resolver-bridge]"
HERE = os.path.dirname(os.path.abspath(__file__))
NOTES = os.path.join(os.path.dirname(HERE), "outputs.jsonl")
NOTES_MAX = 50000
IMAGE_EXT = (".png", ".jpg", ".jpeg", ".webp", ".avif")


class BadRequest(Exception):
    pass


# ---------------------------------------------------------------------------
# Forge (tests replace these)
# ---------------------------------------------------------------------------

def _data_dir():
    try:
        from modules.paths_internal import data_path
        return data_path
    except Exception:
        from modules.paths_internal import script_path
        return script_path


def _styles_file():
    from modules import shared
    f = getattr(shared, "styles_filename", None) or getattr(shared.cmd_opts, "styles_file", None)
    if isinstance(f, (list, tuple)):
        f = f[0] if f else None
    return os.path.abspath(f or os.path.join(DATA_DIR(), "styles.csv"))


def _reload_styles():
    from modules import shared
    shared.prompt_styles.reload()


def _out_dirs():
    """Forge's single output folder when one is set, else its txt2img and img2img folders."""
    from modules import shared
    o = shared.opts
    one = getattr(o, "outdir_samples", "") or ""
    dirs = [one] if one else [getattr(o, "outdir_txt2img_samples", "") or "outputs/txt2img-images",
                              getattr(o, "outdir_img2img_samples", "") or "outputs/img2img-images"]
    return [os.path.abspath(d if os.path.isabs(d) else os.path.join(DATA_DIR(), d)) for d in dirs]


def _read_info(path):
    """An image's generation info, as Forge's PNG Info reads it. None for one made in Forge's Extras tab (an upscaled
    copy keeps its source's info): never taken for the original."""
    from PIL import Image
    with Image.open(path) as im:
        if "postprocessing" in im.info or "extras" in im.info:
            return None
        try:
            from modules import images
            g, _ = images.read_info_from_image(im)
            return g
        except ImportError:
            return im.info.get("parameters")


def _recycle(f):
    try:
        from send2trash import send2trash
        send2trash(f)
        if not os.path.exists(f):
            return
    except Exception as e:
        _log(f"{TAG} Send2Trash couldn't recycle {os.path.basename(f)}: {e}")
    if os.name == "nt":
        import subprocess
        env = dict(os.environ, RB_RECYCLE=f)
        cmd = ("Add-Type -AssemblyName Microsoft.VisualBasic; "
               "[Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($env:RB_RECYCLE, 'OnlyErrorDialogs', 'SendToRecycleBin')")
        r = subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", cmd], env=env, capture_output=True,
                           text=True, timeout=60, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        if r.returncode == 0 and not os.path.exists(f):
            return
    raise BadRequest("couldn't move the file to the Recycle Bin")


DATA_DIR, STYLES_FILE, RELOAD_STYLES, OUT_DIRS, READ_INFO, RECYCLE = \
    _data_dir, _styles_file, _reload_styles, _out_dirs, _read_info, _recycle

# ---------------------------------------------------------------------------
# Styles
# ---------------------------------------------------------------------------

def write_styles(styles):
    if not isinstance(styles, list):
        raise BadRequest("styles must be a list")
    rows, seen = [], set()
    for s in styles:
        if not isinstance(s, dict):
            continue
        name = str(s.get("name") or "").strip()
        if not name or name in seen:
            continue
        seen.add(name)
        rows.append([name, str(s.get("prompt") or ""), str(s.get("negative_prompt") or "")])
    path = STYLES_FILE()
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".resolver-new"
    if not security.regular(path) or not security.regular(tmp):
        raise BadRequest("Refusing linked styles file")
    with open(tmp, "x", encoding="utf-8-sig", newline="") as f:
        w = csv.writer(f)
        w.writerow(["name", "prompt", "negative_prompt"])
        w.writerows(rows)
    try:
        if os.path.exists(path):
            RECYCLE(path)
        os.replace(tmp, path)
    finally:
        if os.path.exists(tmp):
            os.remove(tmp)
    try:
        RELOAD_STYLES()
    except Exception as e:
        _log(f"{TAG} styles written, but Forge couldn't read them again: {e}")
    return {"count": len(rows), "file": os.path.basename(path)}

# ---------------------------------------------------------------------------
# Images Forge saved
# ---------------------------------------------------------------------------

_lock = threading.Lock()


def _norm(text):
    return "\n".join(l.rstrip() for l in str(text or "").replace("\r\n", "\n").replace("\r", "\n").strip().split("\n"))


def _key(text):
    return hashlib.sha1(_norm(text).encode("utf-8")).hexdigest()


def _inside(p, dirs):
    return security.regular(p) and any(security.within(d, p) for d in dirs)


def note_saved(filename, params):
    """Forge saved an image: where, by its generation info."""
    if not filename or not params:
        return
    try:
        p = os.path.abspath(filename if os.path.isabs(filename) else os.path.join(DATA_DIR(), filename))
        if not p.lower().endswith(IMAGE_EXT) or not _inside(p, OUT_DIRS()):
            return
        with _lock:
            with open(NOTES, "a", encoding="utf-8") as f:
                f.write(json.dumps({"k": _key(params), "f": p}) + "\n")
    except Exception as e:
        _log(f"{TAG} couldn't note a saved image: {e}")


def trim_notes():
    """The newest NOTES_MAX notes kept (on start), and only those whose file is still there."""
    try:
        with _lock:
            if not os.path.exists(NOTES):
                return
            lines = open(NOTES, encoding="utf-8").read().splitlines()
            keep = []
            for l in lines[-NOTES_MAX:]:
                try:
                    if os.path.exists(json.loads(l)["f"]):
                        keep.append(l)
                except Exception:
                    pass
            if len(keep) != len(lines):
                with open(NOTES + ".tmp", "w", encoding="utf-8") as f:
                    f.write("".join(l + "\n" for l in keep))
                os.replace(NOTES + ".tmp", NOTES)
    except Exception as e:
        _log(f"{TAG} couldn't tidy outputs.jsonl: {e}")


def _noted(keys):
    out = {}
    if not os.path.exists(NOTES):
        return out
    with _lock:
        for l in open(NOTES, encoding="utf-8"):
            try:
                d = json.loads(l)
            except Exception:
                continue
            if d.get("k") in keys:
                out.setdefault(d["k"], []).append(d["f"])
    return out


def _same(path, text):
    try:
        return _norm(READ_INFO(path) or "") == _norm(text)
    except Exception:
        return False


def find_outputs(items):
    """For each {params, seed}: the image files with that generation info (noted ones, then by seed in the name)."""
    dirs = [d for d in OUT_DIRS() if os.path.isdir(d)]
    want = [(str(i.get("params") or ""), str(i.get("seed") or "").strip()) for i in items if isinstance(i, dict) and i.get("params")]
    noted = _noted({_key(t) for t, _ in want})
    found, images = [], None
    for text, seed in want:
        hits = [p for p in noted.get(_key(text), []) if os.path.isfile(p) and _inside(p, dirs) and _same(p, text)]
        if not hits and seed.lstrip("-").isdigit() and seed != "-1":
            if images is None:  # the output folders' images, listed once for every image asked about
                images = [(n, os.path.join(root, n)) for d in dirs for root, _sub, files in os.walk(d)
                          for n in files if n.lower().endswith(IMAGE_EXT)]
            by_seed = re.compile(r"(?<!\d)" + re.escape(seed) + r"(?!\d)")
            hits = [p for n, p in images if by_seed.search(n) and _inside(p, dirs) and _same(p, text)]
        found.extend(h for h in hits if h not in found)
    return found


def delete_outputs(items, permanent=False):
    if not isinstance(items, list):
        raise BadRequest("items must be a list")
    gone = []
    for p in find_outputs(items):
        try:
            if not _inside(p, OUT_DIRS()) or not p.lower().endswith(IMAGE_EXT):
                continue
            # Permanent only when the app asks (its Delete permanently switch) and the PC allows it (checked in the route).
            (os.remove if permanent else RECYCLE)(p)
            gone.append(os.path.basename(p))
            txt = os.path.splitext(p)[0] + ".txt"
            if os.path.isfile(txt) and _inside(txt, OUT_DIRS()):
                (os.remove if permanent else RECYCLE)(txt)
        except Exception as e:
            _log(f"{TAG} couldn't delete {os.path.basename(p)}: {e}")
    return {"deleted": len(gone), "files": gone}

# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------

def register(app):
    from fastapi import Request
    from fastapi.responses import JSONResponse
    from starlette.concurrency import run_in_threadpool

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

    @app.post(P + "/styles", dependencies=dep)
    async def _styles(request: Request):
        b = await body(request)
        return await run_in_threadpool(ok, lambda: write_styles(b.get("styles")))

    @app.post(P + "/outputs/delete", dependencies=dep)
    async def _outputs_delete(request: Request):
        b = await body(request)
        permanent = b.get("permanent") is True
        if permanent:
            security.require_permanent()
        return await run_in_threadpool(ok, lambda: delete_outputs(b.get("items"), permanent))

    _log(f"{TAG} file routes registered under {P}/")


def _on_app_started(_demo, app):
    try:
        register(app)
        threading.Thread(target=trim_notes, daemon=True).start()
    except Exception:
        _log(f"{TAG} couldn't register the file routes:\n{traceback.format_exc()}")


def _on_image_saved(params):
    info = getattr(params, "pnginfo", None) or {}
    if "postprocessing" in info or "extras" in info:  # an Extras copy, not the image itself
        return
    note_saved(getattr(params, "filename", None), info.get("parameters"))


try:
    from modules import script_callbacks
    script_callbacks.on_app_started(_on_app_started)
    script_callbacks.on_image_saved(_on_image_saved)
except Exception:
    # Imported outside Forge (tests).
    pass

# resolver-bridge: Forge itself for Resolver (Config > System Settings: RESTART FORGE, FORGE & EXTENSIONS).
#
# Routes (JSON), under /resolver-bridge/, require pairing and any configured Forge login (except discovery and pairing):
#   POST restart                 Forge stops and its webui.bat starts it again (only when started from webui.bat;
#                                otherwise 400 and nothing happens). Answers first, restarts a second later.
#   GET  system[?check=1]        what's on the PC: Forge Neo (release, branch, newer releases with their notes), this
#                                bridge's version, the extensions Resolver uses (installed, turned off, new changes),
#                                what was updated since Forge started (pending a restart). Read from the PC each time,
#                                so updates made another way (the tray, Forge's own tab) show. check=1 also asks GitHub
#                                (git fetch, GitHub's releases list) first.
#   POST system/forge {tag}      Forge to that release (full releases on its own branch only); its own files become
#                                the release's (requires clean tracked files; files git ignores untouched)
#   POST system/forge {tag, back: true}  back to the release it was on before its last update from here (kept in
#                                state.json beside this folder; only while Forge is still on the release it went to)
#   POST system/extension {key}  one of the extensions below updated (as Forge's Extensions tab: fast-forward only)
#   POST system/install {key}    one of the extensions below installed (git clone into extensions/)
#
#   POST system/extension {key: "bridge"}  this bridge updated the same way, from its own repo (a git copy only)
#   POST system/enable {key, on}  one of the extensions below turned on / off in Forge (Forge's own list of turned-off
#                                extensions, as its Extensions tab; after a restart)
#   POST system/uninstall {key | copy, permanent}  one of the extensions below, or another copy of this bridge found in
#                                extensions (only those), moved to the Recycle Bin (permanent: deleted); after a restart.
#                                Its settings in Forge's config stay
#
# System actions require a paired phone and explicit local permission.

import json
import os
import re
import shutil
import subprocess
import tempfile
import threading
import time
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
STATE = os.path.join(os.path.dirname(HERE), "state.json")
# The extensions Resolver uses: key, name, repo, what the app uses it for.
EXTS = (
    ("adetailer", "ADetailer-Neo", "https://github.com/Haoming02/ADetailer-Neo", "ADetailer passes"),
    # Another ADetailer (Ollie 2026-12-20): only one of the two may be on, as both add an ADetailer panel and script.
    ("adetailerultimate", "ADetailer Ultimate", "https://github.com/xXIlRizzoXx/adetailer-ultimate", "ADetailer passes"),
    ("forgecouple", "sd-forge-couple", "https://github.com/Haoming02/sd-forge-couple", "Forge Couple"),
    ("tagcomplete", "Tag Autocomplete Neo", "https://github.com/eduardoabreu81/sd-webui-tagcomplete-neo", "Tag autocomplete"),
)


# The bridge itself (Ollie 2026-11-29): updated from GitHub like the extensions, when it's a git copy. The repo was
# forge-neo-progress-bridge before; GitHub sends the old address on to the new one.
BRIDGE = ("bridge", "Resolver Bridge", "https://github.com/bojrodev/resolver-bridge", "Browser, restarts and updates")


def _bridge_dir():
    return os.path.dirname(HERE)


BRIDGE_DIR = _bridge_dir


class BadRequest(Exception):
    pass

# ---------------------------------------------------------------------------
# Forge (tests replace these)
# ---------------------------------------------------------------------------

def _forge_dir():
    from modules.paths_internal import script_path
    return script_path


def _ext_dir():
    from modules.paths_internal import extensions_dir
    return extensions_dir


def _restartable():
    from modules import restart
    return restart.is_restartable()


def _restart():
    from modules import restart
    restart.restart_program()


def _public():
    try:
        from modules import shared
        return bool(getattr(shared.cmd_opts, "share", False) or getattr(shared.cmd_opts, "ngrok", None))
    except Exception:
        return False


def _allowed():
    return security.capabilities()["system"]


def _disabled():
    from modules import shared
    return list(shared.opts.data.get("disabled_extensions", []) or [])


def _set_disabled(names):
    from modules import shared
    shared.opts.data["disabled_extensions"] = list(names)
    shared.opts.save(shared.config_filename)


def _recycle_dir(p, permanent=False):
    """A whole folder to the Recycle Bin (Send2Trash, then PowerShell on Windows), or deleted for good."""
    if permanent:
        import stat
        def unlock(fn, path, _exc):  # git's object files are read-only on Windows
            os.chmod(path, stat.S_IWRITE)
            fn(path)
        try:
            shutil.rmtree(p, onerror=unlock)
        except Exception as e:
            raise BadRequest(f"Windows wouldn't delete it (is something in it open?): {e}")
        return
    try:
        from send2trash import send2trash
        send2trash(p)
        if not os.path.exists(p):
            return
    except Exception as e:
        _log(f"{TAG} Send2Trash couldn't recycle {os.path.basename(p)}: {e}")
    if os.name == "nt":
        env = dict(os.environ, RB_RECYCLE=p)
        cmd = ("Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory("
               "$env:RB_RECYCLE, 'OnlyErrorDialogs', 'SendToRecycleBin')")
        r = subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", cmd], env=env, capture_output=True,
                           text=True, timeout=120, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        if r.returncode == 0 and not os.path.exists(p):
            return
        raise BadRequest("Windows wouldn't put it in the Recycle Bin (is something in it open?): "
                         + ((r.stderr or r.stdout or "").strip().splitlines() or [f"exit {r.returncode}"])[-1][:200])
    raise BadRequest("Couldn't put it in the trash (send2trash isn't working).")


def _get_json(url):
    import requests
    r = requests.get(url, timeout=20, headers={"Accept": "application/vnd.github+json", "User-Agent": "resolver-bridge"})
    r.raise_for_status()
    return r.json()


FORGE_DIR, EXT_DIR, RESTARTABLE, RESTART, ALLOWED, DISABLED, GET_JSON, PUBLIC = \
    _forge_dir, _ext_dir, _restartable, _restart, _allowed, _disabled, _get_json, _public
SET_DISABLED, RECYCLE_DIR = _set_disabled, _recycle_dir
GIT = os.environ.get("GIT", "git")

# ---------------------------------------------------------------------------
# git
# ---------------------------------------------------------------------------

def git(cwd, *args, timeout=120):
    env = dict(os.environ, GIT_TERMINAL_PROMPT="0")
    kw = {"creationflags": 0x08000000} if os.name == "nt" else {}  # no console window on Windows
    try:
        r = subprocess.run([GIT, *args], cwd=cwd, capture_output=True, text=True, timeout=timeout, env=env,
                           encoding="utf-8", errors="replace", **kw)
    except FileNotFoundError:
        raise BadRequest("Git isn't installed on the PC (or isn't on its PATH), so nothing can be installed or updated.")
    if r.returncode:
        raise BadRequest("Git operation failed. Check the repository on the PC.")
    return r.stdout.strip()


def _try(cwd, *args):
    try:
        return git(cwd, *args)
    except Exception:
        return ""


def _norm_url(u):
    u = (u or "").strip().lower().rstrip("/")
    return u[:-4] if u.endswith(".git") else u


def _gh(url):
    """owner/repo of a github.com URL, or None."""
    m = re.match(r"^(?:https://|git@)github\.com[/:]([\w.-]+)/([\w.-]+?)(?:\.git)?/?$", (url or "").strip(), re.I)
    return f"{m.group(1)}/{m.group(2)}" if m else None


def vkey(v):
    """A release name as numbers to compare (2.30.1 > 2.30 > 2.9)."""
    return tuple(int(x) for x in re.findall(r"\d+", str(v or ""))) or (0,)

# ---------------------------------------------------------------------------
# What's on the PC
# ---------------------------------------------------------------------------

_lock = threading.Lock()
_releases = {}  # owner/repo -> GitHub's releases (from the last check)
_pending = []   # what was updated since Forge started (shown until a restart)
_start = {}     # the turned-off list as Forge started with it (what's loaded now)
_checked = {"at": 0}


def _loaded_off():
    if "off" not in _start:
        try:
            _start["off"] = set(DISABLED())
        except Exception:
            return set()
    return _start["off"]


def bridge_version():
    try:
        src = open(os.path.join(BRIDGE_DIR(), "scripts", "rb_models.py"), encoding="utf-8").read()
        return re.search(r'^VERSION = "([^"]+)"', src, re.M).group(1)
    except Exception:
        return "?"


def _when(t):
    """An ISO time as a moment, so git's local times and GitHub's UTC ones compare. Unreadable: the start of time."""
    from datetime import datetime, timezone
    try:
        d = datetime.fromisoformat((t or "").strip().replace("Z", "+00:00"))
        return d if d.tzinfo else d.replace(tzinfo=timezone.utc)
    except ValueError:
        return datetime.min.replace(tzinfo=timezone.utc)


def _notes(rel):
    return {"tag": rel.get("tag_name"), "date": rel.get("published_at") or "", "notes": (rel.get("body") or "").strip()}


def _fetch_releases(repo):
    try:
        _releases[repo] = [r for r in GET_JSON(f"https://api.github.com/repos/{repo}/releases?per_page=40")
                           if not r.get("draft") and not r.get("prerelease")]
    except Exception as e:
        _log(f"{TAG} couldn't read {repo}'s releases: {e}")
        raise


def forge_status(check=False):
    d = FORGE_DIR()
    out = {"name": "Forge Neo"}
    if not os.path.isdir(os.path.join(d, ".git")):
        return dict(out, error="Not a git copy, so it can't be updated from here.")
    branch = _try(d, "rev-parse", "--abbrev-ref", "HEAD")
    if branch in ("", "HEAD"):  # on a release's commit itself (detached): the branch origin follows
        branch = _try(d, "rev-parse", "--abbrev-ref", "origin/HEAD").split("/", 1)[-1] or "neo"
    remote = _try(d, "config", "--get", "remote.origin.url")
    repo = _gh(remote)
    if check and repo:
        try:
            git(d, "fetch", "--tags", "origin", timeout=180)
        except Exception as e:
            out["error"] = f"Couldn't reach GitHub: {e}"
        try:
            _fetch_releases(repo)
        except Exception as e:
            out.setdefault("error", f"Couldn't read the releases: {e}")
    tag = _try(d, "describe", "--tags", "--abbrev=0")
    exact = _try(d, "describe", "--tags", "--exact-match")
    dirty = [l for l in _try(d, "status", "--porcelain", "--untracked-files=no").splitlines() if l.strip()]
    out.update({"version": tag or "?", "exact": bool(exact), "branch": branch, "repo": repo, "dirty": len(dirty),
                "date": _try(d, "log", "-1", "--format=%cI")})
    if not repo:
        out.setdefault("error", "Not from GitHub, so updates can't be checked.")
        return out
    rel = [r for r in _releases.get(repo, []) if (r.get("target_commitish") or branch) == branch and vkey(r.get("tag_name")) > vkey(tag)]
    rel.sort(key=lambda r: vkey(r.get("tag_name")), reverse=True)
    out["newer"] = [_notes(r) for r in rel]
    out["latest"] = rel[0]["tag_name"] if rel else (tag or None)
    st = _state()
    out["previous"] = st.get("forge_prev") if st.get("forge_to") and st.get("forge_to") == tag and out["exact"] else None
    return out


def _state():
    try:
        d = json.load(open(STATE, encoding="utf-8"))
        return d if isinstance(d, dict) else {}
    except Exception:
        return {}


def _save_state(d):
    try:
        if d:
            with open(STATE + ".tmp", "w", encoding="utf-8") as f:
                json.dump(d, f)
            os.replace(STATE + ".tmp", STATE)
        elif os.path.exists(STATE):
            os.remove(STATE)
    except Exception as e:
        _log(f"{TAG} couldn't save state.json: {e}")


def _origin(p):
    """A git copy's origin URL, read from .git/config (git itself only when that can't be read)."""
    cfg = os.path.join(p, ".git", "config")
    try:
        sect = None
        for line in open(cfg, encoding="utf-8", errors="replace"):
            t = line.strip()
            if t.startswith("["):
                sect = t.replace(" ", "").lower()
            elif sect == '[remote"origin"]' and "=" in t and t.split("=", 1)[0].strip().lower() == "url":
                return t.split("=", 1)[1].strip()
        return ""
    except OSError:
        return _try(p, "config", "--get", "remote.origin.url")


def _installed(url):
    root = EXT_DIR()
    if not os.path.isdir(root):
        return None
    want = _norm_url(url)
    name = want.rsplit("/", 1)[-1]
    for f in sorted(os.listdir(root)):
        p = os.path.join(root, f)
        if os.path.isdir(os.path.join(p, ".git")) and _norm_url(_origin(p)) == want:
            return f
    return name if os.path.isdir(os.path.join(root, name)) else None


def ext_status(key, name, url, use, check=False):
    out = {"key": key, "name": name, "repo": _gh(url), "use": use}
    f = _installed(url)
    if not f:
        return dict(out, installed=False)
    p = os.path.join(EXT_DIR(), f)
    out.update({"installed": True, "folder": f, "enabled": f not in DISABLED(), "loaded": f not in _loaded_off()})
    if not os.path.isdir(os.path.join(p, ".git")):
        return dict(out, error="Not a git copy, so it can't be updated from here.")
    return _git_status(out, p, check)


def _git_status(out, p, check):
    """A git copy's new changes and newer releases (an extension or this bridge); check: GitHub asked first."""
    if check:
        try:
            git(p, "fetch", timeout=120)
        except Exception as e:
            out["error"] = f"Couldn't reach GitHub: {e}"
        try:
            _fetch_releases(out["repo"])
        except Exception:
            pass
    out["date"] = _try(p, "log", "-1", "--format=%cI")
    log = _try(p, "log", "HEAD..@{u}", "--format=%cI%x09%s", "-n", "40")
    out["new"] = [dict(zip(("date", "msg"), l.split("\t", 1))) for l in log.splitlines() if "\t" in l]
    out["count"] = int(_try(p, "rev-list", "--count", "HEAD..@{u}") or 0)
    rel = [r for r in _releases.get(out["repo"], []) if _when(r.get("published_at")) > _when(out["date"])]
    out["releases"] = [_notes(r) for r in sorted(rel, key=lambda r: _when(r.get("published_at")), reverse=True)]
    return out


def _other_copy(q):
    """Another copy of this bridge, or the old forge-neo-progress-bridge it replaces (both patch the same progress)."""
    if os.path.isfile(os.path.join(q, "scripts", "rb_models.py")):
        return True
    try:
        return "forge-neo-progress-bridge" in open(os.path.join(q, "scripts", "bridge.py"), encoding="utf-8", errors="replace").read()
    except OSError:
        return False


def bridge_status(check=False):
    """Like an extension's, for the bridge's own folder; plus any other copy of it in extensions (two copies load twice)."""
    p = BRIDGE_DIR()
    out = {"key": "bridge", "name": BRIDGE[1], "repo": _gh(BRIDGE[2]), "use": BRIDGE[3], "installed": True,
           "version": bridge_version(), "folder": os.path.basename(p), "copies": []}
    root = EXT_DIR()
    if os.path.isdir(root):
        for f in sorted(os.listdir(root)):
            q = os.path.join(root, f)
            if os.path.isdir(q) and os.path.realpath(q) != os.path.realpath(p) and not f.endswith(".resolver-part") and _other_copy(q):
                out["copies"].append(f)
    if not os.path.isdir(os.path.join(p, ".git")):
        out.pop("repo")
        return dict(out, manualUpdate=True)
    out = _git_status(out, p, check)
    # The version an update brings, from GitHub's copy of rb_models.py.
    if out.get("count"):
        m = re.search(r'^VERSION = "([^"]+)"', _try(p, "show", "@{u}:scripts/rb_models.py"), re.M)
        if m and m.group(1) != out["version"]:
            out["latest"] = m.group(1)
    return out


# Shown only to an app that knows only one ADetailer may be on (it asks with rivals=1: Resolver 8.0 and later), or
# when it's installed already; Resolver's dev branch and older apps would offer it beside ADetailer-Neo.
ASK_FOR = {"adetailerultimate"}


def _status(check, rivals=True):
    # Forge, the bridge and each extension at once (a check asks GitHub for each).
    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(max_workers=5) as ex:
        b = ex.submit(bridge_status, check)
        f = ex.submit(forge_status, check)
        es = [ex.submit(ext_status, *e, check=check) for e in EXTS]
        xs = [x.result() for x in es]
        xs = [x for x in xs if rivals or x.get("key") not in ASK_FOR or x.get("installed")]
        return {"restartable": bool(RESTARTABLE()), "allowed": bool(ALLOWED()), "public": bool(PUBLIC()), "capabilities": security.capabilities(), "bridge": b.result(),
                "forge": f.result(), "extensions": xs, "pending": list(_pending), "checked": _checked["at"]}


def status(check=False, rivals=True):
    """Reading what's on the PC needs no lock (so the app's quick looks aren't held up by a check or an update); asking
    GitHub (git fetch) waits for any update running, and updates wait for it."""
    if not check:
        return _status(False, rivals)
    with _lock:
        if time.time() - _checked["at"] < 30:
            return _status(False, rivals)
        _checked["at"] = time.time()
        return _status(True, rivals)

# ---------------------------------------------------------------------------
# Updates
# ---------------------------------------------------------------------------

def _need_allowed():
    if not ALLOWED():
        raise BadRequest("Enable system actions in the Resolver Bridge tab on the PC.")


def _note(what):
    if what not in _pending:
        _pending.append(what)


def update_forge(tag, back=False):
    _need_allowed()
    with _lock:
        d = FORGE_DIR()
        st = forge_status()
        if (st.get("repo") or "").lower() != "haoming02/sd-webui-forge-classic":
            raise BadRequest("Update this Forge distribution on the PC")
        if back:
            if not tag or st.get("previous") != tag:
                raise BadRequest("Forge Neo can only go back to the release it was on before its last update from here.")
        elif not any(n["tag"] == tag for n in st.get("newer", [])):
            raise BadRequest(f"{tag} isn't a newer Forge Neo release.")
        was = st.get("version") if st.get("version") not in (None, "?") else None  # its release (or the one it's based on)
        if git(d, "status", "--porcelain", "--untracked-files=no"):
            raise BadRequest("Save local changes on the PC before updating")
        git(d, "fetch", "origin", f"refs/tags/{tag}:refs/tags/{tag}", timeout=180)
        # Advance clean checkouts only. Rollback requires the recorded release.
        if not back:
            git(d, "merge", "--ff-only", "refs/tags/" + tag, timeout=180)
        else:
            if not st.get("exact"):
                raise BadRequest("Cannot roll back a modified release")
            git(d, "reset", "--keep", "refs/tags/" + tag, timeout=180)
        # The release it was on, so it can go back (once); going back forgets it.
        _save_state({} if back else ({"forge_prev": was, "forge_to": tag} if was else {}))
        _note(f"Forge Neo {tag}")
        _log(f"{TAG} Forge Neo updated to {tag} (restart to use it)")
        return {"version": tag}


# Extensions that can't be on together: turning one on (or installing it) with alone=True turns the other off.
RIVALS = {"adetailer": "adetailerultimate", "adetailerultimate": "adetailer"}


def _ext(key):
    for e in EXTS:
        if e[0] == key:
            return e
    raise BadRequest(f"unknown extension: {key}")


def _safe_update(p, repo):
    if not security.regular(p) or _norm_url(_origin(p)) != _norm_url(repo):
        raise BadRequest("Unexpected extension repository")
    if git(p, "status", "--porcelain", "--untracked-files=no"):
        raise BadRequest("Save local changes on the PC before updating")
    upstream = git(p, "rev-parse", "--abbrev-ref", "@{u}")
    if not upstream.startswith("origin/"):
        raise BadRequest("The current branch must track origin")
    git(p, "fetch", "origin", timeout=120)
    git(p, "merge", "--ff-only", "@{u}")


def update_bridge():
    """Fast-forward to the configured upstream, as the extensions; its own files (hashes, downloads, state) aren't in the
    repo, so they stay. The new code runs after a restart."""
    _need_allowed()
    with _lock:
        p = BRIDGE_DIR()
        if not os.path.isdir(os.path.join(p, ".git")):
            raise BadRequest("Update Resolver Bridge on the PC using the latest ZIP from the Resolver repository.")
        _safe_update(p, BRIDGE[2])
        _note(BRIDGE[1])
        _log(f"{TAG} Resolver Bridge updated (restart to use it)")
        return {"date": _try(p, "log", "-1", "--format=%cI")}



def _rm(path):
    def unlock(fn, p, _):
        os.chmod(p, 0o700)  # git's read-only pack files on Windows
        fn(p)
    if os.path.isdir(path) and not os.path.islink(path):
        shutil.rmtree(path, onerror=unlock)
    elif os.path.lexists(path):
        os.chmod(path, 0o700)
        os.remove(path)



def update_extension(key):
    if key == "bridge":
        return update_bridge()
    _need_allowed()
    k, name, url, use = _ext(key)
    with _lock:
        f = _installed(url)
        if not f:
            raise BadRequest(f"{name} isn't installed.")
        p = os.path.join(EXT_DIR(), f)
        _safe_update(p, url)  # as Forge's own Extensions tab updates
        _note(name)
        _log(f"{TAG} {name} updated (restart to use it)")
        return {"date": _try(p, "log", "-1", "--format=%cI")}


def install_extension(key, alone=False):
    _need_allowed()
    k, name, url, use = _ext(key)
    with _lock:
        if _installed(url):
            raise BadRequest(f"{name} is already installed.")
        root = EXT_DIR()
        folder = url.rstrip("/").rsplit("/", 1)[-1]
        dest = os.path.join(root, folder)
        if os.path.lexists(dest):
            raise BadRequest(f"There's already a folder called {folder} in extensions.")
        tmp = tempfile.mkdtemp(suffix=".resolver-part", dir=root)
        try:
            git(root, "clone", url, tmp, timeout=600)
            os.replace(tmp, dest)
        finally:
            shutil.rmtree(tmp, ignore_errors=True)
        _note(name)
        _log(f"{TAG} {name} installed (restart to use it)")
        if alone:
            _rival_off(key)
        return {"folder": folder}


def _unnote(*whats):
    for w in whats:
        if w in _pending:
            _pending.remove(w)


def _set_on(key, on):
    """enable_extension's work, with the lock already held."""
    k, name, url, use = _ext(key)
    f = _installed(url)
    if not f:
        raise BadRequest(f"{name} isn't installed.")
    _loaded_off()
    off = [x for x in DISABLED() if x != f] + ([] if on else [f])
    SET_DISABLED(off)
    _unnote(f"{name} on", f"{name} off")
    if (f in _loaded_off()) == bool(on):
        _note(f"{name} {'on' if on else 'off'}")
    _log(f"{TAG} {name} turned {'on' if on else 'off'} (restart to use it)")


def _rival_off(key):
    """The extension that can't be on with key, turned off if it's installed and on (lock held)."""
    r = RIVALS.get(key)
    if not r:
        return None
    rk, rname, rurl, ruse = _ext(r)
    f = _installed(rurl)
    if f and f not in DISABLED():
        _set_on(r, False)
        return r
    return None


def enable_extension(key, on, alone=False):
    """On / off in Forge's own list of turned-off extensions (by folder name, as its Extensions tab); takes effect after
    a restart. Turning it back as it was cancels the restart line."""
    _need_allowed()
    _ext(key)
    with _lock:
        _set_on(key, on)
        rival = _rival_off(key) if on and alone else None
        return {"enabled": bool(on), "off": rival}


def uninstall_extension(key=None, copy=None, permanent=False):
    """One of the extensions Resolver uses, or another copy of this bridge (as named in the status), out of extensions:
    to the Recycle Bin, or deleted for good. Never this bridge's own folder; nothing else."""
    _need_allowed()
    with _lock:
        root = EXT_DIR()
        if copy:
            if copy not in bridge_status()["copies"]:
                raise BadRequest(f"{copy} isn't another copy of Resolver Bridge.")
            f, name = copy, copy
        else:
            k, name, url, use = _ext(key)
            f = _installed(url)
            if not f:
                raise BadRequest(f"{name} isn't installed.")
        p = os.path.join(root, f)
        if not security.regular(p) or os.path.dirname(os.path.realpath(p)) != os.path.realpath(root) or os.path.realpath(p) == os.path.realpath(BRIDGE_DIR()):
            raise BadRequest("That folder can't be removed from here.")
        _loaded_off()
        RECYCLE_DIR(p, bool(permanent))
        if f in DISABLED():  # a later install starts turned on
            SET_DISABLED([x for x in DISABLED() if x != f])
        _unnote(f"{name} on", f"{name} off")
        _note(f"{name} removed")
        _log(f"{TAG} {name} {'deleted' if permanent else 'moved to the Recycle Bin'} (restart to finish)")
        return {"removed": f, "permanent": bool(permanent)}


def restart():
    _need_allowed()
    if not RESTARTABLE():
        raise BadRequest("Forge wasn't started from webui.bat, so it can't restart itself. Restart it on the PC.")
    _log(f"{TAG} restarting Forge for Resolver")
    threading.Timer(1.0, RESTART).start()
    return {"restarting": True}

# ---------------------------------------------------------------------------
# Routes and the Settings switch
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
        except subprocess.TimeoutExpired:
            return JSONResponse({"error": "git took too long (is GitHub reachable?)"}, status_code=500)
        except Exception:
            _log(f"{TAG} error:\n{traceback.format_exc()}")
            return JSONResponse({"error": "Bridge operation failed. See the Forge console."}, status_code=500)

    P = "/resolver-bridge"

    @app.post(P + "/restart", dependencies=dep)
    def _restart_route():
        return ok(restart)

    @app.get(P + "/system", dependencies=dep)
    def _system(check: int = 0, rivals: int = 0):
        return ok(lambda: status(bool(check), bool(rivals)))

    @app.post(P + "/system/forge", dependencies=dep)
    async def _forge(request: Request):
        b = await body(request)
        return await run_in_threadpool(ok, lambda: update_forge(str(b.get("tag") or ""), b.get("back") is True))


    @app.post(P + "/system/extension", dependencies=dep)
    async def _extension(request: Request):
        b = await body(request)
        return await run_in_threadpool(ok, lambda: update_extension(str(b.get("key") or "")))

    @app.post(P + "/system/install", dependencies=dep)
    async def _install(request: Request):
        b = await body(request)
        return await run_in_threadpool(ok, lambda: install_extension(str(b.get("key") or ""), b.get("alone") is True))

    @app.post(P + "/system/enable", dependencies=dep)
    async def _enable(request: Request):
        b = await body(request)
        return await run_in_threadpool(ok, lambda: enable_extension(str(b.get("key") or ""), b.get("on") is True, b.get("alone") is True))

    @app.post(P + "/system/uninstall", dependencies=dep)
    async def _uninstall(request: Request):
        b = await body(request)
        if b.get("permanent") is True:
            security.require_permanent()
        return await run_in_threadpool(ok, lambda: uninstall_extension(str(b.get("key") or ""), str(b.get("copy") or ""),
                                                                      b.get("permanent") is True))

    _loaded_off()  # what Forge started with
    _log(f"{TAG} system routes registered under {P}/")


def _on_app_started(_demo, app):
    try:
        register(app)
    except Exception:
        _log(f"{TAG} couldn't register the system routes:\n{traceback.format_exc()}")


try:
    from modules import script_callbacks
    script_callbacks.on_app_started(_on_app_started)
except Exception:
    pass

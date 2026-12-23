"""Windows LM Studio API control. The CLI is short-lived, the server is not."""
import json
import ipaddress
import os
from pathlib import Path
import subprocess
import time
import psutil


def desktop_process(pid, expected_path=""):
    """Only accept the desktop PID reported by this user's local LM Studio CLI."""
    if not isinstance(pid, int) or pid <= 0:
        raise RuntimeError("LM Studio did not provide a valid desktop PID.")
    proc = psutil.Process(pid)
    path = proc.exe()
    if (Path(path).name.lower() not in ("lm studio.exe", "lmstudio.exe")
            or proc.username() != psutil.Process().username()
            or (expected_path and not os.path.samefile(path, expected_path))):
        raise RuntimeError("The running app does not match the LM Studio executable.")
    return proc


def detect_desktop(cli):
    if not cli:
        return ""
    try:
        info = json.loads(run(cli, "daemon", "status", "--json"))
        if info.get("isDaemon") is False and info.get("status") == "running":
            return desktop_process(info.get("pid")).exe()
    except (RuntimeError, ValueError, OSError, psutil.Error):
        pass
    return ""


def default_cli():
    bundled = Path.home() / ".lmstudio" / "bin" / "lms.exe"
    if bundled.is_file():
        return str(bundled)
    # Do not search the current working directory for an executable.
    for folder in os.get_exec_path():
        if os.path.isabs(folder):
            candidate = Path(folder) / "lms.exe"
            if candidate.is_file():
                return str(candidate)
    return ""


def resolve(path):
    """Return (CLI, optional GUI). Preserve custom launchers as process services."""
    if not path:
        return default_cli(), ""
    name = Path(path).name.lower()
    if name == "lms.exe":
        return path, ""
    if name in ("lm studio.exe", "lmstudio.exe"):
        return default_cli(), path
    return None, path


def run(cli, *args, timeout=12):
    try:
        result = subprocess.run(
            [cli, *args], cwd=os.path.dirname(cli) or None, stdin=subprocess.DEVNULL,
            capture_output=True, encoding="utf-8", errors="replace",
            creationflags=subprocess.CREATE_NO_WINDOW, timeout=timeout
        )
    except subprocess.TimeoutExpired as exc:
        raise RuntimeError("LM Studio did not answer in time.") from exc
    if result.returncode:
        reason = (result.stderr or result.stdout).strip()[-500:]
        raise RuntimeError(reason or f"lms exited with code {result.returncode}")
    return result.stdout.strip()


def status(cli):
    # Checking the daemon first avoids waking LM Studio just to read the dashboard.
    daemon = json.loads(run(cli, "daemon", "status", "--json"))
    if daemon.get("status") == "not-running":
        return False, None, None
    if daemon.get("status") != "running":
        raise RuntimeError("Unexpected LM Studio daemon status.")
    data = json.loads(run(cli, "server", "status", "--json"))
    if not isinstance(data.get("running"), bool):
        raise RuntimeError("Unexpected LM Studio server status.")
    return data["running"], data.get("port"), daemon.get("pid")


def check_binding(port, lan):
    """Verify the actual listener, including desktop auto-start and reused APIs."""
    if not isinstance(port, int) or not 0 < port <= 65535:
        raise RuntimeError("LM Studio did not report its API port.")
    for attempt in range(5):
        listeners = [c.laddr.ip for c in psutil.net_connections(kind="tcp")
                     if c.status == psutil.CONN_LISTEN and c.laddr.port == port]
        if listeners:
            exposed = any(not ipaddress.ip_address(ip).is_loopback for ip in listeners)
            if exposed != bool(lan):
                raise RuntimeError("API network mode differs from Service Paths. "
                                   "Stop the API in LM Studio and press Start again.")
            return
        time.sleep(0.3)
    raise RuntimeError("No LM Studio API listener was found.")


def start(cli, gui, lan, before):
    if before[2] is None:
        if gui:
            subprocess.Popen([gui], cwd=os.path.dirname(gui), stdin=subprocess.DEVNULL,
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            for _ in range(30):
                time.sleep(1)
                if json.loads(run(cli, "daemon", "status", "--json")).get("status") == "running":
                    break
            else:
                raise RuntimeError("Open LM Studio and finish its first-time setup.")
        else:
            run(cli, "daemon", "up", timeout=60)
        # The desktop app may have auto-started its own API.
        current = status(cli)
        if current[0]:
            try:
                check_binding(current[1], lan)
                return current
            except RuntimeError:
                # Only rebind an API that this very launch auto-started.
                stop(cli)
    run(cli, "server", "start", "--bind", "0.0.0.0" if lan else "127.0.0.1", timeout=45)
    return wait_for(cli, True)


def stop(cli):
    run(cli, "server", "stop", timeout=30)
    return wait_for(cli, False)


def close_desktop(proc):
    # LM Studio can minimize to the tray on WM_CLOSE. Only end the verified
    # process and its own LM Studio helpers if a normal close leaves them running.
    import ctypes
    from ctypes import wintypes
    user32 = ctypes.WinDLL("user32")
    callback = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
    user32.PostMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]

    @callback
    def close_window(hwnd, _):
        owner = wintypes.DWORD()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(owner))
        if owner.value == proc.pid and proc.is_running():
            user32.PostMessageW(hwnd, 0x0010, 0, 0)
        return True

    workers = []
    for child in proc.children(recursive=True):
        try:
            if child.exe().casefold() == proc.exe().casefold():
                workers.append(child)
        except psutil.NoSuchProcess:
            continue
    user32.EnumWindows(close_window, 0)
    _, alive = psutil.wait_procs([proc, *workers], timeout=3)
    for child in alive:
        try:
            child.kill()  # psutil checks process creation time before termination.
        except psutil.NoSuchProcess:
            pass
    if psutil.wait_procs(alive, timeout=5)[1]:
        raise RuntimeError("LM Studio did not exit.")


def quit_studio(cli, gui, before):
    info = json.loads(run(cli, "daemon", "status", "--json"))
    if info.get("status") == "not-running":
        return False, None, None
    if info.get("status") != "running" or info.get("pid") != before[2]:
        raise RuntimeError("LM Studio changed while stopping. Check its status.")
    if info.get("isDaemon") is True:
        run(cli, "daemon", "down", timeout=30)
    elif info.get("isDaemon") is False:
        proc = desktop_process(info.get("pid"), gui)
        if before[0]:
            stop(cli)
        if json.loads(run(cli, "ps", "--json")):
            run(cli, "unload", "--all", timeout=30)
        # Never close a different session after a restart during the unload.
        current = json.loads(run(cli, "daemon", "status", "--json"))
        if current.get("status") == "running" and current.get("pid") != info["pid"]:
            raise RuntimeError("LM Studio restarted while unloading.")
        if proc.is_running():
            close_desktop(proc)
    else:
        raise RuntimeError("Cannot identify the LM Studio session.")
    for _ in range(10):
        if json.loads(run(cli, "daemon", "status", "--json")).get("status") == "not-running":
            return False, None, None
        time.sleep(0.5)
    raise RuntimeError("LM Studio still reports a running session.")


def wait_for(cli, running):
    for _ in range(5):
        current = status(cli)
        if current[0] == running:
            return current
        time.sleep(0.5)
    raise RuntimeError("LM Studio did not confirm the requested server state.")

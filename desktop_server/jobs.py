"""Per-user Windows job objects keep launchers and their children together."""
import ctypes as c
from ctypes import wintypes as w
import os
import subprocess
import time
import psutil

kernel = c.WinDLL("kernel32", use_last_error=True)


def api(name, *args, result=w.BOOL):
    func = getattr(kernel, name)
    func.argtypes = args
    func.restype = result
    return func


create = api("CreateJobObjectW", w.LPVOID, w.LPCWSTR, result=w.HANDLE)
assign = api("AssignProcessToJobObject", w.HANDLE, w.HANDLE)
query = api("QueryInformationJobObject", w.HANDLE, c.c_int, w.LPVOID, w.DWORD, w.LPVOID)
terminate = api("TerminateJobObject", w.HANDLE, w.UINT)
duplicate = api("DuplicateHandle", w.HANDLE, w.HANDLE, w.HANDLE, c.POINTER(w.HANDLE),
                w.DWORD, w.BOOL, w.DWORD)
close = api("CloseHandle", w.HANDLE)


class Accounting(c.Structure):
    _fields_ = [("times", c.c_int64 * 4), ("faults", w.DWORD), ("total", w.DWORD),
                ("active", w.DWORD), ("terminated", w.DWORD)]


class Job:
    """A name is unique to the installation and Windows login session.
    Never adopt unrelated processes by filename, port or a recycled PID.
    """

    def __init__(self, identity, service):
        self.name = f"Local\\BojroDevPower-{identity}-{service}"
        self.handle = create(None, self.name)
        if not self.handle:
            raise c.WinError(c.get_last_error())
        self.root = None
        self.stdout = None

    def __del__(self):
        if getattr(self, "handle", None):
            close(self.handle)

    def poll(self):
        stats = Accounting()
        if not query(self.handle, 1, c.byref(stats), c.sizeof(stats), None):
            raise c.WinError(c.get_last_error())
        if stats.active:
            return None
        return (self.root.poll() or 0) if self.root else 0

    def launch(self, path):
        if self.poll() is None:
            raise RuntimeError("A previous launch is still running.")
        # Assign before a batch file can spawn a child and exit.
        # Keep the name alive through a dashboard restart. Only a query
        # handle is inherited, never permission to assign or terminate.
        child_handle = w.HANDLE()
        if not duplicate(-1, self.handle, -1, c.byref(child_handle), 4, True, 0):
            raise c.WinError(c.get_last_error())
        try:
            startup = subprocess.STARTUPINFO(lpAttributeList={"handle_list": [child_handle.value]})
            proc = subprocess.Popen([path], cwd=os.path.dirname(path) or None, startupinfo=startup,
                creationflags=subprocess.CREATE_NO_WINDOW | 0x00000004,  # CREATE_SUSPENDED
                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
                text=True, encoding="utf-8", errors="replace", bufsize=1)
        finally:
            close(child_handle)
        try:
            if not assign(self.handle, int(proc._handle)):
                raise c.WinError(c.get_last_error())
            psutil.Process(proc.pid).resume()
        except Exception:
            proc.kill()
            proc.wait(timeout=5)
            proc.stdout.close()
            raise
        self.root = proc
        self.stdout = proc.stdout

    def stop(self):
        if self.poll() is None and not terminate(self.handle, 1):
            raise c.WinError(c.get_last_error())
        self.wait(timeout=8)

    def wait(self, timeout=None):
        start = time.monotonic()
        while (code := self.poll()) is None:
            if timeout is not None and time.monotonic() - start >= timeout:
                raise subprocess.TimeoutExpired(self.name, timeout)
            time.sleep(0.15 if timeout else 1)
        return code

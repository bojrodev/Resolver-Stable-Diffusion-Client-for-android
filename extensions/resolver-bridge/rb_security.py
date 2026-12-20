"""Shared policy for the Resolver Bridge routes. Keep secrets out of Forge's options API."""
import hashlib
import http.client
import ipaddress
import json
import os
from pathlib import Path
import secrets
import stat
import socket
import ssl
import threading
import time
from urllib.parse import urljoin, urlsplit

# One private state directory per Forge installation. Only digests go to disk.
ROOT = Path(__file__).resolve().parent
STATE = Path.home() / ".resolver-bridge" / hashlib.sha256(os.fsencode(os.path.normcase(str(ROOT)))).hexdigest()[:16]
LOCK = threading.RLock()
_seen = (None, 0)
ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"


def read(name):
    try:
        value = json.loads((STATE / name).read_text("utf8"))
        return value if isinstance(value, dict) else {}
    except (OSError, ValueError):
        return {}


def write(name, data):
    STATE.mkdir(mode=0o700, parents=True, exist_ok=True)
    tmp = STATE / secrets.token_hex(12)
    with os.fdopen(os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as f:
        json.dump(data, f)
    os.replace(tmp, STATE / name)


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def issue():
    code = "".join(secrets.choice(ALPHABET) for _ in range(8))
    with LOCK:
        write("pair", dict(hash=digest(code), expires=time.time()+300, attempts=5, generation=secrets.token_hex(8)))
    return code[:4] + "-" + code[4:]


def start():
    state = "Phone paired" if read("device").get("hash") else "Ready to pair"
    print(f"[resolver-bridge] {state}. Open the Resolver Bridge tab on this PC to pair or manage permissions.")
    print("[resolver-bridge] Recovery helper:", ROOT / "Bridge Settings.py")


def revoke():
    with LOCK:
        write("pair", {})
        write("device", {})


def active(pair):
    return pair.get("expires", 0) > time.time() and pair.get("attempts", 0) > 0


def exchange(code, name=None):
    with LOCK:
        pair = read("pair")
        if not active(pair):
            return None
        code = str(code).strip().upper().replace("-", "")
        if not secrets.compare_digest(pair["hash"], digest(code)):
            pair["attempts"] -= 1
            write("pair", pair)
            return None
        write("pair", {})
        token = secrets.token_urlsafe(32)
        label = "".join(c for c in name if c.isprintable()).strip()[:64] if isinstance(name, str) else ""
        write("device", {"hash": digest(token), "name": label or "Android phone", "pairedAt": int(time.time())})
        return token


def paired(request):
    token = request.headers.get("x-resolver-token", "")
    global _seen
    if not token:
        return False
    signature = digest(token)
    if not secrets.compare_digest(read("device").get("hash", ""), signature):
        return False
    _seen = (signature, int(time.time()))
    return True


def device_status():
    device = read("device")
    if not device.get("hash"):
        return None
    signature, seen = _seen
    return {"name": device.get("name", "Android phone"), "pairedAt": device.get("pairedAt"),
            "lastSeen": seen if signature == device["hash"] else None}


def capabilities():
    from modules import shared
    policy = read("permissions")
    public = any(getattr(shared.cmd_opts, key, None) for key in ("share", "ngrok"))
    enabled = policy.get("system") is True and (not public or policy.get("public") is True)
    return dict(system=enabled, restart=enabled, permanentDelete=policy.get("permanent") is True)


def require_permanent():
    from fastapi import HTTPException
    if not capabilities()["permanentDelete"]:
        raise HTTPException(403, "Permanent deletion is disabled in the Resolver Bridge tab on the PC.")


# Import FastAPI only in Forge. The local settings helper uses just the standard library.
def dependencies():
    from fastapi import Depends, HTTPException, Request
    from fastapi.security import HTTPBasic, HTTPBasicCredentials
    basic = HTTPBasic(auto_error=False)

    def dep_basic(credentials: HTTPBasicCredentials = Depends(basic)):
        from modules import shared
        spec = getattr(shared.cmd_opts, "api_auth", None)
        if not spec:
            return
        users = {k.strip(): v for k, v in (part.split(":", 1) for part in spec.split(",") if ":" in part)}
        if credentials and credentials.username in users and secrets.compare_digest(
                credentials.password.encode(), users[credentials.username].encode()):
            return
        raise HTTPException(401, "Forge login required", headers={"WWW-Authenticate": "Basic"})

    def dep_bridge(request: Request, _=Depends(dep_basic)):
        if not paired(request):
            raise HTTPException(401, "token_required")

    return [Depends(dep_basic)], [Depends(dep_bridge)]


async def body(request):
    from fastapi import HTTPException
    path = request.url.path
    limit = 5 << 20 if path.endswith("/styles") else 3 << 20 if path.endswith(("/describe", "/download")) else 1024 if path.endswith("/pair") else 512 << 10
    raw = bytearray()
    async for chunk in request.stream():
        if len(raw) + len(chunk) > limit:
            raise HTTPException(413, "Request too large")
        raw.extend(chunk)
    try:
        data = json.loads(raw)
        if not isinstance(data, dict):
            raise ValueError()
    except (ValueError, RecursionError):
        raise HTTPException(400, "Expected a JSON object")
    for name, size in (("info", 256 << 10), ("api_info", 2 << 20)):
        if name in data and len(json.dumps(data[name], ensure_ascii=False).encode()) > size:
            raise HTTPException(413, "Metadata too large")
    return data


def within(root, path):
    try:
        root, path = [os.path.normcase(os.path.realpath(x)) for x in (root, path)]
        return os.path.commonpath((root, path)) == root
    except (OSError, ValueError):
        return False


def regular(path):
    # Also catches dangling links, Windows junctions and hard-linked sidecars.
    # Comparing realpath with abspath rejects legitimate Windows 8.3 aliases.
    current = Path(path).absolute()
    try:
        for part in (current, *current.parents):
            try:
                st = part.lstat()
            except FileNotFoundError:
                continue
            if stat.S_ISLNK(st.st_mode) or getattr(st, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
                return False
            if part == current and stat.S_ISREG(st.st_mode) and st.st_nlink > 1:
                return False
        return True
    except OSError:
        return False


HOSTS = {"civitai.com", "civitai.red", "civitai.green", "huggingface.co"}


def validate(url, initial=True, preview=False):
    u = urlsplit(url)
    if (u.scheme != "https" or not u.hostname or u.port not in (443, None)
            or u.username is not None or "\\" in url or "%" in u.hostname):
        raise ValueError("Invalid HTTPS URL")
    if initial and u.hostname not in HOSTS and not (preview and u.hostname == "image.civitai.com"):
        raise ValueError("Unsupported download host")
    return u


def public_addresses(host):
    addresses = [ipaddress.ip_address(a[4][0]) for a in socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)]
    if not addresses or any(not a.is_global or a.is_multicast or a.is_reserved or
                            (a.version == 6 and (a.ipv4_mapped or a.sixtofour or a.teredo)) for a in addresses):
        raise ValueError("Non-public destination")
    return addresses


class Stream:
    def __init__(self, conn, response, url):
        self.conn, self.response, self.url = conn, response, url
        self.headers, self.status_code = response.headers, response.status

    def iter_content(self, size):
        return iter(lambda: self.response.read(size), b"")

    def close(self):
        self.response.close()
        self.conn.close()


def connect(u, headers, timeout):
    # Dial the checked numeric address while TLS still authenticates the original host.
    addresses = sorted(public_addresses(u.hostname), key=lambda ip: ip.version)
    context = ssl.create_default_context()
    conn = http.client.HTTPSConnection(u.hostname, timeout=timeout, context=context)
    for ip in addresses:
        try:
            raw = socket.create_connection((str(ip), 443), timeout)
            break
        except OSError:
            if ip == addresses[-1]:
                raise
    try:
        conn.sock = context.wrap_socket(raw, server_hostname=u.hostname)
        conn.request("GET", (u.path or "/") + ("?" + u.query if u.query else ""), headers=headers)
        return Stream(conn, conn.getresponse(), u.geturl())
    except Exception:
        raw.close()
        conn.close()
        raise


def safe_get(url, headers, timeout=30, preview=False):
    headers = dict(headers)
    for hop in range(6):
        u = validate(url, hop == 0, preview)
        r = connect(u, headers, timeout)
        if r.status_code not in (301, 302, 303, 307, 308):
            return r
        location = r.headers.get("Location")
        r.close()
        if not location:
            raise ValueError("Missing redirect location")
        url = urljoin(url, location)
        if urlsplit(url).hostname != u.hostname:
            headers.pop("Authorization", None)
    raise ValueError("Too many redirects")

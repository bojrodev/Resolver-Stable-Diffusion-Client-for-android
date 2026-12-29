"""PC-only controls for the Forge tab. Never put secrets into Gradio state."""
import ipaddress
import socket
import time
from functools import lru_cache

from fastapi import Depends, HTTPException, Request
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool

import rb_security as sec
from rb_qrcodegen import QrCode

FLAGS = ("system", "public", "permanent")
LAN = tuple(ipaddress.ip_network(cidr) for cidr in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"))


def ui_tab():
    import gradio as gr
    with gr.Blocks(analytics_enabled=False) as tab:
        gr.HTML('<div id="resolver-desktop">Loading Resolver Bridge…</div>')
    return [(tab, "Resolver Bridge", "resolver_bridge")]


def _loopback(host):
    # "::ffff:127.0.0.1" is the same PC when Forge listens on IPv6 and IPv4 together.
    try:
        ip = ipaddress.ip_address(str(host or "").split("%")[0])
    except ValueError:
        return False
    mapped = getattr(ip, "ipv4_mapped", None)
    return (mapped or ip).is_loopback


def local_only(request: Request):
    # These controls are independent of the mobile token. Check the actual
    # peer and receiving socket, then require a direct same-origin browser POST.
    peer = request.client
    server = request.scope.get("server")
    h = request.headers
    denied = HTTPException(403, "Open the Resolver Bridge tab directly on the Forge PC.")

    def refuse(why):
        # Why, in the Forge console only (the page says just where to open it).
        print(f"[resolver-bridge] Resolver Bridge tab refused: {why}")
        raise denied
    if not peer or not _loopback(peer.host) or not server:
        refuse(f"the browser isn't on this PC (from {peer.host if peer else 'unknown'}); open http://127.0.0.1:<port>")
    if not _loopback(server[0]):
        refuse(f"opened through {server[0]}, not 127.0.0.1")
    proxied = [k for k in h if k.startswith(("x-forwarded", "cf-")) or k in ("forwarded", "x-real-ip", "via", "true-client-ip")]
    if proxied:
        refuse("came through a proxy (" + ", ".join(proxied) + ")")
    scheme, port = request.scope["scheme"], server[1]
    suffix = "" if (scheme, port) in (("http", 80), ("https", 443)) else f":{port}"
    hosts = {host + suffix for host in ("127.0.0.1", "localhost", "[::1]")}
    host = h.get("host")
    if host not in hosts:
        refuse(f"the address is {host}; open http://127.0.0.1{suffix}")
    if h.getlist("origin") != [f"{scheme}://{host}"] or h.get("sec-fetch-site") != "same-origin":
        refuse(f"not sent by Forge's own page (origin {h.getlist('origin') or 'none'}, fetch site "
               f"{h.get('sec-fetch-site') or 'none'}, expected {scheme}://{host} and same-origin)")
    if h.get("x-resolver-desktop") != "1" or h.get("content-type", "").split(";")[0] != "application/json":
        refuse("not sent by the Resolver Bridge tab")


@lru_cache(maxsize=1)
def _addresses(minute):
    try:
        hosts = socket.gethostbyname_ex(socket.gethostname())[2]
    except OSError:
        hosts = []
    return list(dict.fromkeys(h for h in hosts if any(ipaddress.ip_address(h) in net for net in LAN)))


def issue(address):
    code = sec.issue()
    payload = f"resolver:pair:1:{address}:{code.replace('-', '')}"
    qr = QrCode.encode_text(payload, QrCode.Ecc.MEDIUM)
    n = qr.get_size()
    grid = ["".join("1" if qr.get_module(x, y) else "0" for x in range(n)) for y in range(n)]
    return {"code": code, "qr": grid}


def register(app, version, downloads, cancel, scans):
    public, _ = sec.dependencies()

    @app.post("/resolver-bridge/desktop", dependencies=[Depends(local_only), *public], include_in_schema=False)
    async def desktop(request: Request):
        data = await sec.body(request)
        action = data.get("action")
        port = request.scope["server"][1]
        hosts = await run_in_threadpool(_addresses, int(time.monotonic() // 60))
        addresses = [f"{ip}:{port}" for ip in hosts]
        result = {}
        if action == "issue":
            address = data.get("address", "")
            if not isinstance(address, str) or (address and address not in addresses):
                raise HTTPException(400, "Refresh the PC address.")
            with sec.LOCK:
                result = issue(address)
                issued = sec.read("pair").get("generation")
        elif action == "dismiss":
            with sec.LOCK:
                sec.write("pair", {})
        elif action == "revoke":
            # One phone by its id, or all of them and any active code.
            device_id = data.get("id")
            if device_id is not None and (not isinstance(device_id, str) or not sec.revoke(device_id)):
                raise HTTPException(409, "That phone is no longer paired")
            if device_id is None:
                sec.revoke()
        elif action == "permissions":
            flags = data.get("permissions")
            if not isinstance(flags, dict) or set(flags) != set(FLAGS) or not all(type(v) is bool for v in flags.values()):
                raise HTTPException(400, "Invalid permission settings")
            sec.write("permissions", flags)
        elif action == "cancel":
            jid = data.get("id")
            if not isinstance(jid, str) or not any(j["id"] == jid and j["state"] in ("queued", "running", "paused", "locked") for j in downloads()):
                raise HTTPException(409, "Download is no longer active")
            await run_in_threadpool(cancel, jid)
        elif action != "status":
            raise HTTPException(400, "Unknown action")
        pairing = sec.read("pair")
        if action == "issue" and pairing.get("generation") != issued:
            result = {}
        flags = sec.read("permissions")
        jobs = [{k: job.get(k) for k in ("id", "name", "kind", "state", "bytes", "total", "speed")}
                for job in downloads() if job["state"] in ("queued", "running", "paused", "locked", "failed")]
        from modules import shared
        result.update(version=version, addresses=addresses, device=sec.device_status(), devices=sec.device_list(),
                      maxDevices=sec.MAX_DEVICES,
                      generation=pairing.get("generation"),
                      remaining=max(1, int(pairing["expires"] - time.time())) if sec.active(pairing) else 0,
                      permissions={key: flags.get(key) is True for key in FLAGS},
                      scans=scans(), downloads=jobs, listen=bool(getattr(shared.cmd_opts, "listen", False)),
                      api=any(getattr(r, "path", "") == "/sdapi/v1/sd-models" for r in app.routes))
        return JSONResponse(result, headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"})

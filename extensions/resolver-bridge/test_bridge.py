"""Run from the extension root with python -m pytest. Tests never use real Forge data."""
import hashlib
import sys
from types import SimpleNamespace
from unittest.mock import Mock
import zipfile

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import rb_security as sec
from scripts import rb_models as models, rb_system as system, rb_files as files

P = "/resolver-bridge"


@pytest.fixture(autouse=True)
def isolated(monkeypatch, tmp_path):
    monkeypatch.setattr(sec, "STATE", tmp_path / "state")
    shared = SimpleNamespace(cmd_opts=SimpleNamespace(api_auth=""), opts=SimpleNamespace(data={}))
    monkeypatch.setitem(sys.modules, "modules", SimpleNamespace(shared=shared))
    monkeypatch.setattr(models, "ROOTS", lambda: {key: str(tmp_path) for key in models.KINDS})
    monkeypatch.setattr(models, "HASH_CACHE", str(tmp_path / "cache.json"))
    monkeypatch.setattr(models, "DL_STATE", str(tmp_path / "dl.json"))
    monkeypatch.setattr(models, "_jobs", {})
    monkeypatch.setattr(models, "_order", [])
    for key in ("_start_worker", "_refresh_after", "_hash_later", "ad_before_patch", "gc_patch"):
        monkeypatch.setattr(models, key, lambda *a: False)
    return shared


@pytest.fixture
def client():
    app = FastAPI()
    for module in (models, files, system):
        module.register(app)
    return TestClient(app)


def test_zip_install_reports_manual_update_without_git(monkeypatch, tmp_path):
    monkeypatch.setattr(system, "BRIDGE_DIR", lambda: str(tmp_path / "resolver-bridge"))
    monkeypatch.setattr(system, "EXT_DIR", lambda: str(tmp_path))
    monkeypatch.setattr(system, "_git_status", lambda *args: pytest.fail("unexpected Git check"))
    status = system.bridge_status(check=True)
    assert status["installed"] and status["manualUpdate"]
    assert "error" not in status and "repo" not in status
    monkeypatch.setattr(system, "_need_allowed", lambda: None)
    with pytest.raises(system.BadRequest, match="ZIP"):
        system.update_bridge()


def pair(client):
    data = {"code": sec.issue()}
    response = client.post(P+"/pair", json=data)
    assert response.status_code == 200
    assert client.post(P+"/pair", json=data).status_code == 401
    client.headers["X-Resolver-Token"] = response.json()["token"]


@pytest.mark.parametrize("auth", [False, True])
def test_matrix(client, isolated, auth):
    if auth:
        isolated.cmd_opts.api_auth = "phone:pass"
        assert client.get(P+"/info").status_code == 401
        client.auth = ("phone", "pass")
    info = client.get(P+"/info").json()
    assert set(info) == {"authOk", "tokenRequired", "pairingActive", "version"}
    assert not info["authOk"]
    protected = [r for r in client.app.routes if r.path.startswith(P) and r.path not in (P+"/info", P+"/pair")]
    assert len(protected) >= 25
    for route in protected:
        r = client.request(next(iter(route.methods)), route.path.replace("{jid}", "1"))
        assert r.status_code == (403 if route.path == P+"/desktop" else 401), route.path
    pair(client)
    info = client.get(P+"/info").json()
    assert info["version"] == "1" and info["apiVersion"] == models.API_VERSION
    assert info["authOk"] and "roots" not in info and not any(info["capabilities"].values())
    if auth:
        client.auth = None
        assert client.get(P+"/downloads").status_code == 401
        client.auth = ("phone", "pass")
    assert client.get(P+"/downloads").status_code == 200
    assert client.post(P+"/restart").status_code == 400
    assert client.post(P+"/delete", json={"permanent": True}).status_code == 403
    for route in protected:
        if "/system/" in route.path:
            assert client.post(route.path, json={}).status_code == 400
    assert client.post(P+"/system/uninstall", json={"permanent":True}).status_code == 403
    assert client.post(P+"/styles", content=b"x" * (5*1024*1024+1)).status_code == 413
    old = client.headers["X-Resolver-Token"]
    pair(client)
    assert client.get(P+"/downloads", headers={"X-Resolver-Token":old}).status_code == 401
    sec.write("permissions", {"system":True, "permanent":True})
    assert all(sec.capabilities().values())
    isolated.cmd_opts.share = True
    assert not sec.capabilities()["system"]


def test_lock_and_expiry(monkeypatch):
    code = sec.issue()
    for _ in range(5):
        assert sec.exchange("wrong") is None
    assert sec.exchange(code) is None
    code = sec.issue()
    monkeypatch.setattr(sec.time, "time", lambda: 9999999999)
    assert sec.exchange(code) is None


@pytest.mark.parametrize("name", ["../x", "/absolute", "D:/dir", "NUL.pt", "folder/com1.x", "con .bin", "a:b"])
def test_paths(name):
    with pytest.raises(models.BadRequest):
        models.inside("lora", name)


def test_files(client, tmp_path, monkeypatch):
    pair(client)
    model = tmp_path / "test.safetensors"
    model.write_bytes(b"model")
    args = {"kind":"lora", "path":model.name}
    assert client.post(P+"/describe", json=dict(args, info={"modelId":1})).status_code == 200
    assert client.get(P+"/models", params=args).json()["models"][0]["info"]["modelId"] == 1
    assert client.post(P+"/move", json=dict(args, folder="other")).status_code == 200
    args["path"] = "other/" + model.name
    assert client.post(P+"/rename", json=dict(args, name="renamed")).status_code == 200
    assert (tmp_path / "other/renamed.json").is_file()
    recycled = []
    monkeypatch.setattr(models, "_recycle", recycled.append)
    models.delete("lora", "other/renamed.safetensors")
    assert len(recycled) == 2


def test_linked_files(client, tmp_path, monkeypatch):
    pair(client)
    model = tmp_path / "a.safetensors"
    model.touch()
    private = tmp_path / "private"
    private.write_text("secret")
    for name in ("a.preview.jpg", "a.txt", "a.json"):
        target = tmp_path / name
        try:
            target.symlink_to(private)
        except OSError:
            target.hardlink_to(private)
    assert client.get(P+"/preview", params=dict(kind="lora", path=model.name)).status_code == 404
    with pytest.raises(models.BadRequest):
        models.describe("lora", model.name, {"modelId":123})
    image = tmp_path / "a.png"
    image.touch()
    monkeypatch.setattr(files, "find_outputs", lambda items: [str(image)])
    monkeypatch.setattr(files, "OUT_DIRS", lambda: [str(tmp_path)])
    recycled = []
    monkeypatch.setattr(files, "RECYCLE", recycled.append)
    files.delete_outputs([])
    assert recycled == [str(image)] and private.read_text() == "secret"


@pytest.mark.parametrize("ip", ["127.0.0.1", "169.254.169.254", "192.168.1.1", "::1", "224.0.0.1"])
def test_dns(ip, monkeypatch):
    monkeypatch.setattr(sec.socket, "getaddrinfo", lambda *a, **kw: [(0,0,0,0,(i,443)) for i in ["1.1.1.1", ip]])
    with pytest.raises(ValueError):
        sec.public_addresses("cdn.example")


def test_redirect(monkeypatch):
    calls = []
    def get(url, headers, timeout):
        calls.append(dict(headers))
        return Mock(status_code=200 if len(calls)>1 else 302, headers={"Location":"https://cdn.example/file"})
    monkeypatch.setattr(sec, "connect", get)
    sec.safe_get("https://huggingface.co/file", {"Authorization":"Bearer secret"})
    assert "Authorization" not in calls[1]
    monkeypatch.setattr(sec, "connect", lambda *a: Mock(status_code=302, headers={"Location":"http://example.org"}))
    with pytest.raises(ValueError):
        sec.safe_get("https://civitai.com/file", {})


def test_download(tmp_path, monkeypatch):
    data = b"test"
    res = Mock(status_code=200, headers={"Content-Length":"4"})
    res.iter_content.return_value = [data]
    monkeypatch.setattr(sec, "safe_get", lambda *a, **kw: res)
    for name, sha in (("good", hashlib.sha256(data).hexdigest()), ("bad", "f"*64)):
        req = dict(kind="lora", filename=name+".safetensors", url="https://civitai.com/file", sha256=sha)
        job = models._jobs[models.queue_download(req, "private-api-key")["id"]]
        if name == "good":
            models._download(job)
            assert (tmp_path / req["filename"]).read_bytes() == data
        else:
            with pytest.raises(Exception, match="checksum"):
                models._download(job)
            assert not (tmp_path / req["filename"]).exists()
    assert "private-api-key" not in (tmp_path / "dl.json").read_text()


def test_zip(tmp_path, monkeypatch):
    archive = tmp_path / "test.zip"
    with zipfile.ZipFile(archive, "w") as z:
        z.writestr("../x.safetensors", b"abc")
    job = {"kind":"lora", "_final":str(archive)}
    monkeypatch.setattr(models, "UNZIP_MAX", 2)
    with pytest.raises(Exception, match="unzips"):
        models._unzip(job, archive, "")
    monkeypatch.setattr(models, "UNZIP_MAX", 5)
    models._unzip(job, archive, "")
    assert (tmp_path / "x.safetensors").is_file()


def test_neo_embedding_refresh(monkeypatch):
    class Neo:
        embedding_db = Mock()

        def refresh(self):
            raise AssertionError("endpoint would acquire the queue lock twice")

    api = Neo()
    app = FastAPI()
    app.post("/sdapi/v1/refresh-embeddings")(api.refresh)
    monkeypatch.setattr(models, "AFTER_DOWNLOAD", dict(models.AFTER_DOWNLOAD))
    models.register(app)
    models.AFTER_DOWNLOAD["embedding"]()
    api.embedding_db.load_textual_inversion_embeddings.assert_called_once_with(
        force_reload=True, sync_with_sd_model=False)


def test_queue_and_metadata_limits(client, monkeypatch):
    pair(client)
    monkeypatch.setattr(models, "_jobs", {i: {"state":"paused"} for i in range(50)})
    req = {"kind":"lora", "filename":"sample.safetensors", "url":"https://huggingface.co/file"}
    assert client.post(P+"/download", json=req).status_code == 400
    assert client.post(P+"/describe", json={"info":{"name":"x" * (256 << 10)}}).status_code == 413
    assert client.post(P+"/download", json={"api_info":{"name":"x" * (2 << 20)}}).status_code == 413


def test_check_cooldown(monkeypatch):
    calls = []
    monkeypatch.setattr(system, "_status", calls.append)
    monkeypatch.setattr(system, "_checked", {"at":0})
    system.status(True)
    system.status(True)
    assert calls == [True, False]


def test_archive_larger_than_reported(tmp_path, monkeypatch):
    from io import BytesIO
    archive = Mock()
    archive.infolist.return_value = [SimpleNamespace(filename="test.safetensors", is_dir=lambda:False,
                                                      file_size=2, flag_bits=0)]
    archive.open.return_value = BytesIO(b"abc")
    from contextlib import nullcontext
    monkeypatch.setattr(models, "_open_zip", lambda _: nullcontext(archive))
    with pytest.raises(Exception, match="lied"):
        models._unzip({"kind":"lora", "_final":str(tmp_path / "sample.zip")}, "", "")
    assert not list(tmp_path.glob("*.rbpart"))


def test_model_listing(client, tmp_path, monkeypatch):
    pair(client)
    root = tmp_path / "models"
    root.mkdir()
    monkeypatch.setattr(models, "ROOTS", lambda: {"lora": str(root)})
    sub = root / "base"
    sub.mkdir()
    for n in range(9):
        (sub / f"{n}.safetensors").write_bytes(b"model")
    (sub / "3.json").write_text('{"modelVersionId": 123}')
    (sub / "3.preview.png").write_bytes(b"preview")
    response = client.get(P + "/models?kind=lora")
    assert response.status_code == 200
    listing = response.json()
    assert listing["folders"] == ["base"]
    assert len(listing["models"]) == 9
    row = listing["models"][3]
    assert row["path"] == "base/3.safetensors"
    assert row["info"]["modelVersionId"] == 123 and row["preview"]
    (sub / "3.safetensors").unlink()
    assert len(client.get(P + "/models?kind=lora").json()["models"]) == 8


def test_concurrent_listings_share_scan(monkeypatch):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Event
    started, joined = Event(), Event()
    calls = []

    class TestFuture(models.Future):
        def result(self, *args, **kwargs):
            if not self.done():
                joined.set()
            return super().result(*args, **kwargs)

    def scan(kind, dirs):
        calls.append(kind)
        started.set()
        assert joined.wait(5)
        return []

    monkeypatch.setattr(models, "Future", TestFuture)
    monkeypatch.setattr(models, "list_models", scan)
    with ThreadPoolExecutor(max_workers=2) as pool:
        first = pool.submit(models.model_listing, "lora")
        assert started.wait(5)
        assert models.model_listing("lora") == first.result()
    assert calls == ["lora"]


DESKTOP = P + "/desktop"
LOCAL = "http://127.0.0.1:7860"
BROWSER = {"origin": LOCAL, "sec-fetch-site": "same-origin", "x-resolver-desktop": "1"}


def desktop_client(client):
    return TestClient(client.app, base_url=LOCAL, client=("127.0.0.1", 51000), headers=BROWSER)


@pytest.mark.parametrize("override", [
    {"origin": "https://example.org"}, {"origin": "null"}, {"origin": "http://127.0.0.1:8080"},
    {"host": "example.org", "origin": "http://example.org"}, {"sec-fetch-site": "cross-site"},
    {"x-resolver-desktop": ""}, {"x-forwarded-for": "127.0.0.1"}, {"forwarded": "for=10.0.0.1"},
    {"via": "proxy"}, {"content-type": "text/plain"}
])
def test_desktop_rejects_untrusted_context(client, override):
    response = desktop_client(client).post(DESKTOP, json={"action": "issue"}, headers=override)
    assert response.status_code == 403
    assert not sec.read("pair")


def test_desktop_is_separate_from_phone(client):
    pair(client)
    remote = TestClient(client.app, base_url=LOCAL, client=("192.168.1.25", 45000), headers=BROWSER)
    for action in ("status", "issue", "permissions", "revoke", "cancel", "dismiss"):
        response = remote.post(DESKTOP, json={"action": action},
                               headers={"X-Resolver-Token": client.headers["X-Resolver-Token"]})
        assert response.status_code == 403
    assert client.get(P+"/info").json()["authOk"]


def test_desktop_pair_and_revoke(client, isolated, monkeypatch):
    monkeypatch.setattr(models.rb_desktop, "_addresses", lambda _: ["192.168.1.4"])
    local = desktop_client(client)
    def post(action, **kwargs):
        return local.post(DESKTOP, json={"action": action, **kwargs})
    isolated.cmd_opts.api_auth = "pc:test"
    assert post("status").status_code == 401
    local.auth = client.auth = ("pc", "test")
    assert post("issue", address="external.example:7860").status_code == 400
    first = post("issue").json()
    assert 0 < first["remaining"] <= 300 and first["qr"]
    assert post("dismiss").json()["remaining"] == 0
    assert sec.exchange(first["code"]) is None
    result = post("issue", address="192.168.1.4:7860")
    assert result.headers["cache-control"] == "no-store"
    code = result.json()["code"]
    assert "code" not in post("status").json()
    r = client.post(P+"/pair", json={"code": code, "device": "Android test"})
    client.headers["X-Resolver-Token"] = r.json()["token"]
    assert client.get(P+"/models?kind=lora").status_code == 200
    state = post("status").json()
    assert state["device"]["name"] == "Android test" and state["device"]["lastSeen"]
    assert state["remaining"] == 0 and state["scans"]["lora"]["state"] == "done"
    assert "hash" not in state["device"]
    assert post("permissions", permissions={"system": "yes"}).status_code == 400
    flags = {"system": True, "permanent": False, "public": False}
    assert post("permissions", permissions=flags).json()["permissions"] == flags
    post("issue")
    assert client.get(P+"/info").json()["authOk"]
    assert post("revoke").json()["device"] is None
    assert not client.get(P+"/info").json()["authOk"] and not sec.read("pair")


def test_desktop_cancel_without_private_fields(client, monkeypatch):
    monkeypatch.setattr(models, "_jobs", {"test": dict(id="test", state="queued", name="model", _url="private")})
    monkeypatch.setattr(models, "_order", ["test"])
    local = desktop_client(client)
    assert "private" not in local.post(DESKTOP, json={"action": "status"}).text
    assert local.post(DESKTOP, json={"action": "cancel", "id": "test"}).status_code == 200
    assert models._jobs["test"]["state"] == "cancelled"


def test_registered_checkpoint_links_are_listing_only(tmp_path, client, monkeypatch):
    pair(client)
    root = tmp_path / "checkpoints"
    root.mkdir()
    target = tmp_path / "outside.safetensors"
    target.write_bytes(b"original")
    link = root / "linked.safetensors"
    try:
        link.symlink_to(target)
        (root / "unregistered.safetensors").symlink_to(target)
    except OSError:
        pytest.skip("Creating file symlinks requires Windows developer mode or privileges")
    (root / "linked.json").write_text('{"modelId":123}')
    (root / "linked.preview.png").write_bytes(b"private")
    monkeypatch.setattr(models, "ROOTS", lambda: {"checkpoint": str(root), "lora": str(root)})
    monkeypatch.setattr(sys.modules["modules"], "sd_models", SimpleNamespace(
        checkpoints_list={"linked": SimpleNamespace(filename=str(link))}), raising=False)
    monkeypatch.setattr(models, "_hash_later", lambda todo: pytest.fail("unexpected hash") if todo else None)
    args = {"kind": "checkpoint", "path": link.name}
    rows = client.get(P+"/models?kind=checkpoint").json()["models"]
    assert rows == [{"path": link.name, "readOnly": True, "size": None, "mtime": None,
                     "preview": False, "sha256": None, "info": {}}]
    assert client.get(P+"/models?kind=lora").json()["models"] == []
    assert client.get(P+"/preview", params=args).status_code == 400
    for route, body in [("delete", {}), ("move", {"folder": "dest"}), ("rename", {"name": "new"}),
                        ("describe", {"info": {"modelId": 42}}), ("unlink", {})]:
        assert client.post(P+"/"+route, json={**args, **body}).status_code == 400, route
    assert link.is_symlink() and target.read_bytes() == b"original"
    assert (root / "linked.json").read_text() == '{"modelId":123}'

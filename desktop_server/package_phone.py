"""Prepare the 3.5-only web patch locally. Never write to the public feed."""
import json
import subprocess
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED, ZipInfo

ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT / "dist"
VERSION = "3.5.1"
NATIVE = "3.5"


def build():
    feed = json.loads((ROOT / "v2ersion.json").read_text(encoding="utf-8"))
    if feed["version"] != NATIVE or not feed["isNativeRequired"] or "url" in feed:
        raise ValueError("The APK feed has changed. Check the target before building.")
    DIST.mkdir(exist_ok=True)
    archive = DIST / f"Resolver-v{VERSION}.zip"
    files = subprocess.check_output(["git", "ls-files", "-z", "--", "www"], cwd=ROOT)
    names = sorted(Path(f).relative_to("www").as_posix() for f in files.decode().split("\0") if f)
    replacements = {
        "js/globals.js": f"const APP_VERSION = '{NATIVE}'",
        "sw.js": f"const CACHE_NAME = 'resolver-v{NATIVE}'",
    }
    if not {"index.html", "js/network.js", *replacements}.issubset(names):
        raise ValueError("Incomplete web bundle.")
    temporary = archive.with_suffix(".tmp")
    with ZipFile(temporary, "w") as bundle:
        for name in names:
            source = ROOT / "www" / name
            if not source.resolve().is_relative_to(ROOT / "www"):
                raise ValueError(name)
            data = source.read_bytes()
            if name in replacements:
                old = replacements[name]
                if data.count(old.encode()) != 1:
                    raise ValueError(f"Unexpected version in {name}")
                data = data.replace(old.encode(), old.replace(NATIVE, VERSION).encode())
            bundle.writestr(ZipInfo(name), data, compress_type=ZIP_DEFLATED)
    with ZipFile(temporary) as bundle:
        if bundle.testzip() or bundle.namelist() != names:
            raise ValueError("Incomplete ZIP.")
    temporary.replace(archive)
    feed["ota"] = dict(nativeVersion=NATIVE, version=VERSION,
                       url=f"https://github.com/bojrodev/Resolver-Stable-Diffusion-Client-for-android/releases/download/v{NATIVE}/{archive.name}",
                       note="Improves remote Wake and checks Dev Power service results before showing success.")
    (DIST / f"v{VERSION}-feed.json").write_text(json.dumps(feed, indent=2) + "\n", encoding="utf-8")
    print(f"Verified {archive.name} with {len(names)} web files. Live feed unchanged.")


if __name__ == "__main__":
    build()

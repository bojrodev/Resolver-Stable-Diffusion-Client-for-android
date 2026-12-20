"""Build or check the Forge ZIP without including local settings or runtime data."""
import argparse
from io import BytesIO
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

SOURCE = Path(__file__).resolve().parent / "resolver-bridge"
OUTPUT = SOURCE.with_suffix(".zip")
FILES = (
    "LICENSE", "README.md", "Bridge Settings.py",
    "rb_security.py", "rb_desktop.py", "rb_qrcodegen.py",
    "scripts/bridge.py", "scripts/rb_files.py", "scripts/rb_models.py",
    "scripts/rb_system.py", "style.css", "javascript/resolver_bridge.js",
)


def contents():
    for name in FILES:
        path = SOURCE / name
        if path.resolve() != path or not path.is_file():
            raise SystemExit(f"Missing or linked extension file: {path}")
        yield f"{SOURCE.name}/{name}", path.read_text(encoding="utf-8").encode("utf-8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Check the existing archive against the source")
    args = parser.parse_args()
    files = dict(contents())
    if args.check:
        with ZipFile(OUTPUT) as archive:
            if archive.namelist() != list(files) or any(archive.read(k) != v for k, v in files.items()):
                raise SystemExit("Bridge ZIP differs from source. Run python extensions/package_bridge.py")
    else:
        buffer = BytesIO()
        with ZipFile(buffer, "w") as archive:
            for name, data in files.items():
                entry = ZipInfo(name)  # Fixed timestamp and permissions across checkouts.
                entry.create_system = 3
                entry.external_attr = 0o100644 << 16
                archive.writestr(entry, data, compress_type=ZIP_DEFLATED)
        OUTPUT.write_bytes(buffer.getvalue())
    print("Verified" if args.check else "Built", OUTPUT, f"({len(files)} files)")


if __name__ == "__main__":
    main()

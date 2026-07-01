"""
Builds distributable packages for the Race Trigger extension:

  dist/race-trigger-chrome-v<version>.zip    (Chrome / Edge / Brave, load-unpacked or Web Store upload)
  dist/race-trigger-firefox-v<version>.zip   (Firefox, same contents as the .xpi)
  dist/race-trigger-firefox-v<version>.xpi   (Firefox add-on package)

An .xpi is just a zip file with a different extension, so both Firefox
artifacts are built from the same staged file set - only the manifest
differs (manifest.firefox.json instead of manifest.json), since Chrome and
Firefox disagree on a few manifest keys (background.service_worker vs
background.scripts, the unsupported "debugger" permission, etc).

Run from the project root:
    python tools/build_release.py
"""

import json
import shutil
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DIST = ROOT / "dist"

# Files/directories that ship inside the actual extension package. Dev-only
# assets (tools/, README.md, .git*, dist/ itself) are intentionally excluded.
RUNTIME_FILES = [
    "background.js",
    "content.js",
    "inject.js",
    "worker.js",
    "popup.html",
    "popup.js",
    "panel.html",
    "panel.js",
    "styles.css",
]
RUNTIME_DIRS = ["icons", "lib"]


def get_version():
    manifest = json.loads((ROOT / "manifest.json").read_text(encoding="utf-8"))
    return manifest["version"]


def stage_build(staging_dir: Path, manifest_source: Path):
    if staging_dir.exists():
        shutil.rmtree(staging_dir)
    staging_dir.mkdir(parents=True)

    shutil.copy2(manifest_source, staging_dir / "manifest.json")

    for name in RUNTIME_FILES:
        shutil.copy2(ROOT / name, staging_dir / name)

    for name in RUNTIME_DIRS:
        shutil.copytree(ROOT / name, staging_dir / name)


def zip_dir(staging_dir: Path, out_path: Path):
    if out_path.exists():
        out_path.unlink()
    with zipfile.ZipFile(out_path, "w", zipfile.ZIP_DEFLATED) as zf:
        for path in sorted(staging_dir.rglob("*")):
            if path.is_file():
                zf.write(path, path.relative_to(staging_dir))
    return out_path


def main():
    version = get_version()
    DIST.mkdir(exist_ok=True)
    build_root = DIST / "_build"

    # --- Chrome / Chromium (Edge, Brave, etc.) ---
    chrome_stage = build_root / "chrome"
    stage_build(chrome_stage, ROOT / "manifest.json")
    chrome_zip = zip_dir(chrome_stage, DIST / f"race-trigger-chrome-v{version}.zip")
    print(f"wrote {chrome_zip.relative_to(ROOT)}")

    # --- Firefox ---
    firefox_stage = build_root / "firefox"
    stage_build(firefox_stage, ROOT / "manifest.firefox.json")
    firefox_zip = zip_dir(firefox_stage, DIST / f"race-trigger-firefox-v{version}.zip")
    print(f"wrote {firefox_zip.relative_to(ROOT)}")

    firefox_xpi = DIST / f"race-trigger-firefox-v{version}.xpi"
    shutil.copyfile(firefox_zip, firefox_xpi)
    print(f"wrote {firefox_xpi.relative_to(ROOT)}")

    shutil.rmtree(build_root)


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""Build a fresh Firefox extension from the validated production files."""

import json
import sys
import tempfile
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

from prepare_safari import ROOT, validate_resources


def package_extension(source: Path, destination: Path) -> None:
    if destination.resolve().is_relative_to(source.resolve()):
        raise ValueError("Firefox output must be outside the production resources")
    manifest = validate_resources(source, safari=False)
    if manifest["version"] != json.loads((ROOT / "package.json").read_text())["version"]:
        raise ValueError("Extension and package versions differ")
    if manifest != json.loads((ROOT / "src/manifest.json").read_text()):
        raise ValueError("The compiled manifest does not match the source manifest")

    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination.parent) as temp:
        output = Path(temp) / destination.name
        with ZipFile(output, "w") as archive:
            for path in sorted(source.rglob("*")):
                if path.is_symlink():
                    raise ValueError(f"Unexpected symlink in production resources: {path.name}")
                if path.is_file():
                    # Fixed metadata keeps a rebuild of the same files byte-identical.
                    entry = ZipInfo(path.relative_to(source).as_posix())
                    entry.create_system = 3
                    entry.external_attr = 0o100644 << 16
                    archive.writestr(entry, path.read_bytes(), compress_type=ZIP_DEFLATED)
        output.replace(destination)


if __name__ == "__main__":
    package_extension(ROOT / "dist", Path(sys.argv[1]))

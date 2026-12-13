"""Portable regression tests for the Firefox upload artifact."""
import json
import sys
import tempfile
import unittest
from pathlib import Path
from zipfile import ZipFile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from package_firefox import ROOT, package_extension


class FirefoxPackagingTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.source = Path(temp.name) / "dist"
        self.source.mkdir()
        self.output = Path(temp.name) / "fixture.xpi"
        self.manifest = json.loads((ROOT / "src/manifest.json").read_text())
        (self.source / "manifest.json").write_text(json.dumps(self.manifest))
        for name in ["background.js", "content.js", "popup.js", "popup.html", *self.manifest["icons"].values()]:
            asset = self.source / name
            asset.parent.mkdir(parents=True, exist_ok=True)
            asset.write_text("compiled fixture")

    def test_rebuild_removes_stale_entries_and_is_reproducible(self):
        with ZipFile(self.output, "w") as old:
            old.writestr("obsolete.js", "old build")
        package_extension(self.source, self.output)
        with ZipFile(self.output) as archive:
            self.assertIsNone(archive.testzip())
            self.assertEqual({name: archive.read(name) for name in archive.namelist()},
                             {p.relative_to(self.source).as_posix(): p.read_bytes()
                              for p in self.source.rglob("*") if p.is_file()})
        previous = self.output.read_bytes()
        (self.source / "content.js").touch()
        package_extension(self.source, self.output)
        self.assertEqual(self.output.read_bytes(), previous)

    def test_missing_worker_does_not_replace_existing_archive(self):
        package_extension(self.source, self.output)
        previous = self.output.read_bytes()
        (self.source / "background.js").unlink()
        with self.assertRaisesRegex(ValueError, "background.js"):
            package_extension(self.source, self.output)
        self.assertEqual(self.output.read_bytes(), previous)

    def test_rejects_an_outdated_manifest_or_version(self):
        for key, value in (("version", "0.0.1"), ("content_scripts", [])):
            with self.subTest(key=key):
                (self.source / "manifest.json").write_text(json.dumps({**self.manifest, key: value}))
                with self.assertRaises(ValueError):
                    package_extension(self.source, self.output)
                self.assertFalse(self.output.exists())

    def test_rejects_symlinks_and_output_under_dist(self):
        with self.assertRaisesRegex(ValueError, "output"):
            package_extension(self.source, self.source / "nested.xpi")
        (self.source / "alias.js").symlink_to("content.js")
        with self.assertRaisesRegex(ValueError, "symlink"):
            package_extension(self.source, self.output)
        self.assertFalse(self.output.exists())

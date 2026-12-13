"""Portable checks for audit coverage, result classification and target boundaries."""
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import Mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from audit_sites import audit_target, document_error, exit_code, load_targets, overall_status, preview_status, supported_url
from prepare_safari import ROOT


class AuditTests(unittest.TestCase):
    def test_default_target_sets_are_valid_and_cover_nested_markup(self):
        manifest = ROOT / "scripts/audit_targets.json"
        live = load_targets(manifest, False, None)
        fixtures = load_targets(manifest, True, None)
        self.assertTrue(any("/SL/" in target["url"] for target in live))
        self.assertTrue(any("/gd/s/2013_" in target["url"] for target in live))
        self.assertTrue(any(probe.get("after") for target in live for probe in target.get("probes", [])))
        self.assertTrue(any("nested" in target["fixture"] for target in fixtures))

    def test_long_statutes_require_late_sections_and_local_previews(self):
        targets = load_targets(ROOT / "scripts/audit_long_statutes.json", False, None)
        self.assertEqual({target["id"] for target in targets},
                         {"penal-code", "companies", "criminal-procedure", "insolvency", "securities", "income-tax"})
        for target in targets:
            self.assertTrue(target["required_section"])
            self.assertGreaterEqual(len(target["probes"]), 2)
            self.assertTrue(all(p["kind"] == "Cross-reference" for p in target["probes"]))

    def test_unknown_and_duplicate_targets_fail_before_browser_start(self):
        with self.assertRaisesRegex(ValueError, "Unknown targets"):
            load_targets(ROOT / "scripts/audit_targets.json", False, ["does-not-exist"])
        with tempfile.TemporaryDirectory() as directory:
            manifest = Path(directory) / "targets.json"
            target = {"id": "duplicate", "url": "https://sso.agc.gov.sg/Act/PC1871"}
            manifest.write_text(json.dumps({"live": [target, target]}))
            with self.assertRaisesRegex(ValueError, "duplicate"):
                load_targets(manifest, False, None)

    def test_only_official_document_routes_are_allowed(self):
        for url in ["https://sso.agc.gov.sg/Act/PC1871?WholeDoc=1", "https://sso.agc.gov.sg/SL/91-RG8", "https://www.elitigation.sg/gd/s/2024_SGCA_12"]:
            self.assertTrue(supported_url(url))
        for url in ["http://sso.agc.gov.sg/Act/A", "https://sso.agc.gov.sg.evil.test/Act/A", "https://user:password@sso.agc.gov.sg/Act/A", "https://sso.agc.gov.sg/admin", "https://www.elitigation.sg/login"]:
            self.assertFalse(supported_url(url))

    def test_access_block_is_not_a_functional_failure_or_a_pass(self):
        self.assertEqual(document_error({"root": False, "title": "Error", "body": "403 ERROR Request blocked"}), "blocked")
        self.assertEqual(overall_status([{"status": "blocked"}]), "blocked")
        self.assertEqual(exit_code([{"status": "blocked"}]), 3)
        self.assertIsNone(document_error({"root": True, "body": "This legislation mentions HTTP ERROR 467."}))
        self.assertEqual(document_error({"root": False, "body": "HTTP ERROR 403"}), "blocked")
        self.assertIsNone(document_error({"root": False, "body": "Loading..."}))

    def test_browser_error_pages_are_reported_as_unavailable_before_hovering(self):
        for message in ("This page isn’t working. HTTP ERROR 467", "net::ERR_CONNECTION_RESET"):
            with self.subTest(message=message), tempfile.TemporaryDirectory() as directory:
                browser = Mock(fixtures=False)
                browser.load.return_value = {"root": False, "title": "Error", "body": message}
                result = audit_target(browser, {"id": "error", "url": "https://sso.agc.gov.sg/Act/A"}, Path(directory), False)
                self.assertEqual(result["status"], "unavailable")
                self.assertEqual(result["checks"][0]["message"], message)
                browser.hover.assert_not_called()
                browser.set_enabled.assert_called_once_with(False)

    def test_empty_and_incomplete_audits_do_not_pass(self):
        self.assertEqual(exit_code([]), 3)
        self.assertEqual(overall_status([]), "unavailable")
        self.assertEqual(exit_code([{"status": "passed"}, {"status": "unavailable"}]), 3)
        self.assertEqual(exit_code([{"status": "failed"}, {"status": "blocked"}]), 1)
        self.assertEqual(exit_code([{"status": "passed"}]), 0)

    def test_preview_block_and_unavailable_source_are_distinct(self):
        card = {"kind": "Preview unavailable", "text": "Source returned HTTP 403"}
        self.assertEqual(preview_status(card, {}), "blocked")
        card["text"] = "Source timed out"
        self.assertEqual(preview_status(card, {}), "unavailable")

    def test_preview_must_match_expected_type_text_and_safe_links(self):
        card = {"kind": "Definition", "title": "supplier", "text": "Supplier includes a fixture agent.", "links": ["https://sso.agc.gov.sg/Act/A"]}
        probe = {"kind": "Definition", "contains": ["fixture agent"]}
        self.assertEqual(preview_status(card, probe), "passed")
        self.assertEqual(preview_status(card, {"kind": "Judgment"}), "failed")
        self.assertEqual(preview_status(card, {"contains": ["missing continuation"]}), "failed")
        self.assertEqual(preview_status(card, {"starts_with": "supplier includes"}), "passed")
        self.assertEqual(preview_status(card, {"starts_with": "fixture agent"}), "failed")
        card["links"] = ["javascript:alert(1)"]
        self.assertEqual(preview_status(card, probe), "failed")

    def test_missing_late_section_is_incomplete_even_when_earlier_probes_are_readable(self):
        browser = Mock(fixtures=False)
        browser.load.return_value = {"root": True, "section_loaded": False, "last_section": "pr263-"}
        target = {"id": "partial", "url": "https://sso.agc.gov.sg/Act/PC1871", "required_section": "512"}
        with tempfile.TemporaryDirectory() as directory:
            result = audit_target(browser, target, Path(directory), False)
        self.assertEqual(result["status"], "unavailable")
        self.assertEqual(result["checks"][0]["last_section"], "pr263-")
        browser.hover.assert_not_called()
        browser.set_enabled.assert_called_once_with(False)

    def test_a_forbidden_label_fails_even_when_the_sampled_hover_passes(self):
        source = {"root": True, "title": "Fixture", "text": "para 9.19 at [54] above", "box": [400, 200],
                  "overflow": "", "originals_retained": True, "definition_count": 0,
                  "section_anchors": [], "references": []}
        browser = Mock(fixtures=False, timeout=1)
        browser.load.return_value = source
        browser.driver.js.side_effect = [source, {**source, "references": [
            {"id": "1", "label": "para 9"}, {"id": "2", "label": "at [54] above"}]}, source]
        browser.hover.return_value = {"kind": "Cross-reference", "title": "at [54] above",
                                      "text": "54 Paragraph", "links": ["https://www.elitigation.sg/gd/s/2024_SGCA_12"]}
        target = {"id": "decimal", "url": "https://www.elitigation.sg/gd/s/2024_SGCA_12",
                  "probes": [{"label": "at [54] above"}], "forbidden_labels": ["para 9"]}
        with tempfile.TemporaryDirectory() as directory:
            result = audit_target(browser, target, Path(directory), False)
        self.assertEqual(result["status"], "failed")
        self.assertEqual([c["name"] for c in result["checks"] if c["status"] == "failed"],
                         ["ambiguous_references_plain"])

    def test_hover_failure_does_not_skip_later_probes_or_cleanup(self):
        source = {"root": True, "title": "Fixture", "text": "first second", "box": [400, 200], "overflow": "",
                  "originals_retained": True, "definition_count": 0, "section_anchors": [], "references": []}
        references = [{"id": "1", "label": "first"}, {"id": "2", "label": "second"}]
        browser = Mock(fixtures=False, timeout=1)
        browser.load.return_value = source
        browser.driver.js.side_effect = [source, {"scanning": True}, {**source, "references": references}, source]
        browser.hover.side_effect = [RuntimeError("Hover timed out"), {
            "kind": "Judgment", "title": "Second case", "text": "Readable source text",
            "links": ["https://www.elitigation.sg/gd/s/2024_SGCA_12"],
        }]
        target = {"id": "probe-recovery", "url": "https://www.elitigation.sg/gd/s/2024_SGCA_12",
                  "probes": [{"label": "first"}, {"label": "second"}]}
        with tempfile.TemporaryDirectory() as directory:
            result = audit_target(browser, target, Path(directory), False)
        previews = [check for check in result["checks"] if check["name"] == "hover_preview"]
        self.assertEqual([check["status"] for check in previews], ["failed", "passed"])
        self.assertIn("annotation_ready_seconds", result)
        self.assertEqual(result["status"], "failed")
        self.assertTrue(any(check["name"] == "annotations_removed" and check["status"] == "passed" for check in result["checks"]))
        browser.set_enabled.assert_called_with(False)


if __name__ == "__main__":
    unittest.main()

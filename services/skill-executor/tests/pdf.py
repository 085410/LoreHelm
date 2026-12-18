"""Trusted helper unit tests. Poppler results here are fixtures, not live PDF UAT."""
import hashlib
import importlib.util
import json
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('inspection', Path(__file__).parents[1] / 'profile/pdf.py')
pdf = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pdf)


class InspectionTests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.root = Path(self.folder.name)
        (self.root / 'files').mkdir()
        self.source = self.root / 'files/input.pdf'
        self.source.write_bytes(b'%PDF-controlled-fixture')
        self.digest = hashlib.sha256(self.source.read_bytes()).hexdigest()
        (self.root / 'manifest.json').write_text(json.dumps({'files': [{'path': 'files/input.pdf', 'sha256': self.digest}]}))
        for key in ('INPUT_ROOT', 'WORKSPACE'):
            value = patch.object(pdf, key, self.root)
            value.start()
            self.addCleanup(value.stop)

    def test_quality_reports_unreadable_and_empty_without_claiming_understanding(self):
        self.assertEqual(pdf.quality(' \n\f')['status'], 'NO_TEXT')
        self.assertEqual(pdf.quality('abc\ufffd\ufffd')['status'], 'UNREADABLE_TEXT')
        self.assertEqual(pdf.quality('中文文字 123')['cjkCharacters'], 4)
        self.assertEqual(pdf.quality('abc\x01')['controlCharacters'], 1)

    def test_scope_symlink_and_digest_are_verified(self):
        for path in (self.root / 'input.pdf', self.root / 'files/../files/input.pdf'):
            with self.assertRaisesRegex(pdf.InspectionError, 'SCOPE_DENIED'):
                pdf.original(str(path))
        self.source.unlink()
        self.source.symlink_to(self.root / 'other.pdf')
        with self.assertRaisesRegex(pdf.InspectionError, 'SCOPE_DENIED'):
            pdf.original(str(self.source))
        self.source.unlink()
        self.source.write_bytes(b'changed')
        with self.assertRaisesRegex(pdf.InspectionError, 'DIGEST_MISMATCH'):
            pdf.original(str(self.source))

    def test_unlisted_input_is_denied(self):
        other = self.root / 'files/other.pdf'
        other.write_bytes(b'%PDF')
        with self.assertRaisesRegex(pdf.InspectionError, 'SCOPE_DENIED'):
            pdf.original(str(other))

    def test_success_keeps_digest_pages_and_bounded_preview(self):
        text = '中文段落\n' * 500
        with patch.object(pdf, 'command', side_effect=['Pages: 30\nEncrypted: no\n', text]) as command:
            result = pdf.inspect(str(self.source), 4, 2)
        self.assertEqual(result['sourceSha256'], self.digest)
        self.assertEqual((result['pageStart'], result['pageEnd'], result['totalPages']), (4, 5, 30))
        self.assertTrue(result['partial'])
        self.assertEqual(Path(result['textFile']).read_text(), text)
        self.assertEqual(len(result['preview']), 1200)
        self.assertTrue(result['previewTruncated'])
        self.assertEqual(command.call_args.args[0][-6:], ['-f', '4', '-l', '5', str(self.source), '-'])

    def test_bad_extraction_never_writes_usable_text_file(self):
        for text, status in (('', 'NO_TEXT'), ('\ufffd' * 50, 'UNREADABLE_TEXT')):
            with patch.object(pdf, 'command', side_effect=['Pages: 1\n', text]):
                result = pdf.inspect(str(self.source))
            self.assertEqual(result['quality']['status'], status)
            self.assertNotIn('textFile', result)
            self.assertNotIn('preview', result)
            self.assertIn('Do not infer', result['guidance'])

    def test_encryption_and_page_bounds_fail_explicitly(self):
        with patch.object(pdf, 'command', return_value='Pages: 1\nEncrypted: yes (print:yes)\n'):
            with self.assertRaisesRegex(pdf.InspectionError, 'ENCRYPTED'):
                pdf.inspect(str(self.source))
        for start, count in ((0, 1), (1, 21), (10001, 1)):
            with self.assertRaisesRegex(pdf.InspectionError, 'PAGE_RANGE'):
                pdf.inspect(str(self.source), start, count)
        with patch.object(pdf, 'command', return_value='Pages: 1\n'):
            with self.assertRaisesRegex(pdf.InspectionError, 'PAGE_RANGE'):
                pdf.inspect(str(self.source), 2)

    def test_subprocess_deadline_and_output_limit(self):
        with patch.object(pdf.subprocess, 'run', side_effect=subprocess.TimeoutExpired('fixture', 20)):
            with self.assertRaisesRegex(pdf.InspectionError, 'TIMEOUT'):
                pdf.command(['fixture'], 16)
        def huge(args, **kwargs):
            kwargs['stdout'].write(b'x' * 17)
            return subprocess.CompletedProcess(args, 0)
        with patch.object(pdf.subprocess, 'run', side_effect=huge):
            with self.assertRaisesRegex(pdf.InspectionError, 'TEXT_LIMIT'):
                pdf.command(['fixture'], 16)


if __name__ == '__main__':
    unittest.main()

"""Bounded, offline PDF text inspection inside the pinned execution image.

This helper assesses extraction quality, not document meaning or table fidelity.
Only the Broker's current-task, digest-checked original inputs are accepted.
"""
import argparse
import hashlib
import json
import os
import re
import stat
import subprocess
import tempfile
from pathlib import Path

INPUT_ROOT = Path('/inputs')
WORKSPACE = Path('/workspace')
TEXT_LIMIT = 1024 * 1024


class InspectionError(ValueError):
    pass


def quality(text):
    visible = [char for char in text if not char.isspace()]
    replacements = text.count('\ufffd')
    controls = sum(ord(char) < 32 and char not in '\n\r\t\f' for char in text)
    ratio = (replacements + controls) / max(1, len(visible))
    status = 'TEXT_EXTRACTED'
    if not visible:
        status = 'NO_TEXT'
    elif ratio >= 0.02:
        status = 'UNREADABLE_TEXT'
    return {
        'status': status,
        'characters': len(text),
        'replacementCharacters': replacements,
        'controlCharacters': controls,
        'cjkCharacters': sum('\u3400' <= char <= '\u9fff' for char in text),
        'suspectRatio': round(ratio, 4),
    }


def original(source):
    path = Path(source)
    root = INPUT_ROOT / 'files'
    # Check lexical boundaries before resolving; no symlink in either component.
    if path.parent != root or path.suffix.lower() != '.pdf' or path.is_symlink() or root.is_symlink():
        raise InspectionError('PDF_INPUT_SCOPE_DENIED')
    manifest = json.loads((INPUT_ROOT / 'manifest.json').read_text(encoding='utf-8'))
    entry = next((item for item in manifest['files'] if item['path'] == 'files/' + path.name), None)
    if not entry:
        raise InspectionError('PDF_INPUT_SCOPE_DENIED')
    with path.open('rb') as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_size > 10 * TEXT_LIMIT:
            raise InspectionError('PDF_INPUT_LIMIT')
        digest = hashlib.file_digest(stream, 'sha256').hexdigest()
    if digest != entry['sha256']:
        raise InspectionError('PDF_INPUT_DIGEST_MISMATCH')
    return path, digest


def command(args, limit):
    # Regular temp files bound memory usage even when malformed PDFs emit huge output.
    with tempfile.TemporaryFile() as out, tempfile.TemporaryFile() as err:
        try:
            result = subprocess.run(args, stdout=out, stderr=err, timeout=20, check=False)
        except subprocess.TimeoutExpired as error:
            raise InspectionError('PDF_INSPECTION_TIMEOUT') from error
        if result.returncode:
            raise InspectionError('PDF_EXTRACTION_FAILED')
        if out.tell() > limit:
            raise InspectionError('PDF_TEXT_LIMIT')
        out.seek(0)
        return out.read().decode('utf-8', errors='replace')


def inspect(source, start=1, pages=10):
    if not 1 <= start <= 10000 or not 1 <= pages <= 20:
        raise InspectionError('PDF_PAGE_RANGE_INVALID')
    path, digest = original(source)
    info = command(['/usr/bin/pdfinfo', str(path)], 64 * 1024)
    count = re.search(r'^Pages:\s+(\d+)\s*$', info, re.MULTILINE)
    if not count:
        raise InspectionError('PDF_PAGE_COUNT_UNAVAILABLE')
    total = int(count[1])
    if re.search(r'^Encrypted:\s+yes', info, re.MULTILINE):
        raise InspectionError('PDF_ENCRYPTED_UNSUPPORTED')
    if start > total:
        raise InspectionError('PDF_PAGE_RANGE_INVALID')
    end = min(total, start + pages - 1)
    text = command([
        '/usr/bin/pdftotext', '-enc', 'UTF-8', '-layout', '-f', str(start), '-l', str(end), str(path), '-',
    ], TEXT_LIMIT)
    result = {
        'sourceSha256': digest,
        'method': 'poppler-pdftotext-layout',
        'pageStart': start,
        'pageEnd': end,
        'totalPages': total,
        'partial': start != 1 or end != total,
        'quality': quality(text),
        'limitations': ['Text extraction only; no OCR or verified table/reading-order reconstruction.'],
    }
    if result['quality']['status'] != 'TEXT_EXTRACTED':
        # Unreadable text must not be silently handed to the model as a usable source.
        result['guidance'] = 'Do not infer missing content. Request a readable PDF or original DOCX; scanned PDFs require an OCR-capable profile.'
        return result
    with tempfile.NamedTemporaryFile(mode='w', encoding='utf-8', prefix='pdf-text-', suffix='.txt', dir=WORKSPACE, delete=False) as stream:
        stream.write(text)
        result['textFile'] = stream.name
    result['preview'] = text[:1200]
    result['previewTruncated'] = len(text) > 1200
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source')
    parser.add_argument('--start-page', type=int, default=1)
    parser.add_argument('--max-pages', type=int, default=10)
    args = parser.parse_args()
    try:
        result = inspect(args.source, args.start_page, args.max_pages)
        print(json.dumps(result, ensure_ascii=False))
        return 0 if result['quality']['status'] == 'TEXT_EXTRACTED' else 2
    except (OSError, ValueError, KeyError, TypeError) as error:
        # No arbitrary Poppler metadata/errors or filesystem paths in diagnostics.
        reason = str(error) if isinstance(error, InspectionError) else 'PDF_INSPECTION_FAILED'
        print(json.dumps({'error': reason, 'guidance': 'Check current-task PDF scope, encryption, page range and extraction limits; do not infer missing content.'}))
        return 1


if __name__ == '__main__':
    raise SystemExit(main())

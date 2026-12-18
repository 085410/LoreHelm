"""Offline XLSX recalculation inside the task's existing gVisor boundary.

Invoke with /usr/bin/python3 -I /opt/lorehelm/spreadsheet.py INPUT OUTPUT.
No macros, embedded objects, external links, dependency installation or network.
"""
import argparse
import json
import re
import subprocess
import tempfile
import time
import uuid
import zipfile
from pathlib import Path
from xml.etree import ElementTree as ET

LIMIT = 10 * 1024 * 1024
NS = '{http://schemas.openxmlformats.org/spreadsheetml/2006/main}'


def inspect(path):
    if path.is_symlink() or not path.is_file() or path.stat().st_size > LIMIT:
        raise ValueError('XLSX_SIZE_OR_TYPE_INVALID')
    formulas, errors, missing = 0, [], []
    with zipfile.ZipFile(path) as archive:
        infos = archive.infolist()
        names = set()
        size = 0
        if len(infos) > 1024:
            raise ValueError('XLSX_ARCHIVE_LIMIT')
        for info in infos:
            key = info.filename.rstrip('/').lower()
            if key in names or info.filename.startswith('/') or re.search(r'[\\:\x00-\x1f]', info.filename) or any(p in ('.', '..') for p in info.filename.split('/')) or (info.external_attr >> 16) & 0o170000 == 0o120000:
                raise ValueError('XLSX_ENTRY_UNSAFE')
            names.add(key)
            size += info.file_size
            if size > 40 * 1024 * 1024 or info.file_size > LIMIT:
                raise ValueError('XLSX_ARCHIVE_LIMIT')
            if re.search(r'vbaProject|(?:^|/)(?:activeX|embeddings|externalLinks|macrosheets|dialogsheets)(?:/|\.)', info.filename, re.I):
                raise ValueError('XLSX_ACTIVE_CONTENT_REJECTED')
            if not info.filename.lower().endswith(('.xml', '.rels')):
                continue
            raw = archive.read(info)
            if re.search(rb'<!\s*(?:DOCTYPE|ENTITY)', raw, re.I):
                raise ValueError('XLSX_ACTIVE_CONTENT_REJECTED')
            root = ET.fromstring(raw)
            for element in root.iter():
                tag = element.tag.rsplit('}', 1)[-1]
                if re.search(r'macroEnabled|vbaProject|activeX|oleObject|externalLink', element.get('ContentType', ''), re.I) or (tag == 'Relationship' and (element.get('TargetMode', '').lower() == 'external' or re.search(r'externalLink|oleObject|vbaProject|attachedTemplate', element.get('Type', ''), re.I))):
                    raise ValueError('XLSX_ACTIVE_CONTENT_REJECTED')
                if tag in ('f', 'definedName') and re.search(r'\||\[[^\]]+\][^!]*!|\b(?:WEBSERVICE|RTD|HYPERLINK|CALL|REGISTER(?:\.ID)?)\s*\(', ''.join(element.itertext()), re.I):
                    raise ValueError('XLSX_EXTERNAL_FORMULA_REJECTED')
                if tag == 'c' and element.find(NS + 'f') is not None:
                    formulas += 1
                    cell = info.filename + ':' + element.get('r', '?')
                    if element.get('t') == 'e':
                        errors.append(cell)
                    if element.find(NS + 'v') is None:
                        missing.append(cell)
        if not {'[content_types].xml', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels'} <= names:
            raise ValueError('INVALID_XLSX')
    return {'formulas': formulas, 'errors': errors[:30], 'missingCachedResults': missing[:30]}


def recalculate(source, target):
    import uno
    from com.sun.star.beans import PropertyValue
    from com.sun.star.document.MacroExecMode import NEVER_EXECUTE
    from com.sun.star.document.UpdateDocMode import NO_UPDATE

    def prop(name, value):
        item = PropertyValue()
        item.Name, item.Value = name, value
        return item

    inspect(source)
    if source.resolve() == target.resolve() or target.exists() or target.is_symlink():
        raise ValueError('XLSX_OUTPUT_MUST_BE_NEW')
    with tempfile.TemporaryDirectory(prefix='lorehelm-calc-') as folder:
        pipe = 'lorehelm_' + uuid.uuid4().hex
        process = subprocess.Popen(['libreoffice', '-env:UserInstallation=' + Path(folder).as_uri(), '--headless', '--nodefault', '--norestore', '--nofirststartwizard', '--accept=pipe,name=' + pipe + ';urp;StarOffice.ComponentContext'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        desktop, document = None, None
        try:
            local = uno.getComponentContext()
            resolver = local.ServiceManager.createInstanceWithContext('com.sun.star.bridge.UnoUrlResolver', local)
            deadline = time.monotonic() + 20
            while True:
                try:
                    context = resolver.resolve('uno:pipe,name=' + pipe + ';urp;StarOffice.ComponentContext')
                    break
                except Exception:
                    if process.poll() is not None or time.monotonic() >= deadline:
                        raise RuntimeError('CALC_START_FAILED') from None
                    time.sleep(0.1)
            desktop = context.ServiceManager.createInstanceWithContext('com.sun.star.frame.Desktop', context)
            document = desktop.loadComponentFromURL(uno.systemPathToFileUrl(str(source)), '_blank', 0, (prop('Hidden', True), prop('ReadOnly', False), prop('UpdateDocMode', NO_UPDATE), prop('MacroExecutionMode', NEVER_EXECUTE)))
            if document is None or not document.supportsService('com.sun.star.sheet.SpreadsheetDocument'):
                raise ValueError('INVALID_XLSX')
            document.enableAutomaticCalculation(True)
            document.calculateAll()
            document.storeAsURL(uno.systemPathToFileUrl(str(target)), (prop('FilterName', 'Calc MS Excel 2007 XML'), prop('Overwrite', False)))
        finally:
            if document is not None:
                document.close(True)
            if desktop is not None:
                desktop.terminate()
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait(timeout=5)
    result = inspect(target)
    if result['errors'] or result['missingCachedResults']:
        raise ValueError('XLSX_FORMULA_CALCULATION_FAILED:' + json.dumps(result))
    return {'status': 'RECALCULATED', **result}


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('input')
    parser.add_argument('output')
    args = parser.parse_args()
    source, target = Path(args.input).absolute(), Path(args.output).absolute()
    for path in (source, target):
        if not any(path.resolve().is_relative_to(root) for root in (Path('/inputs'), Path('/workspace'))):
            raise ValueError('XLSX_PATH_SCOPE_DENIED')
    if not target.resolve().is_relative_to('/workspace'):
        raise ValueError('XLSX_PATH_SCOPE_DENIED')
    print(json.dumps(recalculate(source, target)))

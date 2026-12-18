import importlib.metadata
import importlib.util
import hashlib
import json
import subprocess
import tempfile
import sys
sys.path.insert(0, '/opt/lorehelm')
assert sys.version_info[:2] == (3, 12)
from pathlib import Path
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from docx import Document
from docx.shared import Inches
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from fontTools.ttLib import TTFont

emoji_path = Path('/usr/local/share/fonts/NotoEmoji.ttf')
if hashlib.sha256(emoji_path.read_bytes()).hexdigest() != 'de6c18832938afc99caf132b39d6a30a19bac7f2e812e28db2535b4608d27551':
    raise RuntimeError('PROFILE_EMOJI_FONT_DIGEST_FAILED')
unicode_probe = '🚀 ✅ 👇 📄 🔍 O₃ PM₂.₅ NO₂ μg/m³'
with TTFont(emoji_path) as font:
    cmap = font.getBestCmap()
    for char in '🚀✅👇📄🔍':
        glyph = cmap.get(ord(char))
        if not glyph or glyph == '.notdef' or font['glyf'][glyph].numberOfContours == 0:
            raise RuntimeError('PROFILE_EMOJI_GLYPH_FAILED')

with tempfile.TemporaryDirectory() as folder:
    root = Path(folder)
    matplotlib.font_manager.findfont('Noto Sans CJK JP', fallback_to_default=False)
    plt.rcParams['font.family'] = 'Noto Sans CJK JP'
    plt.plot([1, 2], [2, 3])
    plt.title('隔离环境验证')
    plt.savefig(root / 'chart.png')
    plt.close()
    document = Document()
    style = document.styles['Normal']
    style.font.name = 'Noto Sans CJK JP'
    style.element.rPr.rFonts.set(qn('w:eastAsia'), 'Noto Sans CJK JP')
    document.add_paragraph('LoreHelm 中文文档验证')
    document.add_paragraph(unicode_probe)
    document.add_table(rows=2, cols=2).cell(0, 0).text = '数值'
    document.add_picture(str(root / 'chart.png'), width=Inches(4))
    document.save(root / 'probe.docx')
    result = subprocess.run(['libreoffice', '-env:UserInstallation=file:///tmp/lorehelm-lo-probe', '--headless', '--convert-to', 'pdf', '--outdir', folder, str(root / 'probe.docx')], capture_output=True, timeout=45)
    pdf = (root / 'probe.pdf').read_bytes()
    if result.returncode or not pdf.startswith(b'%PDF-') or b'%%EOF' not in pdf[-1024:]:
        raise RuntimeError('PROFILE_DOCUMENT_PROBE_FAILED')
    text = subprocess.check_output(['pdftotext', str(root / 'probe.pdf'), '-'], text=True)
    if '中文文档验证' not in text:
        raise RuntimeError('PROFILE_CHINESE_TEXT_PROBE_FAILED')
    if any(char not in text for char in '🚀✅👇📄🔍₃₂₅μ'):
        raise RuntimeError('PROFILE_UNICODE_TEXT_PROBE_FAILED')
    fonts = subprocess.check_output(['pdffonts', str(root / 'probe.pdf')], text=True)
    emoji_fonts = [line.split() for line in fonts.splitlines()[2:] if 'NotoEmoji' in line]
    if not emoji_fonts or any(parts[-5:-2] != ['yes', 'yes', 'yes'] for parts in emoji_fonts):
        raise RuntimeError('PROFILE_EMOJI_EMBEDDING_PROBE_FAILED')
    specification = importlib.util.spec_from_file_location('inspection', '/opt/lorehelm/pdf.py')
    inspection = importlib.util.module_from_spec(specification)
    specification.loader.exec_module(inspection)
    inspection.INPUT_ROOT = root
    inspection.WORKSPACE = root
    (root / 'files').mkdir()
    (root / 'files' / 'probe.pdf').write_bytes(pdf)
    (root / 'manifest.json').write_text(json.dumps({'files': [{'path': 'files/probe.pdf', 'sha256': hashlib.sha256(pdf).hexdigest()}]}))
    extracted = inspection.inspect(str(root / 'files' / 'probe.pdf'))
    if extracted['quality']['status'] != 'TEXT_EXTRACTED' or '中文文档验证' not in Path(extracted['textFile']).read_text():
        raise RuntimeError('PROFILE_PDF_INSPECTION_PROBE_FAILED')
    dependencies = {key: importlib.metadata.version(key) for key in ['python-docx', 'matplotlib', 'Pillow', 'lxml', 'numpy', 'contourpy', 'cycler', 'fonttools', 'kiwisolver', 'packaging', 'pyparsing', 'python-dateutil', 'six', 'typing_extensions', 'openpyxl', 'et_xmlfile', 'xlwt', 'defusedxml']}
    dependencies['libreoffice'] = subprocess.check_output(['libreoffice', '--version'], text=True).strip()
    for binary in ['pdftotext', 'pdfinfo']:
        version = subprocess.run([binary, '-v'], capture_output=True, text=True, check=True)
        dependencies[binary] = version.stderr.splitlines()[0]
    dependencies['lorehelm-pdf-inspection'] = '1'
    dependencies['noto-emoji'] = '3.002'
    from data import records
    from report import Report, pollutant_text, render_request
    assert records([{'field': 42}], ['field']) == [{'field': 42}]
    assert pollutant_text('O3 PM2.5') == 'O₃ PM₂.₅'
    rendered = Report('Report probe')
    rendered.table([{'key': 'field', 'label': '数值'}], [{'field': 42}])
    import report
    from PIL import Image
    source = json.dumps({'type': 'line', 'title': 'O3 趋势'})
    chart_id = hashlib.sha256(source.encode()).hexdigest()
    (root / 'charts').mkdir()
    chart_path = root / 'charts' / (chart_id + '.png')
    Image.new('RGB', (10, 10), 'white').save(chart_path)
    rendered.chart_files = {chart_id: {'path': 'charts/' + chart_id + '.png', 'sha256': hashlib.sha256(chart_path.read_bytes()).hexdigest()}}
    original_root = report.INPUT_ROOT
    report.INPUT_ROOT = root
    try:
        rendered.chart(json.loads(source), source)
    finally:
        report.INPUT_ROOT = original_root
    report_path = Path('/workspace') / ('report-probe-' + str(__import__('uuid').uuid4()) + '.docx')
    rendered.save(report_path)
    verified = Document(report_path)
    assert verified.tables[0].cell(1, 0).text == '42' and len(verified.inline_shapes) == 1
    report_path.unlink()
    assert callable(render_request)
    dependencies['lorehelm-report'] = '3'
    from openpyxl import Workbook, load_workbook
    with tempfile.TemporaryDirectory(dir='/workspace', prefix='calc-probe-') as calc_folder:
        calc = Path(calc_folder)
        book = Workbook()
        sheet = book.active
        sheet.title = '中文计算'
        sheet['A1'], sheet['A2'], sheet['A3'] = 7, 5, '=SUM(A1:A2)'
        book.create_sheet('汇总')['B2'] = "='中文计算'!A3*2"
        book.save(calc / 'input.xlsx')
        calculated = subprocess.run(['/usr/bin/python3', '-I', '/opt/lorehelm/spreadsheet.py', str(calc / 'input.xlsx'), str(calc / 'result.xlsx')], capture_output=True, text=True, timeout=45)
        if calculated.returncode:
            raise RuntimeError('PROFILE_SPREADSHEET_PROBE_FAILED:' + calculated.stderr[-1000:])
        values = load_workbook(calc / 'result.xlsx', data_only=True)
        formulas = load_workbook(calc / 'result.xlsx', data_only=False)
        if values['中文计算']['A3'].value != 12 or values['汇总']['B2'].value != 24 or formulas['中文计算']['A3'].data_type != 'f':
            raise RuntimeError('PROFILE_SPREADSHEET_RECALC_FAILED')
    dependencies['lorehelm-spreadsheet'] = '1'
    from runner import SUPPORTED_OUTPUT_EXTENSIONS
    dependencies['lorehelm-output-formats'] = ','.join(extension[1:] for extension in SUPPORTED_OUTPUT_EXTENSIONS)
    print(json.dumps({'ready': True, 'dependencies': dependencies}))

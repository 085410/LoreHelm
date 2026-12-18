"""Offline report rendering for personal Skills; no network, HTML evaluation or package hooks."""
import json
import hashlib
import io
import math
import re
import subprocess
import unicodedata
import uuid
from pathlib import Path
from decimal import Decimal

from PIL import Image, ImageOps
from docx import Document
from docx.enum.table import WD_TABLE_ALIGNMENT, WD_CELL_VERTICAL_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Inches, Pt, RGBColor

from data import DataError, records, load_sources

FONT = 'Noto Sans CJK JP'
DEFAULT_FONT = 'Noto Sans CJK SC'
INK = '223546'
ACCENT = '28689A'
MUTED = '667F91'
LIGHT = '98B4C9'
PALE = 'EEF5FA'
MINIMUM = '2778B5'
MAXIMUM = 'C16C2D'
BRAND = Path(__file__).with_name('brand')
IDENTITY = re.compile(r'编号|编码|序号|标识|排名|排序|日期|时间|时次|年份|月份|经度|纬度|'
                      r'(?:^|[_\s-])(?:id|code|date|time|timestamp|year|month|hour|day|rank|latitude|longitude)(?:$|[_\s-])|'
                      r'(?:id|code|date|time|timestamp)$|^小时$', re.I)
WORKSPACE = Path('/workspace')
INPUT_ROOT = Path('/inputs')
PRESENTATION = Path('/inputs/presentation.json')
DIGITS = str.maketrans('0123456789x', '₀₁₂₃₄₅₆₇₈₉ₓ')
FORMULA = re.compile(
    r'(?:[a-z][a-z\d+.-]*://|www\.)[^\s<>]+|'
    r'(?<![A-Za-z0-9_])(?:PM[ \t]*(?:[2₂][.．][5₅]|[1₁][0₀])|'
    r'(?:SO|NO|CO)[ \t]*[2₂]|O[ \t]*[3₃]|NH[ \t]*[3₃]|CH[ \t]*[4₄]|'
    r'H[2₂]S|N[2₂]O|(?:NO|SO)[xₓ])(?![A-Za-z0-9_₀-₉ₓ]|[.．][0-9₀-₉])', re.I)
UNIT_SYMBOLS = set('μg µg ug ng pg mg g kg t mm cm m km s ms min h d L l mL Pa hPa kPa MPa K ℃ ° °C °F % ％ ppm ppb W kW MW Wh kWh V A Hz B KB MB GB TB mol Bq Sv'.split())
UNIT_WORDS = {'次', '天', '日', '小时', '分钟', '秒', '人', '个', '项', '条', '台', '件', '元', '万元', '亿元', '吨', '千克', '公斤', '克', '米', '毫米', '厘米', '公里', '立方米', '千瓦时', '无量纲'}
SECTION_PREFIX = re.compile(r'^\s*(?:[（(][一二三四五六七八九十百]+[）)]|[一二三四五六七八九十百]+[、．.)）:]|\d{1,3}(?:(?:[、)）:]|[.．](?!\d))\s*|\s+))\s*')


def _is_unit(text):
    if text in UNIT_WORDS:
        return True
    parts = re.split(r'[/·⋅*]', text)
    return bool(parts) and all(re.sub(r'\^?[²³23]$', '', part) in UNIT_SYMBOLS for part in parts)


def label_unit(text, explicit=None):
    label, parsed = str(text).strip(), ''
    match = re.fullmatch(r'(.*?)[（(]([^（）()]+)[）)]', label)
    if not match:
        match = re.fullmatch(r'(.*?)\s+([^\s]+)', label)
    if match and _is_unit(match[2].strip()):
        label, parsed = match[1].strip(), match[2].strip()
    if re.search(r'(?<![A-Za-z])I?AQI(?![A-Za-z])|空气质量指数|分指数', label, re.I):
        return label, ''
    if explicit is not None and str(explicit).strip():
        unit = str(explicit).strip()
        return label, '' if unit in ('无量纲', 'dimensionless', '1', '—', '-') else unit
    if parsed:
        return label, '' if parsed == '无量纲' else parsed
    for suffix, unit in [('天数', '天'), ('小时数', '小时'), ('时次', '次'), ('次数', '次')]:
        if label.endswith(suffix):
            return label, unit
    if IDENTITY.search(label) or re.search(r'率|占比|同比|环比|比值|天数|小时数|个数|记录数|样本数|ratio|percent', label, re.I):
        return label, ''
    canonical = label.translate(str.maketrans('₀₁₂₃₄₅₆₇₈₉', '0123456789')).replace('．', '.')
    mass = bool(re.search(r'(?<![A-Za-z0-9])(?:PM\s*(?:2\.5|10)|SO2|NO2|O3)(?![A-Za-z0-9])', canonical, re.I))
    co = bool(re.search(r'(?<![A-Za-z0-9])CO(?![A-Za-z0-9])', canonical, re.I))
    if mass and not co:
        return label, 'μg/m³'
    if co and not mass:
        return label, 'mg/m³'
    return label, ''


def pollutant_text(value):
    def replace(match):
        text = match.group()
        if re.match(r'(?:[a-z][a-z\d+.-]*://|www\.)', text, re.I):
            return text
        return text.replace(' ', '').replace('\t', '').replace('．', '.').upper().replace('X', 'x').translate(DIGITS)
    return FORMULA.sub(replace, str(value))


def plain(value):
    value = re.sub(r'!\[([^\]]*)\]\([^)]*\)', r'\1', str(value))
    value = re.sub(r'\[([^\]]+)\]\([^)]*\)', r'\1', value)
    return value.replace('**', '').replace('`', '').replace('\\|', '|').replace('<br>', '\n')


def cell_values(line):
    return [plain(cell.strip()) for cell in re.split(r'(?<!\\)\|', line.strip().strip('|'))]


def _markdown_table_note(cells):
    """Recognize an explicitly labelled footer with one text value and optional padding."""
    label = re.fullmatch(r'(备注|表注|注)\s*(?:[:：]\s*(.*))?', cells[0], re.S)
    if not label:
        return None
    parts = [text for text in [label[2], *cells[1:]] if text and text not in ('—', '–', '-')]
    if len(parts) == 1 and not re.fullmatch(r'[+\-\d.,%％ ]+', parts[0]):
        return f'{label[1]}：{parts[0]}'
    return None


def _line_ems(value):
    """Estimate the widest line in font-relative units, including full-width CJK glyphs."""
    return max((sum(1 if unicodedata.east_asian_width(c) in ('F', 'W') else .6
                    for c in line if not unicodedata.combining(c))
                for line in str(value).splitlines()), default=0)


def _report_column_widths(labels, rows, width):
    # Size headers from the lines actually printed (the label and unit are separate).
    # Under pressure, reserve room for short data values before wrapping long labels/prose.
    minimum, preferred = [], []
    for index, (label, unit) in enumerate(labels):
        body = max((_line_ems(row[index]) for row in rows if row[index] is not None), default=0)
        header = max(_line_ems(pollutant_text(label)) * 9, _line_ems(unit) * 8)
        minimum.append(10 + min(6, max(2, body)) * 9)
        preferred.append(10 + max(2 * 9, min(body, 24) * 9, min(header, 18 * 9)))
    available = width * 72
    total_min, total_pref = sum(minimum), sum(preferred)
    if available <= total_min:
        return [width * size / total_min for size in minimum]
    if available >= total_pref:
        return [width * size / total_pref for size in preferred]
    share = (available - total_min) / (total_pref - total_min)
    return [(low + share * (ideal - low)) / 72 for low, ideal in zip(minimum, preferred)]


def _font(run, size=None, bold=None, font=FONT):
    run.font.name = font
    run._element.get_or_add_rPr().rFonts.set(qn('w:eastAsia'), font)
    if size is not None:
        run.font.size = Pt(size)
    if bold is not None:
        run.bold = bold


def _shade(properties, fill):
    shading = OxmlElement('w:shd')
    shading.set(qn('w:fill'), fill)
    properties.append(shading)


def _paragraph_border(paragraph, edge, color=ACCENT, size=14, space=7):
    borders = OxmlElement('w:pBdr')
    border = OxmlElement('w:' + edge)
    for key, value in [('val', 'single'), ('sz', size), ('space', space), ('color', color)]:
        border.set(qn('w:' + key), str(value))
    borders.append(border)
    paragraph._p.get_or_add_pPr().append(borders)


class Report:
    def __init__(self, title=None, charts=None):
        self.document = Document()
        # In-memory only: a loaded/uploaded DOCX never inherits the default theme.
        # Workflow TemplateReport reuses this document without calling __init__.
        self.document._lorehelm_default_layout = True
        section = self.document.sections[0]
        section.page_width, section.page_height = Inches(8.27), Inches(11.69)
        section.top_margin = section.bottom_margin = Inches(.65)
        section.top_margin = Inches(.72)
        section.header_distance = Inches(.18)
        section.left_margin = section.right_margin = Inches(.65)
        self.width = 6.97
        self.charts = 0
        self.chart_files = {entry['source']: entry for entry in (charts or [])}
        for name in ('Normal', 'Title', 'Heading 1', 'Heading 2', 'Heading 3'):
            style = self.document.styles[name]
            style.font.name = DEFAULT_FONT
            style.element.get_or_add_rPr().get_or_add_rFonts().set(qn('w:eastAsia'), DEFAULT_FONT)
            style.font.color.rgb = RGBColor.from_string(INK)
            for border in list(style.element.get_or_add_pPr().findall(qn('w:pBdr'))):
                style.element.pPr.remove(border)
        normal = self.document.styles['Normal']
        normal.font.size = Pt(10.5)
        normal.paragraph_format.line_spacing = 1.28
        normal.paragraph_format.space_after = Pt(6)
        normal.paragraph_format.widow_control = True
        for name, size in [('Title', 24), ('Heading 1', 13), ('Heading 2', 11.5), ('Heading 3', 10.5)]:
            style = self.document.styles[name]
            style.font.size = Pt(size)
            style.paragraph_format.space_before = Pt(14)
            style.paragraph_format.space_after = Pt(6)
            style.paragraph_format.keep_with_next = True
            if name != 'Title':
                style.font.color.rgb = RGBColor.from_string(ACCENT)
        header = section.header
        brand = header.add_table(rows=1, cols=3, width=Inches(self.width))
        brand.autofit = False
        brand.alignment = WD_TABLE_ALIGNMENT.LEFT
        preferred = brand._tbl.tblPr.find(qn('w:tblW'))
        preferred.set(qn('w:type'), 'dxa')
        preferred.set(qn('w:w'), str(round(self.width * 1440)))
        for column, width in zip(brand.columns, [.36, 1.10, self.width - 1.46]):
            column.width = Inches(width)
            cell = column.cells[0]
            cell.width = Inches(width)
            cell.vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.CENTER
            paragraph = cell.paragraphs[0]
            paragraph.paragraph_format.space_before = Pt(0)
            paragraph.paragraph_format.space_after = Pt(0)
            paragraph.paragraph_format.line_spacing = 1.0
            margins = OxmlElement('w:tcMar')
            for edge in ('top', 'left', 'bottom', 'right'):
                margin = OxmlElement('w:' + edge)
                margin.set(qn('w:w'), '0')
                margin.set(qn('w:type'), 'dxa')
                margins.append(margin)
            cell._tc.get_or_add_tcPr().append(margins)
        brand.cell(0, 0).paragraphs[0].add_run().add_picture(str(BRAND / 'logo.png'), height=Inches(.30))
        self._font(brand.cell(0, 1).paragraphs[0].add_run('LoreHelm'), 14, True)
        run = brand.cell(0, 2).paragraphs[0].add_run('数据分析报告')
        self._font(run, 12, True)
        run.font.color.rgb = RGBColor.from_string(MUTED)
        header._element.remove(header.paragraphs[0]._p)
        rule = header.add_paragraph()
        rule.paragraph_format.line_spacing = Pt(1)
        rule.paragraph_format.space_after = Pt(0)
        _paragraph_border(rule, 'bottom', 'DCE8EE', 4, 3)
        footer = section.footer.paragraphs[0]
        footer.alignment = WD_ALIGN_PARAGRAPH.CENTER
        run = footer.add_run('LoreHelm  ·  第 ')
        self._font(run, 8)
        run.font.color.rgb = RGBColor.from_string(LIGHT)
        for name, suffix in [('PAGE', ' / '), ('NUMPAGES', ' 页')]:
            field = OxmlElement('w:fldSimple')
            field.set(qn('w:instr'), name)
            run = footer.add_run('1')
            self._font(run, 8)
            run.font.color.rgb = RGBColor.from_string(LIGHT)
            field.append(run._r)
            footer._p.append(field)
            run = footer.add_run(suffix)
            self._font(run, 8)
            run.font.color.rgb = RGBColor.from_string(LIGHT)
        if title:
            self.paragraph(title, 'Title')

    def _default_layout(self):
        return getattr(self.document, '_lorehelm_default_layout', False)

    def _font(self, run, size=None, bold=None):
        _font(run, size, bold, DEFAULT_FONT if self._default_layout() else FONT)

    def _title_background(self, paragraph, text):
        length = sum(1 if ord(char) > 127 else .55 for char in str(text))
        lines = max(1, int(-(-length // ((self.width * 72 - 24) / 24))))
        height = Inches(max(1.0, (lines * 31 + 34) / 72))
        inline = paragraph.add_run().add_picture(str(BRAND / 'banner.png'), width=Inches(self.width))._inline
        inline.extent.cy = height
        inline.xpath('.//a:xfrm/a:ext')[0].set('cy', str(height))
        with Image.open(BRAND / 'banner.png') as source:
            ratio = (source.width / source.height) / (self.width / height.inches)
        rect = OxmlElement('a:srcRect')
        for edge in ('t', 'b'):
            rect.set(edge, str(max(0, int((1 - ratio) * 50000))))
        for edge in ('l', 'r'):
            rect.set(edge, str(max(0, int((1 - 1 / ratio) * 50000))))
        inline.xpath('.//pic:blipFill')[0].insert(1, rect)
        self._anchor_background(inline)

    @staticmethod
    def _anchor_background(inline, vertical_origin='paragraph'):
        anchor = OxmlElement('wp:anchor')
        for key, value in [('distT', 0), ('distB', 0), ('distL', 0), ('distR', 0), ('simplePos', 0),
                           ('relativeHeight', 0), ('behindDoc', 1), ('locked', 0), ('layoutInCell', 1), ('allowOverlap', 1)]:
            anchor.set(key, str(value))
        position = OxmlElement('wp:simplePos')
        position.set('x', '0')
        position.set('y', '0')
        anchor.append(position)
        for direction, relative, offset in [('H', 'column', 0), ('V', vertical_origin, 0)]:
            position = OxmlElement('wp:position' + direction)
            position.set('relativeFrom', relative)
            value = OxmlElement('wp:posOffset')
            value.text = str(offset)
            position.append(value)
            anchor.append(position)
        anchor.append(inline.find(qn('wp:extent')))
        anchor.append(OxmlElement('wp:wrapNone'))
        for name in ('wp:docPr', 'wp:cNvGraphicFramePr', 'a:graphic'):
            element = inline.find(qn(name))
            if element is not None:
                anchor.append(element)
        inline.getparent().replace(inline, anchor)

    def _section_background(self, paragraph, title):
        size = paragraph.style.font.size.pt
        leading = size + 8
        paragraph.paragraph_format.line_spacing = Pt(leading)
        lines = sum(max(1, math.ceil(_line_ems(line) * size / (self.width * 72 - 12)))
                    for line in title.split('\n'))
        ramp = Image.linear_gradient('L').transpose(Image.Transpose.ROTATE_90).resize((256, 8))
        image = io.BytesIO()
        ImageOps.colorize(ramp, '#d7ebf8', '#ffffff').save(image, format='PNG')
        inline = paragraph.runs[0].add_picture(image, width=Inches(self.width),
                                                 height=Pt(lines * leading))._inline
        self._anchor_background(inline, vertical_origin='line')

    def paragraph(self, text, style=None, numbered=None):
        paragraph = self.document.add_paragraph(style=style)
        section_heading = self._default_layout() and (numbered is True or (numbered is None and style in ('Heading 1', 'Heading 2')))
        if section_heading:
            text = SECTION_PREFIX.sub('', plain(text))
            if text == '核心指标':
                text = '核心指标速览'
            index = getattr(self.document, '_lorehelm_section_index', 0) + 1
            self.document._lorehelm_section_index = index
            run = paragraph.add_run(f'{index:02d} ')
            self._font(run, bold=True)
            run.font.color.rgb = RGBColor.from_string(LIGHT)
        if str(text).rstrip().endswith(('：', ':')):
            paragraph.paragraph_format.keep_with_next = True
        # Keep Markdown emphasis as text styling, never execute Markdown links/HTML.
        for index, part in enumerate(re.split(r'\*\*(.*?)\*\*', str(text))):
            run = paragraph.add_run(pollutant_text(plain(part)))
            self._font(run, bold=True if index % 2 else None)
            if section_heading:
                run.font.color.rgb = RGBColor.from_string(ACCENT)
        if self._default_layout():
            if style == 'Title':
                paragraph.paragraph_format.space_before = Pt(16)
                paragraph.paragraph_format.space_after = Pt(28)
                paragraph.paragraph_format.left_indent = Pt(12)
                paragraph.paragraph_format.right_indent = Pt(12)
                self._title_background(paragraph, text)
                for run in paragraph.runs:
                    self._font(run, 24, True)
                    run.font.color.rgb = RGBColor.from_string(INK)
            elif style and style.startswith('Heading'):
                paragraph.paragraph_format.keep_with_next = True
                if section_heading or style in ('Heading 1', 'Heading 2'):
                    paragraph.paragraph_format.left_indent = Pt(9)
                    _paragraph_border(paragraph, 'left')
                    if section_heading:
                        self._section_background(paragraph, paragraph.text)
                self._callout_next = bool(re.search(r'摘要|结论|综合研判|核心判断|建议|summary|conclusion', str(text), re.I))
            elif getattr(self, '_callout_next', False):
                self._callout_next = False
                paragraph.paragraph_format.left_indent = Pt(10)
                paragraph.paragraph_format.right_indent = Pt(8)
                paragraph.paragraph_format.space_after = Pt(10)
                _shade(paragraph._p.get_or_add_pPr(), PALE)
                _paragraph_border(paragraph, 'left', size=10)
            elif str(text).startswith(('数据时段：', '数据来源：', '来源：', '注：')):
                for run in paragraph.runs:
                    self._font(run, 9)
                    run.font.color.rgb = RGBColor.from_string(MUTED)
        return paragraph

    def table(self, columns, rows, *, notes=()):
        values = records(rows)
        keys = [col if isinstance(col, str) else col['key'] for col in columns]
        headers = [col if isinstance(col, str) else col.get('label', col['key']) for col in columns]
        units = [col.get('unit') if isinstance(col, dict) else None for col in columns]
        if not 1 <= len(keys) <= 30 or len(values) > 10000:
            raise DataError('REPORT_TABLE_SIZE_LIMIT')
        grid = []
        for row in values:
            if any(key not in row for key in keys):
                raise DataError('REPORT_TABLE_FIELD_MISSING')
            cells = [row[key] for key in keys]
            if len(keys) >= 3 and all(str(value) == key for key, value in zip(keys, cells)):
                raise DataError('REPORT_TABLE_FIELD_NAMES_AS_VALUES')
            grid.append(cells)
        return self._table(headers, grid, keys, units, notes=notes)

    def _table(self, headers, rows, keys=None, units=None, *, notes=()):
        if not 1 <= len(headers) <= 30 or len(rows) > 10000 or any(len(row) != len(headers) for row in rows):
            raise DataError('REPORT_TABLE_ROW_WIDTH_INVALID')
        # Only explicit metric/value tables become cards. Never derive or guess
        # business KPIs from prose or ordinary monitoring tables.
        if (self._default_layout() and len(headers) == 2 and headers[0] in ('指标', '核心指标')
                and headers[1] in ('数值', '指标值') and 1 <= len(rows) <= 5
                and all(len(str(value)) <= 24 for row in rows for value in row)):
            table = self._metric_table(rows, units[1] if units else None)
            self._table_footer(table, notes, spacer=2)
            return table
        table = self.document.add_table(rows=1, cols=len(headers))
        table.alignment = WD_TABLE_ALIGNMENT.CENTER
        table.autofit = False
        themed = self._default_layout()
        header_lines = [label_unit(header if header is not None else '', units[i] if units else None)
                        for i, header in enumerate(headers)] if themed else []
        has_units = any(unit for _, unit in header_lines)
        if themed:
            widths = _report_column_widths(header_lines, rows, self.width)
        else:
            weights = []
            for index, header in enumerate(headers):
                samples = [str(header)] + [str(row[index] or '') for row in rows]
                weights.append(min(22, max(7, max(sum(2 if ord(char) > 127 else 1 for char in text) for text in samples))))
            widths = [self.width * weight / sum(weights) for weight in weights]
        missing = {'', 'NA', 'N/A', 'NAN'}
        numeric_columns = []
        ranges = []
        # A column containing different pollutants/units has no meaningful common
        # minimum or maximum. Preserve ordinary same-metric time-series highlighting.
        mixed_metrics = any(str(h).strip() in ('污染物', '指标', '核心指标', '单位', 'unit', 'pollutant', 'metric') for h in headers)
        for index in range(len(headers)):
            present = [str(row[index]).strip() for row in rows if row[index] is not None and str(row[index]).strip().upper() not in missing]
            numeric_columns.append(bool(present) and all(re.fullmatch(r'[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?', item) for item in present))
            eligible = self._default_layout() and not mixed_metrics and numeric_columns[-1] and not IDENTITY.search(str(headers[index]))
            if keys:
                eligible = eligible and not IDENTITY.search(str(keys[index]))
            values = [Decimal(item) for item in present] if eligible else []
            limits = (min(values), max(values)) if values else None
            ranges.append(limits if limits and limits[0] != limits[1] else None)
        for col, width in zip(table.columns, widths):
            col.width = Inches(width)
        repeat = OxmlElement('w:tblHeader')
        table.rows[0]._tr.get_or_add_trPr().append(repeat)
        for index, values in enumerate([headers] + rows):
            row = table.rows[0] if index == 0 else table.add_row()
            if themed and all(len(str(value)) < 500 for value in values):
                row._tr.get_or_add_trPr().append(OxmlElement('w:cantSplit'))
            for column_index, (cell, width, value) in enumerate(zip(row.cells, widths, values)):
                cell.width = Inches(width)
                cell.vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.CENTER
                paragraph = cell.paragraphs[0]
                paragraph.paragraph_format.space_after = Pt(2)
                paragraph.paragraph_format.space_before = Pt(2)
                paragraph.paragraph_format.line_spacing = 1.1 if themed else 1.2
                empty = value is None or str(value).strip() == ''
                numeric_missing = index > 0 and numeric_columns[column_index] and str(value).strip().upper() in missing
                header_unit = ''
                content = '—' if empty or numeric_missing else value
                if themed and index == 0:
                    content, header_unit = header_lines[column_index]
                    content = content or '—'
                    cell.vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.BOTTOM
                    paragraph.paragraph_format.line_spacing = Pt(13)
                    if has_units and not header_unit:
                        paragraph.paragraph_format.space_after = Pt(15)
                run = paragraph.add_run(pollutant_text(content))
                self._font(run, 9, index == 0)
                if themed:
                    paragraph.paragraph_format.keep_with_next = index == 0
                    paragraph.alignment = (WD_ALIGN_PARAGRAPH.CENTER if index == 0 else
                                           WD_ALIGN_PARAGRAPH.RIGHT if numeric_columns[column_index] else WD_ALIGN_PARAGRAPH.LEFT)
                    run.font.color.rgb = RGBColor.from_string(ACCENT if index == 0 else INK)
                    if header_unit:
                        unit_run = paragraph.add_run('\n' + header_unit)
                        self._font(unit_run, 8, False)
                        unit_run.font.color.rgb = RGBColor.from_string(MUTED)
                    if index > 0 and ranges[column_index] and not empty and not numeric_missing:
                        number = Decimal(str(value).strip())
                        low, high = ranges[column_index]
                        if number in (low, high):
                            run.font.color.rgb = RGBColor.from_string(MINIMUM if number == low else MAXIMUM)
                            run.bold = True
                properties = cell._tc.get_or_add_tcPr()
                shading = OxmlElement('w:shd')
                shading.set(qn('w:fill'), (PALE if index == 0 else ('F7FAFC' if index % 2 else 'FFFFFF')) if themed else
                            ('F3F5F8' if index == 0 else ('F8F7FC' if index % 2 else 'FFFFFF')))
                properties.append(shading)
                if themed and index > 0 and ranges[column_index] and not empty and not numeric_missing:
                    number = Decimal(str(value).strip())
                    if number in ranges[column_index]:
                        shading.set(qn('w:fill'), 'EAF3FC' if number == ranges[column_index][0] else 'FFF1E3')
                margins = OxmlElement('w:tcMar')
                for edge in ('top', 'left', 'bottom', 'right'):
                    margin = OxmlElement('w:' + edge)
                    margin.set(qn('w:w'), '50' if themed and index > 0 and edge in ('top', 'bottom') else '75')
                    margin.set(qn('w:type'), 'dxa')
                    margins.append(margin)
                properties.append(margins)
                borders = OxmlElement('w:tcBorders')
                for edge in ('top', 'left', 'bottom', 'right'):
                    border = OxmlElement('w:' + edge)
                    for key, val in [('val', 'single'), ('sz', '4'), ('color', 'D9D9D9')]:
                        if themed and key == 'val' and edge in ('left', 'right'):
                            val = 'nil'
                        if themed and key == 'color' and (index == 0 or (index == len(rows) and edge == 'bottom')):
                            val = 'A6BDCD'
                        border.set(qn('w:' + key), val)
                    borders.append(border)
                properties.append(borders)
        self._table_footer(table, notes, legend=themed and any(ranges))
        return table

    def _table_footer(self, table, notes, *, legend=False, spacer=1):
        if notes:
            for cell in table.rows[-1].cells:
                cell.paragraphs[-1].paragraph_format.keep_with_next = True
        lines = list(notes)
        if legend:
            lines.append('数值标记：蓝色为本列最小值，橙色为本列最大值；并列值均标记。')
        for text in lines:
            paragraph = self.document.add_paragraph()
            paragraph.paragraph_format.space_before = Pt(3)
            paragraph.paragraph_format.space_after = Pt(1)
            run = paragraph.add_run(pollutant_text(text))
            self._font(run, 8)
            run.font.color.rgb = RGBColor.from_string(MUTED)
        self.document.add_paragraph().paragraph_format.space_after = Pt(spacer)

    def _metric_table(self, rows, explicit_unit=None):
        table = self.document.add_table(rows=2, cols=len(rows))
        table.autofit = False
        table.alignment = WD_TABLE_ALIGNMENT.CENTER
        for column_index, (column, (label, value)) in enumerate(zip(table.columns, rows)):
            label, unit = label_unit(label, explicit_unit)
            display = '—' if value is None or str(value).strip() == '' else str(value)
            match = re.fullmatch(r'([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)\s*(.+)', display)
            if match and (_is_unit(match[2]) or re.fullmatch(r'/\s*\d+\s*(?:天|次|日|小时)', match[2])):
                display, unit = match[1], match[2]
            column.width = Inches(self.width / len(rows))
            for index, content in enumerate((label, display)):
                cell = column.cells[index]
                cell.width = Inches(self.width / len(rows))
                _shade(cell._tc.get_or_add_tcPr(), PALE)
                if column_index < len(rows) - 1:
                    borders = OxmlElement('w:tcBorders')
                    border = OxmlElement('w:right')
                    for key, val in [('val', 'single'), ('sz', '4'), ('color', 'D1E0EA')]:
                        border.set(qn('w:' + key), val)
                    borders.append(border)
                    cell._tc.get_or_add_tcPr().append(borders)
                paragraph = cell.paragraphs[0]
                paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
                paragraph.paragraph_format.space_before = Pt(5 if index == 0 else 0)
                paragraph.paragraph_format.space_after = Pt(3 if index == 0 else 7)
                paragraph.paragraph_format.keep_with_next = index == 0
                run = paragraph.add_run(pollutant_text('—' if content is None or str(content).strip() == '' else content))
                self._font(run, 17 if index else 8.5, bool(index))
                run.font.color.rgb = RGBColor.from_string(ACCENT if index else MUTED)
                if index and unit:
                    unit_run = paragraph.add_run(' ' + unit)
                    self._font(unit_run, 8, False)
                    unit_run.font.color.rgb = RGBColor.from_string(LIGHT)
        for row in table.rows:
            row._tr.get_or_add_trPr().append(OxmlElement('w:cantSplit'))
        return table

    def _chart_image(self, source):
        if source is None:
            raise DataError('REPORT_NATIVE_CHART_UNAVAILABLE')
        identifier = hashlib.sha256(source.strip().encode()).hexdigest()
        asset = self.chart_files.get(identifier)
        if not asset or asset.get('path') != 'charts/' + identifier + '.png':
            raise DataError('REPORT_NATIVE_CHART_UNAVAILABLE')
        path = INPUT_ROOT / asset['path']
        if path.is_symlink() or path.stat().st_size > 4 * 1024 * 1024:
            raise DataError('REPORT_NATIVE_CHART_INVALID')
        image = path.read_bytes()
        if hashlib.sha256(image).hexdigest() != asset.get('sha256'):
            raise DataError('REPORT_NATIVE_CHART_DIGEST_MISMATCH')
        with Image.open(io.BytesIO(image)) as parsed:
            if parsed.format != 'PNG' or parsed.width * parsed.height > 12000000:
                raise DataError('REPORT_NATIVE_CHART_INVALID')
            parsed.verify()
        return image

    def chart(self, spec, source=None):
        image = self._chart_image(source)
        caption = self.paragraph(spec['title'], 'Heading 3')
        if spec.get('type') == 'radar':
            note = self.paragraph(self._radar_note(spec))
            note.paragraph_format.keep_with_next = True
            for run in note.runs:
                self._font(run, 8, False)
                run.font.color.rgb = RGBColor.from_string(MUTED)
        picture = self.document.add_paragraph()
        width = min(self.width, 3.65 if spec.get('type') == 'radar' else 4.35) if spec.get('type') in ('windRose', 'radar') else self.width
        if spec.get('type') in ('windRose', 'radar'):
            caption.alignment = picture.alignment = WD_ALIGN_PARAGRAPH.CENTER
        picture.add_run().add_picture(io.BytesIO(image), width=Inches(width))
        if self._default_layout():
            caption.paragraph_format.keep_with_next = True
            picture = self.document.paragraphs[-1]
            picture.paragraph_format.keep_with_next = False
            picture.paragraph_format.keep_together = True
            picture.paragraph_format.space_after = Pt(5)
            spacer = self.document.add_paragraph()
            spacer.paragraph_format.space_after = Pt(1)
            spacer.paragraph_format.space_before = Pt(0)
            spacer.paragraph_format.line_spacing = Pt(1)
        self.charts += 1

    @staticmethod
    def _radar_note(spec):
        missing = [s['name'] + '（' + '、'.join(a['name'] for a, v in zip(spec['indicators'], s['data']) if v is None) + '缺测）'
                   for s in spec['series'] if any(v is None for v in s['data'])]
        return spec['basis'] + (' 缺测序列未绘制多边形：' + '；'.join(missing) + '。未按零处理。' if missing else '')

    def chart_row(self, figures):
        if not 1 <= len(figures) <= 2 or any(spec.get('type') not in ('windRose', 'radar') for spec, _ in figures):
            raise DataError('REPORT_CHART_ROW_INVALID')
        images = [self._chart_image(source) for _, source in figures]
        has_radar = any(spec.get('type') == 'radar' for spec, _ in figures)
        table = self.document.add_table(rows=3 if has_radar else 2, cols=2)
        table.autofit = False
        table.alignment = WD_TABLE_ALIGNMENT.CENTER
        borders = OxmlElement('w:tblBorders')
        for edge in ('top', 'left', 'bottom', 'right', 'insideH', 'insideV'):
            border = OxmlElement('w:' + edge)
            border.set(qn('w:val'), 'nil')
            borders.append(border)
        table._tbl.tblPr.append(borders)
        for column in table.columns:
            column.width = Inches(self.width / 2)
            for cell in column.cells:
                cell.width = Inches(self.width / 2)
        for index, ((spec, _), image) in enumerate(zip(figures, images)):
            caption = table.cell(0, index).paragraphs[0]
            caption.alignment = WD_ALIGN_PARAGRAPH.CENTER
            caption.paragraph_format.keep_with_next = True
            caption.paragraph_format.space_after = Pt(5)
            caption.paragraph_format.space_before = Pt(5)
            caption.paragraph_format.line_spacing = 1.1
            run = caption.add_run(pollutant_text(spec['title']))
            self._font(run, 9.5, True)
            run.font.color.rgb = RGBColor.from_string(ACCENT)
            picture = table.cell(1, index).paragraphs[0]
            picture.alignment = WD_ALIGN_PARAGRAPH.CENTER
            picture.paragraph_format.space_after = Pt(0)
            picture.paragraph_format.keep_with_next = False
            picture.add_run().add_picture(io.BytesIO(image), width=Inches(self.width / 2 - .18))
            if has_radar:
                picture.paragraph_format.keep_with_next = True
                note = table.cell(2, index).paragraphs[0]
                note.paragraph_format.space_after = Pt(5)
                if spec.get('type') == 'radar':
                    run = note.add_run(pollutant_text(self._radar_note(spec)))
                    self._font(run, 8, False)
                    run.font.color.rgb = RGBColor.from_string(MUTED)
        for row in table.rows:
            row._tr.get_or_add_trPr().append(OxmlElement('w:cantSplit'))
        spacer = self.document.add_paragraph()
        spacer.paragraph_format.space_after = Pt(3)
        spacer.paragraph_format.line_spacing = Pt(1)
        self.charts += len(figures)

    @classmethod
    def from_chat(cls, path=None, title=None, tables=None, charts=None):
        source = Path(path) if path else PRESENTATION
        if source != PRESENTATION or source.is_symlink() or source.stat().st_size > 300 * 1024:
            raise DataError('REPORT_PRESENTATION_SCOPE_DENIED')
        packet = json.loads(source.read_text())
        if packet.get('schema') != 'LOREHELM_PRESENTATION_V1':
            raise DataError('REPORT_PRESENTATION_INVALID')
        return cls.from_markdown(packet['markdown'], title, tables, charts)

    @classmethod
    def from_markdown(cls, markdown, title=None, tables=None, charts=None):
        report = cls(title, charts)
        bindings = {entry['index']: entry for entry in (tables or [])}
        if len(bindings) != len(tables or []):
            raise DataError('REPORT_TABLE_BINDING_DUPLICATE')
        sources = {source['toolCallId']: source for source in load_sources()} if bindings else {}
        report.source_rows = []
        table_index = 0
        lines = markdown.splitlines()
        index = 0
        while index < len(lines):
            line = lines[index].strip()
            if line.startswith('```'):
                language = line[3:].strip()
                end = index + 1
                while end < len(lines) and not lines[end].strip().startswith('```'):
                    end += 1
                if end == len(lines):
                    raise DataError('REPORT_CODE_BLOCK_INCOMPLETE')
                if language == 'ratechart':
                    source = '\n'.join(lines[index + 1:end]).strip()
                    spec = json.loads(source)
                    figures = [(spec, source)]
                    next_index = end + 1
                    while spec.get('type') in ('windRose', 'radar') and next_index < len(lines):
                        if not lines[next_index].strip():
                            next_index += 1
                            continue
                        if lines[next_index].strip() != '```ratechart':
                            break
                        next_end = next_index + 1
                        while next_end < len(lines) and not lines[next_end].strip().startswith('```'):
                            next_end += 1
                        if next_end == len(lines):
                            raise DataError('REPORT_CODE_BLOCK_INCOMPLETE')
                        next_source = '\n'.join(lines[next_index + 1:next_end]).strip()
                        next_spec = json.loads(next_source)
                        if next_spec.get('type') not in ('windRose', 'radar'):
                            break
                        figures.append((next_spec, next_source))
                        end = next_end
                        next_index = next_end + 1
                    if len(figures) > 1:
                        for start in range(0, len(figures), 2):
                            report.chart_row(figures[start:start + 2])
                    else:
                        report.chart(spec, source)
                else:
                    report.paragraph('\n'.join(lines[index + 1:end]))
                index = end + 1
                continue
            if ('|' in line and index + 1 < len(lines)
                    and re.fullmatch(r'[\s|:\-]+', lines[index + 1]) and '-' in lines[index + 1]):
                headers = cell_values(line)
                body = []
                index += 2
                while index < len(lines) and '|' in lines[index] and lines[index].strip():
                    if re.match(r'^(?:备注|表注|注)\s*[:：]', plain(lines[index].strip())):
                        break
                    body.append(cell_values(lines[index]))
                    index += 1
                notes = []
                while body and (note := _markdown_table_note(body[-1])):
                    notes.append(note)
                    body.pop()
                notes.reverse()
                while index < len(lines):
                    text = plain(lines[index].strip())
                    if text and not re.match(r'^(?:备注|表注|注)\s*[:：]', text):
                        break
                    if text:
                        notes.append(text)
                    index += 1
                binding = bindings.pop(table_index, None)
                if binding:
                    source = sources.get(binding['sourceToolCallId'])
                    if not source:
                        raise DataError('REPORT_TABLE_SOURCE_UNAVAILABLE')
                    columns = binding['columns']
                    if report._default_layout():
                        units = {col.get('column', col.get('key')): col['unit'] for col in (source.get('columns') or [])
                                 if isinstance(col, dict) and isinstance(col.get('unit'), str) and col['unit'].strip()}
                        columns = [dict(col, unit=units.get(col['key'])) for col in columns]
                    report.table(columns, source['records'], notes=notes)
                    report.source_rows.append({'tableIndex': table_index, 'sourceToolCallId': source['toolCallId'], 'rowCount': len(source['records'])})
                else:
                    report._table(headers, body, notes=notes)
                table_index += 1
                continue
            heading = re.match(r'^(#{1,6})\s+(.*)', line)
            if heading:
                report.paragraph(heading[2], 'Heading ' + str(min(len(heading[1]), 3)), numbered=True)
            elif line and line not in ('---', '***'):
                report.paragraph(line)
            index += 1
        if bindings:
            raise DataError('REPORT_TABLE_BINDING_UNUSED')
        return report

    def save(self, path, pdf=False):
        target = Path(path)
        if target.is_symlink() or not target.parent.resolve().is_relative_to(WORKSPACE.resolve()) or '..' in target.parts or target.suffix != '.docx':
            raise DataError('REPORT_OUTPUT_SCOPE_DENIED')
        target.parent.mkdir(parents=True, exist_ok=True)
        self.document.save(target)
        result = {'docx': str(target), 'tables': len(self.document.tables), 'charts': self.charts, 'sourceRows': getattr(self, 'source_rows', [])}
        if pdf:
            output = target.with_suffix('.pdf')
            if output.is_symlink():
                raise DataError('REPORT_OUTPUT_SCOPE_DENIED')
            output.unlink(missing_ok=True)
            conversion = subprocess.run([
                '/usr/bin/libreoffice', '-env:UserInstallation=file:///tmp/lo-' + uuid.uuid4().hex,
                '--headless', '--convert-to', 'pdf', '--outdir', str(target.parent), str(target),
            ], capture_output=True, text=True, timeout=45)
            if conversion.returncode or not output.is_file() or not output.read_bytes().startswith(b'%PDF-'):
                raise DataError('REPORT_PDF_CONVERSION_FAILED')
            result['pdf'] = str(output)
        return result


def render_request(path):
    source = Path(path)
    if source.parent != INPUT_ROOT or not re.fullmatch(r'report-[a-f0-9]{32}\.json', source.name) or source.is_symlink() or source.stat().st_size > 1024 * 1024:
        raise DataError('REPORT_REQUEST_SCOPE_DENIED')
    request = json.loads(source.read_text())
    if request.get('markdown'):
        markdown = request['markdown']
        if request.get('preserveCharts', True) and PRESENTATION.is_file() and not re.search(r'^\s*```ratechart\s*$', markdown, re.M):
            packet = json.loads(PRESENTATION.read_text())
            charts = re.findall(r'^\s*```ratechart\s*\n.*?^\s*```\s*$', packet.get('markdown', ''), re.M | re.S)
            if charts:
                selected = {entry['sourceToolCallId'] for entry in request.get('tables', [])}
                sources = [entry for entry in load_sources() if entry['toolCallId'] in selected]
                if any(not entry['historical'] or entry['sourceMessageId'] != packet['sourceMessageId'] for entry in sources):
                    raise DataError('REPORT_CHART_SOURCE_CHANGED')
                lines = markdown.splitlines()
                last_table_end = 0
                for index in range(len(lines) - 1):
                    if '|' in lines[index] and re.fullmatch(r'[\s|:\-]+', lines[index + 1]) and '-' in lines[index + 1]:
                        last_table_end = index + 2
                        while last_table_end < len(lines) and '|' in lines[last_table_end] and lines[last_table_end].strip():
                            last_table_end += 1
                insert = next((index for index in range(last_table_end, len(lines)) if re.match(r'^\s*#{1,6}\s', lines[index])), len(lines))
                lines[insert:insert] = ['', '\n\n'.join(charts), '']
                markdown = '\n'.join(lines)
        document = Report.from_markdown(markdown, request['title'], request.get('tables'), request.get('charts'))
    else:
        document = Report.from_chat(title=request['title'], tables=request.get('tables'), charts=request.get('charts'))
    return document.save(request['output'], pdf=request.get('pdf', False))

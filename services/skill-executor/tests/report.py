"""Trusted report/helper tests; all values below are fixtures, not market or business evidence."""
import importlib.util
import json
import sys
import tempfile
import unittest
import hashlib
import io
from PIL import Image
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).parents[1] / 'profile'))
from data import DataError, records, expand, table_data, load_sources
from report import Report, pollutant_text
import report


class DataTests(unittest.TestCase):
    def test_object_rows_are_values_not_field_names(self):
        rows = [{'date': '10-13', 'index': '72'}, {'date': '10-14', 'index': '98'}]
        self.assertEqual(records(rows, [{'column': 'date'}, {'column': 'index'}]), rows)
        self.assertEqual(records([['10-13', '72']], ['date', 'index']), rows[:1])

    def test_compacted_common_fields_and_metadata_are_lossless(self):
        value = {'representation': 'LOSSLESS_ROWS_V1', 'rowCount': 2, 'common': {'unit': 'μg/m³'},
                 'columns': ['value', 'station'], 'rows': [[0, '甲'], [None, '乙']]}
        self.assertEqual(expand(value), [{'unit': 'μg/m³', 'value': 0, 'station': '甲'}, {'unit': 'μg/m³', 'value': None, 'station': '乙'}])
        columns = {'representation': 'LOSSLESS_ROWS_V1', 'rowCount': 1, 'common': {}, 'columns': ['column'], 'rows': [['value']]}
        self.assertEqual(records([[42]], columns), [{'value': 42}])

    def test_server_admitted_hourly_envelope_preserves_rows_and_scope(self):
        with tempfile.TemporaryDirectory() as directory:
            payload = {'presentation': {'coverage': 'PARTIAL'}, 'evidence': json.dumps({'records': [{'time': '2026-11-09 00:00:00', 'NO2': None}, {'time': '2026-11-09 01:00:00', 'NO2': 0}]})}
            Path(directory, 'receipt.json').write_text(json.dumps({'toolCallId': 'source', 'query': {'stationId': 'city'}, 'partial': True, 'result': {'content': [{'type': 'text', 'text': json.dumps(payload)}]}}))
            result = load_sources(directory)[0]
            self.assertTrue(result['partial'])
            self.assertEqual([r['NO2'] for r in result['records']], [None, 0])

    def test_malformed_rows_fail_instead_of_silently_zipping(self):
        for columns, values in [(['a', 'a'], [[1, 2]]), (['a', 'b'], [[1]]), (None, [[1]])]:
            with self.assertRaises(DataError):
                records(values, columns)
        with self.assertRaises(DataError):
            expand({'representation': 'LOSSLESS_ROWS_V1', 'rowCount': 2, 'common': {}, 'columns': ['a'], 'rows': [[1]]})
        self.assertEqual(table_data({'success': False, 'rows': [{'value': 1}]}), [])

    def test_admitted_sources_keep_provenance_missing_cells_and_values(self):
        with tempfile.TemporaryDirectory() as directory:
            envelope = {'source': 'fixture', 'historical': True, 'partial': True,
                        'result': {'content': [{'type': 'text', 'text': json.dumps({'rows': [{'value': None}, {'value': 0}]})}]}}
            Path(directory, 'source.json').write_text(json.dumps(envelope))
            source = load_sources(directory)[0]
            self.assertEqual(source['records'], [{'value': None}, {'value': 0}])
            self.assertTrue(source['partial'])
            self.assertTrue(source['historical'])


class ReportTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        scope = patch.object(report, 'INPUT_ROOT', self.root)
        scope.start()
        self.addCleanup(scope.stop)
        value = patch.object(report, 'WORKSPACE', self.root)
        value.start()
        self.addCleanup(value.stop)

    def chart_asset(self, spec):
        source = json.dumps(spec)
        identifier = hashlib.sha256(source.encode()).hexdigest()
        folder = self.root / 'charts'
        folder.mkdir(exist_ok=True)
        path = folder / (identifier + '.png')
        # Image fixture tests exact embedding; real ECharts rendering is tested in TypeScript/UAT.
        Image.new('RGB', (960, 304), 'white').save(path)
        return {'source': identifier, 'path': 'charts/' + identifier + '.png', 'sha256': hashlib.sha256(path.read_bytes()).hexdigest()}

    def test_formula_labels_preserve_identifiers_urls_and_values(self):
        self.assertEqual(pollutant_text('O3-8h PM2.5 PM10 SO2 NO2 CO2 13.5'), 'O₃-8h PM₂.₅ PM₁₀ SO₂ NO₂ CO₂ 13.5')
        self.assertEqual(pollutant_text('O3EightHour xNum PM25 https://example/O3'), 'O3EightHour xNum PM25 https://example/O3')

    def test_default_layout_keeps_headings_and_chart_captions_with_their_content(self):
        doc = Report('空气质量分析')
        heading = doc.paragraph('核心结论', 'Heading 1')
        self.assertTrue(heading.paragraph_format.keep_with_next)
        spec = {'type': 'line', 'title': 'O3 趋势'}
        asset = self.chart_asset(spec)
        doc.chart_files = {asset['source']: asset}
        doc.chart(spec, json.dumps(spec))
        paragraphs = doc.document.paragraphs
        caption = next(p for p in paragraphs if p.text == 'O₃ 趋势')
        self.assertTrue(caption.paragraph_format.keep_with_next)
        self.assertFalse(paragraphs[-2].paragraph_format.keep_with_next)
        footer = doc.document.sections[0].footer._element.xml
        self.assertIn('PAGE', footer)
        self.assertIn('NUMPAGES', footer)

    def test_explicit_metric_table_uses_all_values_without_inferring_business_statistics(self):
        doc = Report()
        metrics = [['有效时次', '24'], ['最低值', '0'], ['峰值', '15']]
        table = doc._table(['指标', '数值'], metrics)
        self.assertEqual(len(table.rows), 2)
        self.assertEqual(len(table.columns), 3)
        self.assertEqual([c.text for c in table.rows[0].cells], [r[0] for r in metrics])
        self.assertEqual([c.text for c in table.rows[1].cells], ['24 次', '0', '15'])
        # Ordinary data and long prose are never guessed to be KPI cards.
        ordinary = doc._table(['日期', '数值'], [['10-20', '15']])
        self.assertEqual(ordinary.cell(1, 0).text, '10-20')

    def test_metric_cards_preserve_zero_and_render_missing_values_as_missing(self):
        doc = Report()
        table = doc._table(['指标', '数值'], [['零值', 0], ['缺测', None], ['空值', '']])
        self.assertEqual([c.text for c in table.rows[1].cells], ['0', '—', '—'])

    def test_default_report_embeds_native_brand_header_and_title_background(self):
        doc = Report('业务分析报告')
        header = doc.document.sections[0].header
        self.assertIn('LoreHelm', header._element.xml)
        self.assertEqual(len(header._element.xpath('.//w:drawing')), 1)
        self.assertEqual(len(doc.document._element.xpath('.//wp:anchor')), 1)
        self.assertIn('业务分析报告', '\n'.join(p.text for p in doc.document.paragraphs))

    def test_default_chinese_text_uses_simplified_chinese_font_and_neutral_metric_cards(self):
        doc = Report('长沙与武汉')
        self.assertEqual(doc.document.styles['Normal'].font.name, 'Noto Sans CJK SC')
        title = next(p for p in doc.document.paragraphs if p.style.name == 'Title')
        self.assertEqual(title.runs[0].font.name, 'Noto Sans CJK SC')
        self.assertGreaterEqual(title.runs[0].font.size.pt, 24)
        table = doc._table(['指标', '数值'], [['有效时次', 24], ['峰值', 22], ['最低', 4]])
        self.assertEqual([str(c.paragraphs[0].runs[0].font.color.rgb) for c in table.rows[1].cells], [report.ACCENT] * 3)
        for row in table.rows:
            for cell in row.cells:
                self.assertIn(report.PALE, cell._tc.xml)
                self.assertNotIn('FFF1E3', cell._tc.xml)
            self.assertIn('w:right', row.cells[0]._tc.xml)

    def test_section_numbers_replace_old_prefixes_and_share_document_state(self):
        doc = Report()
        first = doc.paragraph('核心指标', 'Heading 2')
        second = doc.paragraph('一、结论', 'Heading 2')
        self.assertEqual(first.text, '01 核心指标速览')
        self.assertEqual(second.text, '02 结论')
        self.assertEqual(str(first.runs[0].font.color.rgb), report.LIGHT)
        self.assertNotEqual(first.runs[0].font.color.rgb, first.runs[1].font.color.rgb)
        doc.paragraph('图表标题', 'Heading 3')
        child = Report()
        child.document = doc.document
        third = child.paragraph('02. 数据边界', 'Heading 1')
        self.assertEqual(third.text, '03 数据边界')
        year = child.paragraph('2026 年数据', 'Heading 1')
        self.assertEqual(year.text, '04 2026 年数据')
        decimal = child.paragraph('3.5 μg/m³ 阈值', 'Heading 1')
        self.assertEqual(decimal.text, '05 3.5 μg/m³ 阈值')

    def test_unit_display_uses_explicit_units_then_pollutant_defaults_and_never_adds_aqi_units(self):
        doc = Report()
        cards = doc._table(['指标', '数值'], [['PM2.5 均值', 13.7], ['CO（mg/m³）', .7], ['AQI', 29.5]])
        self.assertEqual(cards.cell(1, 0).text, '13.7 μg/m³')
        self.assertEqual(cards.cell(1, 1).text, '0.7 mg/m³')
        self.assertEqual(cards.cell(1, 2).text, '29.5')
        self.assertEqual(str(cards.cell(1, 0).paragraphs[0].runs[-1].font.color.rgb), report.LIGHT)
        self.assertLess(cards.cell(1, 0).paragraphs[0].runs[-1].font.size.pt, cards.cell(1, 0).paragraphs[0].runs[0].font.size.pt)
        table = doc.table([{'key': 'pm', 'label': 'PM10', 'unit': 'mg/m³'}, {'key': 'aqi', 'label': 'AQI', 'unit': '无量纲'}], [{'pm': 1, 'aqi': 20}])
        self.assertEqual(table.cell(0, 0).text, 'PM₁₀\nmg/m³')
        self.assertEqual(table.cell(0, 1).text, 'AQI')
        self.assertEqual(report.label_unit('最低日（11-04）'), ('最低日（11-04）', ''))
        self.assertEqual(report.label_unit('PM2.5 IAQI'), ('PM2.5 IAQI', ''))
        self.assertEqual(report.label_unit('PM2.5 超标率'), ('PM2.5 超标率', ''))
        self.assertEqual(report.label_unit('PM2.5 优良天数'), ('PM2.5 优良天数', '天'))
        self.assertEqual(report.label_unit('CO 均值'), ('CO 均值', 'mg/m³'))
        dimensionless = doc.table([{'key': 'index', 'label': 'SO2', 'unit': '无量纲'}], [{'index': 5}])
        self.assertEqual(dimensionless.cell(0, 0).text, 'SO₂')

    def test_footer_uses_light_localized_dynamic_page_fields(self):
        doc = Report()
        footer = doc.document.sections[0].footer.paragraphs[0]
        self.assertIn('第 ', footer.text)
        self.assertTrue(footer.text.endswith(' 页'))
        from lxml import etree
        for field in footer._p.xpath('.//w:fldSimple'):
            xml = etree.tostring(field, encoding='unicode')
            self.assertIn(report.LIGHT, xml)
            self.assertIn('w:sz w:val="16"', xml)

    def test_bound_source_unit_metadata_overrides_common_pollutant_unit(self):
        directory = self.root / 'data'
        directory.mkdir()
        source = {'toolCallId': 'unit-fixture', 'result': {'content': [{'type': 'text', 'text': json.dumps({
            'columns': [{'column': 'v', 'unit': 'mg/m³'}], 'rows': [{'v': 0}, {'v': None}, {'v': 2}]})}]}}
        (directory / 'source.json').write_text(json.dumps(source))
        binding = {'index': 0, 'sourceToolCallId': 'unit-fixture', 'columns': [{'key': 'v', 'label': 'PM2.5'}]}
        with patch.object(report, 'load_sources', lambda: load_sources(directory)):
            result = Report.from_markdown('|v|\n|---|\n|ignored|', tables=[binding])
        self.assertEqual(result.document.tables[0].cell(0, 0).text, 'PM₂.₅\nmg/m³')
        self.assertEqual([r.cells[0].text for r in result.document.tables[0].rows[1:]], ['0', '—', '2'])
        payload = json.loads(source['result']['content'][0]['text'])
        payload['columns'] = None
        source['result']['content'][0]['text'] = json.dumps(payload)
        (directory / 'source.json').write_text(json.dumps(source))
        with patch.object(report, 'load_sources', lambda: load_sources(directory)):
            fallback = Report.from_markdown('|v|\n|---|\n|ignored|', tables=[binding])
        self.assertEqual(fallback.document.tables[0].cell(0, 0).text, 'PM₂.₅\nμg/m³')

    def test_extrema_keep_all_ties_zero_and_missing_but_exclude_identity_columns(self):
        doc = Report()
        table = doc.table([{'key': 'station_code', 'label': '站点'}, {'key': 'value', 'label': '浓度'}], [
            {'station_code': 1001 + i, 'value': value} for i, value in enumerate([-5, 0, None, 12, 12])])
        colors = [str(row.cells[1].paragraphs[0].runs[0].font.color.rgb) for row in table.rows[1:]]
        self.assertEqual(colors, [report.MINIMUM, report.INK, report.INK, report.MAXIMUM, report.MAXIMUM])
        self.assertTrue(all(str(row.cells[0].paragraphs[0].runs[0].font.color.rgb) == report.INK for row in table.rows[1:]))
        self.assertEqual([row.cells[1].text for row in table.rows[1:]], ['-5', '0', '—', '12', '12'])
        constant = doc._table(['时次', '浓度'], [['1', 7], ['2', 7], ['3', None]])
        self.assertTrue(all(str(row.cells[1].paragraphs[0].runs[0].font.color.rgb) == report.INK for row in constant.rows[1:]))

    def test_mixed_pollutant_rows_do_not_compare_incompatible_units_for_extrema(self):
        doc = Report()
        table = doc._table(['污染物', '上午', '下午', '单位'], [['CO', .5, .8, 'mg/m³'], ['O3', 70, 80, 'μg/m³']])
        for row in table.rows[1:]:
            for cell in row.cells[1:3]:
                self.assertEqual(str(cell.paragraphs[0].runs[0].font.color.rgb), report.INK)
                self.assertNotIn('FFF1E3', cell._tc.xml)

    def test_extrema_compare_large_numeric_strings_without_float_rounding(self):
        table = Report()._table(['浓度'], [['9007199254740992'], ['9007199254740993']])
        self.assertEqual(str(table.cell(1, 0).paragraphs[0].runs[0].font.color.rgb), report.MINIMUM)
        self.assertEqual(str(table.cell(2, 0).paragraphs[0].runs[0].font.color.rgb), report.MAXIMUM)

    def test_uploaded_template_document_does_not_receive_default_layout(self):
        from docx import Document
        from docx.shared import RGBColor
        doc = Report()
        template = Document()
        template.styles['Heading 1'].font.color.rgb = RGBColor.from_string('AA3377')
        before = template.styles.element.xml
        doc.document = template
        heading = doc.paragraph('模板章节', 'Heading 1')
        table = doc._table(['指标', '数值'], [['原值', '42']])
        self.assertEqual(template.styles.element.xml, before)
        self.assertEqual(heading.text, '模板章节')
        self.assertEqual(len(table.columns), 2)
        self.assertNotIn('NUMPAGES', template.sections[0].footer._element.xml)

    def test_default_data_table_prevents_row_splits_but_not_table_pagination(self):
        doc = Report()
        table = doc._table(['时次', 'PM2.5'], [[str(i), i] for i in range(80)])
        self.assertEqual(len(table.rows), 81)
        self.assertEqual(len(table._tbl.xpath('.//w:trPr/w:cantSplit')), 81)
        self.assertFalse(table.cell(1, 0).paragraphs[0].paragraph_format.keep_with_next)

    def test_weekly_table_reserves_short_name_width_and_aligns_header_units(self):
        from docx.enum.table import WD_CELL_VERTICAL_ALIGNMENT
        doc = Report()
        metrics = ['PM2.5（μg/m³）', '重污染天数（天）', '优良天数比例（%）']
        labels = ['城市'] + [period + ' ' + metric for period in ('本期', '累计') for metric in metrics]
        table = doc._table(labels, [['张家界市', 28, 0, 100, 25.8, 0, 93.5]])
        self.assertAlmostEqual(sum(col.width.inches for col in table.columns), doc.width, places=2)
        self.assertGreaterEqual(table.columns[0].width.pt, 4 * 9 + 7.5)
        label, unit = table.cell(0, 3).text.split('\n')
        self.assertEqual((label, unit), ('本期 优良天数比例', '%'))
        self.assertEqual(table.cell(0, 3).vertical_alignment, WD_CELL_VERTICAL_ALIGNMENT.BOTTOM)
        self.assertEqual(table.cell(1, 0).text, '张家界市')

    def test_section_band_is_anchored_to_first_text_line_only_on_numbered_headings(self):
        doc = Report()
        heading = doc.paragraph('一、城市空气质量', 'Heading 2')
        self.assertEqual(heading.text, '01 城市空气质量')
        self.assertTrue(heading.runs[0]._r.xpath('.//wp:anchor[@behindDoc="1"]/wp:positionV[@relativeFrom="line"]'))
        caption = doc.paragraph('图表标题', 'Heading 3')
        self.assertFalse(caption._p.xpath('.//wp:anchor'))

    def test_table_writes_real_values_repeats_header_and_has_print_styles(self):
        doc = Report('Fixture')
        table = doc.table([{'key': 'date', 'label': '日期'}, {'key': 'value', 'label': 'O3'}], [{'date': '10-13', 'value': 72}, {'date': '10-14', 'value': None}])
        self.assertEqual(table.cell(1, 0).text, '10-13')
        self.assertEqual(table.cell(1, 1).text, '72')
        self.assertEqual(table.cell(2, 1).text, '—')
        self.assertEqual(table.cell(0, 1).text, 'O₃\nμg/m³')
        self.assertIn('tblHeader', table._tbl.xml)
        self.assertIn('D9D9D9', table._tbl.xml)
        self.assertNotIn('hRule="exact"', table._tbl.xml)

    def test_invalid_key_names_as_values_and_missing_fields_are_rejected(self):
        doc = Report()
        with self.assertRaisesRegex(DataError, 'FIELD_NAMES_AS_VALUES'):
            doc.table(['date', 'value', 'unit'], [{'date': 'date', 'value': 'value', 'unit': 'unit'}])
        with self.assertRaisesRegex(DataError, 'FIELD_MISSING'):
            doc.table(['absent'], [{'value': 72}])

    def test_missing_numeric_cells_use_a_dash_without_changing_zero_or_text_codes(self):
        doc = Report()
        table = doc.table(['value', 'country'], [{'value': 0, 'country': 'CN'}, {'value': 'NA', 'country': 'NA'}, {'value': '', 'country': 'US'}])
        self.assertEqual(table.cell(1, 0).text, '0')
        self.assertEqual(table.cell(2, 0).text, '—')
        self.assertEqual(table.cell(3, 0).text, '—')
        self.assertEqual(table.cell(2, 1).text, 'NA')
        self.assertFalse(doc.document.styles['Title'].element.xpath('.//w:pBdr'))

    def test_markdown_preserves_complete_table_and_static_chart_without_running_code(self):
        spec = {'type': 'line', 'title': 'O3 趋势', 'xAxis': {'name': '日期', 'data': ['10-13', '10-14']}, 'yAxis': {'name': 'O3', 'unit': 'μg/m³'}, 'series': [{'name': 'O3', 'data': [72, 98]}]}
        markdown = '## Fixture\n\n|日期|O3|\n|---|---|\n|10-13|72|\n|10-14|98|\n\n```ratechart\n' + json.dumps(spec) + '\n```\n```python\nraise RuntimeError("DO_NOT_EXECUTE")\n```'
        asset = self.chart_asset(spec)
        with patch('subprocess.run') as execute:
            doc = Report.from_markdown(markdown, charts=[asset])
            self.assertEqual(len(doc.document.tables[0].rows), 3)
            self.assertEqual(doc.charts, 1)
            self.assertEqual(len(doc.document.inline_shapes), 1)
            execute.assert_not_called()
            import zipfile
            output = self.root / 'embedded.docx'
            doc.save(output)
            with zipfile.ZipFile(output) as archive:
                self.assertIn((self.root / asset['path']).read_bytes(),
                              [archive.read(name) for name in archive.namelist() if name.startswith('word/media/')])
        result = doc.save(self.root / 'fixture.docx')
        self.assertEqual(result['tables'], 1)
        self.assertTrue(Path(result['docx']).is_file())

    def test_bound_tables_ignore_model_cells_and_keep_all_authorized_rows(self):
        markdown = '|日期|数值|\n|---|---|\n|fieldName|wrongValue|'
        source = {'toolCallId': 'admitted-fixture', 'records': [{'date': '10-13', 'value': 72}, {'date': '10-14', 'value': None}, {'date': '10-15', 'value': 0}]}
        binding = {'index': 0, 'sourceToolCallId': source['toolCallId'], 'columns': [{'key': 'date', 'label': '日期'}, {'key': 'value', 'label': 'O3'}]}
        with patch.object(report, 'load_sources', return_value=[source]):
            doc = Report.from_markdown(markdown, tables=[binding])
            table = doc.document.tables[0]
            self.assertEqual(len(table.rows), 4)
            self.assertEqual(table.cell(1, 1).text, '72')
            self.assertEqual(table.cell(2, 1).text, '—')
            self.assertEqual(table.cell(3, 1).text, '0')
            self.assertEqual(doc.source_rows[0]['rowCount'], 3)
            with self.assertRaisesRegex(DataError, 'SOURCE_UNAVAILABLE'):
                Report.from_markdown(markdown, tables=[{**binding, 'sourceToolCallId': 'foreign-call'}])
            with self.assertRaisesRegex(DataError, 'BINDING_UNUSED'):
                Report.from_markdown(markdown, tables=[{**binding, 'index': 1}])

    def test_trailing_table_notes_are_small_paragraphs_outside_the_grid(self):
        doc = Report.from_markdown(
            '|城市|PM2.5|优良率|\n|---|---|---|\n|长沙|50|57.1|\n|全省|45.4|62.2|\n'
            '|**备注**|未审核数据，仅供参考。||\n|表注：统计口径为城市日均。|—|—|\n\n'
            '注：A | B 为列标签。\n\n下一段正文。')
        table = doc.document.tables[0]
        self.assertEqual([r.cells[0].text for r in table.rows], ['城市', '长沙', '全省'])
        self.assertEqual(str(table.cell(2, 1).paragraphs[0].runs[0].font.color.rgb), report.MINIMUM)
        self.assertTrue(table.cell(2, 0).paragraphs[0].paragraph_format.keep_with_next)
        paragraphs = doc.document.paragraphs
        self.assertEqual([p.text for p in paragraphs[:3]], [
            '备注：未审核数据，仅供参考。', '表注：统计口径为城市日均。', '注：A | B 为列标签。'])
        self.assertEqual(paragraphs[0].runs[0].font.size.pt, 8)
        self.assertIs(table._tbl.getnext(), paragraphs[0]._p)
        self.assertIn('数值标记', paragraphs[3].text)
        self.assertEqual(paragraphs[-1].text, '下一段正文。')

    def test_footer_preserves_bound_records_and_note_columns(self):
        bound = {'toolCallId': 'source', 'records': [{'name': '备注', 'value': '来自原始记录'}]}
        binding = {'index': 0, 'sourceToolCallId': 'source', 'columns': [
            {'key': 'name', 'label': '名称'}, {'key': 'value', 'label': '备注'}]}
        with patch.object(report, 'load_sources', return_value=[bound]):
            doc = Report.from_markdown('|名称|备注|\n|---|---|\n|模板|示例|\n|备注|口径待核|',
                                       tables=[binding])
        self.assertEqual(doc.document.tables[0].cell(1, 1).text, '来自原始记录')
        self.assertEqual(doc.source_rows[0]['rowCount'], 1)
        self.assertEqual(doc.document.paragraphs[0].text, '备注：口径待核')
        ordinary = Report.from_markdown('|名称|数值|备注|\n|---|---|---|\n|备注|0|原始记录|')
        self.assertEqual(ordinary.document.tables[0].cell(1, 2).text, '原始记录')

    def test_chart_must_be_the_exact_verified_native_image_and_output_paths_stay_scoped(self):
        spec = {'type': 'line', 'title': 'Fixture'}
        source = json.dumps(spec)
        with self.assertRaisesRegex(DataError, 'NATIVE_CHART_UNAVAILABLE'):
            Report().chart(spec, source)
        asset = self.chart_asset(spec)
        doc = Report(charts=[asset])
        doc.chart(spec, source)
        (self.root / asset['path']).write_bytes(b'changed')
        with self.assertRaisesRegex(DataError, 'DIGEST_MISMATCH'):
            doc.chart(spec, source)
        with self.assertRaisesRegex(DataError, 'OUTPUT_SCOPE_DENIED'):
            doc.save(self.root.parent / 'escape.docx')

    def test_adjacent_roses_use_two_column_rows_without_losing_exact_images(self):
        specs = [{'type': 'windRose', 'title': 'Panel ' + str(index)} for index in range(3)]
        assets = [self.chart_asset(spec) for spec in specs]
        markdown = '\n\n'.join('```ratechart\n' + json.dumps(spec) + '\n```' for spec in specs)
        doc = Report.from_markdown(markdown, charts=assets)
        self.assertEqual(doc.charts, 3)
        self.assertEqual(len(doc.document.tables), 2)
        first, last = doc.document.tables
        self.assertEqual([c.text for c in first.rows[0].cells], ['Panel 0', 'Panel 1'])
        self.assertEqual([c.text for c in last.rows[0].cells], ['Panel 2', ''])
        self.assertEqual(len(doc.document.inline_shapes), 3)
        self.assertIn('cantSplit', first.rows[1]._tr.xml)
        self.assertIn('keepNext', first.cell(0, 0)._tc.xml)
        image = doc.document.inline_shapes[0]
        self.assertAlmostEqual(image.width / 914400, doc.width / 2 - .18, places=3)
        (self.root / assets[1]['path']).write_bytes(b'changed')
        with self.assertRaisesRegex(DataError, 'DIGEST_MISMATCH'):
            Report.from_markdown(markdown, charts=assets)

    def test_adjacent_radars_preserve_basis_and_missing_notes_with_exact_images(self):
        specs = [{'type': 'radar', 'title': 'Panel ' + str(i), 'basis': 'October mean = 1',
                  'indicators': [{'name': 'NO2'}, {'name': 'CO'}, {'name': 'SO2'}],
                  'series': [{'name': 'Observed', 'data': [1, None, 1]}]} for i in range(3)]
        assets = [self.chart_asset(spec) for spec in specs]
        markdown = '\n\n'.join('```ratechart\n' + json.dumps(spec) + '\n```' for spec in specs)
        doc = Report.from_markdown(markdown, charts=assets)
        self.assertEqual(doc.charts, 3)
        self.assertEqual(len(doc.document.tables), 2)
        for table in doc.document.tables:
            self.assertEqual(len(table.rows), 3)
            self.assertIn('October mean = 1', table.cell(2, 0).text)
            self.assertIn('CO缺测', table.cell(2, 0).text)
            self.assertIn('未按零处理', table.cell(2, 0).text)
            self.assertIn('cantSplit', table.rows[2]._tr.xml)
        single = Report.from_markdown('```ratechart\n' + json.dumps(specs[0]) + '\n```', charts=assets)
        self.assertTrue(any('October mean' in p.text for p in single.document.paragraphs))

    def test_roses_never_group_across_prose_or_a_different_chart_type(self):
        specs = [{'type': 'windRose', 'title': 'A'}, {'type': 'windRose', 'title': 'B'},
                 {'type': 'line', 'title': 'Line'}]
        assets = [self.chart_asset(spec) for spec in specs]
        for separator in ['Explanation', '### Section', '```ratechart\n' + json.dumps(specs[2]) + '\n```']:
            markdown = '```ratechart\n' + json.dumps(specs[0]) + '\n```\n\n' + separator + '\n\n```ratechart\n' + json.dumps(specs[1]) + '\n```'
            doc = Report.from_markdown(markdown, charts=assets)
            self.assertEqual(len(doc.document.tables), 0)
            self.assertIn(doc.charts, [2, 3])

    def test_preserved_chart_is_inserted_before_analysis_not_after_the_report(self):
        spec = {'type': 'line', 'title': 'Original O3 chart', 'xAxis': {'name': '日期', 'data': ['a', 'b']}, 'yAxis': {'name': 'O3', 'unit': 'μg/m³'}, 'series': [{'name': 'PM2.5', 'data': [1, 2]}]}
        packet = self.root / 'presentation.json'
        packet.write_text(json.dumps({'schema': 'LOREHELM_PRESENTATION_V1', 'sourceMessageId': 'original', 'markdown': '```ratechart\n' + json.dumps(spec) + '\n```'}))
        request = self.root / ('report-' + 'a' * 32 + '.json')
        request.write_text(json.dumps({'title': 'Fixture', 'markdown': '|x|y|\n|---|---|\n|a|1|\n\n## Analysis\nText', 'charts': [self.chart_asset(spec)], 'output': str(self.root / 'result.docx')}))
        with patch.object(report, 'INPUT_ROOT', self.root), patch.object(report, 'PRESENTATION', packet):
            result = report.render_request(str(request))
        from docx import Document
        paragraphs = [p.text for p in Document(result['docx']).paragraphs]
        self.assertLess(paragraphs.index('Original O₃ chart'), paragraphs.index('01 Analysis'))
        self.assertEqual(result['charts'], 1)


if __name__ == '__main__':
    unittest.main()

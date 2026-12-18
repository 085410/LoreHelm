"""Deterministic replay cases for the hotspot workflow's evidence node."""
import contextlib
import io
import json
import unittest
from pathlib import Path

CODE = Path(__file__).with_name('hotspot-normalize.py').read_text()
SOURCES = ['air-quality/TOOL_AIR_HOTSPOT_ANALYSIS',
           'weather/get_environment_analysis',
           'weather/get_weather_hour_data']


def normalize(receipts, **request):
    data = {'route': 'HUNAN', 'city': '长沙市', 'weatherStation': '57687',
            'beginTime': '2026-10-31 23:00:00', 'endTime': '2026-11-01 00:00:00', **request}
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        exec(compile(CODE, 'hotspot-normalize.py', 'exec'),
             {'inputs': {'request': data, 'receipts': receipts,
                         'hunanTools': SOURCES, 'hubeiTools': []}})
    return json.loads(out.getvalue())


def receipt(index, result, arguments=None):
    return {'tool': 'workflow_tool_' + str(index), 'arguments': arguments or {}, 'result': result}


class EvidenceTests(unittest.TestCase):
    def test_markdown_is_preserved_not_empty_or_fake_record(self):
        text = '高值点总数(HightPointNum)：53；处置率：0%'
        result = normalize([receipt(1, {'content': [{'type': 'text', 'text': text}], 'isError': False})])
        item = result['evidence'][0]
        self.assertEqual(item['status'], 'TEXT_RECEIVED_UNSTRUCTURED')
        self.assertEqual(item['receivedRows'], 0)
        self.assertEqual(item['excerpt'], text)

    def test_json_in_text_and_cross_month_times(self):
        rows = [{'QueryTime': '10/31/2026 23:00:00', 'PM25OneHour': 22},
                {'QueryTime': '11/01/2026 00:00:00', 'PM25OneHour': 0}]
        result = normalize([receipt(2, {'content': [{'type': 'text', 'text': json.dumps({'records': rows})}]})])
        metric = result['metrics'][0]
        self.assertTrue(metric['coverageVerified'])
        self.assertEqual(metric['lastValue'], 0)
        self.assertEqual(metric['peakToLastChange'], -22)
        self.assertEqual(metric['peakTimes'], ['2026-10-31 23:00:00'])
        self.assertEqual(result['charts'][0]['spec']['series'][0]['data'], [22, 0])

    def test_explicit_success_empty_and_error_are_distinct(self):
        empty = normalize([receipt(1, {'structuredContent': {'success': True, 'recordCount': 0, 'records': []}})])
        error = normalize([receipt(1, {'isError': True, 'content': [{'type': 'text', 'text': '拒绝访问'}]})])
        self.assertEqual(empty['evidence'][0]['status'], 'SOURCE_SUCCESS_EMPTY')
        self.assertEqual(error['evidence'][0]['status'], 'SOURCE_ERROR')

    def test_weather_filters_other_stations_and_missing_sentinel(self):
        rows = [{'Time': '2026-10-31 23:00:00', 'SStation': '57687', 'Mixlayer': 999999},
                {'Time': '2026-11-01 00:00:00', 'SStation': '57687', 'Mixlayer': 1200},
                {'Time': '2026-10-31 23:00:00', 'SStation': '99999', 'Mixlayer': 8000}]
        result = normalize([receipt(3, {'structuredContent': {'records': rows}}, {'stationCode': '57687'})])
        self.assertEqual(result['evidence'][0]['receivedRows'], 2)
        self.assertEqual(result['metrics'][0]['peak'], 1200)
        self.assertFalse(result['metrics'][0]['coverageVerified'])
        self.assertEqual(result['metrics'][0]['missingValidTimes'], ['2026-10-31 23:00:00'])
        self.assertEqual(result['charts'][0]['spec']['series'][0]['data'], [None, 1200])

    def test_unscoped_weather_not_used(self):
        result = normalize([receipt(3, {'structuredContent': {'records': [{'Time': '2026-11-01 00:00:00', 'SStation': '57687', 'Mixlayer': 1200}]}})])
        self.assertEqual(result['metrics'], [])
        self.assertTrue(result['evidence'][0]['scopeNotes'])

    def test_conflicting_same_hour_is_not_complete_coverage(self):
        rows = [{'QueryTime': '2026-10-31 23:00:00', 'PM25': 3},
                {'QueryTime': '2026-10-31 23:00:00', 'PM25': 4},
                {'QueryTime': '2026-11-01 00:00:00', 'PM25': 5}]
        metric = normalize([receipt(2, {'structuredContent': {'records': rows}})])['metrics'][0]
        self.assertTrue(metric['conflictingTimes'])
        self.assertFalse(metric['coverageVerified'])

    def test_presentation_references_verified_chart_at_model_selected_position(self):
        chart = {'id': 'air_pm25', 'spec': {'type': 'line', 'title': 'fixture'}}
        values = {'analysis': {'title': 'fixture', 'subtitle': 'fixture', 'blocks': [
            {'type': 'markdown', 'content': '图前结论', 'chartId': ''},
            {'type': 'chart', 'content': '', 'chartId': 'air_pm25'},
            {'type': 'markdown', 'content': '图后说明', 'chartId': ''},
        ]}, 'charts': [chart]}
        code = Path(__file__).with_name('hotspot-presentation.py').read_text()
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            exec(compile(code, 'presentation', 'exec'), {'inputs': values})
        text = json.loads(output.getvalue())['text']
        self.assertLess(text.index('图前结论'), text.index('```ratechart'))
        self.assertGreater(text.index('图后说明'), text.index('```ratechart'))
        values['analysis']['blocks'][1]['chartId'] = 'fabricated'
        with self.assertRaisesRegex(ValueError, 'REFERENCE_INVALID'):
            exec(compile(code, 'presentation', 'exec'), {'inputs': values})


if __name__ == '__main__':
    unittest.main()

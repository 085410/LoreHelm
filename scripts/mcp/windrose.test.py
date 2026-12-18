import importlib.util
import unittest
import json
from pathlib import Path

spec = importlib.util.spec_from_file_location('windrose', Path(__file__).with_name('windrose.py'))
windrose = importlib.util.module_from_spec(spec)
spec.loader.exec_module(windrose)


class WindRoseTests(unittest.TestCase):
    def test_north_wraps_and_half_open_direction_boundaries(self):
        result = windrose.summarize([{'Wind_Speed': 1, 'Wind_Direction': value}
                                    for value in [0, 360, 348.75, 11.249, 11.25, 33.75, 90, 180, 270]])
        self.assertEqual(result['counts'][0], 4)
        self.assertEqual([result['counts'][i] for i in [1, 2, 4, 8, 12]], [1] * 5)
        self.assertEqual(result['directionalCount'], 9)

    def test_zero_missing_variable_and_invalid_are_disjoint(self):
        result = windrose.summarize([
            {'Wind_Speed': 0, 'Wind_Direction': 361},
            {'Wind_Speed': 1, 'Wind_Direction': 361},
            {'Wind_Speed': 999999, 'Wind_Direction': 0},
            {'Wind_Speed': None, 'Wind_Direction': 0},
            {'Wind_Speed': 1, 'Wind_Direction': None},
            {'Wind_Speed': 1, 'Wind_Direction': -1},
        ])
        self.assertEqual(result['directionalCount'], 0)
        self.assertEqual(result['excluded'], {'missingSpeed': 2, 'zeroSpeed': 1,
                                            'variableDirection': 1, 'invalidDirection': 2})

    def test_receipt_rejects_failure_and_truncated_pagination(self):
        with self.assertRaisesRegex(ValueError, 'MCP_TOOL_FAILED'):
            windrose.receipt({'result': {'isError': True}})
        with self.assertRaisesRegex(ValueError, 'UPSTREAM_PAGINATION_REQUIRED'):
            windrose.receipt({'result': {'content': [{'type': 'text', 'text':
                '{"records":[],"apiCount":5001}'}]}, 'args': {'rows': 5000}})

    def test_audit_reports_missing_hours_and_deduplicates_identical_observations(self):
        row = {'Time': '2026-11-02T00:00:00', 'SStation': '57687',
               'Wind_Speed': 1, 'Wind_Direction': 0}
        packet = {'args': {'startTime': '2026-11-02 00:00:00', 'endTime': '2026-11-02 01:59:59',
                           'rows': 5000}, 'result': {'content': [{'type': 'text', 'text':
                           json.dumps({'records': [row, row], 'apiCount': 2})}]}}
        result = windrose.audit([packet], '57687')
        self.assertEqual(result['directionalCount'], 1)
        self.assertEqual(result['missingTimes'], ['2026-11-02T01:00:00'])
        row2 = {**row, 'Wind_Direction': 90}
        packet['result']['content'][0]['text'] = json.dumps({'records': [row, row2], 'apiCount': 2})
        with self.assertRaisesRegex(ValueError, 'CONFLICTING_OBSERVATION'):
            windrose.audit([packet], '57687')
        with self.assertRaisesRegex(ValueError, 'UNEXPECTED_STATION'):
            windrose.audit([packet], '99999')


if __name__ == '__main__':
    unittest.main()

"""Offline audit of one station's hourly MCP receipts; not a chat statistics fallback."""
import argparse
import json
import math
from datetime import datetime, timedelta
from pathlib import Path

DIRECTIONS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE',
              'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW']


def number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def summarize(records):
    counts = [0] * 16
    excluded = {'missingSpeed': 0, 'zeroSpeed': 0, 'variableDirection': 0, 'invalidDirection': 0}
    for row in records:
        speed, angle = row.get('Wind_Speed'), row.get('Wind_Direction')
        if not number(speed) or speed < 0 or speed >= 999999:
            excluded['missingSpeed'] += 1
        elif speed == 0:
            excluded['zeroSpeed'] += 1
        elif angle == 361:
            excluded['variableDirection'] += 1
        elif not number(angle) or angle < 0 or angle > 360:
            excluded['invalidDirection'] += 1
        else:
            counts[int(((angle % 360) + 11.25) / 22.5) % 16] += 1
    return {'counts': counts, 'directionalCount': sum(counts), 'excluded': excluded}


def receipt(packet):
    result = packet['result']
    if result.get('isError'):
        raise ValueError('MCP_TOOL_FAILED')
    value = json.loads(next(c['text'] for c in result['content'] if c['type'] == 'text'))
    if 'result' in value and isinstance(value['result'], str):
        value = json.loads(value['result'])
    if not isinstance(value.get('records'), list):
        raise ValueError('MISSING_RECORDS')
    if value['apiCount'] > packet['args']['rows']:
        raise ValueError('UPSTREAM_PAGINATION_REQUIRED')
    return value['records']


def audit(packets, station):
    by_time = {}
    requested = set()
    for packet in packets:
        current = datetime.fromisoformat(packet['args']['startTime'])
        end = datetime.fromisoformat(packet['args']['endTime'])
        while current <= end:
            requested.add(current.isoformat())
            current += timedelta(hours=1)
        for row in receipt(packet):
            if str(row['SStation']) != station:
                raise ValueError('UNEXPECTED_STATION')
            time = row['Time']
            selected = {key: row.get(key) for key in ['Time', 'SStation', 'Wind_Speed', 'Wind_Direction']}
            if time in by_time and by_time[time] != selected:
                raise ValueError('CONFLICTING_OBSERVATION')
            by_time[time] = selected
    records = [by_time[time] for time in sorted(by_time)]
    if set(by_time) - requested:
        raise ValueError('UNEXPECTED_TIME')
    summary = summarize(records)
    return {'station': station, 'records': records, 'requestedHours': len(requested),
            'missingTimes': sorted(requested - set(by_time)), **summary}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('input', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--station', default='57687')
    args = parser.parse_args()
    result = audit(json.loads(args.input.read_text()), args.station)
    records = result['records']
    period = f"{records[0]['Time'][:10]}—{records[-1]['Time'][:10]}" if records else '无观测'
    result['chart'] = {
        'type': 'windRose', 'title': f'湖南气象站 {args.station} 风向频数（{period}）',
        'directions': DIRECTIONS, 'unit': '次',
        'series': [{'name': '有效非零风速观测', 'data': result['counts']}],
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, ensure_ascii=False, indent=2) + '\n')

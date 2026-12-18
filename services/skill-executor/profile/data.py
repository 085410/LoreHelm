"""Decode admitted MCP data without guessing field mappings or converting identifiers to values."""
import json
from pathlib import Path


class DataError(ValueError):
    pass


def expand(value, depth=0):
    if depth > 40:
        raise DataError('REPORT_DATA_DEPTH_LIMIT')
    if isinstance(value, list):
        return [expand(item, depth + 1) for item in value]
    if not isinstance(value, dict):
        return value
    if value.get('representation') == 'LOSSLESS_ROWS_V1':
        columns, rows, common = value.get('columns'), value.get('rows'), value.get('common', {})
        if (not isinstance(columns, list) or not all(isinstance(key, str) for key in columns)
                or len(set(columns)) != len(columns) or not isinstance(rows, list)
                or not isinstance(common, dict) or set(columns).intersection(common)
                or value.get('rowCount') != len(rows)):
            raise DataError('REPORT_DATA_SHAPE_INVALID')
        result = []
        for row in rows:
            if not isinstance(row, list) or len(row) != len(columns):
                raise DataError('REPORT_DATA_ROW_WIDTH_INVALID')
            result.append(expand({**common, **dict(zip(columns, row))}, depth + 1))
        return result
    return {key: expand(item, depth + 1) for key, item in value.items()}


def records(rows, columns=None):
    rows = expand(rows)
    if not isinstance(rows, list):
        raise DataError('REPORT_DATA_ROWS_REQUIRED')
    if not rows:
        return []
    if all(isinstance(row, dict) for row in rows):
        return rows
    columns = expand(columns)
    if not isinstance(columns, list):
        raise DataError('REPORT_DATA_COLUMNS_REQUIRED')
    keys = [col.get('column', col.get('key')) if isinstance(col, dict) else col for col in columns]
    if not all(isinstance(key, str) for key in keys) or len(set(keys)) != len(keys):
        raise DataError('REPORT_DATA_COLUMNS_INVALID')
    result = []
    for row in rows:
        if not isinstance(row, list) or len(row) != len(keys):
            raise DataError('REPORT_DATA_ROW_WIDTH_INVALID')
        result.append(dict(zip(keys, row)))
    return result


def table_data(result):
    result = expand(result)
    if isinstance(result, list):
        return records(result)
    if not isinstance(result, dict) or result.get('success') is False:
        return []
    candidates = [key for key in ('rows', 'records', 'stations', 'data') if isinstance(result.get(key), list)]
    if len(candidates) != 1:
        raise DataError('REPORT_DATA_TABLE_AMBIGUOUS')
    return records(result[candidates[0]], result.get('columns'))


def load_sources(root='/inputs/data'):
    sources = []
    for path in sorted(Path(root).glob('*.json')):
        if path.is_symlink() or path.stat().st_size > 8 * 1024 * 1024:
            raise DataError('REPORT_DATA_INPUT_INVALID')
        envelope = json.loads(path.read_text())
        result = envelope.get('result', {})
        for part in result.get('content', []):
            if part.get('type') != 'text':
                continue
            try:
                value = json.loads(part['text'])
            except (ValueError, KeyError):
                continue
            value = expand(value)
            # This server-selected envelope retains the admitted window and original
            # fields. Decode only its explicit evidence container, never instructions.
            if isinstance(value, dict) and isinstance(value.get('presentation'), dict) and 'evidence' in value:
                value = value['evidence']
                if isinstance(value, str):
                    value = json.loads(value)
                value = expand(value)
            try:
                values = table_data(value)
            except DataError as error:
                if str(error) == 'REPORT_DATA_TABLE_AMBIGUOUS':
                    continue
                raise
            if values:
                sources.append({
                    'input': path.name, 'source': envelope.get('source'),
                    'toolCallId': envelope.get('toolCallId'),
                    'sourceMessageId': envelope.get('sourceMessageId'),
                    'query': envelope.get('query'), 'partial': envelope.get('partial'),
                    'coverage': envelope.get('coverage'), 'historical': envelope.get('historical', False),
                    'columns': value.get('columns', []) if isinstance(value, dict) else [],
                    'records': values, 'result': value,
                })
    return sources

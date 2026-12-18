import json, math
from datetime import datetime, timedelta

def observed_time(value):
    for fmt in ('%Y-%m-%d %H:%M:%S', '%Y-%m-%dT%H:%M:%S', '%m/%d/%Y %H:%M:%S', '%Y-%m-%d %H:%M'):
        try:
            return datetime.strptime(str(value), fmt)
        except ValueError:
            pass
    return None

def payload(value):
    if isinstance(value, dict):
        for key in ('structuredContent', 'result'):
            if isinstance(value.get(key), (dict, list)):
                return payload(value[key])
        if isinstance(value.get('content'), list):
            for item in value['content']:
                if isinstance(item, dict) and isinstance(item.get('text'), dict):
                    return payload(item['text'])
    return value

def unpack(value, depth=0):
    if depth > 12:
        return value
    if isinstance(value, str):
        try:
            return unpack(json.loads(value), depth + 1)
        except (ValueError, TypeError):
            return value
    if isinstance(value, list):
        # Preserve MCP text envelopes: Markdown summaries are evidence too.
        # Record extraction belongs in rows(), not in the decoder.
        return [unpack(v, depth + 1) for v in value]
    if isinstance(value, dict):
        return {k: unpack(v, depth + 1) for k, v in value.items()}
    return value

def rows(value):
    if isinstance(value, list):
        if value and all(isinstance(r, dict) and r.get('type') == 'text' for r in value):
            return [r for v in value for r in rows(v['text'])]
        if value and all(isinstance(r, dict) for r in value):
            if any(any(isinstance(v, (list, dict)) for v in r.values()) for r in value):
                return [r for v in value for r in rows(v)]
            return value
        return [r for v in value for r in rows(v)]
    if isinstance(value, dict):
        if value.get('type') == 'text' and 'text' in value:
            return rows(value['text'])
        for key in ('structuredContent', 'result', 'data', 'Data', 'rows', 'Rows', 'records', 'Records', 'stations', 'content'):
            if key in value:
                found = rows(value[key])
                if found:
                    return found
    return []

def failed(value):
    if isinstance(value, dict):
        if value.get('isError') is True or value.get('success') is False or value.get('Success') is False:
            return True
        return any(failed(v) for v in value.values())
    if isinstance(value, list):
        return any(failed(v) for v in value)
    return False

def number(value):
    if value in (None, '', '-', 'null', 999999, '999999') or isinstance(value, bool):
        return None
    try:
        n = float(value)
        return n if math.isfinite(n) else None
    except (ValueError, TypeError):
        return None

request = inputs['request']
route = request['route']
names = inputs['hunanTools'] if route == 'HUNAN' else inputs['hubeiTools']
evidence = []
metrics = []
chart_candidates = {}
for receipt in inputs['receipts']:
    index = int(receipt['tool'].split('_')[-1]) - 1
    source = names[index]
    result = unpack(receipt['result'])
    body = payload(result)
    records = rows(result)
    error = failed(result)
    unstructured = []
    if isinstance(result, dict):
        unstructured = [part['text'] for part in result.get('content', []) if isinstance(part, dict) and part.get('type') == 'text' and isinstance(part.get('text'), str)]
    scope_notes = []
    if 'get_weather_hour_data' in source:
        expected = request.get('weatherStation') or ('57687' if request.get('city', '').replace('市', '') == '长沙' else '')
        if not expected or str(receipt['arguments'].get('stationCode', '')) != expected:
            records = []
            scope_notes.append('气象站未按可信候选显式过滤，回执保留但不作为目标气象证据。')
        else:
            excluded = sum(str(row.get('SStation', '')) != expected for row in records)
            records = [row for row in records if str(row.get('SStation', '')) == expected]
            if excluded:
                scope_notes.append('已排除非目标气象站记录：' + str(excluded))
    item = {'source': source, 'arguments': receipt['arguments'], 'status': 'SOURCE_ERROR' if error else ('RECORDS_RECEIVED' if records else 'NO_VERIFIABLE_RECORDS'), 'receivedRows': len(records), 'records': records[:8], 'analysisTruncated': len(records) > 8}
    if isinstance(body, dict):
        item['sourceMetadata'] = {k:body[k] for k in ('success','message','station','stationName','city','beginTime','endTime','startTime','recordCount','returnedRows','totalRows','truncated','stationFilter','page','rows','apiCount') if k in body and not isinstance(body[k],(dict,list))}
        if not error and not records and body.get('success') is True and (body.get('returnedRows') == 0 or body.get('recordCount') == 0):
            item['status'] = 'SOURCE_SUCCESS_EMPTY'
    if scope_notes:
        item['scopeNotes'] = scope_notes
    if not records and unstructured:
        item['status'] = 'SOURCE_ERROR' if error else 'TEXT_RECEIVED_UNSTRUCTURED'
        item['excerpt'] = '\n'.join(unstructured)[:1200]
    if not records or error:
        item['diagnostic'] = json.dumps(result, ensure_ascii=False)[:400]
    evidence.append(item)
    if not any(t in source for t in ('get_environment_analysis', 'hb_get_station_hourly_trend', 'TOOL_AIR_HIST_HOUR', 'get_weather_hour_data')) or error:
        continue
    begin, end = observed_time(request['beginTime']), observed_time(request['endTime'])
    if not begin or not end or end < begin or end - begin > timedelta(days=7):
        raise ValueError('REQUEST_TIME_WINDOW_INVALID')
    expected = {begin + timedelta(hours=i) for i in range(int((end-begin).total_seconds()//3600)+1)}
    fields = [('AQI', ['AQI','aqi']), ('PM2.5', ['PM25OneHour','PM25','PM2_5','PM2.5','pm25']), ('PM10', ['PM10OneHour','PM10','pm10']), ('O3', ['O3OneHour','O3','o3']), ('NO2', ['NO2OneHour','NO2','no2']), ('SO2', ['SO2OneHour','SO2','so2']), ('CO', ['COOneHour','CO','co'])]
    if 'get_weather_hour_data' in source:
        fields = [('气温', ['Temperature']), ('相对湿度', ['Humidity']), ('风速', ['Wind_Speed']), ('小时降水', ['Rainfall']), ('混合层高度', ['Mixlayer'])]
    for label, aliases in fields:
        points = []
        seen = set()
        for row in records:
            time = next((row[k] for k in ['QueryTime','SDateTime','SDatetime','MonitorTime','TimePoint','Time','time','dateTime'] if k in row), None)
            key = next((k for k in aliases if k in row), None)
            value = number(row.get(key)) if key else None
            if value is None or time is None:
                continue
            parsed_time = observed_time(time)
            if parsed_time is None or not begin <= parsed_time <= end:
                continue
            time = parsed_time.strftime('%Y-%m-%d %H:%M:%S')
            signature = (time, value)
            if signature in seen:
                continue
            seen.add(signature)
            points.append((str(time), value))
        points.sort()
        if points:
            maximum = max(v for t,v in points)
            actual = {observed_time(t) for t,v in points}
            missing = sorted(expected - actual)
            conflicts = len(points) != len(actual)
            metrics.append({'source': source, 'parameter': label, 'sourceField': key, 'validObservations': len(points), 'firstTime': points[0][0], 'lastTime': points[-1][0], 'minimum': min(v for t,v in points), 'peak': maximum, 'peakTimes': [t for t,v in points if v == maximum], 'lastValue': points[-1][1], 'peakToLastChange': round(points[-1][1] - maximum, 8), 'expectedHourlyTimes':len(expected), 'missingValidTimes':[t.strftime('%Y-%m-%d %H:%M:%S') for t in missing][:24], 'conflictingTimes':conflicts, 'coverageVerified': not missing and not conflicts, 'timeZone':'来源本地时间未注明时区，未进行时区转换'})
            chart_id = {'PM2.5':'air_pm25', 'AQI':'air_aqi', '混合层高度':'weather_mixlayer'}.get(label)
            if chart_id:
                values = {}
                for time, value in points:
                    values.setdefault(observed_time(time), set()).add(value)
                times = sorted(expected)[-48:]
                chart_candidates[chart_id] = {'id': chart_id, 'spec': {
                    'type': 'line', 'title': request.get('city', '') + ' ' + label + '小时变化' + ('（末48时次）' if len(expected) > 48 else ''),
                    'xAxis': {'name':'来源本地时间', 'data':[t.strftime('%m-%d %H时') for t in times]},
                    'yAxis': {'name':label, 'unit':'源口径'},
                    'series':[{'name':label, 'data':[next(iter(values[t])) if len(values.get(t, set())) == 1 else None for t in times]}]
                }}
charts = [chart_candidates[k] for k in ('air_pm25', 'weather_mixlayer' if 'weather_mixlayer' in chart_candidates else 'air_aqi') if k in chart_candidates]
output = {'request': request, 'evidence': evidence, 'metrics': metrics, 'charts': charts, 'notes': ['统计仅从真实工具回执计算，不使用模型转述数值。', '记录数与首末时间不能证明中间无缺测；单位及空间代表性需结合源字段核对。', '999999 与空值不作为有效浓度，0 保留；未查询的数据不能表述为不存在。', '下游只传有界证据摘录，完整原始回执保留在查询节点运行记录。', '图表缺测或冲突时次保留 null，不补零、不插值；超过48时次时图表仅展示末48时次，指标仍取完整查询范围。', '57687 为长沙候选气象站，长期空间代表性仍待业务确认；不能视为城市全域实测。']}
while len(json.dumps(output, ensure_ascii=False).encode()) > 14500:
    candidates = [e for e in evidence if e['records']]
    if not candidates:
        raise ValueError('EVIDENCE_SUMMARY_EXCEEDS_BUDGET')
    item = max(candidates, key=lambda e: len(json.dumps(e['records'], ensure_ascii=False).encode()))
    item['records'].pop()
    item['analysisTruncated'] = True
print(json.dumps(output, ensure_ascii=False))

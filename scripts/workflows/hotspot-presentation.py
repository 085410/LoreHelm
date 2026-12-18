import json, hashlib
analysis = inputs['analysis']
charts = {entry['id']: entry['spec'] for entry in inputs['charts']}
parts = []
used = set()
for block in analysis['blocks']:
    if block['type'] == 'markdown':
        content = block['content'].strip()
        if '```ratechart' in content or '![' in content:
            raise ValueError('PRESENTATION_UNBOUND_CHART')
        if content:
            parts.append(content)
    elif block['type'] == 'chart':
        key = block['chartId']
        if key not in charts or key in used:
            raise ValueError('PRESENTATION_CHART_REFERENCE_INVALID')
        used.add(key)
        parts.append('```ratechart\n' + json.dumps(charts[key], ensure_ascii=False, separators=(',', ':')) + '\n```')
    else:
        raise ValueError('PRESENTATION_BLOCK_INVALID')
# Preserve verified charts if the model omitted a placement; never invent chart data.
for key, spec in charts.items():
    if key not in used:
        parts.append('```ratechart\n' + json.dumps(spec, ensure_ascii=False, separators=(',', ':')) + '\n```')
text = '\n\n'.join(parts)
print(json.dumps({'text': text, 'title': analysis['title'], 'subtitle': analysis['subtitle'],
                  'presentationDigest': hashlib.sha256(text.encode()).hexdigest()}, ensure_ascii=False))

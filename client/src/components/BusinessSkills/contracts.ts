import type { AssistantContractDiffKind } from '@lorehelm/data-provider';

export type ContractDiffKind = AssistantContractDiffKind;

export type ContractDiff = {
  kind: ContractDiffKind;
  breaking: boolean;
  path: string;
  before?: string;
  after?: string;
};

export type ContractLike = {
  toolName: string;
  description?: string;
  providerDescription?: string;
  coverageDescription?: string;
  inputSchema?: unknown;
  outputSchema?: unknown;
};

export type ContractCompatibility = {
  compatible: boolean;
  diffs: ContractDiff[];
};

const DOC_KEYS = new Set(['description', 'title', 'examples', '$comment', 'markdownDescription']);

function asObject(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

function fieldType(schema: unknown): string {
  const object = asObject(schema);
  if (!object) return typeof schema;
  if (typeof object.type === 'string') return object.type;
  if (Array.isArray(object.type)) return [...object.type].map(String).sort().join('|');
  if (object.oneOf || object.anyOf) return 'union';
  if (object.enum) return 'enum';
  if (object.properties) return 'object';
  return 'unknown';
}

function fieldMap(schema: unknown): Record<string, unknown> {
  return asObject(asObject(schema)?.properties) ?? {};
}

function requiredFields(schema: unknown): Set<string> {
  const required = asObject(schema)?.required;
  if (!Array.isArray(required)) return new Set();
  return new Set(
    required.filter((item): item is string => typeof item === 'string' && item.length > 0),
  );
}

function withoutDocs(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutDocs);
  const object = asObject(value);
  if (!object) return value;
  return Object.fromEntries(
    Object.entries(object)
      .filter(([key, item]) => {
        if (DOC_KEYS.has(key)) return false;
        if (key === 'required' && Array.isArray(item) && item.length === 0) return false;
        return true;
      })
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => [key, withoutDocs(item)]),
  );
}

function sameStructure(left: unknown, right: unknown): boolean {
  return JSON.stringify(withoutDocs(left)) === JSON.stringify(withoutDocs(right));
}

function keywordValue(value: unknown): string {
  if (value === undefined) return '未声明';
  if (value && typeof value === 'object' && !Array.isArray(value)) return '[object]';
  if (Array.isArray(value) && value.some((item) => item && typeof item === 'object')) {
    return `[array: ${value.length}]`;
  }
  return (JSON.stringify(value) ?? String(value)).slice(0, 300);
}

function collectKeywordDiffs(previous: unknown, current: unknown, path: string): ContractDiff[] {
  const prev = asObject(previous) ?? {};
  const curr = asObject(current) ?? {};
  const keys = new Set([...Object.keys(prev), ...Object.keys(curr)]);
  const diffs: ContractDiff[] = [];
  for (const key of keys) {
    if (DOC_KEYS.has(key) || key === 'properties' || key === 'required') continue;
    if (sameStructure(prev[key], curr[key])) continue;
    diffs.push({
      kind: 'UNKNOWN',
      breaking: true,
      path: `${path}.${key}`,
      before: keywordValue(prev[key]),
      after: keywordValue(curr[key]),
    });
  }
  return diffs;
}

function collectPropertyDiffs(
  previous: unknown,
  current: unknown,
  path: string,
  forInput: boolean,
): ContractDiff[] {
  const prevProps = fieldMap(previous);
  const currProps = fieldMap(current);
  const prevRequired = requiredFields(previous);
  const currRequired = requiredFields(current);
  const diffs: ContractDiff[] = [];
  const prevKeys = Object.keys(prevProps);
  const currKeys = Object.keys(currProps);

  if (!prevKeys.length && !currKeys.length) {
    const prevType = fieldType(previous);
    const currType = fieldType(current);
    if (prevType !== currType && !(prevType === 'unknown' && currType === 'unknown')) {
      diffs.push({
        kind: 'TYPE_CHANGED',
        breaking: true,
        path,
        before: prevType,
        after: currType,
      });
    }
    return diffs;
  }

  for (const key of currKeys) {
    const fieldPath = path ? `${path}.${key}` : key;
    if (!(key in prevProps)) {
      if (forInput && currRequired.has(key)) {
        diffs.push({ kind: 'REQUIRED_INPUT_ADDED', breaking: true, path: fieldPath });
      } else if (forInput) {
        diffs.push({ kind: 'OPTIONAL_INPUT_ADDED', breaking: false, path: fieldPath });
      } else {
        diffs.push({ kind: 'OUTPUT_FIELD_ADDED', breaking: false, path: fieldPath });
      }
      continue;
    }
    const prevType = fieldType(prevProps[key]);
    const currType = fieldType(currProps[key]);
    if (prevType !== currType) {
      diffs.push({
        kind: 'TYPE_CHANGED',
        breaking: true,
        path: fieldPath,
        before: prevType,
        after: currType,
      });
    }
    const nestedPrev = fieldMap(prevProps[key]);
    const nestedCurr = fieldMap(currProps[key]);
    if (Object.keys(nestedPrev).length || Object.keys(nestedCurr).length) {
      diffs.push(...collectPropertyDiffs(prevProps[key], currProps[key], fieldPath, forInput));
    } else if (!sameStructure(prevProps[key], currProps[key]) && prevType === currType) {
      const keywordDiffs = collectKeywordDiffs(prevProps[key], currProps[key], fieldPath);
      diffs.push(
        ...(keywordDiffs.length
          ? keywordDiffs
          : [{ kind: 'UNKNOWN' as const, breaking: true, path: fieldPath }]),
      );
    }
  }

  for (const key of prevKeys) {
    if (key in currProps) continue;
    diffs.push({
      kind: forInput ? 'INPUT_FIELD_REMOVED' : 'OUTPUT_FIELD_REMOVED',
      breaking: true,
      path: path ? `${path}.${key}` : key,
    });
  }

  for (const key of currRequired) {
    if (prevRequired.has(key) || !(key in prevProps)) continue;
    diffs.push({
      kind: 'REQUIRED_TIGHTENED',
      breaking: true,
      path: path ? `${path}.${key}` : key,
    });
  }

  return diffs;
}

function dropCompatibleAdditions(previous: unknown, current: unknown, forInput: boolean): unknown {
  const prev = asObject(previous);
  const curr = asObject(current);
  if (!prev || !curr) return current;
  const prevProps = fieldMap(prev);
  const currProps = fieldMap(curr);
  if (!Object.keys(prevProps).length && !Object.keys(currProps).length) return current;
  if (!Object.keys(prevProps).length) return previous;
  const nextRequired = requiredFields(curr);
  const nextProperties: Record<string, unknown> = {};
  for (const [key, schema] of Object.entries(currProps)) {
    if (key in prevProps) {
      nextProperties[key] = dropCompatibleAdditions(prevProps[key], schema, forInput);
      continue;
    }
    if (forInput && nextRequired.has(key)) nextProperties[key] = schema;
  }
  const nextRequiredList = [...nextRequired].filter(
    (key) => key in prevProps || (forInput && !(key in prevProps)),
  );
  return {
    ...curr,
    properties: nextProperties,
    required: nextRequiredList,
  };
}

function allowRequiredRelaxation(previous: unknown, current: unknown): unknown {
  const prev = asObject(previous);
  const curr = asObject(current);
  if (!prev || !curr) return current;
  const prevRequired = requiredFields(prev);
  const currRequired = requiredFields(current);
  const relaxed = [...prevRequired].filter((key) => !currRequired.has(key));
  if (!relaxed.length) return current;
  return {
    ...curr,
    required: [...prevRequired],
  };
}

function residualBreaking(path: string, previous: unknown, current: unknown, forInput: boolean) {
  const aligned = allowRequiredRelaxation(
    previous,
    dropCompatibleAdditions(previous, current, forInput),
  );
  if (sameStructure(previous ?? {}, aligned ?? {})) return [];
  return [{ kind: 'UNKNOWN' as const, breaking: true, path }];
}

export function classifyContractChange(
  previous?: ContractLike | null,
  current?: ContractLike | null,
): ContractCompatibility {
  if (!current) {
    return {
      compatible: false,
      diffs: [{ kind: 'TOOL_MISSING', breaking: true, path: 'tool' }],
    };
  }
  if (!previous) {
    return { compatible: true, diffs: [] };
  }
  if (previous.toolName !== current.toolName) {
    return {
      compatible: false,
      diffs: [
        {
          kind: 'UNKNOWN',
          breaking: true,
          path: 'toolName',
          before: previous.toolName,
          after: current.toolName,
        },
      ],
    };
  }

  const diffs = [
    ...collectPropertyDiffs(previous.inputSchema ?? {}, current.inputSchema ?? {}, 'input', true),
    ...collectPropertyDiffs(
      previous.outputSchema ?? {},
      current.outputSchema ?? {},
      'output',
      false,
    ),
  ];
  if (!diffs.some((item) => item.breaking)) {
    diffs.push(
      ...residualBreaking('input', previous.inputSchema ?? {}, current.inputSchema ?? {}, true),
      ...residualBreaking('output', previous.outputSchema ?? {}, current.outputSchema ?? {}, false),
    );
  }

  const documentationChanged =
    (previous.description ?? '') !== (current.description ?? '') ||
    (previous.providerDescription ?? '') !== (current.providerDescription ?? '') ||
    (previous.coverageDescription ?? '') !== (current.coverageDescription ?? '');
  if (documentationChanged && !diffs.length) {
    diffs.push({ kind: 'DOCUMENTATION', breaking: false, path: 'description' });
  }

  return {
    compatible: diffs.every((item) => !item.breaking),
    diffs,
  };
}

function shortPath(path: string): string {
  return path.replace(/^(input|output)\./, '');
}

export function formatContractDiff(diff: ContractDiff): string {
  const field = shortPath(diff.path);
  if (diff.kind === 'REQUIRED_INPUT_ADDED') return `新增必填参数：${field}`;
  if (diff.kind === 'REQUIRED_TIGHTENED') return `参数改为必填：${field}`;
  if (diff.kind === 'INPUT_FIELD_REMOVED' || diff.kind === 'OUTPUT_FIELD_REMOVED') {
    return `字段删除：${field}`;
  }
  if (diff.kind === 'TYPE_CHANGED') {
    return `字段类型变化：${field} ${diff.before ?? ''} → ${diff.after ?? ''}`.trim();
  }
  if (diff.kind === 'TOOL_MISSING') return '工具已无法解析';
  return `接口结构发生变化：${field}`;
}

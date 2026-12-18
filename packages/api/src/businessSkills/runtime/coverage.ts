export type ContextCoverageOption = {
  key: string;
  name: string;
};
export type ContextCoverageDimension = {
  key: string;
  name: string;
  description?: string;
  values: ContextCoverageOption[];
};
export type ContextCoverage = {
  status: 'COVERED' | 'MISSING' | 'UNVERIFIED';
  missing: Array<{ dimensionKey: string; valueKey: string }>;
  unresolvedTargetCount: number;
  unexpected?: Array<{ dimensionKey: string; valueKey: string }>;
};

type TaskClause = { text: string; role: 'INCLUDE' | 'EXCLUDE'; targetList?: boolean };

const exclusion =
  /(?:不要|无需|无须|不必|不需要|不得|请勿|切勿|禁止|避免|排除|不(?:查询|分析|查|包括|包含|扩展|扩大)|除外|exclude)/i;
const action = /(?:查询一下|查询下|查询|分析|比较|对比|查看|获取|读取|查|看)/g;
const conjunction = /(?:以及|并且|还有|与|和|及|、)/g;

function taskClauses(task: string): TaskClause[] {
  return task
    .split(/[，,。；;\n]|(?=但是|但不要|但不|不过|而不|并不)/u)
    .filter(Boolean)
    .flatMap((text): TaskClause[] => {
      const exception = text.match(/^\s*除(?:了)?(.+?)(?:以)?外(.+)$/u);
      if (exception && exclusion.test(exception[2])) {
        return [
          { text: exception[1], role: 'INCLUDE', targetList: true },
          { text: exception[2], role: 'EXCLUDE' },
        ];
      }
      return [
        { text, role: exclusion.test(text) || /^\s*除.+外/u.test(text) ? 'EXCLUDE' : 'INCLUDE' },
      ];
    });
}

export function taskScope(task: string): {
  positiveTargets: string[];
  negativeConstraints: string[];
} {
  const positiveTargets = new Set<string>();
  const negativeConstraints: string[] = [];
  for (const clause of taskClauses(task)) {
    if (clause.role === 'EXCLUDE') {
      negativeConstraints.push(clause.text.trim());
      continue;
    }
    const actions = [...clause.text.matchAll(action)];
    const lastAction = actions.at(-1);
    const text = (
      lastAction
        ? `${clause.text.slice(0, lastAction.index)} ${clause.text.slice(lastAction.index! + lastAction[0].length)}`
        : clause.text
    ).replace(/^\s*(?:请|帮我|帮忙|另|仅|只|仅限|只限|针对|对)+/u, '');
    for (const part of text.replace(conjunction, ' ').trim().split(/\s+/u)) {
      const named = part.match(/^([\p{Script=Han}]{2,12}?(?:市|县|区|省))/u)?.[1];
      const direct = lastAction || clause.targetList ? part : undefined;
      const target =
        named ??
        direct?.match(
          /^([\p{Script=Han}]{2,12}?)(?=的|空气|气象|同期|数据|最近|近\d|昨天|今天|前天|上周|本周|$)/u,
        )?.[1];
      if (
        target &&
        !/^(?:其他|其它|任何|所有|全部|业务|目标|默认|当前|最近|帮我|帮忙|一下|分析下)/u.test(
          target,
        )
      )
        positiveTargets.add(target);
    }
  }
  return { positiveTargets: [...positiveTargets], negativeConstraints };
}

function labelRequested(task: string, label: string): boolean {
  return (
    Boolean(label) &&
    taskClauses(task).some((clause) => clause.role === 'INCLUDE' && clause.text.includes(label))
  );
}

export function checkContextSelection(
  task: string,
  dimensions: readonly ContextCoverageDimension[],
  selected: ReadonlyMap<string, ReadonlySet<string>>,
): Pick<ContextCoverage, 'missing' | 'unexpected'> {
  const missing: ContextCoverage['missing'] = [];
  const unexpected: NonNullable<ContextCoverage['unexpected']> = [];
  const clauses = taskClauses(task);
  for (const dimension of dimensions) {
    const requested = new Set(
      dimension.values.filter((option) => labelRequested(task, option.name)).map(({ key }) => key),
    );
    for (const option of dimension.values) {
      const isSelected = selected.get(dimension.key)?.has(option.key);
      const excluded = clauses.some(
        (clause) => clause.role === 'EXCLUDE' && clause.text.includes(option.name),
      );
      if (requested.has(option.key) && !isSelected)
        missing.push({ dimensionKey: dimension.key, valueKey: option.key });
      if (isSelected && (excluded || (requested.size && !requested.has(option.key))))
        unexpected.push({ dimensionKey: dimension.key, valueKey: option.key });
    }
  }
  return { missing, ...(unexpected.length ? { unexpected } : {}) };
}

/** Explicit catalog labels establish expectations independently of selected scenarios. */
export function checkContextCoverage(
  task: string,
  dimensions: readonly ContextCoverageDimension[],
  selected: ReadonlyMap<string, ReadonlySet<string>>,
): ContextCoverage {
  const { missing, unexpected = [] } = checkContextSelection(task, dimensions, selected);
  let explicitOptionCount = 0;
  const labels = new Set<string>();
  for (const dimension of dimensions) {
    const requested = new Set(
      dimension.values
        .filter((option) => labelRequested(task, option.name))
        .map((option) => option.key),
    );
    for (const option of dimension.values) {
      labels.add(option.name);
      if (requested.has(option.key)) explicitOptionCount++;
    }
  }
  const targets = explicitTaskTargets(task);
  const unresolvedTargetCount = targets.filter(
    (target) =>
      ![...labels].some(
        (label) => target === label || target === `${label}市` || target === `${label}省`,
      ),
  ).length;
  let status: ContextCoverage['status'] = 'COVERED';
  if (unresolvedTargetCount || (dimensions.length && !explicitOptionCount)) status = 'UNVERIFIED';
  if (missing.length || unexpected.length) status = 'MISSING';
  return {
    status,
    missing,
    unresolvedTargetCount,
    ...(unexpected.length ? { unexpected } : {}),
  };
}

/** Conservative extraction preserves unresolved entities; it never infers administrative parents. */
export function explicitTaskTargets(task: string): string[] {
  return taskScope(task).positiveTargets;
}

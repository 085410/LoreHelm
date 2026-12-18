import { parseMCPToolKey } from '@lorehelm/data-provider';
import { auditEvent } from './audit';
import { sourceReference } from './availability';
import { seriesRequest } from './timeseries';

type BoundTool = { function: { name: string; description?: string } };
type BindingSnapshot = { bound: BoundTool[]; selected: string[] };
export type TurnAcquisition = {
  selectedSourceCount: number;
  boundMCPToolCount: number;
  actualCallCount: number;
  dataReturnedCallCount: number;
  emptyCallCount: number;
  failedCallCount: number;
  unverifiedCallCount: number;
};
const snapshots = new WeakMap<object, BindingSnapshot>();

/** Captures current native schemas without inferring intent, required queries, or tool relevance. */
export function recordTurnBinding(scope: object, tools: BoundTool[]): void {
  const selected = (scope as { ephemeralAgent?: { mcp?: string[] } }).ephemeralAgent?.mcp;
  const current: BindingSnapshot = {
    bound: tools.filter((tool) => parseMCPToolKey(tool.function.name)),
    selected: Array.isArray(selected) ? selected.filter((name) => typeof name === 'string') : [],
  };
  snapshots.set(scope, current);
  auditEvent(scope, {
    id: 'turn-tool-binding',
    type: 'CANDIDATES',
    status: 'DISCOVERED',
    title: '本轮工具实际绑定',
    shortSummary: '记录本次模型请求实际绑定的工具；已选择、已绑定与已调用分别统计',
    facts: [
      { key: 'selectedSourceIds', value: current.selected.map(sourceReference).join(',') },
      { key: 'actualBoundSchemaCount', value: tools.length },
      { key: 'boundMCPToolCount', value: current.bound.length },
      {
        key: 'boundToolNames',
        value: current.bound
          .map((tool) => tool.function.name)
          .join(',')
          .slice(0, 6000),
      },
    ],
    responsibilityHint: 'LOREHELM_RUNTIME',
  });
}

/** Observations only: a tool response does not prove relevance, freshness or task completion. */
export function turnAcquisition(scope: object): TurnAcquisition {
  const snapshot = snapshots.get(scope);
  const policies = seriesRequest(scope).policies;
  return {
    selectedSourceCount: snapshot?.selected.length ?? 0,
    boundMCPToolCount: snapshot?.bound.length ?? 0,
    actualCallCount: policies.length,
    dataReturnedCallCount: policies.filter((policy) => policy.dataStatus === 'SUCCESS_WITH_DATA')
      .length,
    emptyCallCount: policies.filter((policy) => policy.dataStatus === 'SUCCESS_NO_DATA').length,
    failedCallCount: policies.filter((policy) => policy.failed).length,
    unverifiedCallCount: policies.filter(
      (policy) =>
        !policy.failed &&
        !['SUCCESS_WITH_DATA', 'SUCCESS_NO_DATA'].includes(policy.dataStatus ?? ''),
    ).length,
  };
}

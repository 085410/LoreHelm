jest.mock('@langchain/mistralai', () => ({}));
import {
  auditEvent,
  executionTrace,
  finishExecutionTrace,
  startExecutionTrace,
} from '../../src/agents/audit';

test.each(['PARTIAL', 'FAILED', 'UNVERIFIED'] as const)(
  'ending a %s run distinguishes undispatched personal calls and cancelled confirmation from unknown remote execution',
  (status) => {
    const scope = {};
    startExecutionTrace(scope);
    auditEvent(scope, {
      id: 'tool:waiting',
      type: 'TOOL',
      sourceKind: 'PERSONAL_PUBLIC_MCP',
      toolCallId: 'waiting',
      connectionId: 'fixture-connection',
      phase: 'SELECTED',
      status: 'RUNNING',
      title: 'fixture_operation',
      shortSummary: 'Selected, not dispatched',
      executed: false,
    });
    auditEvent(scope, {
      id: 'confirm:waiting',
      parentId: 'tool:waiting',
      type: 'SERVER',
      confirmationId: 'fixture-confirmation',
      phase: 'CONFIRMATION_REQUIRED',
      status: 'RUNNING',
      title: 'Confirmation pending',
      shortSummary: 'Awaiting a decision',
      executed: false,
    });
    const original = executionTrace(scope)!.events;
    const trace = finishExecutionTrace(scope, status)!;
    expect(trace.events).toEqual([
      expect.objectContaining({
        id: 'tool:waiting',
        phase: 'NOT_DISPATCHED',
        status: 'BLOCKED',
        executed: false,
      }),
      expect.objectContaining({
        id: 'confirm:waiting',
        phase: 'CONFIRMATION_REJECTED',
        confirmationId: 'fixture-confirmation',
        status: 'BLOCKED',
        executed: false,
      }),
    ]);
    expect(
      trace.events.map(({ id, timestamp, sequence }) => ({ id, timestamp, sequence })),
    ).toEqual(original.map(({ id, timestamp, sequence }) => ({ id, timestamp, sequence })));
    expect(trace.events.some((event) => event.executed)).toBe(false);
    expect(JSON.stringify(trace.events)).not.toContain('该步骤没有收到完成事件');
  },
);

test.each(['PARTIAL', 'FAILED'] as const)(
  'actual public dispatch remains unknown if the %s run ends before its result arrives',
  (status) => {
    const scope = {};
    startExecutionTrace(scope);
    auditEvent(scope, {
      id: 'tool:sent',
      type: 'TOOL',
      sourceKind: 'PERSONAL_PUBLIC_MCP',
      phase: 'SELECTED',
      status: 'RUNNING',
      title: 'fixture_operation',
      shortSummary: 'Request selected',
      executed: false,
    });
    auditEvent(scope, {
      id: 'dispatch:sent',
      parentId: 'tool:sent',
      type: 'SERVER',
      phase: 'DISPATCHED',
      status: 'RUNNING',
      title: 'Request sent',
      shortSummary: 'Awaiting response',
      executed: true,
    });
    const trace = finishExecutionTrace(scope, status)!;
    expect(trace.events.every((event) => event.status === 'UNVERIFIED')).toBe(true);
    expect(trace.events.some((event) => event.phase === 'NOT_DISPATCHED')).toBe(false);
    expect(trace.events[0]).toMatchObject({ phase: 'UNKNOWN', executed: true });
    expect(trace.events[1]).toMatchObject({ phase: 'DISPATCHED', executed: true });
  },
);

test.each(['BUSINESS_MCP', 'PERSONAL_SKILL'] as const)(
  '%s unfinished audit semantics remain unchanged',
  (sourceKind) => {
    const scope = {};
    startExecutionTrace(scope);
    auditEvent(scope, {
      type: 'TOOL',
      sourceKind,
      phase: 'SELECTED',
      status: 'RUNNING',
      title: 'Existing source',
      shortSummary: 'Pending',
      executed: false,
    });
    expect(finishExecutionTrace(scope, 'PARTIAL')!.events[0]).toMatchObject({
      sourceKind,
      phase: 'SELECTED',
      status: 'UNVERIFIED',
      shortSummary: '该步骤没有收到完成事件',
    });
  },
);

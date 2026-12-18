import { useEffect, useRef } from 'react';
import { SSE } from 'sse.js';
import { useQueryClient } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
import type { ReadyStateEvent } from 'sse.js';
import { agentEvents, getTokenHeader, QueryKeys } from '@lorehelm/data-provider';

export const AGENT_STATE_CHANGED = 'AGENT_STATE_CHANGED';
const RECONNECT_BASE_MS = 1000;
const RECONNECT_MAX_MS = 15000;

export function invalidateAgentStateQueries(
  queryClient: Pick<QueryClient, 'invalidateQueries'>,
): void {
  for (const key of [
    QueryKeys.agentInventory,
    QueryKeys.agents,
    QueryKeys.agent,
    QueryKeys.agentKnowledgeBases,
  ]) {
    void queryClient.invalidateQueries([key]);
  }
}

export function useAgentStateEvents(enabled: boolean): void {
  const queryClient = useQueryClient();
  const sourceRef = useRef<SSE | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const attemptRef = useRef(0);

  useEffect(() => {
    if (!enabled) {
      return;
    }

    let cancelled = false;
    const scheduleReconnect = () => {
      if (cancelled || timerRef.current) {
        return;
      }
      const delay = Math.min(
        RECONNECT_MAX_MS,
        RECONNECT_BASE_MS * 2 ** Math.min(attemptRef.current, 4),
      );
      attemptRef.current += 1;
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        connect();
      }, delay);
    };
    const connect = () => {
      if (cancelled) {
        return;
      }
      const authorization = getTokenHeader();
      if (!authorization) {
        scheduleReconnect();
        return;
      }
      const source = new SSE(agentEvents(), {
        headers: { Authorization: authorization },
        method: 'GET',
        start: false,
      });
      sourceRef.current = source;
      source.addEventListener('open', () => {
        attemptRef.current = 0;
        invalidateAgentStateQueries(queryClient);
      });
      source.addEventListener(AGENT_STATE_CHANGED, () => {
        invalidateAgentStateQueries(queryClient);
      });
      source.addEventListener('error', () => {
        source.close();
        sourceRef.current = null;
        scheduleReconnect();
      });
      source.addEventListener('readystatechange', (event: ReadyStateEvent) => {
        if (event.readyState !== SSE.CLOSED) return;
        sourceRef.current = null;
        scheduleReconnect();
      });
      source.stream();
    };
    const onFocus = () => invalidateAgentStateQueries(queryClient);

    connect();
    window.addEventListener('focus', onFocus);
    return () => {
      cancelled = true;
      window.removeEventListener('focus', onFocus);
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      sourceRef.current?.close();
      sourceRef.current = null;
    };
  }, [enabled, queryClient]);
}

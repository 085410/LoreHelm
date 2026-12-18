import { useEffect, useRef } from 'react';
import { SSE } from 'sse.js';
import { useQueryClient } from '@tanstack/react-query';
import {
  apiBaseUrl,
  getTokenHeader,
  MCP_STATE_CHANGED,
  parseMCPStateChangedEvent,
} from '@lorehelm/data-provider';
import { invalidateMCPStateQueries } from './mcpStateQueries';

const RECONNECT_BASE_MS = 1000;
const RECONNECT_MAX_MS = 15000;

export function useMCPStateEvents(enabled: boolean): void {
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

      const source = new SSE(`${apiBaseUrl()}/api/mcp/events`, {
        headers: { Authorization: authorization },
        method: 'GET',
      });
      sourceRef.current = source;

      const handleEvent = (raw: unknown) => {
        const payload =
          typeof raw === 'object' && raw != null && 'data' in raw
            ? (raw as { data?: string }).data
            : raw;
        const event = parseMCPStateChangedEvent(payload);
        if (!event) {
          return;
        }
        invalidateMCPStateQueries(queryClient, event.scope);
      };

      source.addEventListener(MCP_STATE_CHANGED, handleEvent);
      source.addEventListener('open', () => {
        if (cancelled) return;
        attemptRef.current = 0;
        invalidateMCPStateQueries(queryClient);
      });
      source.addEventListener('error', () => {
        source.close();
        sourceRef.current = null;
        scheduleReconnect();
      });
      source.stream();
    };

    const onFocus = () => {
      invalidateMCPStateQueries(queryClient);
    };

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

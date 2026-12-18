import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useAtom, useStore } from 'jotai';
import isEqual from 'lodash/isEqual';
import { useRecoilState } from 'recoil';
import { Constants, LocalStorageKeys } from '@lorehelm/data-provider';
import { ephemeralAgentByConvoId, mcpValuesAtomFamily, mcpPinnedAtom } from '~/store';
import { MCPServerDefinition } from './useMCPServerManager';
import { useGetStartupConfig } from '~/data-provider';
import { setTimestamp } from '~/utils/timestamps';

/** Sentinel in `interface.defaultPinnedTools` that pins the MCP dropdown to the prompt bar. */
const MCP_PIN_KEYWORD = 'mcp';

export function useMCPSelect({
  conversationId,
  storageContextKey,
  servers,
  serversReady = true,
}: {
  conversationId?: string | null;
  storageContextKey?: string;
  servers: MCPServerDefinition[];
  serversReady?: boolean;
}) {
  const key = conversationId ?? Constants.NEW_CONVO;
  const configuredServers = useMemo(() => {
    return new Set(servers?.map((s) => s.serverName));
  }, [servers]);

  /**
   * For new conversations, key the MCP atom by environment (spec or defaults)
   * so switching between spec ↔ non-spec gives each its own atom.
   * For existing conversations, key by conversation ID for per-conversation isolation.
   */
  const isNewConvo = key === Constants.NEW_CONVO;
  const mcpAtomKey = isNewConvo && storageContextKey ? storageContextKey : key;

  const { data: startupConfig } = useGetStartupConfig();
  const [isPinned, setIsPinned] = useAtom(mcpPinnedAtom);
  const [mcpValues, setMCPValuesRaw] = useAtom(mcpValuesAtomFamily(mcpAtomKey));
  const mcpStore = useStore();
  const [ephemeralAgent, setEphemeralAgent] = useRecoilState(ephemeralAgentByConvoId(key));
  const hasAppliedDefaultPin = useRef(false);

  /**
   * Seed the MCP dropdown's pinned state from the admin-configured `defaultPinnedTools`:
   * pin when the array includes the `'mcp'` keyword or any configured server name.
   * Only applies on first load when the user has no stored preference; when the option
   * is absent entirely, the legacy default (pinned) is kept.
   */
  useEffect(() => {
    if (hasAppliedDefaultPin.current || !startupConfig) {
      return;
    }
    const defaultPinnedTools = startupConfig.interface?.defaultPinnedTools;
    if (!Array.isArray(defaultPinnedTools)) {
      hasAppliedDefaultPin.current = true;
      return;
    }
    if (localStorage.getItem(LocalStorageKeys.PIN_MCP_) != null) {
      hasAppliedDefaultPin.current = true;
      return;
    }
    const pinnedByKeyword = defaultPinnedTools.includes(MCP_PIN_KEYWORD);
    /** Wait for servers before deciding so a configured server name isn't missed. */
    if (!pinnedByKeyword && servers.length === 0) {
      return;
    }
    hasAppliedDefaultPin.current = true;
    const shouldPin =
      pinnedByKeyword || servers.some((server) => defaultPinnedTools.includes(server.serverName));
    if (shouldPin !== isPinned) {
      setIsPinned(shouldPin);
    }
  }, [startupConfig, servers, isPinned, setIsPinned]);

  // Restore persisted selection into the submitted agent, then keep both views aligned.
  useEffect(() => {
    if (!serversReady) {
      return;
    }
    const usePreference = isNewConvo && Boolean(storageContextKey);
    let mcps = mcpValues;
    if (!usePreference && Array.isArray(ephemeralAgent?.mcp)) mcps = ephemeralAgent.mcp;
    if (Array.isArray(mcps)) {
      const activeMcps = mcps.filter((mcp) => configuredServers.has(mcp));
      if (!isEqual(activeMcps, mcpValues)) {
        setMCPValuesRaw(activeMcps);
      }
      if (!isEqual(ephemeralAgent?.mcp, activeMcps)) {
        setEphemeralAgent((prev) => {
          if (!usePreference && prev?.mcp !== undefined && !isEqual(prev.mcp, mcps)) return prev;
          return { ...prev, mcp: activeMcps };
        });
      }
    }
  }, [
    ephemeralAgent?.mcp,
    setEphemeralAgent,
    setMCPValuesRaw,
    configuredServers,
    mcpValues,
    serversReady,
    isNewConvo,
    storageContextKey,
  ]);

  // Write timestamp when MCP values change
  useEffect(() => {
    const mcpStorageKey = `${LocalStorageKeys.LAST_MCP_}${mcpAtomKey}`;
    if (mcpValues.length > 0) {
      try {
        setTimestamp(mcpStorageKey);
      } catch {
        return;
      }
    }
  }, [mcpValues, mcpAtomKey]);

  /** Stable memoized setter with dual-write to environment key */
  const setMCPValues = useCallback(
    (selection: string[] | ((current: string[]) => string[])) => {
      const value =
        typeof selection === 'function'
          ? selection(mcpStore.get(mcpValuesAtomFamily(mcpAtomKey)))
          : selection;
      if (!Array.isArray(value)) {
        return;
      }
      setMCPValuesRaw(value);
      setEphemeralAgent((prev) => {
        if (!isEqual(prev?.mcp, value)) {
          return { ...(prev ?? {}), mcp: value };
        }
        return prev;
      });
      // Dual-write to environment key for new conversation defaults
      if (storageContextKey) {
        if (mcpAtomKey !== storageContextKey)
          mcpStore.set(mcpValuesAtomFamily(storageContextKey), value);
        const envKey = `${LocalStorageKeys.LAST_MCP_}${storageContextKey}`;
        try {
          localStorage.setItem(envKey, JSON.stringify(value));
          setTimestamp(envKey);
        } catch {
          return;
        }
      }
    },
    [setMCPValuesRaw, setEphemeralAgent, storageContextKey, mcpStore, mcpAtomKey],
  );

  return {
    isPinned,
    mcpValues,
    setIsPinned,
    setMCPValues,
  };
}

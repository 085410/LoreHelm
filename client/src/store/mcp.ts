import { atom } from 'jotai';
import { atomFamily, atomWithStorage } from 'jotai/utils';
import { Constants, LocalStorageKeys } from '@lorehelm/data-provider';
import { createTabIsolatedStorage } from './jotai-utils';

/**
 * Tab-isolated storage for MCP values — prevents cross-tab sync so that
 * each tab's MCP server selections are independent (especially for new chats
 * which all share the same `LAST_MCP_new` localStorage key).
 */
const legacyMCPStorage = createTabIsolatedStorage<string[]>();
export const mcpTabIsolatedStorage: typeof legacyMCPStorage = {
  getItem(key, initialValue) {
    try {
      const raw = sessionStorage.getItem(key);
      const value: string[] =
        raw === null ? legacyMCPStorage.getItem(key, initialValue) : JSON.parse(raw);
      const valid =
        Array.isArray(value) && value.every((item) => typeof item === 'string')
          ? value
          : initialValue;
      sessionStorage.setItem(key, JSON.stringify(valid));
      return valid;
    } catch {
      return legacyMCPStorage.getItem(key, initialValue);
    }
  },
  setItem(key, value) {
    try {
      sessionStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* Storage may be unavailable. */
    }
    legacyMCPStorage.setItem(key, value);
  },
  removeItem(key) {
    try {
      sessionStorage.removeItem(key);
    } catch {
      /* Storage may be unavailable. */
    }
    legacyMCPStorage.removeItem(key);
  },
};

const preferencePrefix = 'lorehelm:last-mcp:';
const preferenceStorage: typeof legacyMCPStorage = {
  ...mcpTabIsolatedStorage,
  getItem(key, initialValue) {
    try {
      if (sessionStorage.getItem(key) === null && localStorage.getItem(key) === null) {
        const scope = key.slice(preferencePrefix.length);
        const legacyKey = `${LocalStorageKeys.LAST_MCP_}${scope}`;
        const legacyValue = localStorage.getItem(legacyKey);
        if (legacyValue !== null) {
          const parsed: string[] = JSON.parse(legacyValue);
          if (Array.isArray(parsed) && parsed.every((item) => typeof item === 'string'))
            return parsed;
        }
        return mcpTabIsolatedStorage.getItem(legacyKey, initialValue);
      }
    } catch {
      return initialValue;
    }
    return mcpTabIsolatedStorage.getItem(key, initialValue);
  },
};

/**
 * Creates a storage atom for MCP values per conversation
 * Uses atomFamily to create unique atoms for each conversation ID
 */
export const mcpValuesAtomFamily = atomFamily((conversationId: string | null) => {
  const key = conversationId ?? Constants.NEW_CONVO;
  const preference = key.includes(':');
  const storageKey = preference
    ? `${preferencePrefix}${key}`
    : `${LocalStorageKeys.LAST_MCP_}${key}`;

  return atomWithStorage<string[]>(
    storageKey,
    [],
    preference ? preferenceStorage : mcpTabIsolatedStorage,
    { getOnInit: true },
  );
});

/**
 * Global storage atom for MCP pinned state (shared across all conversations)
 */
export const mcpPinnedAtom = atomWithStorage<boolean>(LocalStorageKeys.PIN_MCP_, true, undefined, {
  getOnInit: true,
});

/**
 * Server initialization state - shared globally so chat dropdown and settings panel
 * both see the same OAuth/initialization state.
 *
 * This enables canceling OAuth from either location.
 */
export interface MCPServerInitState {
  isInitializing: boolean;
  isCancellable: boolean;
  oauthUrl: string | null;
  oauthStartTime: number | null;
}

const defaultServerInitState: MCPServerInitState = {
  isInitializing: false,
  isCancellable: false,
  oauthUrl: null,
  oauthStartTime: null,
};

/**
 * Global atom for MCP server initialization states.
 * Keyed by server name.
 */
export const mcpServerInitStatesAtom = atom<Record<string, MCPServerInitState>>({});

/**
 * Helper to get or create a server's init state
 */
export const getServerInitState = (
  states: Record<string, MCPServerInitState>,
  serverName: string,
): MCPServerInitState => {
  return states[serverName] || defaultServerInitState;
};

import { createContext, useContext } from 'react';

export const LayoutContext = createContext({
  immersive: false,
  setImmersive: (_value: boolean): void => {},
  historyOpen: false,
  setHistoryOpen: (_value: boolean): void => {},
});

export function useWorkspaceLayout() {
  return useContext(LayoutContext);
}

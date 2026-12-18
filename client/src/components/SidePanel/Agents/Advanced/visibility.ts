import { AgentCapabilities } from '@lorehelm/data-provider';

export function hasAgentAdvancedBuilderSettings(capabilities?: readonly string[]): boolean {
  if (capabilities == null || capabilities.length === 0) {
    return false;
  }

  return (
    capabilities.includes(AgentCapabilities.chain) ||
    capabilities.includes(AgentCapabilities.subagents)
  );
}

import type { TCapabilityToolOption } from '@lorehelm/data-provider';

export const capabilityToolIdentity = (
  tool: Pick<TCapabilityToolOption, 'providerKind' | 'providerId' | 'toolName'>,
): string => `${tool.providerKind}:${tool.providerId}:${encodeURIComponent(tool.toolName)}`;

export function refreshSelectedToolNames(
  selected: Iterable<TCapabilityToolOption>,
  current: readonly TCapabilityToolOption[],
): TCapabilityToolOption[] {
  const available = new Map(current.map((tool) => [capabilityToolIdentity(tool), tool]));
  return Array.from(selected, (tool) => {
    const live = available.get(capabilityToolIdentity(tool));
    if (
      !live ||
      live.providerStatus !== 'ACTIVE' ||
      live.currentFingerprint !== tool.currentFingerprint ||
      live.providerName === tool.providerName
    ) {
      return tool;
    }
    return { ...tool, providerName: live.providerName };
  });
}

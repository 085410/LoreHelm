type LaunchIndex = string | number;

const launches = new Map<LaunchIndex, number>();
const agentSelectionIntents = new Map<LaunchIndex, number>();

/** Starts a new client-side conversation launch without exposing the token to APIs. */
export function beginConversationLaunch(index: LaunchIndex): number {
  const next = (launches.get(index) ?? 0) + 1;
  launches.set(index, next);
  return next;
}

export function getConversationLaunch(index: LaunchIndex): number {
  return launches.get(index) ?? 0;
}

export function isConversationLaunchCurrent(index: LaunchIndex, launch: number): boolean {
  return getConversationLaunch(index) === launch;
}

/** Coordinates Agent detail/ACL responses across every directory component instance. */
export function beginAgentSelectionIntent(index: LaunchIndex): number {
  const next = (agentSelectionIntents.get(index) ?? 0) + 1;
  agentSelectionIntents.set(index, next);
  return next;
}

export function isAgentSelectionIntentCurrent(index: LaunchIndex, intent: number): boolean {
  return (agentSelectionIntents.get(index) ?? 0) === intent;
}

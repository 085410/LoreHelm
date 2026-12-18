type LoreHelmMessageLabelOptions = {
  agentName?: string | null;
  assistantName?: string | null;
  isAgentConversation: boolean;
  isAssistantConversation: boolean;
  storedSender?: string | null;
  assistantFallback: string;
  LoreHelmName: string;
};

/** Presentation-only label resolution; persisted sender/model identity remains unchanged. */
export function getLoreHelmMessageLabel({
  agentName,
  assistantName,
  isAgentConversation,
  isAssistantConversation,
  storedSender,
  assistantFallback,
  LoreHelmName,
}: LoreHelmMessageLabelOptions): string {
  if (agentName) {
    return agentName;
  }
  if (assistantName) {
    return assistantName;
  }
  if (isAgentConversation || isAssistantConversation) {
    return storedSender || assistantFallback;
  }
  return LoreHelmName;
}

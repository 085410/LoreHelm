import { ContentTypes, parseMCPToolKey } from '@lorehelm/data-provider';
import type { TMessage } from '@lorehelm/data-provider';
import { useLocalize } from '~/hooks';

export default function ToolSources({ message }: { message: TMessage }) {
  const localize = useLocalize();
  const execution = message.metadata?.businessSkillExecution as { status?: string } | undefined;
  if (execution?.status !== 'MCP_FALLBACK' || message.isCreatedByUser || message.error) return null;
  const tools = new Map<string, string>();
  for (const part of message.content ?? []) {
    if (part.type !== ContentTypes.TOOL_CALL) continue;
    const call = part.tool_call;
    if (!call || !('name' in call) || !('output' in call) || call.output == null) continue;
    const identity = parseMCPToolKey(call.name);
    if (identity) tools.set(call.name, `${identity.serverName} · ${identity.toolName}`);
  }
  if (!tools.size) return null;
  return (
    <div className="my-2 flex flex-wrap items-center gap-1.5 text-xs text-text-secondary">
      <span>{[localize('com_ui_mcp_source'), 'MCP'].join(' · ')}</span>
      {[...tools].map(([key, label]) => (
        <span key={key} className="rounded-md border border-border-light px-2 py-1" title={key}>
          {label}
        </span>
      ))}
    </div>
  );
}

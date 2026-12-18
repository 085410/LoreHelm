import type { TMCPEnablementServer } from '@lorehelm/data-provider';
import MCPToolAccordionItem from '~/components/Agents/MCPToolAccordionItem';
import EnableSwitch from '~/components/ui/EnableSwitch';
import { useLocalize } from '~/hooks';

export default function Tools({
  server,
  disabled,
  onToggle,
}: {
  server: TMCPEnablementServer;
  disabled: boolean;
  onToggle: (name: string, enabled: boolean) => void;
}) {
  const localize = useLocalize();

  if (server.discoveryStatus === 'unavailable') {
    return (
      <div className="lorehelm-surface-item rounded-xl border border-border-light p-8 text-center text-sm text-text-secondary">
        {localize('com_ui_mcp_tools_unavailable')}
      </div>
    );
  }

  if (server.tools.length === 0) {
    return (
      <div className="lorehelm-surface-item rounded-xl border border-border-light p-8 text-center text-sm text-text-secondary">
        {localize('com_ui_mcp_no_authorized_tools')}
      </div>
    );
  }

  return (
    <section className="space-y-3" aria-labelledby="authorized-mcp-tools-heading">
      <h2 id="authorized-mcp-tools-heading" className="font-semibold text-text-primary">
        {localize('com_ui_mcp_authorized_tools')}
      </h2>
      {server.tools.map((tool) => {
        return (
          <MCPToolAccordionItem
            key={tool.name}
            tool={tool}
            compact
            selectedTone="quiet"
            checked={tool.enabled}
            onCheckedChange={(enabled) => onToggle(tool.name, enabled)}
            control={
              <EnableSwitch
                checked={tool.enabled}
                disabled={disabled}
                onCheckedChange={(enabled) => onToggle(tool.name, enabled)}
                aria-label={`${tool.name} ${localize('com_ui_mcp_enable_tool')}`}
              />
            }
          />
        );
      })}
    </section>
  );
}

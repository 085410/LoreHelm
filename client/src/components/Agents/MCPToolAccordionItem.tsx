import { useId, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import type { ReactNode } from 'react';
import type { TMCPPermissionDiscoveredTool, TMCPToolInputSchema } from '@lorehelm/data-provider';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

function getSchemaType(schema: TMCPToolInputSchema | undefined, fallback: string): string {
  if (!schema) {
    return fallback;
  }

  if (typeof schema.type === 'string') {
    if (schema.type !== 'array') {
      return schema.type;
    }
    return `array<${getSchemaType(schema.items, fallback)}>`;
  }

  if (Array.isArray(schema.type) && schema.type.length > 0) {
    return schema.type.join(' | ');
  }

  const alternatives = [...(schema.oneOf ?? []), ...(schema.anyOf ?? [])];
  const alternativeTypes = [...new Set(alternatives.map((item) => getSchemaType(item, fallback)))];
  return alternativeTypes.length > 0 ? alternativeTypes.join(' | ') : fallback;
}

export function ToolParameters({
  inputSchema,
  muted = false,
  layout = 'row',
}: {
  inputSchema?: TMCPToolInputSchema;
  muted?: boolean;
  layout?: 'row' | 'stack';
}) {
  const localize = useLocalize();
  const secondaryTextClass = muted ? 'text-text-secondary opacity-50' : 'text-text-secondary';
  if (!inputSchema) {
    return (
      <p className={`text-xs ${secondaryTextClass}`}>
        {localize('com_ui_agent_mcp_tool_schema_unavailable')}
      </p>
    );
  }

  const properties = Object.entries(inputSchema.properties ?? {});
  if (properties.length === 0) {
    return (
      <p className={`text-xs ${secondaryTextClass}`}>
        {localize('com_ui_agent_mcp_tool_no_parameters')}
      </p>
    );
  }

  const required = new Set(inputSchema.required ?? []);
  const fallbackType = localize('com_ui_agent_mcp_tool_complex_type');
  if (layout === 'stack') {
    return (
      <dl className="space-y-2">
        {properties.map(([name, schema]) => (
          <div
            key={name}
            className={`min-w-0 rounded-lg border px-2.5 py-2 ${muted ? 'border-border-light bg-surface-secondary' : 'lorehelm-detail-inset'}`}
          >
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
              <dt
                className={`min-w-0 break-all font-mono text-sm font-semibold ${muted ? 'text-text-secondary opacity-50' : 'text-text-primary'}`}
              >
                {name}
              </dt>
              <dd className={`text-sm ${secondaryTextClass}`}>
                {getSchemaType(schema, fallbackType)}
              </dd>
              <dd
                className={`rounded-full px-1 py-px text-[10px] font-medium leading-4 ${secondaryTextClass} ${muted ? 'bg-surface-tertiary' : 'bg-white/80'}`}
              >
                {required.has(name)
                  ? localize('com_ui_agent_mcp_tool_required')
                  : localize('com_ui_agent_mcp_tool_optional')}
              </dd>
            </div>
            {schema.description ? (
              <dd className={`mt-1 text-sm leading-6 ${secondaryTextClass}`}>
                <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
                  {schema.description}
                </p>
              </dd>
            ) : null}
            {schema.enum && schema.enum.length > 0 ? (
              <dd className={`mt-1 text-sm ${secondaryTextClass}`}>
                <p className="break-words [overflow-wrap:anywhere]">
                  {localize('com_ui_agent_mcp_tool_enum_values', {
                    0: schema.enum.map(String).join(' / '),
                  })}
                </p>
              </dd>
            ) : null}
          </div>
        ))}
      </dl>
    );
  }

  return (
    <dl className="space-y-3">
      {properties.map(([name, schema]) => (
        <div
          key={name}
          className={`grid min-w-0 gap-x-4 gap-y-1 rounded-md px-3 py-2 md:grid-cols-[minmax(0,13rem)_minmax(0,7rem)_auto_minmax(0,1fr)] md:items-start ${muted ? 'bg-surface-secondary' : 'bg-surface-primary'}`}
        >
          <dt
            className={`min-w-0 break-all text-sm font-medium ${muted ? 'text-text-secondary opacity-50' : 'text-text-primary'}`}
          >
            {name}
          </dt>
          <dd className={`min-w-0 break-words text-xs ${secondaryTextClass}`}>
            {getSchemaType(schema, fallbackType)}
          </dd>
          <dd className={`text-xs font-medium ${secondaryTextClass}`}>
            {required.has(name)
              ? localize('com_ui_agent_mcp_tool_required')
              : localize('com_ui_agent_mcp_tool_optional')}
          </dd>
          <dd className={`min-w-0 space-y-1 text-xs ${secondaryTextClass}`}>
            {schema.description ? (
              <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
                {schema.description}
              </p>
            ) : null}
            {schema.enum && schema.enum.length > 0 ? (
              <p className="break-words [overflow-wrap:anywhere]">
                {localize('com_ui_agent_mcp_tool_enum_values', {
                  0: schema.enum.map(String).join(' / '),
                })}
              </p>
            ) : null}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export default function MCPToolAccordionItem({
  tool,
  checked,
  onCheckedChange,
  control,
  metadata,
  testId = 'mcp-tool-item',
  muted = false,
  compact = false,
  dense = false,
  selectedTone = 'contrast',
}: {
  tool: TMCPPermissionDiscoveredTool;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  control?: ReactNode;
  /** Always-visible metadata rendered below the selectable tool header. */
  metadata?: ReactNode;
  testId?: string;
  /** Keeps metadata browsing available while visually marking permission controls as inactive. */
  muted?: boolean;
  /** Uses a quieter description treatment in dense management lists. */
  compact?: boolean;
  /** Tightens padding for official-assistant authoring lists. */
  dense?: boolean;
  /** Softer selected chrome for MCP Center enablement lists. */
  selectedTone?: 'contrast' | 'quiet';
}) {
  const localize = useLocalize();
  const [expanded, setExpanded] = useState(false);
  const headerId = useId();
  const detailsId = useId();
  const selectedClass =
    selectedTone === 'quiet'
      ? 'lorehelm-accent-selected-tool-quiet'
      : 'lorehelm-accent-selected-tool';
  let interactionClass = 'border-border-light bg-surface-primary';
  if (muted) {
    interactionClass = 'border-border-light/60 bg-surface-tertiary/60';
  } else if (checked) {
    interactionClass = selectedClass;
  }

  return (
    <div
      data-testid={testId}
      className={cn(
        'w-full min-w-0 overflow-x-hidden rounded-lg border transition-colors',
        dense ? 'px-2 py-1.5' : 'px-3 py-2',
        interactionClass,
      )}
    >
      <div
        data-testid="mcp-tool-header"
        className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-3"
      >
        <button
          id={headerId}
          type="button"
          className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-start gap-1.5 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring-primary"
          aria-expanded={expanded}
          aria-controls={detailsId}
          aria-label={localize(
            expanded
              ? 'com_ui_agent_mcp_tool_collapse_details'
              : 'com_ui_agent_mcp_tool_expand_details',
            { 0: tool.name },
          )}
          onClick={() => setExpanded((current) => !current)}
        >
          <span className="mt-0.5 block shrink-0">
            {expanded ? (
              <ChevronDown
                className={`size-4 ${muted ? 'text-text-secondary opacity-50' : ''}`}
                aria-hidden="true"
              />
            ) : (
              <ChevronRight
                className={`size-4 ${muted ? 'text-text-secondary opacity-50' : ''}`}
                aria-hidden="true"
              />
            )}
          </span>
          <span className="block min-w-0">
            <span
              className={`block truncate text-sm font-semibold ${muted ? 'text-text-secondary opacity-50' : 'text-text-primary'}`}
            >
              {tool.name}
            </span>
            {tool.description ? (
              <span
                className={`mt-0.5 block truncate font-normal ${compact ? 'text-[11px] leading-4' : 'text-xs leading-5'} ${muted ? 'text-text-secondary opacity-50' : 'text-text-secondary'}`}
              >
                {tool.description}
              </span>
            ) : null}
          </span>
        </button>
        {control ?? (
          <input
            type="checkbox"
            className="lorehelm-accent-checkbox mt-1 size-4 shrink-0"
            checked={checked}
            aria-label={localize('com_ui_agent_mcp_tool_select', { 0: tool.name })}
            onChange={(event) => onCheckedChange(event.target.checked)}
          />
        )}
      </div>

      {metadata ? <div className="min-w-0 px-6">{metadata}</div> : null}

      {expanded ? (
        <div
          id={detailsId}
          role="region"
          aria-labelledby={headerId}
          className="mt-3 w-full min-w-0 space-y-4 border-t border-border-light px-2 pb-2 pt-3"
        >
          {tool.description ? (
            <section>
              <h4
                className={`text-xs font-semibold ${muted ? 'text-text-secondary opacity-50' : 'text-text-primary'}`}
              >
                {localize('com_ui_agent_mcp_tool_description')}
              </h4>
              <p
                className={`${compact ? 'mt-1.5 text-[11px] leading-4' : 'mt-1 text-xs'} whitespace-pre-wrap break-words [overflow-wrap:anywhere] ${muted ? 'text-text-secondary opacity-50' : 'text-text-secondary'}`}
              >
                {tool.description}
              </p>
            </section>
          ) : null}
          <section>
            <h4
              className={`mb-2 text-xs font-semibold ${muted ? 'text-text-secondary opacity-50' : 'text-text-primary'}`}
            >
              {localize('com_ui_agent_mcp_tool_input_parameters')}
            </h4>
            <ToolParameters inputSchema={tool.inputSchema} muted={muted} />
          </section>
        </div>
      ) : null}
    </div>
  );
}

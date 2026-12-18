import { useState } from 'react';
import { z } from 'zod';
import {
  Button,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@lorehelm/client';
import { workflowValueSchema } from '@lorehelm/data-provider';
import type { WorkflowNode } from '@lorehelm/data-provider';
import { useWorkflowDomainQuery, useWorkflowDomainsQuery } from '~/data-provider';
import AutoResizeTextarea from '~/components/ui/AutoResizeTextarea';
import { useLocalize } from '~/hooks';

type DomainNode = Extract<WorkflowNode, { type: 'domain' }>;
const requirements = z.array(z.object({ key: z.string() }).passthrough());
const resourcesSchema = z.array(
  z
    .object({
      resourceKey: z.string(),
      name: z.string(),
      content: z.string(),
      status: z.string(),
      requiredCapabilities: requirements.optional(),
    })
    .passthrough(),
);
const toolsSchema = z.array(
  z
    .object({
      mappingId: z.string(),
      capabilityKey: z.string(),
      toolName: z.string(),
      providerId: z.string(),
    })
    .passthrough(),
);
const toggle = (values: string[], value: string, checked: boolean) =>
  checked ? [...new Set([...values, value])] : values.filter((item) => item !== value);

export default function Domain({
  node,
  onChange,
  onValidityChange,
}: {
  node: DomainNode;
  onChange: (node: DomainNode) => void;
  onValidityChange: (invalid: boolean) => void;
}) {
  const localize = useLocalize();
  const [scope, setScope] = useState<'TENANT' | 'PLATFORM'>('TENANT');
  const [parameters, setParameters] = useState(JSON.stringify(node.config.parameters, null, 2));
  const [invalid, setInvalid] = useState(false);
  const catalog = useWorkflowDomainsQuery(scope);
  const detail = useWorkflowDomainQuery(node.config.skillId, scope);
  const source = detail.data?.domain;
  const resourceResult = resourcesSchema.safeParse(source?.resources);
  const resources = resourceResult.success ? resourceResult.data : [];
  const baseRequirements = requirements.safeParse(source?.capabilities);
  const toolResult = toolsSchema.safeParse(source?.toolRefs);
  const tools = toolResult.success ? toolResult.data : [];
  const capabilities = new Set(
    (baseRequirements.success ? baseRequirements.data : []).map(({ key }) => key),
  );
  for (const resource of resources) {
    if (!node.config.resourceKeys.includes(resource.resourceKey)) continue;
    for (const requirement of resource.requiredCapabilities ?? [])
      capabilities.add(requirement.key);
  }
  const current = Boolean(source && source.revisionId === node.config.revisionId);
  const change = (patch: Partial<DomainNode['config']>) =>
    onChange({ ...node, config: { ...node.config, ...patch, snapshotDigest: undefined } });
  const selectRevision = (skillId: string, revisionId: string) =>
    change({ skillId, revisionId, resourceKeys: [], capabilityKeys: [], mappingIds: [] });

  return (
    <div className="space-y-4">
      <p className="text-xs leading-6 text-text-secondary">
        {localize('com_ui_workflow_domain_help')}
      </p>
      <label className="block space-y-1.5 text-sm">
        <span>{localize('com_ui_workflow_domain_scope')}</span>
        <Select
          value={scope}
          onValueChange={(value) => {
            if (value === 'TENANT' || value === 'PLATFORM') setScope(value);
          }}
        >
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
          <SelectContent className="rateweave-editor">
            <SelectItem value="TENANT">
              {localize('com_ui_business_skills_scope_tenant')}
            </SelectItem>
            <SelectItem value="PLATFORM">
              {localize('com_ui_business_skills_scope_platform')}
            </SelectItem>
          </SelectContent>
        </Select>
      </label>
      {catalog.isError || detail.isError ? (
        <p role="alert" className="text-xs leading-6">
          {localize('com_ui_workflow_domain_access')}
        </p>
      ) : null}
      <label className="block space-y-1.5 text-sm">
        <span>{localize('com_ui_workflow_domain_source')}</span>
        <Select
          value={node.config.skillId}
          disabled={catalog.isError}
          onValueChange={(id) => {
            const selected = catalog.data?.domains.find((domain) => domain.skillId === id);
            if (selected) selectRevision(id, selected.revisionId);
          }}
        >
          <SelectTrigger>
            <SelectValue placeholder={localize('com_ui_workflow_domain_choose')} />
          </SelectTrigger>
          <SelectContent className="rateweave-editor">
            {catalog.data?.domains.map((domain) => (
              <SelectItem key={domain.skillId} value={domain.skillId}>
                {domain.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </label>
      {node.config.revisionId ? (
        <p className="break-all font-mono text-[10px] text-text-secondary">
          {localize('com_ui_workflow_domain_revision')}: {node.config.revisionId}
        </p>
      ) : null}
      {source && !current ? (
        <div className="space-y-2 rounded-lg border border-border-light p-3 text-xs">
          <p className="leading-5">{localize('com_ui_workflow_domain_revision_changed')}</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => selectRevision(source.skillId, source.revisionId)}
          >
            {localize('com_ui_workflow_domain_use_latest')}
          </Button>
        </div>
      ) : null}
      {current ? (
        <>
          <label className="flex items-start gap-2 text-sm">
            <input
              className="lorehelm-accent-checkbox mt-0.5 size-4"
              type="checkbox"
              checked={node.config.includeInstructions}
              onChange={(event) => change({ includeInstructions: event.target.checked })}
            />
            <span>{localize('com_ui_workflow_domain_include_instructions')}</span>
          </label>
          <details className="rounded-lg border border-border-light p-3 text-xs">
            <summary className="cursor-pointer">
              {localize('com_ui_workflow_domain_preview')}
            </summary>
            <pre className="mt-3 max-h-48 overflow-auto whitespace-pre-wrap break-words font-sans leading-6">
              {source?.instructions}
            </pre>
          </details>
          <fieldset className="space-y-3">
            <legend className="mb-2 text-sm font-medium">
              {localize('com_ui_workflow_domain_resources')}
            </legend>
            {resources.map((resource) => (
              <div className="rounded-lg border border-border-light p-3" key={resource.resourceKey}>
                <label className="flex items-start gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="lorehelm-accent-checkbox mt-0.5 size-4"
                    disabled={resource.status !== 'ACTIVE'}
                    checked={node.config.resourceKeys.includes(resource.resourceKey)}
                    onChange={(event) =>
                      change({
                        resourceKeys: toggle(
                          node.config.resourceKeys,
                          resource.resourceKey,
                          event.target.checked,
                        ),
                      })
                    }
                  />
                  <span className="min-w-0 break-words">
                    {resource.name}
                    <span className="block text-[10px] text-text-secondary">
                      {resource.resourceKey}
                    </span>
                  </span>
                </label>
                <details className="mt-2 text-xs text-text-secondary">
                  <summary className="cursor-pointer">
                    {localize('com_ui_workflow_domain_resource_preview')}
                  </summary>
                  <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-words font-sans leading-5">
                    {resource.content}
                  </pre>
                </details>
              </div>
            ))}
          </fieldset>
          <fieldset className="space-y-2">
            <legend className="mb-2 text-sm font-medium">
              {localize('com_ui_workflow_domain_capabilities')}
            </legend>
            {Array.from(capabilities).map((key) => (
              <label key={key} className="flex items-start gap-2 text-xs">
                <input
                  type="checkbox"
                  className="lorehelm-accent-checkbox size-4"
                  checked={node.config.capabilityKeys.includes(key)}
                  onChange={(event) =>
                    change({
                      capabilityKeys: toggle(node.config.capabilityKeys, key, event.target.checked),
                    })
                  }
                />
                <span className="break-all">{key}</span>
              </label>
            ))}
          </fieldset>
          <fieldset className="space-y-2">
            <legend className="mb-2 text-sm font-medium">
              {localize('com_ui_workflow_domain_tools')}
            </legend>
            {tools
              .filter((tool) => node.config.capabilityKeys.includes(tool.capabilityKey))
              .map((tool) => (
                <label key={tool.mappingId} className="flex items-start gap-2 text-xs">
                  <input
                    type="checkbox"
                    className="lorehelm-accent-checkbox size-4"
                    checked={node.config.mappingIds.includes(tool.mappingId)}
                    onChange={(event) =>
                      change({
                        mappingIds: toggle(
                          node.config.mappingIds,
                          tool.mappingId,
                          event.target.checked,
                        ),
                      })
                    }
                  />
                  <span className="min-w-0 break-all">
                    {tool.toolName}
                    <span className="block text-[10px] text-text-secondary">
                      {tool.capabilityKey}
                    </span>
                  </span>
                </label>
              ))}
          </fieldset>
        </>
      ) : null}
      <label className="block space-y-1.5 text-sm">
        <span>{localize('com_ui_workflow_domain_parameters')}</span>
        <AutoResizeTextarea
          rows={4}
          className="w-full rounded-lg border border-border-light bg-surface-primary p-3 font-mono text-xs"
          aria-invalid={invalid}
          value={parameters}
          onChange={(event) => {
            setParameters(event.target.value);
            try {
              const result = z
                .record(workflowValueSchema)
                .safeParse(JSON.parse(event.target.value));
              setInvalid(!result.success);
              onValidityChange(!result.success);
              if (result.success) change({ parameters: result.data });
            } catch {
              setInvalid(true);
              onValidityChange(true);
            }
          }}
        />
      </label>
      {invalid ? (
        <p role="alert" className="text-xs">
          {localize('com_ui_workflow_domain_parameters_invalid')}
        </p>
      ) : null}
    </div>
  );
}

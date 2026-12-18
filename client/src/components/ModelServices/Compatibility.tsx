import { useId, useState } from 'react';
import { ChevronDown, SlidersHorizontal } from 'lucide-react';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@lorehelm/client';
import { modelCapabilityKeys } from '@lorehelm/data-provider';
import type {
  TModelAPIProtocol,
  TModelMetadata,
  TModelServiceModelSettings,
} from '@lorehelm/data-provider';
import type { TranslationKeys } from '~/hooks';
import { cn } from '~/utils';
import {
  capabilityColors,
  capabilityIcons,
  capabilityLabels,
  metadataSourceLabels,
} from './metadata';
import useModelServiceLocalize from './localize';

export type CompatibilityDraft = Pick<
  TModelServiceModelSettings,
  'capabilityOverrides' | 'modelIdentity' | 'requestProtocol' | 'reasoningReplay'
>;

export const protocolLabels: Record<TModelAPIProtocol, TranslationKeys> = {
  'chat-completions': 'com_ui_model_protocol_chat_completions',
  responses: 'com_ui_model_protocol_responses',
  anthropic: 'com_ui_model_protocol_anthropic',
  gemini: 'com_ui_model_protocol_gemini',
};

const triggerClass = 'h-10 rounded-xl border-border-light bg-surface-primary text-sm shadow-sm';
const contentClass =
  'model-settings-select-content z-[1000] rounded-xl border-border-light bg-surface-primary p-1 text-text-primary shadow-xl';

export default function ModelCompatibility({
  draft,
  metadata,
  disabled,
  onChange,
}: {
  draft: CompatibilityDraft;
  metadata?: TModelMetadata;
  disabled: boolean;
  onChange: (draft: CompatibilityDraft) => void;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const localize = useModelServiceLocalize();
  const protocol = draft.requestProtocol ?? 'auto';
  const automaticProtocol =
    (['chat-completions', 'responses', 'anthropic', 'gemini'] as const).find((value) =>
      metadata?.protocols?.supported.includes(value),
    ) ?? 'chat-completions';
  const currentProtocol = protocol !== 'auto' ? protocol : automaticProtocol;
  return (
    <details
      open={open}
      className="group rounded-xl border border-border-light bg-surface-secondary"
    >
      <summary
        aria-expanded={open}
        onClick={(event) => {
          event.preventDefault();
          setOpen(!open);
        }}
        className="flex cursor-pointer list-none items-center gap-2.5 px-4 py-3.5 text-sm font-semibold [&::-webkit-details-marker]:hidden"
      >
        <SlidersHorizontal className="size-4 text-text-secondary" aria-hidden="true" />
        {localize('com_ui_model_compatibility')}
        <ChevronDown
          className="ml-auto size-4 text-text-tertiary transition-transform group-open:rotate-180"
          aria-hidden="true"
        />
      </summary>
      {open ? (
        <div className="space-y-5 border-t border-border-light p-4">
          <p className="text-xs leading-5 text-text-secondary">
            {localize('com_ui_model_compatibility_help')}
          </p>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {modelCapabilityKeys.map((key) => {
              const feature = metadata?.capabilities[key];
              const authoritativeNegative =
                feature?.supported === false && ['API', 'PROFILE'].includes(feature.source);
              const value = draft.capabilityOverrides?.[key];
              const selected = value === undefined ? 'auto' : String(value);
              const Icon = capabilityIcons[key];
              return (
                <div key={key} className="space-y-2">
                  <label
                    htmlFor={`${id}-${key}`}
                    className="flex items-center gap-2 text-[13px] font-medium text-text-secondary"
                  >
                    <span
                      className={cn(
                        'inline-flex size-6 items-center justify-center rounded-lg',
                        capabilityColors[key],
                      )}
                    >
                      <Icon className="size-3.5" aria-hidden="true" />
                    </span>
                    {localize(capabilityLabels[key])}
                  </label>
                  <Select
                    value={selected}
                    disabled={disabled}
                    onValueChange={(next) => {
                      const overrides = { ...draft.capabilityOverrides };
                      if (next === 'auto') delete overrides[key];
                      else overrides[key] = next === 'true';
                      onChange({ ...draft, capabilityOverrides: overrides });
                    }}
                  >
                    <SelectTrigger id={`${id}-${key}`} className={triggerClass}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent className={contentClass}>
                      <SelectItem value="auto">
                        {localize('com_ui_model_capability_auto')}
                      </SelectItem>
                      <SelectItem value="true" disabled={authoritativeNegative}>
                        {localize('com_ui_model_capability_supported')}
                      </SelectItem>
                      <SelectItem value="false">
                        {localize('com_ui_model_capability_unsupported')}
                      </SelectItem>
                    </SelectContent>
                  </Select>
                  <p className="text-[11px] leading-4 text-text-tertiary">
                    {feature
                      ? localize(
                          feature.supported
                            ? 'com_ui_model_capability_auto_supported'
                            : 'com_ui_model_capability_auto_unsupported',
                          { source: localize(metadataSourceLabels[feature.source]) },
                        )
                      : localize('com_ui_model_capability_auto_unknown')}
                  </p>
                  {feature?.reference ? (
                    <a
                      href={feature.reference}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-[11px] text-text-secondary underline underline-offset-2"
                    >
                      {localize('com_ui_model_metadata_reference')}
                    </a>
                  ) : null}
                  {authoritativeNegative ? (
                    <p className="text-[11px] leading-4 text-text-secondary">
                      {localize('com_ui_model_capability_upstream_limit')}
                    </p>
                  ) : null}
                </div>
              );
            })}
          </div>
          <p className="text-xs leading-5 text-text-tertiary">
            {localize('com_ui_model_capability_manual_help')}
          </p>
          <div className="space-y-2 border-t border-border-light pt-4">
            <label
              htmlFor={`${id}-identity`}
              className="text-[13px] font-medium text-text-secondary"
            >
              {localize('com_ui_model_identity')}
            </label>
            <input
              id={`${id}-identity`}
              value={draft.modelIdentity ?? ''}
              onChange={(event) => onChange({ ...draft, modelIdentity: event.target.value })}
              disabled={disabled}
              placeholder={localize('com_ui_model_identity_placeholder')}
              autoComplete="off"
              maxLength={256}
              className="h-10 w-full rounded-xl border border-border-light bg-surface-primary px-3 text-sm shadow-sm placeholder:text-text-tertiary focus:border-border-medium focus:outline-none disabled:opacity-50"
            />
            <p className="text-xs leading-5 text-text-tertiary">
              {localize('com_ui_model_identity_help')}
            </p>
            {metadata?.modelIdentity ? (
              <p className="break-all text-xs leading-5 text-text-secondary">
                {localize('com_ui_model_identity_detected', {
                  model: metadata.modelIdentity.value,
                  source: localize(metadataSourceLabels[metadata.modelIdentity.source]),
                })}
              </p>
            ) : null}
          </div>
          <div className="space-y-2">
            <label
              htmlFor={`${id}-protocol`}
              className="text-[13px] font-medium text-text-secondary"
            >
              {localize('com_ui_model_request_protocol')}
            </label>
            <Select
              value={protocol}
              disabled={disabled}
              onValueChange={(value) =>
                onChange({
                  ...draft,
                  requestProtocol: value as CompatibilityDraft['requestProtocol'],
                })
              }
            >
              <SelectTrigger id={`${id}-protocol`} className={triggerClass}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent className={contentClass}>
                <SelectItem value="auto">{localize('com_ui_model_protocol_auto')}</SelectItem>
                {Object.entries(protocolLabels).map(([value, label]) => (
                  <SelectItem
                    key={value}
                    value={value}
                    disabled={
                      value === 'gemini' ||
                      Boolean(
                        metadata?.protocols &&
                          !metadata.protocols.supported.includes(value as TModelAPIProtocol),
                      )
                    }
                  >
                    {localize(label)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs leading-5 text-text-secondary">
              {localize('com_ui_model_protocol_current', {
                protocol: localize(protocolLabels[currentProtocol]),
              })}
            </p>
            {metadata?.protocols ? (
              <p className="text-xs leading-5 text-text-tertiary">
                {localize('com_ui_model_protocol_declared', {
                  protocols: metadata.protocols.supported
                    .map((value) => localize(protocolLabels[value]))
                    .join(' / '),
                  source: localize(metadataSourceLabels[metadata.protocols.source]),
                })}
              </p>
            ) : (
              <p className="text-xs leading-5 text-text-tertiary">
                {localize('com_ui_model_protocol_unconfirmed')}
              </p>
            )}
            {metadata?.protocols?.reference ? (
              <a
                href={metadata.protocols.reference}
                target="_blank"
                rel="noopener noreferrer"
                className="text-xs text-text-secondary underline underline-offset-2"
              >
                {localize('com_ui_model_metadata_reference')}
              </a>
            ) : null}
            {currentProtocol === 'gemini' || metadata?.protocols?.supported.includes('gemini') ? (
              <p role="status" className="text-xs leading-5 text-text-secondary">
                {localize('com_ui_model_protocol_unavailable')}
              </p>
            ) : null}
            <p className="text-xs leading-5 text-text-tertiary">
              {localize('com_ui_model_protocol_help')}
            </p>
          </div>
          <div className="space-y-2">
            <label
              htmlFor={`${id}-reasoning-replay`}
              className="text-[13px] font-medium text-text-secondary"
            >
              {localize('com_ui_model_reasoning_replay')}
            </label>
            <Select
              value={draft.reasoningReplay ?? 'auto'}
              disabled={disabled}
              onValueChange={(value) =>
                onChange({
                  ...draft,
                  reasoningReplay: value as CompatibilityDraft['reasoningReplay'],
                })
              }
            >
              <SelectTrigger id={`${id}-reasoning-replay`} className={triggerClass}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent className={contentClass}>
                {['auto', 'enabled', 'disabled'].map((value) => (
                  <SelectItem key={value} value={value}>
                    {localize(`com_ui_model_reasoning_${value}` as TranslationKeys)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs leading-5 text-text-tertiary">
              {localize('com_ui_model_reasoning_help')}
            </p>
          </div>
        </div>
      ) : null}
    </details>
  );
}

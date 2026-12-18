import { useFormContext } from 'react-hook-form';
import { Input, Label } from '@lorehelm/client';
import { MCP_SERVICE_NAME_PATTERN, MCPServiceIdentifierSchema } from '@lorehelm/data-provider';
import type { MCPServerFormData } from '../hooks/useMCPServerForm';
import MCPServiceIconField from '~/components/MCP/MCPServiceIconField';
import AutoResizeTextarea from '~/components/ui/AutoResizeTextarea';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

export default function BasicInfoSection({
  isEditMode,
  onUploadingChange,
}: {
  isEditMode: boolean;
  onUploadingChange?: (uploading: boolean) => void;
}) {
  const localize = useLocalize();
  const {
    register,
    watch,
    setValue,
    formState: { errors },
  } = useFormContext<MCPServerFormData>();

  const iconValue = watch('icon');
  const titleRegistration = register('title', {
    required: localize('com_ui_field_required'),
    maxLength: { value: 160, message: localize('com_ui_mcp_title_invalid') },
    pattern: {
      value: MCP_SERVICE_NAME_PATTERN,
      message: localize('com_ui_mcp_title_invalid'),
    },
    validate: (value) => Boolean(value.trim()) || localize('com_ui_field_required'),
  });

  return (
    <div className="space-y-3">
      {/* Icon + Name row */}
      <div className="flex flex-col gap-5 lg:flex-row lg:items-start">
        <div className="shrink-0 lg:pt-6">
          <MCPServiceIconField
            value={iconValue}
            onChange={(url) => setValue('icon', url, { shouldDirty: true })}
            onUploadingChange={onUploadingChange}
          />
        </div>
        <div className="grid min-w-0 flex-1 grid-cols-[repeat(auto-fit,minmax(min(100%,15rem),1fr))] gap-4">
          <div className="min-w-0 space-y-1.5">
            <Label htmlFor="mcp-title" className="text-sm font-medium">
              {localize('com_ui_name')}{' '}
              <span aria-hidden="true" className="ml-0.5 text-red-500">
                *
              </span>
              <span className="sr-only">{localize('com_ui_field_required')}</span>
            </Label>
            <Input
              id="mcp-title"
              aria-label={localize('com_ui_name')}
              autoComplete="off"
              placeholder={localize('com_agents_mcp_name_placeholder')}
              aria-invalid={errors.title ? 'true' : 'false'}
              aria-describedby={errors.title ? 'mcp-title-error' : undefined}
              {...titleRegistration}
              className={cn(errors.title && 'border-border-destructive')}
            />
            {errors.title && (
              <p id="mcp-title-error" role="alert" className="text-xs text-red-700">
                {errors.title.message}
              </p>
            )}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="mcp-server-identifier" className="text-sm font-medium">
              {localize('com_ui_mcp_service_identifier')}
              {!isEditMode && (
                <span aria-hidden="true" className="ml-0.5 text-red-500">
                  *
                </span>
              )}
            </Label>
            <Input
              id="mcp-server-identifier"
              readOnly={isEditMode}
              aria-required={!isEditMode}
              autoComplete="off"
              placeholder="rate-xx-xx"
              aria-invalid={errors.serverName ? 'true' : 'false'}
              aria-describedby="mcp-server-identifier-hint"
              {...register('serverName', {
                validate: (value) =>
                  isEditMode ||
                  MCPServiceIdentifierSchema.safeParse(value).success ||
                  localize('com_ui_mcp_service_identifier_invalid'),
              })}
              className={cn(
                'font-mono text-xs read-only:cursor-default read-only:bg-surface-secondary read-only:text-text-secondary',
                errors.serverName && 'border-border-destructive',
              )}
            />
            <p id="mcp-server-identifier-hint" className="text-xs leading-5 text-text-secondary">
              {localize(
                isEditMode
                  ? 'com_ui_mcp_service_identifier_immutable'
                  : 'com_ui_mcp_service_identifier_create_hint',
              )}
            </p>
            {errors.serverName && (
              <p role="alert" className="text-xs text-red-700">
                {errors.serverName.message}
              </p>
            )}
          </div>
        </div>
      </div>

      {/* Description */}
      <div className="space-y-1.5">
        <Label htmlFor="mcp-description" className="text-sm font-medium">
          {localize('com_ui_description')}{' '}
          <span className="text-xs text-text-secondary">{localize('com_ui_optional')}</span>
        </Label>
        <AutoResizeTextarea
          id="mcp-description"
          rows={3}
          sizingValue={watch('description')}
          className="lorehelm-quiet-textarea w-full rounded-lg border border-border-light bg-transparent px-3 py-2 text-sm placeholder:text-muted-foreground"
          placeholder={localize('com_ui_mcp_description_placeholder')}
          {...register('description')}
        />
        <p className="text-xs leading-5 text-text-secondary">
          {localize('com_ui_mcp_description_hint')}
        </p>
      </div>
    </div>
  );
}

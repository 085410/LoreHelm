import { useFormContext, useWatch } from 'react-hook-form';
import { Input, Label } from '@lorehelm/client';
import { useLocalize } from '~/hooks';
import MCPNetworkAccessHint from '~/components/MCP/Network';
import { cn } from '~/utils';
import { isValidUrl, normalizeUrl } from '../utils/urlUtils';
import type { MCPServerFormData } from '../hooks/useMCPServerForm';

export default function ConnectionSection() {
  const localize = useLocalize();
  const {
    control,
    register,
    formState: { errors },
  } = useFormContext<MCPServerFormData>();
  const url = useWatch({ control, name: 'url' });

  const urlRegistration = register('url', {
    required: localize('com_ui_field_required'),
    validate: (value) => {
      const normalized = normalizeUrl(value);
      return isValidUrl(normalized) || localize('com_ui_mcp_invalid_url');
    },
  });

  return (
    <div className="space-y-1.5">
      <Label htmlFor="url" className="text-sm font-medium">
        {localize('com_ui_mcp_endpoint_url')}{' '}
        <span aria-hidden="true" className="ml-0.5 text-red-500">
          *
        </span>
        <span className="sr-only">{localize('com_ui_field_required')}</span>
      </Label>
      <Input
        id="url"
        aria-label={localize('com_ui_mcp_endpoint_url')}
        type="url"
        autoComplete="off"
        placeholder={localize('com_ui_mcp_server_url_placeholder')}
        aria-invalid={errors.url ? 'true' : 'false'}
        aria-describedby={errors.url ? 'url-error' : undefined}
        {...urlRegistration}
        className={cn(errors.url && 'border-border-destructive')}
      />
      {errors.url && (
        <p id="url-error" role="alert" className="text-xs text-text-destructive">
          {errors.url.message}
        </p>
      )}
      <MCPNetworkAccessHint url={url} />
    </div>
  );
}

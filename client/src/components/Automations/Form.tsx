import { v4 } from 'uuid';
import { useRef, useState } from 'react';
import { Check, Paperclip, Plus, X } from 'lucide-react';
import {
  Button,
  OGDialog,
  OGDialogTemplate,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@lorehelm/client';
import { PermissionTypes, Permissions } from '@lorehelm/data-provider';
import type {
  AutomationInput,
  AutomationSchedule,
  TFileUpload,
  WorkflowModel,
} from '@lorehelm/data-provider';
import { useMCPEnablementQuery, useUploadFileMutation } from '~/data-provider';
import { useHasAccess, useLocalize } from '~/hooks';
import ModelConfig from '~/components/BusinessSkills/Workflows/ModelConfig';
import Card from '~/components/MCP/Center/Card';
import { getMCPServerName, sortMCPServersForDisplay } from '~/components/MCP/Center/utils';
import ResourceCardBackdrop from '~/components/ui/ResourceCardBackdrop';

const frequencies = ['hourly', 'daily', 'weekly'] as const;
const weekdayLabels = [
  'com_ui_automations_sunday',
  'com_ui_automations_monday',
  'com_ui_automations_tuesday',
  'com_ui_automations_wednesday',
  'com_ui_automations_thursday',
  'com_ui_automations_friday',
  'com_ui_automations_saturday',
] as const;
const platforms = [
  ['com_ui_automations_platform_lorehelm', '/assets/lorehelm-logo.png', true],
  ['com_ui_automations_platform_qq', '/assets/automations/qq.webp', false],
  ['com_ui_automations_platform_dingtalk', '/assets/automations/dingtalk.webp', false],
  ['com_ui_automations_platform_wechat', '/assets/automations/wechat.webp', false],
] as const;

export default function Form({
  busy,
  error,
  onClose,
  onSave,
}: {
  busy: boolean;
  error?: string;
  onClose: () => void;
  onSave: (input: AutomationInput) => void;
}) {
  const localize = useLocalize();
  const [description, setDescription] = useState('');
  const [frequency, setFrequency] = useState<AutomationSchedule['frequency']>('daily');
  const [weekday, setWeekday] = useState('1');
  const [hour, setHour] = useState('9');
  const [model, setModel] = useState<WorkflowModel>();
  const [serverIds, setServerIds] = useState<string[]>([]);
  const [files, setFiles] = useState<TFileUpload[]>([]);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const upload = useUploadFileMutation();
  const canUseMCP = useHasAccess({
    permissionType: PermissionTypes.MCP_SERVERS,
    permission: Permissions.USE,
  });
  const inventory = useMCPEnablementQuery({ enabled: canUseMCP });
  const unnamed = localize('com_ui_mcp_server_not_available');
  const available = sortMCPServersForDisplay(
    (inventory.data?.servers ?? []).filter(
      (server) =>
        server.serverEnabled &&
        server.discoveryStatus === 'ready' &&
        server.healthStatus !== 'UNAVAILABLE' &&
        server.tools.some((tool) => tool.enabled),
    ),
    unnamed,
  );
  let schedule: AutomationSchedule = { frequency: 'hourly' };
  if (frequency === 'daily') schedule = { frequency, hour: Number(hour) };
  if (frequency === 'weekly')
    schedule = { frequency, hour: Number(hour), weekday: Number(weekday) };
  const filesHelp = model ? 'com_ui_automations_files_help' : 'com_ui_automations_files_model';

  const attach = async (incoming: FileList) => {
    if (!model || uploading) return;
    setUploading(true);
    setUploadError(incoming.length + files.length > 10);
    try {
      for (const file of [...incoming].slice(0, 10 - files.length)) {
        const form = new FormData();
        form.append('endpoint', model.provider);
        form.append('file_id', v4());
        form.append('file', file, encodeURIComponent(file.name));
        form.append('message_file', 'true');
        if (file.type.startsWith('image/')) {
          const image = await createImageBitmap(file);
          form.append('width', String(image.width));
          form.append('height', String(image.height));
          image.close();
        }
        const saved = await upload.mutateAsync(form);
        setFiles((current) => [...current, saved]);
      }
    } catch {
      setUploadError(true);
    } finally {
      setUploading(false);
    }
  };
  const locked = busy || uploading;
  return (
    <OGDialog
      open
      onOpenChange={(open) => {
        if (!open && !locked) onClose();
      }}
    >
      <OGDialogTemplate
        title={localize('com_ui_automations_create')}
        showCloseButton
        showCancelButton={false}
        className="flex max-h-[90dvh] w-[calc(100%-1.5rem)] max-w-4xl flex-col overflow-hidden"
        mainClassName="min-h-0 overflow-y-auto px-1"
        main={
          <form
            id="automation-form"
            className="space-y-5"
            onSubmit={(event) => {
              event.preventDefault();
              if (!model || locked || !description.trim()) return;
              onSave({
                description: description.trim(),
                schedule,
                model: model.model,
                provider: model.provider,
                serverIds,
                fileIds: files.map((file) => file.file_id),
                output: 'lorehelm',
              });
            }}
          >
            <section className="space-y-2 rounded-xl border border-border-light p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor="automation-description" className="text-sm font-semibold">
                  {localize('com_ui_automations_prompt')}
                </label>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={Boolean(description.trim()) || busy}
                  onClick={() => setDescription(localize('com_ui_automations_example'))}
                >
                  {localize('com_ui_automations_use_example')}
                </Button>
              </div>
              <textarea
                id="automation-description"
                required
                maxLength={16000}
                rows={6}
                className="w-full resize-y rounded-lg border border-border-light bg-surface-primary p-3 text-sm leading-6"
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                placeholder={localize('com_ui_automations_example')}
              />
            </section>
            <section className="space-y-3 rounded-xl border border-border-light p-4">
              <h3 className="text-sm font-semibold">{localize('com_ui_automations_schedule')}</h3>
              <div className="grid gap-3 sm:grid-cols-3">
                <Select
                  value={frequency}
                  onValueChange={(value) => setFrequency(value as typeof frequency)}
                >
                  <SelectTrigger aria-label={localize('com_ui_automations_frequency')}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {frequencies.map((f) => (
                      <SelectItem key={f} value={f}>
                        {localize(`com_ui_automations_${f}`)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {frequency === 'weekly' && (
                  <Select value={weekday} onValueChange={setWeekday}>
                    <SelectTrigger aria-label={localize('com_ui_automations_weekday')}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {[1, 2, 3, 4, 5, 6, 0].map((day) => (
                        <SelectItem key={day} value={String(day)}>
                          {localize(weekdayLabels[day])}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
                {frequency !== 'hourly' && (
                  <Select value={hour} onValueChange={setHour}>
                    <SelectTrigger aria-label={localize('com_ui_automations_hour')}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {Array.from({ length: 24 }, (_, index) => (
                        <SelectItem key={index} value={String(index)}>
                          {String(index).padStart(2, '0')}:00
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </div>
              <p className="text-xs text-text-secondary">
                {localize(
                  frequency === 'hourly'
                    ? 'com_ui_automations_hourly_help'
                    : 'com_ui_automations_timezone',
                )}
              </p>
            </section>
            <section className="space-y-3 rounded-xl border border-border-light p-4">
              <h3 className="text-sm font-semibold">{localize('com_ui_automations_skills')}</h3>
              {canUseMCP && inventory.isInitialLoading && (
                <p role="status" className="text-xs text-text-secondary">
                  {localize('com_ui_loading')}
                </p>
              )}
              {canUseMCP && inventory.isError && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void inventory.refetch()}
                >
                  {localize('com_ui_retry')}
                </Button>
              )}
              {(!canUseMCP || inventory.isSuccess) && !available.length && (
                <p className="text-xs text-text-secondary">
                  {localize('com_ui_mcp_no_authorized_servers')}
                </p>
              )}
              <div className="grid min-w-0 gap-3 sm:grid-cols-2">
                {available.map((server) => (
                  <Card
                    key={server.serverId}
                    id={server.serverId}
                    name={getMCPServerName(server, unnamed)}
                    description={server.description}
                    icon={server.icon}
                    sourceType={server.sourceType}
                    available
                    enabled
                    inspectable={false}
                    selected={serverIds.includes(server.serverId)}
                    toggleChecked={serverIds.includes(server.serverId)}
                    toggleLabel={localize('com_ui_automations_use_service')}
                    onToggle={() =>
                      setServerIds((current) =>
                        current.includes(server.serverId)
                          ? current.filter((id) => id !== server.serverId)
                          : [...current, server.serverId],
                      )
                    }
                  />
                ))}
              </div>
            </section>
            <section className="space-y-3 rounded-xl border border-border-light p-4">
              <h3 className="text-sm font-semibold">{localize('com_ui_automations_model')}</h3>
              <ModelConfig
                hideLabel
                value={model}
                onChange={setModel}
                required
                showParameters={false}
              />
            </section>
            <section className="space-y-3 rounded-xl border border-border-light p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold">{localize('com_ui_automations_files')}</h3>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={!model || locked || files.length >= 10}
                  onClick={() => input.current?.click()}
                >
                  <Plus className="size-4" aria-hidden="true" />
                  {localize('com_ui_automations_add_file')}
                </Button>
              </div>
              <input
                ref={input}
                type="file"
                className="hidden"
                multiple
                onChange={(event) => {
                  if (event.target.files?.length) void attach(event.target.files);
                  event.target.value = '';
                }}
              />
              <p className="text-xs text-text-secondary">
                {localize(uploading ? 'com_ui_loading' : filesHelp)}
              </p>
              {uploadError && (
                <p role="alert" className="text-text-error text-xs">
                  {localize('com_ui_automations_file_unavailable')}
                </p>
              )}
              {files.map((file) => (
                <div
                  key={file.file_id}
                  className="flex items-center gap-2 rounded-lg bg-surface-secondary px-3 py-1.5 text-xs"
                >
                  <Paperclip className="size-3.5 shrink-0" aria-hidden="true" />
                  <span className="min-w-0 flex-1 truncate">{file.filename}</span>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    className="size-7"
                    aria-label={localize('com_ui_delete')}
                    onClick={() =>
                      setFiles((current) => current.filter((row) => row.file_id !== file.file_id))
                    }
                  >
                    <X className="size-3.5" />
                  </Button>
                </div>
              ))}
            </section>
            <section className="space-y-3 rounded-xl border border-border-light p-4">
              <h3 className="text-sm font-semibold">{localize('com_ui_automations_output')}</h3>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {platforms.map(([label, logo, active]) => (
                  <label
                    key={label}
                    className={`resource-card-surface relative isolate flex min-w-0 flex-wrap items-center gap-2 overflow-hidden rounded-xl border px-3 py-3 text-xs ${active ? 'border-[var(--rate-accent)]' : 'cursor-not-allowed border-border-light bg-surface-secondary opacity-60'}`}
                  >
                    {active && <ResourceCardBackdrop preset="ice" />}
                    <img
                      src={logo}
                      alt=""
                      className="relative size-7 shrink-0 rounded-md object-contain"
                    />
                    <span className="relative min-w-0 flex-1 break-words font-medium">
                      {localize(label)}
                    </span>
                    <input
                      type="checkbox"
                      checked={active}
                      disabled={!active}
                      readOnly
                      className="sr-only"
                    />
                    {active ? (
                      <Check
                        className="relative size-4 text-[var(--rate-accent)]"
                        aria-hidden="true"
                      />
                    ) : (
                      <span className="w-full text-text-secondary">
                        {localize('com_ui_automations_coming_later')}
                      </span>
                    )}
                  </label>
                ))}
              </div>
            </section>
            {error && (
              <p role="alert" className="text-text-error text-sm">
                {error}
              </p>
            )}
          </form>
        }
        buttons={
          <>
            <Button type="button" variant="outline" onClick={onClose} disabled={locked}>
              {localize('com_ui_cancel')}
            </Button>
            <Button
              type="submit"
              form="automation-form"
              variant="submit"
              disabled={locked || !model || !description.trim()}
            >
              {localize('com_ui_automations_create')}
            </Button>
          </>
        }
      />
    </OGDialog>
  );
}

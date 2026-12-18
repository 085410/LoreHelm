import { useRef, useState } from 'react';
import { Check, Copy, ExternalLink } from 'lucide-react';
import { useMutation } from '@tanstack/react-query';
import {
  Button,
  Input,
  Label,
  OGDialog,
  OGDialogTemplate,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Spinner,
} from '@lorehelm/client';
import { dataService } from '@lorehelm/data-provider';
import type { TOpenLorePierResponse, TLorePierBinding, TTenant } from '@lorehelm/data-provider';
import type { TranslationKeys } from '~/hooks/useLocalize';
import { useLorePierTenantMembers } from '~/data-provider';
import { useLocalize } from '~/hooks';
import { copyTextToClipboard } from '~/utils/clipboard';

const errors: Partial<Record<string, TranslationKeys>> = {
  account_rejected: 'com_ui_lorepier_account_rejected',
  invalid_input: 'com_ui_lorepier_invalid_input',
  member_invalid: 'com_ui_lorepier_member_invalid',
  operation_busy: 'com_ui_lorepier_operation_busy',
  operation_mismatch: 'com_ui_lorepier_operation_busy',
  operator_missing: 'com_ui_lorepier_operator_missing',
  operator_rejected: 'com_ui_lorepier_operator_rejected',
  tenant_unavailable: 'com_ui_lorepier_tenant_unavailable',
  workspace_already_linked: 'com_ui_lorepier_workspace_already_linked',
};

export default function LorePierDialog({
  tenant,
  binding,
  available,
  onClose,
  refresh,
}: {
  tenant: TTenant;
  binding?: TLorePierBinding;
  available: boolean;
  onClose: () => void;
  refresh: () => Promise<unknown>;
}) {
  const localize = useLocalize();
  const dialog = useRef<HTMLDivElement>(null);
  const [result, setResult] = useState<TOpenLorePierResponse>();
  const [portal, setPortal] = useState<HTMLDivElement | null>(null);
  const [memberId, setMemberId] = useState('');
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [error, setError] = useState<TranslationKeys>();
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const current = result?.binding ?? binding;
  const active = current?.status === 'active';
  const { data, isLoading, isError, refetch } = useLorePierTenantMembers(
    tenant._id,
    query,
    available && !current,
  );
  const members = data?.members ?? [];
  const selected = current?.memberId || memberId || (members.length === 1 ? members[0].id : '');
  const credentials = result?.credentials;
  const mutation = useMutation(() =>
    dataService.openTenantLorePier(tenant._id, { memberId: selected }),
  );

  async function open() {
    if (mutation.isLoading || !selected) return;
    setError(undefined);
    try {
      setResult(await mutation.mutateAsync());
      setCopyState('idle');
    } catch (cause) {
      const code = (cause as { response?: { data?: { code?: unknown } } })?.response?.data?.code;
      setError((typeof code === 'string' && errors[code]) || 'com_ui_lorepier_request_error');
    } finally {
      void refresh();
    }
  }

  async function copyCredentials() {
    if (!credentials || !dialog.current) return;
    const text = [
      `LorePier: ${current?.url ?? ''}`,
      `${localize('com_auth_account')}: ${credentials.account}`,
      `${localize('com_auth_password')}: ${credentials.password}`,
    ].join('\n');
    setCopyState((await copyTextToClipboard(text, dialog.current)) ? 'copied' : 'failed');
  }

  return (
    <OGDialog open onOpenChange={(open) => !open && !mutation.isLoading && onClose()}>
      <OGDialogTemplate
        ref={dialog}
        title={localize(active ? 'com_ui_lorepier_manage' : 'com_ui_lorepier_open')}
        description={tenant.name}
        className="lorehelm-dialog-atmosphere w-[calc(100%-2rem)] max-w-lg"
        showCloseButton
        showCancelButton={false}
        main={
          <div ref={setPortal} className="space-y-4">
            {active ? (
              <dl className="space-y-3 rounded-xl border border-border-light p-4 text-sm">
                <div>
                  <dt className="text-text-secondary">{localize('com_ui_lorepier_workspace')}</dt>
                  <dd className="mt-1 break-words">
                    {current?.workspaceName} · {current?.workspaceId}
                  </dd>
                </div>
                {current?.ownerAccount && (
                  <div>
                    <dt className="text-text-secondary">{localize('com_auth_account')}</dt>
                    <dd className="mt-1 select-text break-all font-mono">{current.ownerAccount}</dd>
                  </div>
                )}
                {credentials && (
                  <div>
                    <dt className="text-text-secondary">
                      {localize('com_ui_lorepier_initial_password')}
                    </dt>
                    <dd className="mt-1 select-text break-all font-mono">{credentials.password}</dd>
                  </div>
                )}
                {current?.url && (
                  <a
                    href={current.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-2 underline"
                  >
                    <ExternalLink className="size-4" aria-hidden="true" />
                    {localize('com_ui_lorepier_visit')}
                  </a>
                )}
              </dl>
            ) : (
              <>
                <p className="text-sm text-text-secondary">
                  {localize('com_ui_lorepier_create_description')}
                </p>
                {!available ? (
                  <p role="alert" className="text-sm">
                    {localize('com_ui_lorepier_operator_missing')}
                  </p>
                ) : current?.status === 'pending' ? (
                  <p className="text-sm text-text-secondary">
                    {localize('com_ui_lorepier_resume_description')}
                  </p>
                ) : (
                  <div className="space-y-2">
                    <Label htmlFor="tenant-lorepier-owner">
                      {localize('com_ui_lorepier_initial_owner')}
                    </Label>
                    <form
                      className="flex gap-2"
                      onSubmit={(event) => {
                        event.preventDefault();
                        setMemberId('');
                        if (search.trim() === query) void refetch();
                        else setQuery(search.trim());
                      }}
                    >
                      <Input
                        value={search}
                        onChange={(event) => setSearch(event.target.value)}
                        maxLength={120}
                        placeholder={localize('com_ui_lorepier_search_members')}
                        aria-label={localize('com_ui_lorepier_search_members')}
                      />
                      <Button type="submit" variant="outline">
                        {localize('com_ui_search')}
                      </Button>
                    </form>
                    <Select
                      value={selected}
                      onValueChange={setMemberId}
                      disabled={!members.length || mutation.isLoading}
                    >
                      <SelectTrigger id="tenant-lorepier-owner" className="w-full">
                        <SelectValue
                          placeholder={localize(
                            isLoading
                              ? 'com_ui_loading'
                              : isError
                                ? 'com_ui_lorepier_member_load_error'
                                : members.length
                                  ? 'com_ui_lorepier_select_member'
                                  : 'com_ui_lorepier_no_members',
                          )}
                        />
                      </SelectTrigger>
                      <SelectContent className="z-[1000]" portalContainer={portal ?? undefined}>
                        {members.map((member) => (
                          <SelectItem key={member.id} value={member.id}>
                            {member.name || member.username || member.email}
                            {member.email && member.email !== (member.name || member.username) && (
                              <span className="ml-2 text-text-secondary">{member.email}</span>
                            )}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                )}
              </>
            )}
            {error && (
              <p role="alert" className="text-sm">
                {localize(error)}
              </p>
            )}
            {copyState === 'failed' && (
              <p role="alert" className="text-sm">
                {localize('com_ui_copy_failed')}
              </p>
            )}
          </div>
        }
        buttons={
          credentials ? (
            <Button type="button" onClick={() => void copyCredentials()}>
              {copyState === 'copied' ? <Check className="size-4" /> : <Copy className="size-4" />}
              {localize(
                copyState === 'copied' ? 'com_ui_copied' : 'com_ui_lorepier_copy_credentials',
              )}
            </Button>
          ) : (
            (!active || current?.credentialsAvailable) && (
              <Button
                type="button"
                disabled={(!available && !active) || !selected || mutation.isLoading}
                onClick={() => void open()}
              >
                {mutation.isLoading && <Spinner className="size-4" />}
                {localize(active ? 'com_ui_lorepier_show_credentials' : 'com_ui_lorepier_open')}
              </Button>
            )
          )
        }
      />
    </OGDialog>
  );
}

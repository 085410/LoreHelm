import { useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import { ShieldCheck, UserRound, UsersRound } from 'lucide-react';
import {
  Button,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Spinner,
  Switch,
  useToastContext,
} from '@lorehelm/client';
import { dataService, PrincipalType } from '@lorehelm/data-provider';
import type {
  OntologyGrant,
  RemoteKnowledgeManagedSource,
  TPrincipal,
} from '@lorehelm/data-provider';
import UnifiedPeopleSearch from '~/components/Sharing/PeoplePicker/UnifiedPeopleSearch';
import {
  useOntologyMaintenance,
  useRefreshRemoteKnowledge,
  useRemoteKnowledgeConnection,
} from '~/data-provider/RemoteKnowledge';
import { useLocalize } from '~/hooks';
import { ontologyManagementError } from './managementErrors';
import './permissions.css';

const principalTypes: (PrincipalType.USER | PrincipalType.GROUP)[] = [
  PrincipalType.USER,
  PrincipalType.GROUP,
];
const levels = {
  browse: 'com_ui_ontology_access_browse',
  enhance: 'com_ui_ontology_access_enhance',
} as const;
const roleLabels = {
  ADMIN: 'com_ui_ontology_tenant_admins',
  USER: 'com_ui_ontology_tenant_members',
} as const;
const tenantRoles = ['USER', 'ADMIN'] as const;

function GrantLevel({
  name,
  value,
  disabled,
  onChange,
}: {
  name: string;
  value: OntologyGrant['level'];
  disabled: boolean;
  onChange: (value: OntologyGrant['level']) => void;
}) {
  const localize = useLocalize();
  return (
    <Select value={value} disabled={disabled} onValueChange={onChange}>
      <SelectTrigger
        className="w-full rounded-lg border-border-light sm:w-48"
        aria-label={localize('com_ui_ontology_grant_level', { name })}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent className="ontology-permissions-options bg-surface-primary">
        <SelectItem value="browse">{localize(levels.browse)}</SelectItem>
        <SelectItem value="enhance">{localize(levels.enhance)}</SelectItem>
      </SelectContent>
    </Select>
  );
}

function Editor({ source, revision }: { source: RemoteKnowledgeManagedSource; revision: number }) {
  const localize = useLocalize();
  const { showToast } = useToastContext();
  const refresh = useRefreshRemoteKnowledge();
  const fieldId = useId();
  const [draft, setDraft] = useState<OntologyGrant[]>(source.grants ?? []);
  const [editing, setEditing] = useState(source.grants !== undefined);
  const [dirty, setDirty] = useState(false);
  const mutation = useMutation(
    (grants: OntologyGrant[] | null) =>
      dataService.setOntologyPermissions(
        source.id,
        grants?.map(({ type, id, level }) => ({ type, id, level })) ?? null,
        revision,
      ),
    {
      onSuccess: () => {
        setDirty(false);
        showToast({ status: 'success', message: localize('com_ui_ontology_permission_saved') });
        void refresh();
      },
      onError: (error) => {
        const reason = ontologyManagementError(error);
        showToast({ status: 'error', message: localize(reason) });
        if (reason === 'com_ui_ontology_settings_changed') void refresh();
      },
    },
  );
  const change = (next: OntologyGrant[]) => {
    setDraft(next);
    setDirty(true);
  };
  const setLevel = (grant: OntologyGrant, level: OntologyGrant['level']) =>
    change(draft.map((item) => (item === grant ? { ...item, level } : item)));
  const namedGrants = draft.filter((grant) => grant.type !== 'role');
  const defaultLevel = source.workspaceDiscovered ? 'enhance' : 'browse';
  const add = (entries: TPrincipal[]) => {
    const additions = entries.flatMap((entry): OntologyGrant[] =>
      entry.id &&
      (entry.type === PrincipalType.USER || entry.type === PrincipalType.GROUP) &&
      !draft.some((grant) => grant.type === entry.type && grant.id === entry.id)
        ? [
            {
              type: entry.type,
              id: entry.id,
              name: entry.name,
              level: defaultLevel,
            },
          ]
        : [],
    );
    if (additions.length) change([...draft, ...additions]);
  };
  return (
    <div className="space-y-4">
      {!editing ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border-light p-4">
          <div>
            <h3 className="font-medium">{localize('com_ui_ontology_legacy_access')}</h3>
            <p className="mt-1 text-sm text-text-secondary">
              {localize('com_ui_ontology_legacy_access_help')}
            </p>
          </div>
          <Button variant="outline" onClick={() => setEditing(true)}>
            {localize('com_ui_ontology_configure_access')}
          </Button>
        </div>
      ) : (
        <>
          <div className="ontology-permissions-grid">
            <section
              className="min-w-0 space-y-4 rounded-xl border border-border-light bg-surface-primary p-4"
              aria-labelledby={`${fieldId}-roles`}
            >
              <div className="flex items-start gap-3">
                <span className="ontology-permissions-icon">
                  <ShieldCheck size={17} aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <h3 id={`${fieldId}-roles`} className="text-sm font-semibold">
                    {localize('com_ui_ontology_role_access')}
                  </h3>
                  <p className="mt-1 text-xs leading-5 text-text-secondary">
                    {localize(
                      source.workspaceDiscovered
                        ? 'com_ui_ontology_workspace_access_help'
                        : 'com_ui_ontology_access_help',
                    )}
                  </p>
                </div>
              </div>
              {tenantRoles
                .filter((role) => !source.workspaceDiscovered || role !== 'ADMIN')
                .map((role) => {
                  const grant = draft.find((item) => item.type === 'role' && item.id === role);
                  const id = `${fieldId}-${role}`;
                  const name = localize(roleLabels[role]);
                  return (
                    <div
                      key={role}
                      className="ontology-permissions-role"
                      data-enabled={Boolean(grant)}
                    >
                      <div className="flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <Label id={`${id}-label`} htmlFor={id} className="text-sm font-medium">
                            {localize('com_ui_ontology_grant_role', { role: name })}
                          </Label>
                          {role === 'USER' && (
                            <p
                              id={`${id}-help`}
                              className="mt-1 text-xs leading-5 text-text-secondary"
                            >
                              {localize('com_ui_ontology_member_role_help')}
                            </p>
                          )}
                        </div>
                        <Switch
                          id={id}
                          aria-labelledby={`${id}-label`}
                          aria-describedby={role === 'USER' ? `${id}-help` : undefined}
                          checked={Boolean(grant)}
                          disabled={mutation.isLoading}
                          className="data-[state=checked]:bg-[var(--rate-accent)]"
                          onCheckedChange={(checked) =>
                            change(
                              checked
                                ? [...draft, { type: 'role', id: role, level: defaultLevel }]
                                : draft.filter((item) => item !== grant),
                            )
                          }
                        />
                      </div>
                      {grant && !source.workspaceDiscovered && (
                        <div className="mt-3">
                          <GrantLevel
                            name={name}
                            value={grant.level}
                            disabled={mutation.isLoading}
                            onChange={(value) => setLevel(grant, value)}
                          />
                        </div>
                      )}
                    </div>
                  );
                })}
            </section>
            <section
              className="ontology-permissions-people min-w-0 space-y-4 rounded-xl border border-border-light bg-surface-primary p-4"
              aria-labelledby={`${fieldId}-people`}
            >
              <div className="flex items-start gap-3">
                <span className="ontology-permissions-icon">
                  <UsersRound size={17} aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <h3 id={`${fieldId}-people`} className="text-sm font-semibold">
                    {localize('com_ui_ontology_individual_access')}
                  </h3>
                  <p className="mt-1 text-xs leading-5 text-text-secondary">
                    {localize('com_ui_ontology_individual_access_help')}
                  </p>
                </div>
              </div>
              <fieldset disabled={mutation.isLoading} className="min-w-0">
                <UnifiedPeopleSearch
                  label={localize('com_ui_ontology_add_principals')}
                  typeFilter={principalTypes}
                  placeholder={localize('com_ui_ontology_search_principals')}
                  onAddPeople={add}
                  excludeIds={namedGrants.map((grant) => grant.id)}
                />
              </fieldset>
              {namedGrants.length > 0 ? (
                <ul className="divide-y divide-border-light overflow-hidden rounded-lg border border-border-light">
                  {namedGrants.map((grant) => {
                    const name = grant.name || grant.id;
                    const Icon = grant.type === 'group' ? UsersRound : UserRound;
                    return (
                      <li
                        key={`${grant.type}:${grant.id}`}
                        className="flex flex-wrap items-center gap-x-2 gap-y-1 p-2.5"
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-2">
                          <Icon
                            size={16}
                            className="shrink-0 text-text-secondary"
                            aria-hidden="true"
                          />
                          <span className="min-w-0 break-words text-sm font-medium">{name}</span>
                        </div>
                        {!source.workspaceDiscovered && (
                          <div className="order-last w-full sm:order-none sm:w-auto">
                            <GrantLevel
                              name={name}
                              value={grant.level}
                              disabled={mutation.isLoading}
                              onChange={(value) => setLevel(grant, value)}
                            />
                          </div>
                        )}
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={mutation.isLoading}
                          aria-label={localize('com_ui_ontology_remove_grant', { name })}
                          onClick={() => change(draft.filter((item) => item !== grant))}
                        >
                          {localize('com_ui_remove')}
                        </Button>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="rounded-lg bg-surface-secondary px-3 py-2.5 text-xs text-text-secondary">
                  {localize('com_ui_ontology_no_individual_grants')}
                </p>
              )}
            </section>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border-light pt-4">
            {dirty && (
              <p role="status" className="mr-auto text-xs text-text-secondary">
                {localize('com_ui_ontology_permissions_pending')}
              </p>
            )}
            {source.grants === undefined && (
              <Button
                variant="outline"
                disabled={mutation.isLoading}
                onClick={() => {
                  setEditing(false);
                  setDraft([]);
                  setDirty(false);
                }}
              >
                {localize('com_ui_cancel')}
              </Button>
            )}
            {!source.managed && source.grants !== undefined && (
              <Button
                variant="outline"
                disabled={mutation.isLoading}
                onClick={() => mutation.mutate(null)}
              >
                {localize('com_ui_ontology_restore_legacy')}
              </Button>
            )}
            <Button
              variant="submit"
              disabled={mutation.isLoading || (!dirty && source.grants !== undefined)}
              onClick={() => mutation.mutate(draft)}
            >
              {mutation.isLoading && <Spinner className="size-4" />}
              {localize('com_ui_ontology_save_permissions')}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

export default function Permissions() {
  const localize = useLocalize();
  const maintenance = useOntologyMaintenance();
  const query = useRemoteKnowledgeConnection(!maintenance);
  const [sourceId, setSourceId] = useState('');
  const sources = query.data?.sources ?? [];
  const source = sources.find(({ id }) => id === sourceId) ?? sources[0];
  if (maintenance) {
    return (
      <p
        role="status"
        className="rounded-xl border border-border-light p-4 text-sm text-text-secondary"
      >
        {localize('com_ui_ontology_maintenance')}
      </p>
    );
  }
  if (query.isLoading) return <Spinner className="m-auto size-8" />;
  if (query.isError) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 text-sm">
        <p>{localize('com_ui_ontology_connection_error')}</p>
        <Button variant="outline" onClick={() => void query.refetch()}>
          {localize('com_ui_retry')}
        </Button>
      </div>
    );
  }
  return (
    <section className="ontology-permissions lorehelm-wallpaper-surface w-full max-w-6xl space-y-5 rounded-2xl border border-border-light p-4 sm:p-6">
      {source ? (
        <>
          <div className="max-w-md space-y-2">
            <Label htmlFor="ontology-permission-source">
              {localize('com_ui_ontology_choose_kb')}
            </Label>
            <Select value={source.id} onValueChange={setSourceId}>
              <SelectTrigger
                id="ontology-permission-source"
                className="rounded-xl border-border-light"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="ontology-permissions-options bg-surface-primary">
                {sources.map((item) => (
                  <SelectItem key={item.id} value={item.id}>
                    {item.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {!source.enabled && (
            <p className="text-sm text-text-secondary">
              {localize('com_ui_ontology_source_disabled')}
            </p>
          )}
          <Editor
            key={`${source.id}:${query.data?.revision}`}
            source={source}
            revision={query.data?.revision ?? 0}
          />
        </>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-text-secondary">
            {localize('com_ui_ontology_connection_empty')}
          </p>
          <Button asChild variant="outline">
            <Link to="/remote-knowledge">{localize('com_ui_remote_knowledge')}</Link>
          </Button>
        </div>
      )}
    </section>
  );
}

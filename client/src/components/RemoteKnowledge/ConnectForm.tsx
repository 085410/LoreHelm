import { useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import {
  Button,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Spinner,
} from '@lorehelm/client';
import { dataService } from '@lorehelm/data-provider';
import type {
  RemoteKnowledgeCandidate,
  RemoteKnowledgeManagedSource,
} from '@lorehelm/data-provider';
import type { TranslationKeys } from '~/hooks/useLocalize';
import { useLocalize } from '~/hooks';
import { ontologyManagementError } from './managementErrors';

interface Props {
  sources: RemoteKnowledgeManagedSource[];
  initialId: string;
  revision: number;
  onClose: () => void;
  onSaved: (warning?: string) => void;
  onConflict: () => void;
}

export default function ConnectForm({
  sources,
  initialId,
  revision,
  onClose,
  onSaved,
  onConflict,
}: Props) {
  const localize = useLocalize();
  const [portal, setPortal] = useState<HTMLDivElement | null>(null);
  const [selected, setSelected] = useState(initialId);
  const [items, setItems] = useState<RemoteKnowledgeCandidate[]>();
  const [error, setError] = useState<TranslationKeys>();
  const form = useRef<HTMLFormElement>(null);
  const email = useRef<HTMLInputElement>(null);
  const password = useRef<HTMLInputElement>(null);
  const input = () => ({
    email: email.current?.value.trim() ?? '',
    password: password.current?.value ?? '',
  });
  const discover = useMutation(async () => {
    try {
      return await dataService.discoverRemoteKnowledge(input());
    } catch (cause) {
      throw new Error(ontologyManagementError(cause));
    }
  });
  const attach = useMutation(async () => {
    try {
      return await dataService.attachRemoteKnowledge({
        ...input(),
        knowledgeBaseId: selected,
        revision,
      });
    } catch (cause) {
      throw new Error(ontologyManagementError(cause));
    }
  });
  const busy = discover.isLoading || attach.isLoading;
  const available =
    items?.filter(
      (item) => item.wikiEnabled && !sources.some((source) => source.knowledgeBaseId === item.id),
    ) ?? [];
  const fieldClass =
    'rounded-xl border-border-light bg-surface-primary focus-visible:ring-0 focus-visible:border-[var(--rate-accent)]';
  const report = (cause: unknown) => {
    const key = (
      cause instanceof Error ? cause.message : 'com_ui_ontology_operation_failed'
    ) as TranslationKeys;
    setError(key);
    if (key === 'com_ui_ontology_settings_changed') onConflict();
  };

  const load = async () => {
    if (busy || !form.current?.reportValidity()) return;
    setError(undefined);
    setSelected('');
    setItems(undefined);
    try {
      const result = await discover.mutateAsync();
      setItems(result.knowledgeBases);
    } catch (cause) {
      report(cause);
    }
  };
  const save = async () => {
    if (busy || !selected || !form.current?.reportValidity()) return;
    setError(undefined);
    try {
      const result = await attach.mutateAsync();
      onSaved(result.warning);
    } catch (cause) {
      report(cause);
    } finally {
      if (password.current) password.current.value = '';
    }
  };

  return (
    <div ref={setPortal} className="rounded-xl border border-border-light p-4">
      <form
        ref={form}
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          void (selected ? save() : load());
        }}
      >
        <h3 className="font-semibold">
          {localize(initialId ? 'com_ui_ontology_rotate_key' : 'com_ui_ontology_attach_source')}
        </h3>
        <p className="text-text-secondary">{localize('com_ui_ontology_owner_help')}</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <Label htmlFor="ontology-owner-email">{localize('com_ui_ontology_owner_email')}</Label>
            <Input
              ref={email}
              id="ontology-owner-email"
              type="email"
              autoComplete="off"
              required
              maxLength={255}
              className={fieldClass}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="ontology-owner-password">
              {localize('com_ui_ontology_owner_password')}
            </Label>
            <Input
              ref={password}
              id="ontology-owner-password"
              type="password"
              autoComplete="off"
              required
              maxLength={128}
              className={fieldClass}
            />
          </div>
        </div>
        {initialId && (
          <p className="font-medium">
            {sources.find((source) => source.knowledgeBaseId === initialId)?.name}
          </p>
        )}
        {!initialId &&
          items &&
          (available.length ? (
            <Select value={selected} onValueChange={setSelected} disabled={busy}>
              <SelectTrigger
                className={fieldClass}
                aria-label={localize('com_ui_ontology_choose_kb')}
              >
                <SelectValue placeholder={localize('com_ui_ontology_choose_kb')} />
              </SelectTrigger>
              <SelectContent portalContainer={portal} className="z-[1000] bg-surface-primary">
                {available.map((item) => (
                  <SelectItem key={item.id} value={item.id}>
                    {item.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <p className="text-text-secondary">{localize('com_ui_ontology_no_candidates')}</p>
          ))}
        {error && (
          <p role="alert" className="text-red-700 dark:text-red-400">
            {localize(error)}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
            {localize('com_ui_cancel')}
          </Button>
          {!initialId && (
            <Button type="button" variant="outline" disabled={busy} onClick={() => void load()}>
              {discover.isLoading && <Spinner className="size-4" />}
              {localize('com_ui_ontology_discover')}
            </Button>
          )}
          <Button type="submit" variant="submit" disabled={busy || !selected}>
            {attach.isLoading && <Spinner className="size-4" />}
            {localize(initialId ? 'com_ui_ontology_rotate_key' : 'com_ui_ontology_attach_source')}
          </Button>
        </div>
      </form>
    </div>
  );
}

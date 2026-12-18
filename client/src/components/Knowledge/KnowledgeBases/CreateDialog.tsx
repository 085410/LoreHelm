import { useEffect, useId, useState } from 'react';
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
  useToastContext,
} from '@lorehelm/client';
import type { TEmbeddingProfile, TKnowledgeBase } from '@lorehelm/data-provider';
import type { FormEvent } from 'react';
import {
  useCreateKnowledgeBaseMutation,
  useCreateSharedKnowledgeBaseMutation,
  useCreatePlatformKnowledgeBaseMutation,
} from '~/data-provider';
import { useLocalize } from '~/hooks';

export default function CreateKnowledgeBaseDialog({
  open,
  profiles,
  onOpenChange,
  onCreated,
  onOpenEmbeddingProfiles,
  shared = false,
  platform = false,
}: {
  open: boolean;
  profiles: TEmbeddingProfile[];
  onOpenChange: (open: boolean) => void;
  onCreated: (knowledgeBase: TKnowledgeBase) => void;
  onOpenEmbeddingProfiles: () => void;
  shared?: boolean;
  platform?: boolean;
}) {
  const localize = useLocalize();
  const { showToast } = useToastContext();
  const createPersonal = useCreateKnowledgeBaseMutation();
  const createShared = useCreateSharedKnowledgeBaseMutation();
  const createPlatform = useCreatePlatformKnowledgeBaseMutation();
  let create = createPersonal;
  if (shared) create = createShared;
  if (platform) create = createPlatform;
  const formId = useId();
  const [dialogElement, setDialogElement] = useState<HTMLDivElement | null>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [embeddingProfileId, setEmbeddingProfileId] = useState('');

  useEffect(() => {
    if (open && !embeddingProfileId && profiles[0]) {
      setEmbeddingProfileId(profiles[0].id);
    }
  }, [embeddingProfileId, open, profiles]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim() || !embeddingProfileId) return;
    try {
      const knowledgeBase = await create.mutateAsync({
        name: name.trim(),
        description: description.trim(),
        embeddingProfileId,
      });
      onOpenChange(false);
      onCreated(knowledgeBase);
    } catch {
      showToast({ status: 'error', message: localize('com_ui_kb_create_error') });
    }
  };

  return (
    <OGDialog open={open} onOpenChange={onOpenChange}>
      <OGDialogTemplate
        ref={setDialogElement}
        title={localize('com_ui_kb_create')}
        className="w-11/12 max-w-xl"
        showCancelButton={false}
        main={
          profiles.length === 0 ? (
            <div className="space-y-4 text-sm text-text-secondary">
              <p>{localize('com_ui_kb_no_ready_profile')}</p>
              <Button type="button" variant="outline" onClick={onOpenEmbeddingProfiles}>
                {localize('com_ui_embedding_profiles')}
              </Button>
            </div>
          ) : (
            <form id={formId} className="knowledge-create-form space-y-5" onSubmit={submit}>
              <div>
                <Label htmlFor={`${formId}-name`}>
                  {localize('com_ui_kb_name')}{' '}
                  <span className="text-red-600" aria-hidden="true">
                    *
                  </span>
                </Label>
                <Input
                  id={`${formId}-name`}
                  required
                  maxLength={120}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  className="knowledge-create-field h-11 rounded-xl"
                />
              </div>
              <div>
                <Label htmlFor={`${formId}-description`}>{localize('com_ui_description')}</Label>
                <textarea
                  id={`${formId}-description`}
                  maxLength={1000}
                  rows={3}
                  value={description}
                  onChange={(event) => setDescription(event.target.value)}
                  className="knowledge-create-field min-h-24 w-full resize-y rounded-xl border border-border-light bg-surface-primary px-3 py-2.5 text-sm"
                />
              </div>
              <div>
                <Label htmlFor={`${formId}-profile`}>
                  {localize('com_ui_kb_vector_model')}{' '}
                  <span className="text-red-600" aria-hidden="true">
                    *
                  </span>
                </Label>
                <Select required value={embeddingProfileId} onValueChange={setEmbeddingProfileId}>
                  <SelectTrigger
                    id={`${formId}-profile`}
                    aria-required="true"
                    className="knowledge-create-field h-11 rounded-xl text-left"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent
                    portalContainer={dialogElement}
                    collisionBoundary={dialogElement}
                    collisionPadding={8}
                    className="knowledge-create-menu z-[1000] rounded-xl border-border-light bg-surface-primary text-text-primary dark:border-border-light"
                  >
                    {profiles.map((profile) => (
                      <SelectItem key={profile.id} value={profile.id}>
                        {localize('com_ui_kb_profile_option', {
                          0: profile.model,
                          1: profile.dimensions ?? '—',
                        })}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </form>
          )
        }
        buttons={
          <div className="flex gap-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {localize('com_ui_cancel')}
            </Button>
            {profiles.length > 0 ? (
              <Button
                type="submit"
                form={formId}
                variant="submit"
                disabled={create.isLoading || !name.trim() || !embeddingProfileId}
              >
                {create.isLoading ? <Spinner className="size-4" /> : null}
                {localize('com_ui_create')}
              </Button>
            ) : null}
          </div>
        }
      />
    </OGDialog>
  );
}

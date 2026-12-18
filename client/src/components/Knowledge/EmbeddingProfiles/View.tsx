import { useState } from 'react';
import { Database, MoreHorizontal, Pencil, Plus, ServerOff, Trash2 } from 'lucide-react';
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Spinner,
  useMediaQuery,
  useToastContext,
} from '@lorehelm/client';
import type {
  TCreateEmbeddingProfileRequest,
  TEmbeddingProfile,
  TEmbeddingProfileTestFailure,
  TUpdateEmbeddingProfileRequest,
} from '@lorehelm/data-provider';
import OpenSidebar from '~/components/Chat/Menus/OpenSidebar';
import ManagedResourceDeleteDialog from '~/components/ui/ManagedResourceDeleteDialog';
import {
  useCreateEmbeddingProfileMutation,
  useDeleteEmbeddingProfileMutation,
  useEmbeddingProfilesQuery,
  useSharedEmbeddingProfilesQuery,
  usePlatformEmbeddingProfilesQuery,
  useTestEmbeddingProfileMutation,
  useUpdateEmbeddingProfileMutation,
} from '~/data-provider';
import { useLocalize } from '~/hooks';
import EmbeddingProfileDialog from './Dialog';
import EmbeddingProfileStatus from './Status';
import {
  embeddingTestErrorKeys,
  getEmbeddingProfileValidationFields,
  getEmbeddingTestFailure,
  getProviderOption,
  isEmbeddingProfileInUseError,
  isNotFoundError,
} from './utils';

function formatDate(value: string | null, emptyLabel: string): string {
  if (!value) {
    return emptyLabel;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? emptyLabel : date.toLocaleString();
}

function getHostname(baseUrl: string): string | null {
  try {
    return new URL(baseUrl).hostname || null;
  } catch {
    return null;
  }
}

export default function EmbeddingProfilesView({
  embedded = false,
  shared = false,
  platform = false,
}: {
  embedded?: boolean;
  shared?: boolean;
  platform?: boolean;
}) {
  const localize = useLocalize();
  const { showToast } = useToastContext();
  const isSmallScreen = useMediaQuery('(max-width: 768px)');
  const personalQuery = useEmbeddingProfilesQuery({ enabled: !shared && !platform });
  const sharedQuery = useSharedEmbeddingProfilesQuery({ enabled: shared && !platform });
  const platformQuery = usePlatformEmbeddingProfilesQuery({ enabled: platform });
  let query = personalQuery;
  if (platform) {
    query = platformQuery;
  } else if (shared) {
    query = sharedQuery;
  }
  const mode = platform ? ('platform' as const) : shared;
  const createProfile = useCreateEmbeddingProfileMutation(mode);
  const updateProfile = useUpdateEmbeddingProfileMutation(mode);
  const deleteProfile = useDeleteEmbeddingProfileMutation(mode);
  const testProfile = useTestEmbeddingProfileMutation(mode);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingProfile, setEditingProfile] = useState<TEmbeddingProfile | null>(null);
  const [deletingProfile, setDeletingProfile] = useState<TEmbeddingProfile | null>(null);
  const [testingIds, setTestingIds] = useState<Set<string>>(() => new Set());
  const [testFailures, setTestFailures] = useState<Record<string, TEmbeddingProfileTestFailure>>(
    {},
  );

  const openCreate = () => {
    setEditingProfile(null);
    setDialogOpen(true);
  };

  const openEdit = (profile: TEmbeddingProfile) => {
    setEditingProfile(profile);
    setDialogOpen(true);
  };

  const handleDialogOpenChange = (open: boolean) => {
    setDialogOpen(open);
    if (!open) {
      setEditingProfile(null);
    }
  };

  const clearFailure = (profileId: string) => {
    setTestFailures((current) => {
      if (!current[profileId]) {
        return current;
      }
      const { [profileId]: _removed, ...remaining } = current;
      return remaining;
    });
  };

  const save = async (
    payload: TCreateEmbeddingProfileRequest | TUpdateEmbeddingProfileRequest,
  ): Promise<boolean> => {
    try {
      if (editingProfile) {
        await updateProfile.mutateAsync({ profileId: editingProfile.id, payload });
        clearFailure(editingProfile.id);
      } else {
        await createProfile.mutateAsync(payload as TCreateEmbeddingProfileRequest);
      }
      setDialogOpen(false);
      showToast({ status: 'success', message: localize('com_ui_embedding_saved') });
      return true;
    } catch (error) {
      if (getEmbeddingProfileValidationFields(error) !== null) {
        throw error;
      }
      if (isNotFoundError(error) && editingProfile) {
        setDialogOpen(false);
        await query.refetch();
        showToast({ status: 'error', message: localize('com_ui_embedding_not_found') });
        return false;
      }
      showToast({ status: 'error', message: localize('com_ui_embedding_save_error') });
      return false;
    }
  };

  const test = async (profile: TEmbeddingProfile) => {
    setTestingIds((current) => new Set(current).add(profile.id));
    try {
      const result = await testProfile.mutateAsync(profile.id);
      if (result.ok) {
        clearFailure(profile.id);
        showToast({ status: 'success', message: localize('com_ui_embedding_test_success') });
      } else {
        setTestFailures((current) => ({ ...current, [profile.id]: result }));
      }
    } catch (error) {
      const failure = getEmbeddingTestFailure(error);
      if (failure) {
        setTestFailures((current) => ({ ...current, [profile.id]: failure }));
      } else {
        showToast({ status: 'error', message: localize('com_ui_embedding_error_connection') });
      }
    } finally {
      setTestingIds((current) => {
        const next = new Set(current);
        next.delete(profile.id);
        return next;
      });
    }
  };

  const remove = async () => {
    if (!deletingProfile) {
      return;
    }
    try {
      await deleteProfile.mutateAsync(deletingProfile.id);
      clearFailure(deletingProfile.id);
      setDeletingProfile(null);
      showToast({ status: 'success', message: localize('com_ui_embedding_deleted') });
    } catch (error) {
      showToast({
        status: 'error',
        message: localize(
          isEmbeddingProfileInUseError(error)
            ? 'com_ui_embedding_delete_in_use'
            : 'com_ui_embedding_delete_error',
        ),
      });
    }
  };

  const profiles = query.data ?? [];
  const formBusy = createProfile.isLoading || updateProfile.isLoading;

  return (
    <div
      className={
        embedded
          ? 'text-text-primary'
          : 'flex h-full min-h-0 flex-col overflow-auto bg-surface-primary text-text-primary'
      }
    >
      <div
        className={
          embedded
            ? 'flex flex-col gap-6'
            : 'container mx-auto flex w-full max-w-7xl flex-1 flex-col gap-6 px-4 py-6 md:px-6 lg:py-10'
        }
      >
        {!embedded ? (
          <header className="flex min-w-0 items-center gap-2.5">
            {isSmallScreen ? <OpenSidebar /> : null}
            <div className="min-w-0">
              <h1 className="text-2xl font-bold tracking-tight md:text-3xl">
                {localize('com_ui_knowledge_base')}
              </h1>
            </div>
          </header>
        ) : null}

        <section className="space-y-5" aria-labelledby="embedding-profiles-heading">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 id="embedding-profiles-heading" className="text-xl font-semibold md:text-2xl">
                {localize('com_ui_embedding_profiles')}
              </h2>
              <p className="mt-1 text-sm text-text-secondary">
                {localize('com_ui_embedding_profiles_description')}
              </p>
            </div>
            <Button type="button" variant="submit" onClick={openCreate}>
              <Plus className="size-4" aria-hidden="true" />
              {localize('com_ui_embedding_add_profile')}
            </Button>
          </div>

          {query.isLoading ? (
            <div className="flex min-h-72 items-center justify-center">
              <Spinner className="size-8" />
              <span className="sr-only">{localize('com_ui_loading')}</span>
            </div>
          ) : null}

          {query.isError ? (
            <div className="flex min-h-72 flex-col items-center justify-center gap-4 text-center">
              <ServerOff className="size-10 text-text-secondary" aria-hidden="true" />
              <p className="text-sm text-text-secondary">
                {localize('com_ui_embedding_load_error')}
              </p>
              <Button type="button" variant="outline" onClick={() => query.refetch()}>
                {localize('com_ui_retry')}
              </Button>
            </div>
          ) : null}

          {query.isSuccess && profiles.length === 0 ? (
            <div className="lorehelm-content-surface flex min-h-72 flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-border-medium bg-surface-secondary px-6 text-center">
              <Database className="size-10 text-text-secondary" aria-hidden="true" />
              <h3 className="font-semibold">{localize('com_ui_embedding_empty_title')}</h3>
              <p className="max-w-lg text-sm text-text-secondary">
                {localize('com_ui_embedding_empty_description')}
              </p>
              <Button type="button" variant="outline" onClick={openCreate}>
                <Plus className="size-4" aria-hidden="true" />
                {localize('com_ui_embedding_add_profile')}
              </Button>
            </div>
          ) : null}

          {query.isSuccess && profiles.length > 0 ? (
            <div
              className="space-y-3"
              role="list"
              aria-labelledby="embedding-profiles-heading"
              data-testid="embedding-profile-resource-list"
            >
              {profiles.map((profile) => {
                const failure = testFailures[profile.id];
                const testing = testingIds.has(profile.id);
                const hostname = getHostname(profile.baseUrl);
                return (
                  <article
                    key={profile.id}
                    role="listitem"
                    className="lorehelm-surface-item rounded-xl border border-border-light bg-surface-secondary px-4 py-4 sm:px-5"
                  >
                    <div className="flex min-w-0 flex-col gap-4 lg:flex-row lg:items-center">
                      <div className="min-w-0 flex-1">
                        <h3
                          className="whitespace-normal break-words text-base font-medium leading-6 text-text-primary [overflow-wrap:anywhere]"
                          data-testid={`embedding-profile-model-${profile.id}`}
                        >
                          {profile.model}
                        </h3>
                        <div className="mt-1 flex min-w-0 flex-col gap-0.5 text-sm text-text-secondary sm:flex-row sm:items-center sm:gap-1.5">
                          <span className="shrink-0">
                            {getProviderOption(profile.provider).label}
                          </span>
                          {hostname ? (
                            <>
                              <span className="hidden sm:inline" aria-hidden="true">
                                ·
                              </span>
                              <span
                                className="min-w-0 truncate font-mono text-xs"
                                title={hostname}
                                data-testid={`embedding-profile-hostname-${profile.id}`}
                              >
                                {hostname}
                              </span>
                            </>
                          ) : null}
                        </div>
                      </div>

                      <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-end sm:justify-between lg:flex-none lg:items-center lg:justify-end lg:gap-5">
                        <div className="flex min-w-0 flex-col items-start gap-1.5 lg:w-52">
                          <EmbeddingProfileStatus status={profile.status} />
                          <p
                            className="text-xs text-text-secondary"
                            data-testid={`embedding-profile-last-tested-${profile.id}`}
                          >
                            <span>{localize('com_ui_embedding_last_tested')}</span>
                            {': '}
                            {formatDate(
                              profile.lastTestedAt,
                              localize('com_ui_embedding_never_tested'),
                            )}
                          </p>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={testing}
                            onClick={() => test(profile)}
                          >
                            {testing ? <Spinner className="size-4" /> : null}
                            {localize(
                              testing
                                ? 'com_ui_embedding_testing'
                                : 'com_ui_embedding_test_connection',
                            )}
                          </Button>
                          <DropdownMenu modal={false}>
                            <DropdownMenuTrigger asChild>
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                className="w-9 px-0 text-text-secondary"
                                aria-label={localize('com_ui_actions')}
                              >
                                <MoreHorizontal className="size-4" aria-hidden="true" />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end" className="z-[200]">
                              <DropdownMenuItem onSelect={() => openEdit(profile)}>
                                <Pencil className="size-4" aria-hidden="true" />
                                {localize('com_ui_edit')}
                              </DropdownMenuItem>
                              <DropdownMenuItem
                                variant="destructive"
                                onSelect={() => setDeletingProfile(profile)}
                              >
                                <Trash2 className="size-4" aria-hidden="true" />
                                {localize('com_ui_delete')}
                              </DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </div>
                      </div>
                    </div>

                    {failure ? (
                      <div
                        className="mt-3 rounded-lg border border-red-500/30 bg-red-500/5 p-3 text-sm"
                        role="alert"
                      >
                        <p className="font-medium text-text-primary">
                          {localize(embeddingTestErrorKeys[failure.code])}
                        </p>
                        {failure.code === 'NETWORK_POLICY_BLOCKED' ? (
                          <p className="mt-1 text-text-secondary">
                            {localize('com_ui_embedding_network_policy_help')}
                          </p>
                        ) : null}
                        {failure.code === 'EMBEDDING_DIMENSION_MISMATCH' ? (
                          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2 text-text-secondary">
                            <span>
                              {localize('com_ui_embedding_configured_dimensions', {
                                0: failure.configuredDimensions ?? '—',
                              })}
                            </span>
                            <span>
                              {localize('com_ui_embedding_actual_dimensions', {
                                0: failure.actualDimensions ?? '—',
                              })}
                            </span>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => openEdit(profile)}
                            >
                              {localize('com_ui_embedding_edit_configuration')}
                            </Button>
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </article>
                );
              })}
            </div>
          ) : null}
        </section>
      </div>

      {dialogOpen ? (
        <EmbeddingProfileDialog
          shared={shared}
          platform={platform}
          open
          profile={editingProfile}
          busy={formBusy}
          onOpenChange={handleDialogOpenChange}
          onSubmit={save}
        />
      ) : null}

      {deletingProfile ? (
        <ManagedResourceDeleteDialog
          open
          onOpenChange={(open) => !open && setDeletingProfile(null)}
          title={localize('com_ui_embedding_delete_title')}
          description={localize('com_ui_embedding_delete_confirm', {
            0: deletingProfile.model,
          })}
          confirmLabel={localize('com_ui_delete')}
          busy={deleteProfile.isLoading}
          onConfirm={remove}
        />
      ) : null}
    </div>
  );
}

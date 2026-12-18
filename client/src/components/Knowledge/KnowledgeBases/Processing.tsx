import { useState } from 'react';
import {
  Button,
  Input,
  OGDialog,
  OGDialogTemplate,
  Spinner,
  useToastContext,
} from '@lorehelm/client';
import type { ReactNode } from 'react';
import type {
  TEmbeddingProfile,
  TKnowledgeBase,
  TKnowledgeProcessingSettings,
} from '@lorehelm/data-provider';
import { KNOWLEDGE_BASE_NUMERIC_LIMITS } from '@lorehelm/data-provider';
import {
  useChangeKnowledgeBaseEmbeddingProfileMutation,
  useKnowledgeProcessing,
} from '~/data-provider';
import { useLocalize } from '~/hooks';
import EnableSwitch from '~/components/ui/EnableSwitch';

const defaultSettings: TKnowledgeProcessingSettings = {
  enhancedParsing: false,
  enhancedRetrieval: true,
  knowledgeTokenLimit: 12000,
};

type NumericField = keyof typeof KNOWLEDGE_BASE_NUMERIC_LIMITS;
type NumericErrors = Partial<Record<NumericField, string>>;

function normalizeNumericDraft(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '';
  return trimmed.replace(/^(-?)0+(?=\d)/, '$1');
}

function parseIntegerDraft(value: string): number | null {
  if (!/^-?\d+$/.test(value.trim())) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function SettingsSwitchRow({
  titleId,
  helpId,
  title,
  help,
  children,
}: {
  titleId: string;
  helpId: string;
  title: ReactNode;
  help: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="rounded-lg border border-border-light bg-surface-primary px-3.5 py-3">
      <div className="flex items-center justify-between gap-4">
        <p id={titleId} className="text-sm font-semibold text-text-primary">
          {title}
        </p>
        <div className="shrink-0">{children}</div>
      </div>
      <p id={helpId} className="mt-1 max-w-3xl text-xs leading-5 text-text-tertiary">
        {help}
      </p>
    </div>
  );
}

function ChangeEmbeddingProfileDialog({
  knowledgeBase,
  profiles,
  documentCount,
  onOpenChange,
}: {
  knowledgeBase: TKnowledgeBase;
  profiles: TEmbeddingProfile[];
  documentCount: number;
  onOpenChange: (open: boolean) => void;
}) {
  const localize = useLocalize();
  const { showToast } = useToastContext();
  const mutation = useChangeKnowledgeBaseEmbeddingProfileMutation(knowledgeBase);
  const candidates = profiles.filter(
    (profile) => profile.status === 'READY' && profile.id !== knowledgeBase.embeddingProfileId,
  );
  const [embeddingProfileId, setEmbeddingProfileId] = useState(candidates[0]?.id ?? '');

  const change = async () => {
    if (!embeddingProfileId) return;
    try {
      await mutation.mutateAsync({ embeddingProfileId, reindex: documentCount > 0 });
      showToast({ status: 'success', message: localize('com_ui_kb_embedding_changed') });
      onOpenChange(false);
    } catch {
      showToast({ status: 'error', message: localize('com_ui_kb_embedding_change_failed') });
    }
  };

  return (
    <OGDialog open onOpenChange={onOpenChange}>
      <OGDialogTemplate
        title={localize('com_ui_kb_change_embedding')}
        description={
          documentCount > 0 ? localize('com_ui_kb_change_embedding_reindex_help') : undefined
        }
        className="w-11/12 max-w-lg"
        main={
          candidates.length > 0 ? (
            <label className="block space-y-1.5">
              <span className="text-sm font-medium">{localize('com_ui_kb_embedding_model')}</span>
              <select
                className="h-10 w-full rounded-lg border border-border-medium bg-surface-primary px-3 text-sm"
                value={embeddingProfileId}
                onChange={(event) => setEmbeddingProfileId(event.target.value)}
              >
                {candidates.map((profile) => (
                  <option key={profile.id} value={profile.id}>
                    {profile.model}
                    {profile.dimensions ? `（${profile.dimensions} 维）` : ''}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <p className="text-sm text-text-secondary">
              {localize('com_ui_kb_no_alternative_embedding')}
            </p>
          )
        }
        selection={
          <Button
            type="button"
            variant="submit"
            disabled={!embeddingProfileId || mutation.isLoading}
            onClick={change}
          >
            {mutation.isLoading ? <Spinner className="size-4" /> : null}
            {localize(
              documentCount > 0
                ? 'com_ui_kb_change_and_reindex'
                : 'com_ui_kb_change_embedding_confirm',
            )}
          </Button>
        }
      />
    </OGDialog>
  );
}

export function KnowledgeProcessingSettings({
  knowledgeBase,
  profiles = [],
  documentCount = knowledgeBase.documentCount,
  onReindex,
}: {
  knowledgeBase: TKnowledgeBase;
  profiles?: TEmbeddingProfile[];
  documentCount?: number;
  onReindex?: () => Promise<boolean>;
}) {
  const localize = useLocalize();
  const { showToast } = useToastContext();
  const { settings: processingMutation, general: generalMutation } =
    useKnowledgeProcessing(knowledgeBase);
  const initialSettings: TKnowledgeProcessingSettings = {
    ...defaultSettings,
    enhancedRetrieval: knowledgeBase.processingSettings?.enhancedRetrieval ?? true,
    knowledgeTokenLimit:
      knowledgeBase.processingSettings?.knowledgeTokenLimit ?? defaultSettings.knowledgeTokenLimit,
    // Missing on legacy KBs means the frozen fast-parser default.
    enhancedParsing: knowledgeBase.processingSettings?.enhancedParsing === true,
  };
  const [settings, setSettings] = useState<TKnowledgeProcessingSettings>(initialSettings);
  const [persistedSettings, setPersistedSettings] =
    useState<TKnowledgeProcessingSettings>(initialSettings);
  const [chunkSizeDraft, setChunkSizeDraft] = useState(String(knowledgeBase.chunkSize));
  const [chunkOverlapDraft, setChunkOverlapDraft] = useState(String(knowledgeBase.chunkOverlap));
  const [knowledgeTokenLimitDraft, setKnowledgeTokenLimitDraft] = useState(
    String(initialSettings.knowledgeTokenLimit),
  );
  const [numericErrors, setNumericErrors] = useState<NumericErrors>({});
  const [changeModelOpen, setChangeModelOpen] = useState(false);
  const [reindexPromptOpen, setReindexPromptOpen] = useState(false);
  const [reindexing, setReindexing] = useState(false);
  const processingBusy = processingMutation.isLoading;

  const persistProcessing = async (next: TKnowledgeProcessingSettings) => {
    const previous = persistedSettings;
    setSettings(next);
    try {
      await processingMutation.mutateAsync(next);
      setPersistedSettings(next);
      showToast({ status: 'success', message: localize('com_ui_kb_settings_saved') });
    } catch {
      setSettings(previous);
      showToast({ status: 'error', message: localize('com_ui_kb_processing_failed') });
    }
  };

  const saveGeneral = async () => {
    const chunkSize = parseIntegerDraft(chunkSizeDraft);
    const chunkOverlap = parseIntegerDraft(chunkOverlapDraft);
    const knowledgeTokenLimit = parseIntegerDraft(knowledgeTokenLimitDraft);
    const errors: NumericErrors = {};
    if (
      chunkSize === null ||
      chunkSize < KNOWLEDGE_BASE_NUMERIC_LIMITS.chunkSize.min ||
      chunkSize > KNOWLEDGE_BASE_NUMERIC_LIMITS.chunkSize.max
    )
      errors.chunkSize = localize('com_ui_kb_chunk_size_error');
    if (
      chunkOverlap === null ||
      chunkOverlap < KNOWLEDGE_BASE_NUMERIC_LIMITS.chunkOverlap.min ||
      chunkOverlap > KNOWLEDGE_BASE_NUMERIC_LIMITS.chunkOverlap.max
    )
      errors.chunkOverlap = localize('com_ui_kb_chunk_overlap_range_error');
    else if (chunkSize !== null && chunkOverlap >= chunkSize)
      errors.chunkOverlap = localize('com_ui_kb_chunk_overlap_relation_error');
    if (
      knowledgeTokenLimit === null ||
      knowledgeTokenLimit < KNOWLEDGE_BASE_NUMERIC_LIMITS.knowledgeTokenLimit.min
    )
      errors.knowledgeTokenLimit = localize('com_ui_kb_knowledge_budget_min_error');
    else if (knowledgeTokenLimit > KNOWLEDGE_BASE_NUMERIC_LIMITS.knowledgeTokenLimit.max)
      errors.knowledgeTokenLimit = localize('com_ui_kb_knowledge_budget_max_error');
    setNumericErrors(errors);
    if (
      Object.keys(errors).length > 0 ||
      chunkSize === null ||
      chunkOverlap === null ||
      knowledgeTokenLimit === null
    ) {
      showToast({ status: 'error', message: localize('com_ui_kb_settings_check') });
      return;
    }
    const chunkChanged =
      chunkSize !== knowledgeBase.chunkSize || chunkOverlap !== knowledgeBase.chunkOverlap;
    const nextProcessing = {
      ...persistedSettings,
      knowledgeTokenLimit,
    };
    try {
      await generalMutation.mutateAsync({
        chunkSize,
        chunkOverlap,
        processingSettings: nextProcessing,
      });
      setSettings((current) => ({
        ...current,
        knowledgeTokenLimit: nextProcessing.knowledgeTokenLimit,
      }));
      setPersistedSettings(nextProcessing);
      setChunkSizeDraft(String(chunkSize));
      setChunkOverlapDraft(String(chunkOverlap));
      setKnowledgeTokenLimitDraft(String(knowledgeTokenLimit));
      showToast({ status: 'success', message: localize('com_ui_kb_general_settings_saved') });
      if (chunkChanged && documentCount > 0) setReindexPromptOpen(true);
    } catch {
      showToast({ status: 'error', message: localize('com_ui_kb_processing_failed') });
    }
  };

  const reindexNow = async () => {
    if (!onReindex) return;
    setReindexing(true);
    try {
      const succeeded = await onReindex();
      if (succeeded) setReindexPromptOpen(false);
    } finally {
      setReindexing(false);
    }
  };

  return (
    <section
      className="space-y-4"
      aria-labelledby="kb-settings-heading"
      data-testid="kb-settings-section"
    >
      <h2 id="kb-settings-heading" className="text-xl font-semibold">
        {localize('com_ui_kb_processing_settings')}
      </h2>

      <div
        className="lorehelm-content-surface space-y-5 rounded-xl border border-border-light bg-surface-secondary p-4 sm:p-5"
        data-testid="kb-general-settings"
      >
        <h3 className="text-base font-semibold">{localize('com_ui_kb_general_settings')}</h3>
        <div className="grid gap-5 sm:grid-cols-3">
          <label className="space-y-1.5">
            <span className="text-sm font-semibold text-text-primary">
              {localize('com_ui_kb_chunk_size')}
            </span>
            <Input
              type="number"
              min={KNOWLEDGE_BASE_NUMERIC_LIMITS.chunkSize.min}
              max={KNOWLEDGE_BASE_NUMERIC_LIMITS.chunkSize.max}
              value={chunkSizeDraft}
              aria-invalid={Boolean(numericErrors.chunkSize)}
              aria-describedby={numericErrors.chunkSize ? 'kb-chunk-size-error' : undefined}
              onChange={(event) => {
                setChunkSizeDraft(event.target.value);
                setNumericErrors((current) => ({ ...current, chunkSize: undefined }));
              }}
              onBlur={() => setChunkSizeDraft(normalizeNumericDraft(chunkSizeDraft))}
            />
            {numericErrors.chunkSize ? (
              <span
                id="kb-chunk-size-error"
                role="alert"
                className="block text-xs text-text-destructive"
              >
                {numericErrors.chunkSize}
              </span>
            ) : null}
          </label>
          <label className="space-y-1.5">
            <span className="text-sm font-semibold text-text-primary">
              {localize('com_ui_kb_chunk_overlap')}
            </span>
            <Input
              type="number"
              min={KNOWLEDGE_BASE_NUMERIC_LIMITS.chunkOverlap.min}
              max={KNOWLEDGE_BASE_NUMERIC_LIMITS.chunkOverlap.max}
              value={chunkOverlapDraft}
              aria-invalid={Boolean(numericErrors.chunkOverlap)}
              aria-describedby={numericErrors.chunkOverlap ? 'kb-chunk-overlap-error' : undefined}
              onChange={(event) => {
                setChunkOverlapDraft(event.target.value);
                setNumericErrors((current) => ({ ...current, chunkOverlap: undefined }));
              }}
              onBlur={() => setChunkOverlapDraft(normalizeNumericDraft(chunkOverlapDraft))}
            />
            {numericErrors.chunkOverlap ? (
              <span
                id="kb-chunk-overlap-error"
                role="alert"
                className="block text-xs text-text-destructive"
              >
                {numericErrors.chunkOverlap}
              </span>
            ) : null}
          </label>
          <label className="space-y-1.5">
            <span className="text-sm font-semibold text-text-primary">
              {localize('com_ui_kb_knowledge_budget')}
            </span>
            <Input
              type="number"
              min={KNOWLEDGE_BASE_NUMERIC_LIMITS.knowledgeTokenLimit.min}
              max={KNOWLEDGE_BASE_NUMERIC_LIMITS.knowledgeTokenLimit.max}
              aria-label={localize('com_ui_kb_knowledge_budget')}
              aria-describedby={`kb-knowledge-budget-help${numericErrors.knowledgeTokenLimit ? ' kb-knowledge-budget-error' : ''}`}
              value={knowledgeTokenLimitDraft}
              aria-invalid={Boolean(numericErrors.knowledgeTokenLimit)}
              onChange={(event) => {
                setKnowledgeTokenLimitDraft(event.target.value);
                setNumericErrors((current) => ({ ...current, knowledgeTokenLimit: undefined }));
              }}
              onBlur={() =>
                setKnowledgeTokenLimitDraft(normalizeNumericDraft(knowledgeTokenLimitDraft))
              }
            />
            <span
              id="kb-knowledge-budget-help"
              className="block text-xs leading-5 text-text-secondary"
            >
              {localize('com_ui_kb_knowledge_budget_help')}
            </span>
            {numericErrors.knowledgeTokenLimit ? (
              <span
                id="kb-knowledge-budget-error"
                role="alert"
                className="block text-xs text-text-destructive"
              >
                {numericErrors.knowledgeTokenLimit}
              </span>
            ) : null}
          </label>
        </div>
        <Button
          type="button"
          variant="submit"
          size="sm"
          disabled={generalMutation.isLoading}
          onClick={() => void saveGeneral()}
        >
          {generalMutation.isLoading ? <Spinner className="size-4" /> : null}
          {localize('com_ui_kb_save_general_settings')}
        </Button>
      </div>

      <div
        className="lorehelm-content-surface space-y-3 rounded-xl border border-border-light bg-surface-secondary p-4 sm:p-5"
        data-testid="kb-advanced-settings"
      >
        <h3 className="text-base font-semibold">{localize('com_ui_kb_advanced_settings')}</h3>
        <div className="rounded-lg border border-border-light bg-surface-primary px-3.5 py-3">
          <div className="flex items-center justify-between gap-4">
            <p className="text-sm font-semibold text-text-primary">
              {localize('com_ui_kb_embedding_model')}
            </p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setChangeModelOpen(true)}
            >
              {localize('com_ui_kb_change_embedding')}
            </Button>
          </div>
          <p className="mt-1 break-all font-mono text-xs leading-5 text-text-tertiary">
            {knowledgeBase.embeddingModel ?? knowledgeBase.embeddingProfileId}
          </p>
        </div>

        <SettingsSwitchRow
          titleId="kb-enhanced-parsing-label"
          helpId="kb-enhanced-parsing-help"
          title={localize('com_ui_kb_enhanced_parsing')}
          help={localize('com_ui_kb_enhanced_parsing_help')}
        >
          <EnableSwitch
            checked={settings.enhancedParsing === true}
            disabled={processingBusy}
            onCheckedChange={(enhancedParsing) =>
              void persistProcessing({ ...settings, enhancedParsing })
            }
            aria-labelledby="kb-enhanced-parsing-label"
            aria-describedby="kb-enhanced-parsing-help"
          />
        </SettingsSwitchRow>

        <SettingsSwitchRow
          titleId="kb-enhanced-retrieval-label"
          helpId="kb-enhanced-retrieval-help"
          title={localize('com_ui_kb_enhanced_retrieval')}
          help={localize('com_ui_kb_enhanced_retrieval_help')}
        >
          <EnableSwitch
            checked={settings.enhancedRetrieval}
            disabled={processingBusy}
            onCheckedChange={(enhancedRetrieval) =>
              void persistProcessing({ ...settings, enhancedRetrieval })
            }
            aria-labelledby="kb-enhanced-retrieval-label"
            aria-describedby="kb-enhanced-retrieval-help"
          />
        </SettingsSwitchRow>

        {processingMutation.isError ? (
          <p role="alert" className="text-sm text-text-destructive">
            {localize('com_ui_kb_processing_failed')}
          </p>
        ) : null}
      </div>

      {changeModelOpen ? (
        <ChangeEmbeddingProfileDialog
          knowledgeBase={knowledgeBase}
          profiles={profiles}
          documentCount={documentCount}
          onOpenChange={setChangeModelOpen}
        />
      ) : null}
      <OGDialog open={reindexPromptOpen} onOpenChange={setReindexPromptOpen}>
        <OGDialogTemplate
          title={localize('com_ui_kb_reindex_required_title')}
          description={localize('com_ui_kb_reindex_required_help')}
          className="w-11/12 max-w-lg"
          buttons={
            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setReindexPromptOpen(false)}>
                {localize('com_ui_kb_reindex_later')}
              </Button>
              <Button
                type="button"
                variant="submit"
                disabled={!onReindex || reindexing}
                onClick={() => void reindexNow()}
              >
                {reindexing ? <Spinner className="size-4" /> : null}
                {localize('com_ui_kb_reindex_now')}
              </Button>
            </div>
          }
        />
      </OGDialog>
    </section>
  );
}

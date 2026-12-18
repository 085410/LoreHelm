import { memo, useEffect, useMemo } from 'react';
import { BookOpenText, X } from 'lucide-react';
import useNormalChatKnowledgeBases from '~/hooks/KnowledgeBases/useNormalChatKnowledgeBases';
import { useLocalize } from '~/hooks';

function KnowledgeBaseSelect() {
  const localize = useLocalize();
  const {
    conversation,
    knowledgeBases,
    selectKnowledgeBase,
    clearUnavailableKnowledgeBase,
    isLoaded,
  } = useNormalChatKnowledgeBases();
  const selected = useMemo(
    () =>
      knowledgeBases.find((knowledgeBase) => knowledgeBase.id === conversation?.knowledgeBaseId),
    [conversation?.knowledgeBaseId, knowledgeBases],
  );

  useEffect(() => {
    if (isLoaded && conversation?.knowledgeBaseId && !selected) {
      void clearUnavailableKnowledgeBase();
    }
  }, [clearUnavailableKnowledgeBase, conversation?.knowledgeBaseId, isLoaded, selected]);

  if (!conversation?.knowledgeBaseId) return null;
  return (
    <div
      className="inline-flex h-8 max-w-64 items-center gap-1.5 rounded-full border border-border-medium bg-transparent px-2.5 text-[13px] font-medium"
      data-testid="knowledge-base-chip"
    >
      <BookOpenText className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span className="truncate">
        {localize('com_ui_knowledge_base')}:{' '}
        {selected?.name ?? localize('com_ui_knowledge_base_unavailable')}
      </span>
      <button
        type="button"
        className="rounded-full p-0.5 hover:bg-surface-hover"
        aria-label={localize('com_ui_clear')}
        onClick={() => void selectKnowledgeBase(null)}
      >
        <X className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}

export default memo(KnowledgeBaseSelect);

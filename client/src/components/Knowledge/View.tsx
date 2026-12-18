import WorkspaceBackground from '~/components/ui/WorkspaceBackground';
import { useSearchParams } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';
import EmbeddingProfilesView from './EmbeddingProfiles';
import KnowledgeBaseList from './KnowledgeBases/List';
import { useKnowledgeBaseManagementQuery } from '~/data-provider';

type KnowledgeTab = 'knowledge-bases' | 'shared-knowledge-bases' | 'platform-knowledge-bases';

const tabDescriptions = {
  'knowledge-bases': {
    key: 'com_ui_kb_my_description',
    defaultValue: '整理个人文档与资料，在日常对话中按需使用，建立属于你的专属知识库 📖',
  },
  'shared-knowledge-bases': {
    key: 'com_ui_kb_enterprise_description',
    defaultValue:
      '👋 管理员，在这里维护企业共享知识库，集中管理团队文档与业务资料，供企业成员共享，并为企业智能助手提供统一的知识支持。',
  },
  'platform-knowledge-bases': {
    key: 'com_ui_kb_official_description',
    defaultValue: '👋 平台管理员，维护 LoreHelm 官方知识库，并随官方智能助手分发给企业租户。',
  },
} as const;

export default function KnowledgeView() {
  const localize = useLocalize();
  const [searchParams, setSearchParams] = useSearchParams();
  const management = useKnowledgeBaseManagementQuery();
  const requestedTab = searchParams.get('tab');
  const settingsOpen = searchParams.get('settings') === 'embedding';
  let tab: KnowledgeTab = 'knowledge-bases';
  if (requestedTab === 'shared-knowledge-bases' && management.data?.canManage) {
    tab = requestedTab;
  }
  if (requestedTab === 'platform-knowledge-bases' && management.data?.canManageCatalog) {
    tab = requestedTab;
  }
  const tabDescription = tabDescriptions[tab];
  const setTab = (nextTab: KnowledgeTab) => {
    const next = new URLSearchParams(searchParams);
    if (nextTab === 'knowledge-bases') next.delete('tab');
    else next.set('tab', nextTab);
    next.delete('settings');
    setSearchParams(next, { replace: true });
  };
  const tabs: Array<[KnowledgeTab, string]> = [['knowledge-bases', localize('com_ui_kb_my_title')]];
  if (management.data?.canManage) {
    tabs.push(['shared-knowledge-bases', localize('com_ui_kb_enterprise_title')]);
  }
  if (management.data?.canManageCatalog) {
    tabs.push(['platform-knowledge-bases', localize('com_ui_kb_official_title')]);
  }

  const openEmbeddingSettings = () => {
    const next = new URLSearchParams(searchParams);
    next.set('settings', 'embedding');
    setSearchParams(next, { replace: true });
  };
  const closeEmbeddingSettings = () => {
    const next = new URLSearchParams(searchParams);
    next.delete('settings');
    setSearchParams(next, { replace: true });
  };

  const renderTab = () => {
    switch (tab) {
      case 'knowledge-bases':
        return <KnowledgeBaseList onOpenEmbeddingProfiles={openEmbeddingSettings} />;
      case 'shared-knowledge-bases':
        return <KnowledgeBaseList shared onOpenEmbeddingProfiles={openEmbeddingSettings} />;
      default:
        return <KnowledgeBaseList platform onOpenEmbeddingProfiles={openEmbeddingSettings} />;
    }
  };

  const renderSettings = () => (
    <section className="space-y-5">
      <button
        type="button"
        className="inline-flex items-center gap-1.5 text-sm text-text-secondary transition-colors hover:text-text-primary"
        onClick={closeEmbeddingSettings}
      >
        <ArrowLeft className="size-4" /> {localize('com_ui_kb_back_to_list')}
      </button>
      <EmbeddingProfilesView
        embedded
        shared={tab === 'shared-knowledge-bases'}
        platform={tab === 'platform-knowledge-bases'}
      />
    </section>
  );

  return (
    <WorkspaceBackground className="lorehelm-workspace-background flex h-full min-h-0 flex-col overflow-auto text-text-primary">
      <div className="rate-page-body flex flex-1 flex-col gap-5">
        <nav
          className="flex flex-wrap gap-1 border-b border-border-light"
          aria-label={localize('com_ui_knowledge_base')}
        >
          {tabs.map(([value, label]) => (
            <button
              key={value}
              type="button"
              className={cn(
                'border-b-2 px-4 py-2 text-sm font-medium',
                tab === value
                  ? 'border-text-primary text-text-primary'
                  : 'border-transparent text-text-secondary hover:text-text-primary',
              )}
              onClick={() => setTab(value)}
            >
              {label}
            </button>
          ))}
        </nav>
        <p className="min-w-0 shrink-0 text-sm leading-6 text-text-secondary">
          {localize(tabDescription.key, {
            defaultValue: tabDescription.defaultValue,
            fallbackLng: [],
          })}
          {tab === 'platform-knowledge-bases' ? (
            <span className="font-medium text-text-primary">
              {' '}
              {localize('com_ui_kb_official_usage_notice', {
                defaultValue: '💡 注意：仅随 LoreHelm 官方智能助手使用，不支持日常对话直接使用。',
                fallbackLng: [],
              })}
            </span>
          ) : null}
        </p>
        {settingsOpen ? renderSettings() : renderTab()}
      </div>
    </WorkspaceBackground>
  );
}

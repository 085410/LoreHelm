import ExportPdf from './ExportPdf';
import { memo } from 'react';
import { useRecoilValue } from 'recoil';
import { useParams } from 'react-router-dom';
import { useMediaQuery } from '@lorehelm/client';
import { ChevronRight } from 'lucide-react';
import { Constants, ConversationMode, getConversationMode } from '@lorehelm/data-provider';
import ModelSelector from './Menus/Endpoints/ModelSelector';
import AssistantIdentity from './AssistantIdentity';
import AccountSettings from '~/components/Nav/AccountSettings';
import { useGetStartupConfig } from '~/data-provider';
import { OpenSidebar } from './Menus';
import { cn } from '~/utils';
import { useWorkspaceLayout } from '~/components/ui/Layout';
import { useLocalize } from '~/hooks';
import store from '~/store';

function Header() {
  const { conversationId } = useParams();
  const { data: startupConfig } = useGetStartupConfig();
  const navVisible = useRecoilValue(store.sidebarExpanded);
  const conversation = useRecoilValue(store.conversationByIndex(0));
  const isAssistantChat = getConversationMode(conversation) === ConversationMode.ASSISTANT_CHAT;
  const { historyOpen, setHistoryOpen } = useWorkspaceLayout();
  const localize = useLocalize();

  const isSmallScreen = useMediaQuery('(max-width: 768px)');

  return (
    <div className="lorehelm-chat-header absolute top-0 z-10 flex h-[52px] w-full items-center justify-between p-2 font-semibold text-text-primary">
      <div className="hide-scrollbar flex min-w-0 flex-1 items-center gap-2 overflow-x-auto">
        <div className="mx-1 flex items-center">
          {isSmallScreen ? <OpenSidebar /> : null}
          {!historyOpen && !(navVisible && isSmallScreen) && (
            <button
              type="button"
              id="rate-history-expand"
              className="lorehelm-history-expand"
              aria-label={`${localize('com_ui_expand')} ${localize('com_ui_chat_history')}`}
              title={`${localize('com_ui_expand')} ${localize('com_ui_chat_history')}`}
              aria-expanded={false}
              aria-controls="lorehelm-history-panel"
              onClick={() => setHistoryOpen(true)}
            >
              <ChevronRight className="size-5" aria-hidden="true" />
            </button>
          )}
          {!(navVisible && isSmallScreen) && (
            <div
              className={cn(
                'flex items-center gap-2 pl-2',
                !isSmallScreen ? 'transition-all duration-200 ease-in-out' : '',
              )}
            >
              {isAssistantChat ? (
                <AssistantIdentity />
              ) : (
                <ModelSelector startupConfig={startupConfig} />
              )}
            </div>
          )}
        </div>
      </div>
      {conversationId !== Constants.NEW_CONVO && <ExportPdf conversation={conversation} />}
      {isSmallScreen && (
        <div className="shrink-0">
          <AccountSettings collapsed />
        </div>
      )}
    </div>
  );
}

const MemoizedHeader = memo(Header);
MemoizedHeader.displayName = 'Header';

export default MemoizedHeader;

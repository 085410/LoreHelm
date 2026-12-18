import { useState, useEffect } from 'react';
import {
  useSearchEnabled,
  useAssistantsMap,
  useAuthContext,
  useAgentsMap,
  useAgentStateEvents,
  useFileMap,
  useMCPStateEvents,
} from '~/hooks';
import {
  AssistantsMapContext,
  AgentsMapContext,
  SetConvoProvider,
  FileMapContext,
} from '~/Providers';
import KeyboardShortcutsDialog from '~/components/Nav/KeyboardShortcutsDialog';
import KeyboardDeleteDialog from '~/components/Nav/KeyboardDeleteDialog';
import { useUserTermsQuery, useGetStartupConfig, useTitleGeneration } from '~/data-provider';
import useKeyboardShortcuts from '~/hooks/useKeyboardShortcuts';
import { UnifiedSidebar } from '~/components/UnifiedSidebar';
import { TermsAndConditionsModal } from '~/components/ui';
import { useHealthCheck } from '~/data-provider';
import { Banner } from '~/components/Banners';
import Workspace from './Layouts/Workspace';
import { ModelAccessProvider } from '~/Providers/ModelAccessContext';
import useMobileViewport from '~/hooks/useMobileViewport';
import { LayoutContext } from '~/components/ui/Layout';

/** Isolates keyboard shortcut listeners so they only mount after auth. */
function KeyboardShortcutsProvider() {
  useKeyboardShortcuts();
  return (
    <>
      <KeyboardShortcutsDialog />
      <KeyboardDeleteDialog />
    </>
  );
}

export default function Root() {
  const [showTerms, setShowTerms] = useState(false);
  const [bannerHeight, setBannerHeight] = useState(0);
  const [immersive, setImmersive] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);

  const { isAuthenticated, logout } = useAuthContext();
  const viewportRef = useMobileViewport(isAuthenticated, { keyboardOnly: true });
  useTitleGeneration(isAuthenticated);

  useHealthCheck(isAuthenticated);
  useMCPStateEvents(isAuthenticated);
  useAgentStateEvents(isAuthenticated);

  const assistantsMap = useAssistantsMap({ isAuthenticated });
  const agentsMap = useAgentsMap({ isAuthenticated });
  const fileMap = useFileMap({ isAuthenticated });

  const { data: config } = useGetStartupConfig();
  const { data: termsData } = useUserTermsQuery({
    enabled: isAuthenticated && config?.interface?.termsOfService?.modalAcceptance === true,
  });

  useSearchEnabled(isAuthenticated);

  useEffect(() => {
    if (termsData) {
      setShowTerms(!termsData.termsAccepted);
    }
  }, [termsData]);

  const handleAcceptTerms = () => {
    setShowTerms(false);
  };

  const handleDeclineTerms = () => {
    setShowTerms(false);
    logout('/login?redirect=false');
  };

  if (!isAuthenticated) {
    return null;
  }

  return (
    <ModelAccessProvider>
      <SetConvoProvider>
        <FileMapContext.Provider value={fileMap}>
          <AssistantsMapContext.Provider value={assistantsMap}>
            <AgentsMapContext.Provider value={agentsMap}>
              <Banner onHeightChange={setBannerHeight} />
              <LayoutContext.Provider
                value={{ immersive, setImmersive, historyOpen, setHistoryOpen }}
              >
                <div
                  ref={viewportRef}
                  className="rate-app flex"
                  style={{
                    height: `calc(var(--rate-viewport-height, 100dvh) - ${bannerHeight}px)`,
                  }}
                >
                  <div className="relative z-0 flex h-full w-full overflow-hidden">
                    {!immersive && <UnifiedSidebar />}
                    <Workspace />
                  </div>
                </div>
              </LayoutContext.Provider>
            </AgentsMapContext.Provider>
            {config?.interface?.termsOfService?.modalAcceptance === true && (
              <TermsAndConditionsModal
                open={showTerms}
                onOpenChange={setShowTerms}
                onAccept={handleAcceptTerms}
                onDecline={handleDeclineTerms}
                title={config.interface.termsOfService.modalTitle}
                modalContent={config.interface.termsOfService.modalContent}
              />
            )}
            <KeyboardShortcutsProvider />
          </AssistantsMapContext.Provider>
        </FileMapContext.Provider>
      </SetConvoProvider>
    </ModelAccessProvider>
  );
}

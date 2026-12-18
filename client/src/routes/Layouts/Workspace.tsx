import { useRecoilValue } from 'recoil';
import { Outlet } from 'react-router-dom';
import { useMediaQuery } from '@lorehelm/client';
import store from '~/store';
import Header from '~/components/ui/Header';
import { useWorkspaceLayout } from '~/components/ui/Layout';

const workspaceClassName = 'relative flex h-full max-w-full flex-1 flex-col overflow-hidden';

export default function Workspace() {
  const isSmallScreen = useMediaQuery('(max-width: 768px)');
  const sidebarExpanded = useRecoilValue(store.sidebarExpanded);
  const sidebarCollapsed = useRecoilValue(store.sidebarCollapsed);
  const { immersive } = useWorkspaceLayout();
  const shifted = isSmallScreen && !immersive && sidebarExpanded;
  return (
    <div
      className={workspaceClassName}
      style={{
        transform: shifted
          ? `translateX(${sidebarCollapsed ? '64px' : 'min(85vw, 380px)'})`
          : 'none',
        transition: 'transform 300ms cubic-bezier(0.2, 0, 0, 1)',
      }}
      inert={shifted ? '' : undefined}
    >
      {!immersive && <Header />}
      <div className="rate-app-content">
        <Outlet />
      </div>
    </div>
  );
}

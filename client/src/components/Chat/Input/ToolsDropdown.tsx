import React, { useRef, useState, useCallback } from 'react';
import * as Ariakit from '@ariakit/react';
import { TooltipAnchor, DropdownPopup, PinIcon } from '@lorehelm/client';
import { ScrollText, Settings2, TerminalSquareIcon } from 'lucide-react';
import type { MenuItemProps } from '~/common';
import type { TKnowledgeBase } from '@lorehelm/data-provider';
import {
  Permissions,
  ArtifactModes,
  PermissionTypes,
  defaultAgentCapabilities,
  modelToolRequestsAllowed,
} from '@lorehelm/data-provider';
import { useLocalize, useHasAccess, useAgentCapabilities } from '~/hooks';
import ArtifactsSubMenu from '~/components/Chat/Input/ArtifactsSubMenu';
import MCPSubMenu from '~/components/Chat/Input/MCPSubMenu';
import OntologyIcon from '~/components/RemoteKnowledge/Icon';
import { OntologyDialog } from './Ontology';
import useOntologySources from '~/hooks/Chat/useOntologySources';
import KnowledgeBaseSubMenu from '~/components/Chat/Input/KnowledgeBaseSubMenu';
import { useGetStartupConfig } from '~/data-provider';
import { useBadgeRowContext } from '~/Providers';
import { cn } from '~/utils';

interface ToolsDropdownProps {
  assistantMode?: boolean;
  disabled?: boolean;
  knowledgeBases?: TKnowledgeBase[];
}

const ToolsDropdown = ({
  assistantMode = false,
  disabled,
  knowledgeBases = [],
}: ToolsDropdownProps) => {
  const localize = useLocalize();
  const context = useBadgeRowContext();
  const ontology = useOntologySources();
  const [ontologyOpen, setOntologyOpen] = useState(false);
  const ontologyTriggerRef = useRef<HTMLButtonElement>(null);
  const { data: startupConfig } = useGetStartupConfig();
  const ontologyAvailable = startupConfig?.ontologyMaintenance === false;

  const { codeEnabled, artifactsEnabled, skillsEnabled } = useAgentCapabilities(
    context?.agentsConfig?.capabilities ?? defaultAgentCapabilities,
  );

  const canRunCode = useHasAccess({
    permissionType: PermissionTypes.RUN_CODE,
    permission: Permissions.USE,
  });

  const canUseMcp = useHasAccess({
    permissionType: PermissionTypes.MCP_SERVERS,
    permission: Permissions.USE,
  });

  const canUseSkills = useHasAccess({
    permissionType: PermissionTypes.SKILLS,
    permission: Permissions.USE,
  });

  const [isPopoverActive, setIsPopoverActive] = useState(false);
  const isDisabled = disabled ?? false;
  const { skills, artifacts, mcpServerManager, codeInterpreter } = context ?? {};
  const { isPinned: isCodePinned, setIsPinned: setIsCodePinned } = codeInterpreter ?? {};
  const { isPinned: isArtifactsPinned, setIsPinned: setIsArtifactsPinned } = artifacts ?? {};
  const { isPinned: isSkillsPinned, setIsPinned: setIsSkillsPinned } = skills ?? {};

  const handleCodeInterpreterToggle = useCallback(() => {
    const newValue = !codeInterpreter?.toggleState;
    codeInterpreter?.debouncedChange({ value: newValue });
  }, [codeInterpreter]);

  const handleArtifactsToggle = useCallback(() => {
    const currentState = artifacts?.toggleState;
    if (!currentState || currentState === '') {
      artifacts?.debouncedChange({ value: ArtifactModes.DEFAULT });
    } else {
      artifacts?.debouncedChange({ value: '' });
    }
  }, [artifacts]);

  const handleShadcnToggle = useCallback(() => {
    const currentState = artifacts?.toggleState;
    if (currentState === ArtifactModes.SHADCNUI) {
      artifacts?.debouncedChange({ value: ArtifactModes.DEFAULT });
    } else {
      artifacts?.debouncedChange({ value: ArtifactModes.SHADCNUI });
    }
  }, [artifacts]);

  const handleCustomToggle = useCallback(() => {
    const currentState = artifacts?.toggleState;
    if (currentState === ArtifactModes.CUSTOM) {
      artifacts?.debouncedChange({ value: ArtifactModes.DEFAULT });
    } else {
      artifacts?.debouncedChange({ value: ArtifactModes.CUSTOM });
    }
  }, [artifacts]);

  const handleSkillsToggle = useCallback(() => {
    const newValue = !skills?.toggleState;
    skills?.debouncedChange({ value: newValue });
  }, [skills]);

  const mcpPlaceholder = startupConfig?.interface?.mcpServers?.placeholder;

  const dropdownItems: MenuItemProps[] = [];
  if (!assistantMode && ontologyAvailable)
    dropdownItems.push({
      id: 'tools-menu-ontology',
      onClick: () => setOntologyOpen(true),
      render: (props) => (
        <div {...props} data-testid="tools-menu-ontology">
          <div className="flex items-center gap-2">
            <OntologyIcon className="icon-md" aria-hidden="true" />
            <span>{localize('com_ui_ontology_enhancement')}</span>
          </div>
          {ontology.value.length > 0 && (
            <span className="text-xs text-[var(--rate-accent)]">{ontology.value.length}</span>
          )}
        </div>
      ),
    });

  if (!assistantMode && canUseSkills && skillsEnabled) {
    dropdownItems.push({
      onClick: handleSkillsToggle,
      hideOnClick: false,
      render: (props) => (
        <div {...props} data-testid="tools-menu-skills">
          <div className="flex items-center gap-2">
            <ScrollText className="icon-md" aria-hidden="true" />
            <span>{localize('com_ui_skills')}</span>
          </div>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setIsSkillsPinned?.(!isSkillsPinned);
            }}
            className={cn(
              'rounded p-1 transition-all duration-200',
              'hover:bg-surface-secondary hover:shadow-sm',
              !isSkillsPinned && 'text-text-secondary hover:text-text-primary',
            )}
            aria-label={isSkillsPinned ? localize('com_ui_unpin') : localize('com_ui_pin')}
          >
            <div className="h-4 w-4">
              <PinIcon unpin={isSkillsPinned} />
            </div>
          </button>
        </div>
      ),
    });
  }

  if (!assistantMode && canRunCode && codeEnabled) {
    dropdownItems.push({
      onClick: handleCodeInterpreterToggle,
      hideOnClick: false,
      render: (props) => (
        <div {...props}>
          <div className="flex items-center gap-2">
            <TerminalSquareIcon className="icon-md" aria-hidden="true" />
            <span>{localize('com_ui_run_code')}</span>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setIsCodePinned?.(!isCodePinned);
              }}
              className={cn(
                'rounded p-1 transition-all duration-200',
                'hover:bg-surface-secondary hover:shadow-sm',
                !isCodePinned && 'text-text-primary hover:text-text-primary',
              )}
              aria-label={isCodePinned ? 'Unpin' : 'Pin'}
            >
              <div className="h-4 w-4">
                <PinIcon unpin={isCodePinned} />
              </div>
            </button>
          </div>
        </div>
      ),
    });
  }

  if (!assistantMode && artifactsEnabled && setIsArtifactsPinned != null) {
    dropdownItems.push({
      hideOnClick: false,
      render: (props) => (
        <ArtifactsSubMenu
          {...props}
          isArtifactsPinned={isArtifactsPinned ?? false}
          setIsArtifactsPinned={setIsArtifactsPinned}
          artifactsMode={artifacts?.toggleState as string}
          handleArtifactsToggle={handleArtifactsToggle}
          handleShadcnToggle={handleShadcnToggle}
          handleCustomToggle={handleCustomToggle}
        />
      ),
    });
  }

  const { availableMCPServers } = mcpServerManager ?? {};
  if (
    !assistantMode &&
    modelToolRequestsAllowed(context?.modelCapabilities) &&
    canUseMcp &&
    availableMCPServers &&
    availableMCPServers.length > 0
  ) {
    dropdownItems.push({
      id: 'tools-menu-mcp',
      hideOnClick: false,
      render: (props) => <MCPSubMenu {...props} placeholder={mcpPlaceholder} />,
    });
  }

  if (!assistantMode && knowledgeBases.length > 0) {
    dropdownItems.push({
      hideOnClick: false,
      render: (props) => <KnowledgeBaseSubMenu {...props} knowledgeBases={knowledgeBases} />,
    });
  }

  if (dropdownItems.length === 0) {
    return null;
  }

  const menuTrigger = (
    <TooltipAnchor
      render={
        <Ariakit.MenuButton
          ref={ontologyTriggerRef}
          disabled={isDisabled}
          id="tools-dropdown-button"
          aria-label={localize('com_ui_tools')}
          className={cn(
            'flex size-9 items-center justify-center rounded-full p-1 hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-opacity-50',
            isPopoverActive && 'bg-surface-hover',
          )}
        >
          <div className="flex w-full items-center justify-center gap-2">
            <Settings2 className="size-4" aria-hidden="true" />
          </div>
        </Ariakit.MenuButton>
      }
      id="tools-dropdown-button"
      description={localize('com_ui_tools')}
      disabled={isDisabled}
    />
  );

  return (
    <>
      <DropdownPopup
        className={cn(
          'lorehelm-tools-menu',
          dropdownItems.length === 1 &&
            dropdownItems[0].id === 'tools-menu-mcp' &&
            'lorehelm-tools-menu-compact',
        )}
        itemClassName="flex min-h-8 w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-[13px] leading-5 hover:bg-surface-hover md:px-2 md:py-1.5"
        menuId="tools-dropdown-menu"
        isOpen={isPopoverActive}
        setIsOpen={setIsPopoverActive}
        modal={true}
        unmountOnHide={true}
        trigger={menuTrigger}
        items={dropdownItems}
        iconClassName="mr-0"
      />
      {ontologyAvailable && (
        <OntologyDialog
          open={ontologyOpen}
          onOpenChange={setOntologyOpen}
          triggerRef={ontologyTriggerRef}
        />
      )}
    </>
  );
};

export default React.memo(ToolsDropdown);

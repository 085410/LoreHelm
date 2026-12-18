import React from 'react';
import * as Ariakit from '@ariakit/react';
import { BookOpenText, CheckCircle2, ChevronRight, Circle } from 'lucide-react';
import type { TKnowledgeBase } from '@lorehelm/data-provider';
import { useLocalize } from '~/hooks';
import useNormalChatKnowledgeBases from '~/hooks/KnowledgeBases/useNormalChatKnowledgeBases';
import { cn } from '~/utils';

interface KnowledgeBaseSubMenuProps extends React.HTMLAttributes<HTMLButtonElement> {
  knowledgeBases: TKnowledgeBase[];
}

const KnowledgeBaseSubMenu = React.forwardRef<HTMLButtonElement, KnowledgeBaseSubMenuProps>(
  ({ knowledgeBases, className, ...props }, ref) => {
    const localize = useLocalize();
    const { conversation, selectKnowledgeBase } = useNormalChatKnowledgeBases();
    const menuStore = Ariakit.useMenuStore({
      focusLoop: true,
      showTimeout: 100,
      placement: 'right',
    });

    return (
      <Ariakit.MenuProvider store={menuStore}>
        <Ariakit.MenuButton
          ref={ref}
          {...props}
          onClick={(event) => {
            event.stopPropagation();
            menuStore.toggle();
          }}
          className={cn(
            'flex w-full cursor-pointer items-center rounded-lg p-2 text-sm hover:bg-surface-hover',
            className,
          )}
        >
          <span className="grid w-full grid-cols-[0.875rem_minmax(0,1fr)_0.75rem_1.25rem] items-center gap-x-1.5">
            <BookOpenText className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="truncate text-left text-[13px]">
              {localize('com_ui_knowledge_base')}
            </span>
            <ChevronRight
              className="h-3 w-3 justify-self-center text-text-secondary"
              aria-hidden="true"
            />
            <span className="h-5 w-5" aria-hidden="true" />
          </span>
        </Ariakit.MenuButton>
        <Ariakit.Menu
          portal={true}
          unmountOnHide={true}
          aria-label={localize('com_ui_knowledge_base')}
          className="animate-popover-left z-40 ml-3 flex w-max min-w-48 max-w-60 flex-col rounded-[0.7rem] border border-border-light bg-presentation p-2 text-sm shadow-lg"
        >
          <div className="flex max-h-72 flex-col overflow-y-auto">
            {knowledgeBases.map((knowledgeBase) => {
              const selected = conversation?.knowledgeBaseId === knowledgeBase.id;
              return (
                <Ariakit.MenuItem
                  key={knowledgeBase.id}
                  role="menuitemradio"
                  aria-checked={selected}
                  className={cn(
                    'flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-sm leading-5 hover:bg-surface-hover',
                    selected && 'bg-surface-active-alt',
                  )}
                  onClick={() => void selectKnowledgeBase(selected ? null : knowledgeBase.id)}
                >
                  <span className="min-w-0 truncate text-left text-sm">{knowledgeBase.name}</span>
                  {selected ? (
                    <CheckCircle2
                      className="h-4 w-4 shrink-0 text-text-primary"
                      aria-hidden="true"
                    />
                  ) : (
                    <Circle className="h-4 w-4 shrink-0 text-text-secondary" aria-hidden="true" />
                  )}
                </Ariakit.MenuItem>
              );
            })}
          </div>
        </Ariakit.Menu>
      </Ariakit.MenuProvider>
    );
  },
);
KnowledgeBaseSubMenu.displayName = 'KnowledgeBaseSubMenu';

export default React.memo(KnowledgeBaseSubMenu);

import { createElement } from 'react';
import { MessageSquare } from 'lucide-react';
import { SettingsTabValues } from '@lorehelm/data-provider';
import { GearIcon, UserIcon } from '@lorehelm/client';
import type { ComponentType, ReactNode } from 'react';
import type { TranslationKeys } from '~/hooks';

export type SettingsTab =
  | SettingsTabValues.GENERAL
  | SettingsTabValues.CHAT
  | SettingsTabValues.ACCOUNT;

export type SectionId =
  | 'appearance'
  | 'layout'
  | 'accessibility'
  | 'sending'
  | 'commands'
  | 'messages'
  | 'conversations'
  | 'profile';

export interface SettingsContextValue {
  hasMultiConvo: boolean;
  canChangePassword: boolean;
}

export interface SettingEntry {
  id: string;
  tab: SettingsTab;
  section: SectionId;
  labelKey: TranslationKeys;
  keywords?: string[];
  Component: ComponentType;
  show?: (ctx: SettingsContextValue) => boolean;
}

export interface SectionMeta {
  id: SectionId;
  labelKey: TranslationKeys;
  danger?: boolean;
}

export interface TabMeta {
  id: SettingsTab;
  labelKey: TranslationKeys;
  icon: ReactNode;
  sections: SectionMeta[];
  show?: (ctx: SettingsContextValue) => boolean;
}

export const TABS: TabMeta[] = [
  {
    id: SettingsTabValues.GENERAL,
    labelKey: 'com_nav_setting_general',
    icon: createElement(GearIcon),
    sections: [
      { id: 'appearance', labelKey: 'com_ui_settings_section_appearance' },
      { id: 'layout', labelKey: 'com_ui_settings_section_layout' },
      { id: 'accessibility', labelKey: 'com_ui_settings_section_accessibility' },
    ],
  },
  {
    id: SettingsTabValues.CHAT,
    labelKey: 'com_nav_setting_chat',
    icon: createElement(MessageSquare, { className: 'icon-sm', 'aria-hidden': true }),
    sections: [
      { id: 'sending', labelKey: 'com_ui_settings_section_sending' },
      { id: 'commands', labelKey: 'com_ui_settings_section_commands' },
      { id: 'messages', labelKey: 'com_ui_settings_section_messages' },
      { id: 'conversations', labelKey: 'com_ui_settings_section_conversations' },
    ],
  },
  {
    id: SettingsTabValues.ACCOUNT,
    labelKey: 'com_nav_setting_account',
    icon: createElement(UserIcon),
    sections: [{ id: 'profile', labelKey: 'com_ui_settings_section_profile' }],
  },
];

/** Legacy settings deep links resolve to the LoreHelm default instead of a blank tab. */
export function resolveSettingsTab(tab: string | null | undefined): SettingsTab {
  return TABS.some(({ id }) => id === tab) ? (tab as SettingsTab) : SettingsTabValues.GENERAL;
}

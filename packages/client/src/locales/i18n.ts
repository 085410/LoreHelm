import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import LanguageDetector from 'i18next-browser-languagedetector';
import translationZh_Hans from './zh-Hans/translation.json';
import translationEn from './en/translation.json';

export const defaultNS = 'translation';

export const resources: {
  readonly en: {
    readonly translation: {
      com_ui_cancel: string;
      com_ui_no_options: string;
      com_ui_delete_selected_items: string;
      com_ui_filter_by: string;
      com_ui_cancel_dialog: string;
      com_ui_no_results_found: string;
      com_ui_select_all: string;
      com_ui_no_selection: string;
      com_ui_confirm_bulk_delete: string;
      com_ui_delete_success: string;
      com_ui_retry: string;
      com_ui_selected_count: string;
      com_ui_data_table: string;
      com_ui_no_data: string;
      com_ui_delete_selected: string;
      com_ui_search: string;
      com_ui_search_table: string;
      com_ui_search_table_description: string;
      com_ui_data_table_scroll_area: string;
      com_ui_select_row: string;
      com_ui_loading_more_data: string;
      com_ui_no_search_results: string;
      com_ui_table_error: string;
      com_ui_table_error_description: string;
      com_ui_error_details: string;
      com_ui_enabled: string;
      com_ui_disabled: string;
      com_ui_toggle_theme: string;
      com_ui_dark_theme_enabled: string;
      com_ui_light_theme_enabled: string;
    };
  };
  readonly 'zh-Hans': {
    readonly translation: {
      com_ui_cancel: string;
    };
  };
} = {
  en: { translation: translationEn },
  'zh-Hans': { translation: translationZh_Hans },
} as const;

i18n
  .use(LanguageDetector)
  .use(initReactI18next)
  .init({
    fallbackLng: {
      'zh-TW': ['zh-Hans', 'en'],
      'zh-HK': ['zh-Hans', 'en'],
      zh: ['zh-Hans', 'en'],
      default: ['en'],
    },
    fallbackNS: 'translation',
    ns: ['translation'],
    debug: false,
    defaultNS,
    resources,
    supportedLngs: ['en', 'zh-Hans'],
    interpolation: { escapeValue: false },
  });

export default i18n;

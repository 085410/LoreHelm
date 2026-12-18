import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import i18next from 'i18next';
import { I18nextProvider } from 'react-i18next';
import type { TModelService, TModelServiceModelSettings } from '@lorehelm/data-provider';
import fixtures from 'virtual:catalog-data';
import Picker from '../../src/components/ModelServices/ModelSelectorDialog';
import Settings from '../../src/components/ModelServices/Settings';
import en from '../../src/locales/en/translation.json';
import zh from '../../src/locales/zh-Hans/translation.json';
import '../../src/style.css';

void i18next.init({
  lng: 'zh-Hans',
  fallbackLng: 'en',
  resources: { en: { translation: en }, 'zh-Hans': { translation: zh } },
  interpolation: { escapeValue: false },
  initImmediate: false,
});

function Fixture() {
  const query = new URLSearchParams(location.search);
  const provider = (fixtures as TModelService[]).find(
    (entry) => entry.displayName === (query.get('provider') ?? '白山智算'),
  )!;
  const model = query.get('model') ?? provider.discoveredModels[0];
  const [open, setOpen] = useState(true);
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState(provider.enabledModels);
  const [settings, setSettings] = useState<TModelServiceModelSettings | undefined>(
    provider.modelSettings?.[model],
  );
  const [saved, setSaved] = useState('');
  const view = query.get('view') ?? 'list';
  return (
    <main className="mx-auto max-w-4xl space-y-4 rounded-3xl bg-surface-primary p-8 shadow-sm">
      <h1 className="text-2xl font-semibold">模型能力目录 · 受控组件验证</h1>
      <p className="text-sm leading-6 text-text-secondary">
        使用实际模型服务投影、模型选择和设置组件；无用户凭据，不调用模型或业务 MCP。
      </p>
      <nav className="flex flex-wrap gap-3 text-sm">
        {['白山智算', 'CherryIN', '火山引擎'].map((name) => (
          <a
            key={name}
            href={`/?provider=${encodeURIComponent(name)}`}
            className="rounded-xl border border-border-light px-3 py-2"
          >
            {name}模型列表
          </a>
        ))}
        <a
          href="/?provider=%E7%81%AB%E5%B1%B1%E5%BC%95%E6%93%8E&view=settings"
          className="rounded-xl border border-border-light px-3 py-2"
        >
          火山模型设置
        </a>
      </nav>
      <button
        className="rounded-xl bg-surface-submit px-4 py-2 text-white"
        onClick={() => setOpen(true)}
      >
        重新打开
      </button>
      <output aria-label="受控保存结果" className="block break-all font-mono text-xs">
        {saved}
      </output>
      {open && view === 'list' ? (
        <Picker
          provider={provider}
          selectedModels={selected}
          search={search}
          saving={false}
          onSearchChange={setSearch}
          onSelectionChange={setSelected}
          onToggle={(id, checked) =>
            setSelected((current) =>
              checked ? [...current, id] : current.filter((value) => value !== id),
            )
          }
          onConfirm={() => {
            setSaved(JSON.stringify(selected));
            setOpen(false);
          }}
          onClose={() => setOpen(false)}
        />
      ) : null}
      {open && view === 'settings' ? (
        <Settings
          model={model}
          settings={settings}
          metadata={provider.modelMetadata?.[model]}
          capabilities={provider.modelCapabilities?.[model]}
          onRefresh={async () => provider.modelMetadata?.[model]}
          onSave={async (next) => {
            setSettings(next);
            setSaved(JSON.stringify({ model, settings: next }));
          }}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </main>
  );
}

createRoot(document.getElementById('root')!).render(
  <I18nextProvider i18n={i18next}>
    <Fixture />
  </I18nextProvider>,
);

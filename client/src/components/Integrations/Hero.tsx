import { Radio } from 'lucide-react';
import Scene from '~/components/ui/hero/Scene';
import { useLocalize } from '~/hooks';

export default function IntegrationHero() {
  const localize = useLocalize();
  return (
    <section
      className="integration-hero rate-panorama-hero"
      aria-labelledby="integration-hero-title"
    >
      <Scene scene="compute" />
      <div className="rate-panorama-copy">
        <span className="rate-panorama-eyebrow">
          <Radio size={17} aria-hidden="true" />
          {localize('com_ui_integration_hero_eyebrow')}
        </span>
        <h2 id="integration-hero-title">{localize('com_ui_integration_hero_title')}</h2>
        <p>{localize('com_ui_integration_hero_description')}</p>
        <div className="rate-panorama-tags">
          <span>{localize('com_ui_integration_hero_sessions')}</span>
          <i aria-hidden="true" />
          <span>{localize('com_ui_integration_hero_chat')}</span>
          <i aria-hidden="true" />
          <span>{localize('com_ui_integration_hero_history')}</span>
        </div>
      </div>
    </section>
  );
}

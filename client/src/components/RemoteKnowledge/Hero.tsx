import Scene from '~/components/ui/hero/Scene';
import { useLocalize } from '~/hooks';
import OntologyIcon from './Icon';

export default function Hero() {
  const localize = useLocalize();
  return (
    <section
      className="ontology-hero rate-panorama-hero"
      aria-label={localize('com_ui_ontology_hero_title')}
    >
      <Scene scene="atlas" />
      <div className="rate-panorama-copy">
        <span className="rate-panorama-eyebrow">
          <OntologyIcon />
          {localize('com_ui_ontology_hero_eyebrow', { defaultValue: '本体图谱 · 知识导航' })}
        </span>
        <h2>{localize('com_ui_ontology_hero_title')}</h2>
        <p>{localize('com_ui_ontology_hero_description')}</p>
        <div className="rate-panorama-tags">
          <span>{localize('com_ui_remote_knowledge_wiki')}</span>
          <i aria-hidden="true" />
          <span>{localize('com_ui_remote_knowledge_graph')}</span>
          <i aria-hidden="true" />
          <span>{localize('com_ui_ontology_hero_sources')}</span>
        </div>
      </div>
    </section>
  );
}

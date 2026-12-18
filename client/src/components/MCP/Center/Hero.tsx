import { AudioLines, Droplets, Layers, Wind } from 'lucide-react';
import Scene from '~/components/ui/hero/Scene';
import { useLocalize } from '~/hooks';

const domains = [
  ['com_ui_mcp_hero_domain_water', '水质监测', Droplets],
  ['com_ui_mcp_hero_domain_air', '大气监测', Wind],
  ['com_ui_mcp_hero_domain_sound', '声环境监测', AudioLines],
  ['com_ui_mcp_hero_domain_soil', '土壤监测', Layers],
] as const;

export default function Hero() {
  const localize = useLocalize();
  return (
    <section
      className="mcp-convergence-hero rate-panorama-hero"
      aria-labelledby="mcp-center-hero-title"
    >
      <Scene scene="horizon" />
      <div className="rate-panorama-copy">
        <h2 id="mcp-center-hero-title">
          {localize('com_ui_mcp_hero_title', { defaultValue: '让模型，连接真实业务' })}
        </h2>
        <p>
          {localize('com_ui_mcp_hero_description', {
            defaultValue: '将业务能力、真实系统与外部工具，汇聚为 LLM 可调用的行动能力。',
          })}
        </p>
        <div className="rate-panorama-tags">
          {domains.map(([key, label, Icon]) => (
            <span className="rate-panorama-pill" key={key}>
              <Icon size={13} aria-hidden="true" />
              {localize(key, { defaultValue: label })}
            </span>
          ))}
        </div>
      </div>
    </section>
  );
}

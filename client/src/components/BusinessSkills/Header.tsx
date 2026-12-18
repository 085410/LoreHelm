import { ArrowLeft } from 'lucide-react';
import { Button } from '@lorehelm/client';
import { useNavigate, useSearchParams } from 'react-router-dom';
import Scene from '~/components/ui/hero/Scene';
import { useLocalize } from '~/hooks';
import { isRateWeaveReturnPath } from './navigation';

export function BackToAssistant() {
  const localize = useLocalize();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const returnTo = params.get('returnTo');
  const official = params.get('scope') === 'PLATFORM';
  const fallback = official ? '/official-platform?tab=agents' : '/assistants';

  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="rateweave-domain-back"
      onClick={() => navigate(isRateWeaveReturnPath(returnTo) ? returnTo : fallback)}
    >
      <ArrowLeft className="size-4" aria-hidden="true" />
      {localize(official ? 'com_ui_rateweave_back_official' : 'com_ui_rateweave_back_assistant')}
    </Button>
  );
}

export default function Header() {
  const localize = useLocalize();

  return (
    <header className="rateweave-domain-hero rate-panorama-hero">
      <Scene scene="laboratory" />
      <div className="rate-panorama-copy">
        <span className="rate-panorama-eyebrow">{localize('com_ui_rateweave_hero_eyebrow')}</span>
        <h2>{localize('com_ui_rateweave_hero_title')}</h2>
        <p>{localize('com_ui_rateweave_hero_description')}</p>
      </div>
    </header>
  );
}

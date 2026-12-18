import { memo } from 'react';
import './wallpaper.css';

function Atmosphere({ chinese, english }: { chinese: string; english: string }) {
  return (
    <div className="lorehelm-auth-brand">
      <img src="/assets/lorehelm-wordmark-light.svg" alt={english} />
      <img className="lorehelm-auth-brand-dark" src="/assets/lorehelm-wordmark-dark.svg" alt={english} />
      <p>{chinese}</p>
    </div>
  );
}

export default memo(Atmosphere);

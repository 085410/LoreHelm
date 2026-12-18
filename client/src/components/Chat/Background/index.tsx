import { memo, useEffect, useRef } from 'react';
import { useAppearance } from '~/appearance';
import { LIQUID_BACKGROUND_CONFIG } from './config';
import { startBackground } from './renderer';

function RateDynamicBackground() {
  const appearance = useAppearance();
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const layer = canvas?.parentElement;
    const workspace = layer?.parentElement;
    if (!canvas || !layer || !workspace || !LIQUID_BACKGROUND_CONFIG.enabled) {
      return;
    }

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let dispose: (() => void) | undefined;
    let idleTask: number | undefined;
    let timer: number | undefined;
    const cancelInitialization = () => {
      if (idleTask !== undefined) {
        window.cancelIdleCallback(idleTask);
        idleTask = undefined;
      }
      window.clearTimeout(timer);
      timer = undefined;
    };
    const synchronize = () => {
      cancelInitialization();
      dispose?.();
      dispose = undefined;
      layer.dataset.status = 'fallback';
      if (reducedMotion.matches) {
        return;
      }
      const initialize = () => {
        idleTask = undefined;
        timer = undefined;
        dispose = startBackground(canvas, layer, workspace, appearance);
      };
      if (typeof window.requestIdleCallback === 'function') {
        idleTask = window.requestIdleCallback(initialize, { timeout: 1000 });
      } else {
        timer = window.setTimeout(initialize, 200);
      }
    };
    synchronize();
    reducedMotion.addEventListener('change', synchronize);
    return () => {
      reducedMotion.removeEventListener('change', synchronize);
      cancelInitialization();
      dispose?.();
    };
  }, [appearance]);

  return (
    <div
      className="lorehelm-dynamic-background"
      data-status={LIQUID_BACKGROUND_CONFIG.enabled ? 'pending' : 'fallback'}
      aria-hidden="true"
    >
      <canvas ref={canvasRef} className="pointer-events-none h-full w-full" />
    </div>
  );
}

export default memo(RateDynamicBackground);

import { defaultAppearance } from '~/appearance';
import type { Appearance } from '~/appearance';
import {
  emberMotion,
  LIQUID_BACKGROUND_CONFIG,
  CHAT_LIQUID_BACKGROUND_CONFIG,
  AUTH_LIQUID_BACKGROUND_CONFIG,
} from './config';
import { vertexShader, fragmentShader } from './shaders';
import { isRippleTarget } from './interaction';
import { createInkTrail } from './trail';

let backgroundTime: number = LIQUID_BACKGROUND_CONFIG.initialTime;

type BackgroundPointer = Pick<
  PointerEvent,
  'target' | 'clientX' | 'clientY' | 'isPrimary' | 'pointerType'
>;

function backgroundConfig(workspace: HTMLElement, appearance: Appearance) {
  if (
    workspace.classList.contains('lorehelm-auth') ||
    workspace.classList.contains('lorehelm-model-services-atmosphere')
  ) {
    return appearance === 'ember' ? emberMotion.auth : AUTH_LIQUID_BACKGROUND_CONFIG;
  }
  if (workspace.classList.contains('lorehelm-chat-background')) {
    return appearance === 'ember' ? emberMotion.chat : CHAT_LIQUID_BACKGROUND_CONFIG;
  }
  return appearance === 'ember' ? emberMotion.workspace : LIQUID_BACKGROUND_CONFIG;
}

/** Owns GPU resources and mutable animation state; React never participates in a frame. */
export function startBackground(
  canvas: HTMLCanvasElement,
  layer: HTMLElement,
  workspace: HTMLElement,
  appearance: Appearance = defaultAppearance,
): () => void {
  const config = backgroundConfig(workspace, appearance);
  layer.dataset.status = 'pending';
  let gl: WebGL2RenderingContext | null = null;
  let program: WebGLProgram | null = null;
  let texture: WebGLTexture | null = null;
  let trailTexture: WebGLTexture | null = null;
  let trail: ReturnType<typeof createInkTrail>;
  let trailWidth = 0;
  let trailHeight = 0;
  const shaders: WebGLShader[] = [];
  let observer: ResizeObserver | undefined;
  let frame = 0;
  let timer = 0;
  let resizeTimer = 0;
  let disposed = false;
  let ready = false;
  let time = backgroundTime;
  let previousFrame = 0;
  let nextFrame = 0;
  let lastPointer = performance.now();
  let inside = false;
  let rect = workspace.getBoundingClientRect();
  let width = rect.width;
  let height = rect.height;
  let targetX = 0.5;
  let targetY = 0.5;
  let mouseX = 0.5;
  let mouseY = 0.5;
  let velocityX = 0;
  let velocityY = 0;
  const wakes = new Float32Array(12);
  let wakeIndex = 0;
  let lastWake = 0;
  let cloudPresence = 0;
  const ripples = new Float32Array(12);
  let rippleIndex = 0;
  let lastRipple = -Infinity;
  let press: { x: number; y: number } | null = null;
  let pendingPointer: (BackgroundPointer & { time: number }) | undefined;
  let pointerTarget: EventTarget | null = null;
  let paintPointer = false;
  const image = new Image();
  const mobile = window.matchMedia('(max-width: 768px)');

  const pause = () => {
    backgroundTime = Math.max(backgroundTime, time);
    window.clearTimeout(timer);
    window.cancelAnimationFrame(frame);
    timer = 0;
    frame = 0;
    previousFrame = 0;
    nextFrame = 0;
  };
  const refreshRect = () => {
    rect = workspace.getBoundingClientRect();
  };
  const enter = () => {
    refreshRect();
    inside = false;
    trail?.end();
  };
  const leave = () => {
    inside = false;
    press = null;
    pendingPointer = undefined;
    pointerTarget = null;
    paintPointer = false;
    trail?.end();
  };
  const pointerDown = (event: PointerEvent) => {
    press = null;
    if (
      event.button !== 0 ||
      !event.isPrimary ||
      !isRippleTarget(event.target, workspace) ||
      window.getSelection()?.type === 'Range'
    ) {
      return;
    }
    press = { x: event.clientX, y: event.clientY };
  };
  const click = (event: MouseEvent) => {
    const origin = press;
    press = null;
    if (
      !origin ||
      event.defaultPrevented ||
      event.button !== 0 ||
      event.detail === 0 ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      event.shiftKey ||
      !isRippleTarget(event.target, workspace) ||
      window.getSelection()?.type === 'Range' ||
      Math.hypot(event.clientX - origin.x, event.clientY - origin.y) >
        config.clickTravelTolerance ||
      !width ||
      !height
    ) {
      return;
    }
    const now = performance.now();
    if (now - lastRipple < config.rippleInterval) {
      return;
    }
    refreshRect();
    ripples[rippleIndex] = Math.min(1, Math.max(0, (event.clientX - rect.left) / width));
    ripples[rippleIndex + 1] = Math.min(1, Math.max(0, 1 - (event.clientY - rect.top) / height));
    ripples[rippleIndex + 2] = 0;
    ripples[rippleIndex + 3] = 1;
    rippleIndex = (rippleIndex + 4) % ripples.length;
    lastRipple = now;
    pause();
    schedule();
  };
  const applyPointer = (event: BackgroundPointer & { time: number }) => {
    const target =
      event.pointerType === 'touch'
        ? (document.elementFromPoint?.(event.clientX, event.clientY) ?? event.target)
        : event.target;
    if (target instanceof Element && target.closest('[data-background-interactive="false"]')) {
      leave();
      return;
    }
    if (!event.isPrimary || !width || !height) {
      return;
    }
    const canPaint = isRippleTarget(target, workspace) && window.getSelection()?.type !== 'Range';
    if (event.pointerType === 'touch' && !canPaint) {
      leave();
      return;
    }
    const now = event.time;
    const x = Math.min(1, Math.max(0, (event.clientX - rect.left) / width));
    const y = Math.min(1, Math.max(0, 1 - (event.clientY - rect.top) / height));
    pointerTarget = target;
    paintPointer = canPaint;
    if (!canPaint) trail?.end();
    if (inside) {
      const dt = Math.max((now - lastPointer) / 1000, 1 / 120);
      const size = Math.min(width, height);
      const vx = ((x - targetX) * width) / size / dt;
      const vy = ((y - targetY) * height) / size / dt;
      const limit = Math.min(1, config.maxVelocity / Math.max(Math.hypot(vx, vy), 0.0001));
      velocityX = velocityX * 0.5 + vx * limit * 0.5;
      velocityY = velocityY * 0.5 + vy * limit * 0.5;
    } else {
      mouseX = x;
      mouseY = y;
    }
    targetX = x;
    targetY = y;
    inside = true;
    lastPointer = now;
  };
  const pointer = (event: BackgroundPointer) => {
    if (disposed || document.hidden || !event.isPrimary || !width || !height) return;
    if (
      press &&
      Math.hypot(event.clientX - press.x, event.clientY - press.y) > config.clickTravelTolerance
    ) {
      press = null;
    }
    const now = performance.now();
    pendingPointer = {
      target: event.target,
      clientX: event.clientX,
      clientY: event.clientY,
      pointerType: event.pointerType,
      isPrimary: event.isPrimary,
      time: now,
    };
    if (ready && !frame && now - lastPointer >= config.activeDuration) {
      window.clearTimeout(timer);
      timer = 0;
      nextFrame = now;
      schedule();
    }
  };
  const touchMove = (event: TouchEvent) => {
    if (event.touches.length !== 1) {
      leave();
      return;
    }
    const touch = event.touches.item(0);
    if (!touch) return;
    pointer({
      target: event.target,
      clientX: touch.clientX,
      clientY: touch.clientY,
      pointerType: 'touch',
      isPrimary: true,
    });
  };
  const dispose = () => {
    if (disposed) {
      return;
    }
    disposed = true;
    pause();
    leave();
    window.clearTimeout(resizeTimer);
    resizeTimer = 0;
    layer.removeAttribute('data-ready');
    layer.dataset.status = 'fallback';
    image.onload = null;
    image.onerror = null;
    observer?.disconnect();
    workspace.removeEventListener('pointerenter', enter);
    workspace.removeEventListener('pointermove', pointer);
    workspace.removeEventListener('touchmove', touchMove);
    workspace.removeEventListener('pointerleave', leave);
    workspace.removeEventListener('pointercancel', leave);
    workspace.removeEventListener('pointerdown', pointerDown);
    workspace.removeEventListener('click', click);
    window.removeEventListener('resize', scheduleResize);
    window.removeEventListener('scroll', refreshRect);
    document.removeEventListener('visibilitychange', visibility);
    canvas.removeEventListener('webglcontextlost', dispose);
    if (gl) {
      gl.useProgram(null);
      gl.deleteTexture(texture);
      gl.deleteTexture(trailTexture);
      gl.deleteProgram(program);
      for (const shader of shaders) {
        gl.deleteShader(shader);
      }
    }
    trail?.dispose();
    canvas.width = 1;
    canvas.height = 1;
  };

  const schedule = () => {
    if (
      disposed ||
      !ready ||
      document.hidden ||
      !width ||
      !height ||
      frame ||
      timer ||
      resizeTimer
    ) {
      return;
    }
    frame = window.requestAnimationFrame(render);
  };
  const scheduleAfter = (delay: number) => {
    timer = window.setTimeout(
      () => {
        timer = 0;
        schedule();
      },
      Math.max(0, Math.ceil(delay)),
    );
  };
  const visibility = () => {
    pause();
    leave();
    velocityX = 0;
    velocityY = 0;
    wakes.fill(0);
    ripples.fill(0);
    cloudPresence = 0;
    press = null;
    trail?.end();
    if (!document.hidden) {
      refreshRect();
      schedule();
    }
  };
  const resize = () => {
    window.clearTimeout(resizeTimer);
    resizeTimer = 0;
    refreshRect();
    width = rect.width;
    height = rect.height;
    trail?.resize(width, height);
    if (trail && config.brandWisps && width && height) {
      const brand = workspace.querySelector('.lorehelm-auth-brand')?.getBoundingClientRect();
      const panel = workspace.querySelector('.lorehelm-auth-panel')?.getBoundingClientRect();
      if (brand) {
        const left = 0;
        const top = 0;
        const right = Math.min(
          width,
          brand.right - rect.left + 100,
          panel && panel.left > brand.right ? panel.left - rect.left - 40 : width,
        );
        const bottom = Math.min(
          height,
          brand.top - rect.top + brand.height * 0.72,
          mobile.matches && panel ? panel.top - rect.top - 12 : height,
        );
        const lowerLeft = Math.max(0, brand.left - rect.left + brand.width * 0.25);
        const lowerRight = Math.min(right, brand.right - rect.left);
        const lowerTop = Math.max(0, brand.top - rect.top + brand.height * 0.55);
        const lowerBottom = Math.min(
          height,
          brand.bottom - rect.top + brand.height * 0.35,
          mobile.matches && panel ? panel.top - rect.top - 12 : height,
        );
        trail.setBrandBounds(
          bottom > top
            ? {
                x: left / width,
                y: top / height,
                width: (right - left) / width,
                height: (bottom - top) / height,
              }
            : undefined,
          lowerBottom > lowerTop && lowerRight > lowerLeft
            ? {
                x: lowerLeft / width,
                y: lowerTop / height,
                width: (lowerRight - lowerLeft) / width,
                height: (lowerBottom - lowerTop) / height,
              }
            : undefined,
        );
      }
    }
    const pixelRatio = Math.min(window.devicePixelRatio || 1, config.maxDpr) * config.renderScale;
    const scale = Math.min(pixelRatio, Math.sqrt(config.maxPixels / Math.max(width * height, 1)));
    const nextWidth = Math.max(1, Math.round(width * scale));
    const nextHeight = Math.max(1, Math.round(height * scale));
    if (canvas.width !== nextWidth || canvas.height !== nextHeight) {
      canvas.width = nextWidth;
      canvas.height = nextHeight;
      gl?.viewport(0, 0, nextWidth, nextHeight);
      if (ready && !document.hidden && width && height) {
        pause();
        render(performance.now());
      }
    }
    schedule();
  };
  const scheduleResize = () => {
    refreshRect();
    if (width === rect.width && height === rect.height) {
      return;
    }
    width = rect.width;
    height = rect.height;
    pause();
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(resize, 120);
  };
  let uniforms: { [name: string]: WebGLUniformLocation | null } = {};
  function render(now: number) {
    frame = 0;
    if (disposed || !gl || !ready || document.hidden || !width || !height) {
      return;
    }
    if (now < nextFrame) {
      scheduleAfter(nextFrame - performance.now());
      return;
    }
    const dt = previousFrame ? Math.min((now - previousFrame) / 1000, 0.1) : 0;
    if (pendingPointer) {
      const sample = pendingPointer;
      pendingPointer = undefined;
      applyPointer(sample);
    }
    previousFrame = now;
    time += dt;
    const activeCloud = inside && now - lastPointer < config.activeDuration ? 1 : 0;
    cloudPresence += (activeCloud - cloudPresence) * (1 - Math.exp(-dt / config.inertia));
    for (let i = 0; i < ripples.length; i += 4) {
      if (!ripples[i + 3]) {
        continue;
      }
      ripples[i + 2] += dt;
      if (ripples[i + 2] >= config.rippleDuration) {
        ripples[i + 3] = 0;
      }
    }
    const smoothing = 1 - Math.exp(-dt / config.smoothing);
    mouseX += (targetX - mouseX) * smoothing;
    mouseY += (targetY - mouseY) * smoothing;
    if (trail && paintPointer && inside && now - lastPointer < config.activeDuration) {
      const target =
        document.elementFromPoint?.(rect.left + mouseX * width, rect.top + (1 - mouseY) * height) ??
        pointerTarget;
      if (isRippleTarget(target, workspace) && window.getSelection()?.type !== 'Range') {
        trail.add(mouseX, 1 - mouseY, now);
      } else {
        trail.end();
      }
    }
    const damping = Math.exp(-dt / config.inertia);
    velocityX *= damping;
    velocityY *= damping;
    const size = Math.min(width, height);
    for (let i = 0; i < wakes.length; i += 4) {
      wakes[i] += (wakes[i + 2] * dt * config.wakeDrift * size) / width;
      wakes[i + 1] += (wakes[i + 3] * dt * config.wakeDrift * size) / height;
      wakes[i + 2] *= damping;
      wakes[i + 3] *= damping;
    }
    if (lastPointer > lastWake && now - lastWake >= config.wakeInterval) {
      wakes[wakeIndex] = mouseX;
      wakes[wakeIndex + 1] = mouseY;
      wakes[wakeIndex + 2] = velocityX;
      wakes[wakeIndex + 3] = velocityY;
      wakeIndex = (wakeIndex + 4) % wakes.length;
      lastWake = now;
    }
    const cover = Math.max(width / image.naturalWidth, height / image.naturalHeight);
    gl.uniform2f(uniforms.uAspect, width / size, height / size);
    gl.uniform2f(
      uniforms.uCover,
      width / (image.naturalWidth * cover),
      height / (image.naturalHeight * cover),
    );
    gl.uniform1f(uniforms.uAlignY, mobile.matches ? 1 : 0.5);
    gl.uniform1f(uniforms.uTime, time * config.driftSpeed);
    const angle = time * config.orbitSpeed;
    gl.uniform4f(
      uniforms.uTransport,
      Math.cos(angle),
      Math.sin(angle),
      Math.sin(time * config.migrationSpeed) * config.migrationDistance,
      Math.cos(time * config.migrationSpeed * 0.73) * config.migrationDistance,
    );
    gl.uniform2f(uniforms.uMouse, mouseX, mouseY);
    gl.uniform2f(uniforms.uVelocity, velocityX, velocityY);
    gl.uniform4fv(uniforms['uWakes[0]'], wakes);
    gl.uniform4fv(uniforms['uRipples[0]'], ripples);
    gl.uniform1f(uniforms.uPresence, cloudPresence);
    if (trail && trailTexture && trail.paint(now)) {
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, trailTexture);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      if (trailWidth !== trail.canvas.width || trailHeight !== trail.canvas.height) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, trail.canvas);
        trailWidth = trail.canvas.width;
        trailHeight = trail.canvas.height;
      } else {
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, trail.canvas);
      }
      gl.activeTexture(gl.TEXTURE0);
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (!layer.dataset.ready) {
      layer.dataset.ready = 'true';
      layer.dataset.status = 'ready';
    }
    const inactiveFor = now - lastPointer;
    let fps: number = config.restingFps;
    if (inactiveFor < config.restingAfter) {
      fps = config.idleFps;
    }
    if (inactiveFor < config.activeDuration) {
      fps = config.activeFps;
    }
    if (now - lastRipple < config.rippleDuration * 1000) {
      fps = config.activeFps;
    }
    if (inactiveFor > config.settleDuration) {
      velocityX = 0;
      velocityY = 0;
      wakes.fill(0);
    }
    nextFrame = now + 1000 / fps;
    scheduleAfter(nextFrame - performance.now());
  }

  try {
    gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'low-power',
      preserveDrawingBuffer: false,
    });
    if (!gl) {
      dispose();
      return dispose;
    }
    canvas.addEventListener('webglcontextlost', dispose);
    program = gl.createProgram();
    if (!program) {
      throw new Error('Background program unavailable');
    }
    const sources = [vertexShader, fragmentShader];
    const types = [gl.VERTEX_SHADER, gl.FRAGMENT_SHADER];
    for (let i = 0; i < sources.length; i++) {
      const shader = gl.createShader(types[i]);
      if (!shader) {
        throw new Error('Background shader unavailable');
      }
      shaders.push(shader);
      gl.shaderSource(shader, sources[i]);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        throw new Error('Background shader compilation failed');
      }
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error('Background shader linking failed');
    }
    gl.useProgram(program);
    uniforms = Object.fromEntries(
      [
        'uTexture',
        'uAspect',
        'uCover',
        'uAlignY',
        'uTime',
        'uTransport',
        'uTransportScale',
        'uColorStrength',
        'uCloudIce',
        'uCloudMint',
        'uCloudPearl',
        'uMouse',
        'uVelocity',
        'uWakes[0]',
        'uRipples[0]',
        'uPresence',
        'uCloudStrength',
        'uPointerCloudStrength',
        'uCloudRadius',
        'uCloudScale',
        'uCloudRelief',
        'uInkWashStrength',
        'uInkScale',
        'uInkTurbulence',
        'uInkTrail',
        'uInkTrailEnabled',
        'uInkAmbient',
        'uRippleDuration',
        'uRippleSpeed',
        'uRippleStrength',
        'uRippleWidth',
        'uRippleDispersion',
        'uRippleRelief',
        'uDrift',
        'uFlowScale',
        'uDetail',
        'uSoftness',
        'uTextureSoftness',
        'uRadius',
        'uStrength',
        'uSwirl',
        'uTrail',
      ].map((name) => [name, gl?.getUniformLocation(program!, name) ?? null]),
    );
    gl.uniform1i(uniforms.uTexture, 0);
    gl.uniform1f(uniforms.uTransportScale, config.transportScale);
    gl.uniform1f(uniforms.uColorStrength, config.wallpaperColorStrength);
    gl.uniform3f(uniforms.uCloudIce, config.cloudIce[0], config.cloudIce[1], config.cloudIce[2]);
    gl.uniform3f(
      uniforms.uCloudMint,
      config.cloudMint[0],
      config.cloudMint[1],
      config.cloudMint[2],
    );
    gl.uniform3f(
      uniforms.uCloudPearl,
      config.cloudPearl[0],
      config.cloudPearl[1],
      config.cloudPearl[2],
    );
    gl.uniform1f(uniforms.uDrift, config.distortionStrength);
    gl.uniform1f(uniforms.uFlowScale, config.flowScale);
    gl.uniform1f(uniforms.uDetail, config.foldStrength);
    gl.uniform1f(uniforms.uSoftness, config.mistSoftness);
    gl.uniform1f(uniforms.uTextureSoftness, config.textureSoftness);
    gl.uniform1f(uniforms.uCloudStrength, config.cloudStrength);
    gl.uniform1f(uniforms.uPointerCloudStrength, config.pointerCloudStrength);
    gl.uniform1f(uniforms.uCloudRadius, config.cloudRadius);
    gl.uniform1f(uniforms.uCloudScale, config.cloudScale);
    gl.uniform1f(uniforms.uCloudRelief, config.cloudRelief);
    gl.uniform1f(uniforms.uInkWashStrength, config.inkWashStrength);
    gl.uniform1f(uniforms.uInkScale, config.inkScale);
    gl.uniform1f(uniforms.uInkTurbulence, config.inkTurbulence);
    gl.uniform1f(uniforms.uInkAmbient, config.inkAmbient);
    gl.uniform1f(uniforms.uRippleDuration, config.rippleDuration);
    gl.uniform1f(uniforms.uRippleSpeed, config.rippleSpeed);
    gl.uniform1f(uniforms.uRippleStrength, config.rippleStrength);
    gl.uniform1f(uniforms.uRippleWidth, config.rippleWidth);
    gl.uniform1f(uniforms.uRippleDispersion, config.rippleDispersion);
    gl.uniform1f(uniforms.uRippleRelief, config.rippleRelief);
    gl.uniform1f(uniforms.uRadius, config.mouseRadius);
    gl.uniform1f(uniforms.uStrength, config.mouseStrength);
    gl.uniform1f(uniforms.uSwirl, config.swirlStrength);
    gl.uniform1f(uniforms.uTrail, config.trailStrength);
    texture = gl.createTexture();
    if (!texture) {
      throw new Error('Background texture unavailable');
    }
    if (config.inkTrailEnabled) {
      trail = createInkTrail(config);
      if (trail) {
        trail.resize(width, height);
        trailTexture = gl.createTexture();
        if (!trailTexture) throw new Error('Ink trail texture unavailable');
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, trailTexture);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.activeTexture(gl.TEXTURE0);
      }
    }
    gl.uniform1i(uniforms.uInkTrail, trailTexture ? 1 : 0);
    gl.uniform1f(uniforms.uInkTrailEnabled, trailTexture ? 1 : 0);
    image.onload = () => {
      if (disposed || !gl) {
        return;
      }
      try {
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.MIRRORED_REPEAT);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.MIRRORED_REPEAT);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, image);
        gl.generateMipmap(gl.TEXTURE_2D);
        if (gl.getError() !== gl.NO_ERROR) {
          dispose();
          return;
        }
        ready = true;
        resize();
      } catch {
        dispose();
      }
    };
    image.onerror = dispose;
    const source = getComputedStyle(workspace).getPropertyValue('--lorehelm-background-image');
    const url = source.trim().match(/^url\(["']?(.*?)["']?\)$/)?.[1];
    if (!url) {
      throw new Error('Background image unavailable');
    }
    image.src = url;
    observer = new ResizeObserver(scheduleResize);
    observer.observe(workspace);
    workspace.addEventListener('pointerenter', enter, { passive: true });
    workspace.addEventListener('pointermove', pointer, { passive: true });
    workspace.addEventListener('touchmove', touchMove, { passive: true });
    workspace.addEventListener('pointerleave', leave, { passive: true });
    workspace.addEventListener('pointercancel', leave, { passive: true });
    workspace.addEventListener('pointerdown', pointerDown, { passive: true });
    workspace.addEventListener('click', click, { passive: true });
    window.addEventListener('resize', scheduleResize, { passive: true });
    window.addEventListener('scroll', refreshRect, { passive: true });
    document.addEventListener('visibilitychange', visibility);
  } catch {
    dispose();
  }
  return dispose;
}

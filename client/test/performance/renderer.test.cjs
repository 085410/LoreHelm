const { jest: jestApi, beforeEach, afterEach, test, expect } = require('@jest/globals');
const { startBackground } = require('../../src/components/Chat/Background/renderer');

let gl;
let image;
let observer;
let workspace;
let layer;
let canvas;
let width;
let dispose;
const OriginalImage = global.Image;

beforeEach(() => {
  jestApi.useFakeTimers();
  gl = Object.fromEntries(
    [
      'activeTexture',
      'attachShader',
      'bindTexture',
      'compileShader',
      'deleteProgram',
      'deleteShader',
      'deleteTexture',
      'drawArrays',
      'generateMipmap',
      'linkProgram',
      'pixelStorei',
      'shaderSource',
      'texImage2D',
      'texParameteri',
      'texSubImage2D',
      'uniform1f',
      'uniform1i',
      'uniform2f',
      'uniform3f',
      'uniform4f',
      'uniform4fv',
      'useProgram',
      'viewport',
    ].map((name) => [name, jestApi.fn()]),
  );
  Object.assign(gl, {
    createProgram: () => ({}),
    createShader: () => ({}),
    createTexture: jestApi.fn(() => ({})),
    getUniformLocation: () => ({}),
    getShaderParameter: () => true,
    getProgramParameter: () => true,
    getError: () => 0,
    NO_ERROR: 0,
  });
  const context = {
    createRadialGradient: () => ({ addColorStop() {} }),
    fillRect() {},
    save() {},
    translate() {},
    rotate() {},
    drawImage() {},
    restore() {},
  };
  jestApi
    .spyOn(HTMLCanvasElement.prototype, 'getContext')
    .mockImplementation((type) => (type === 'webgl2' ? gl : context));
  global.Image = class {
    naturalWidth = 1200;
    naturalHeight = 800;
    constructor() {
      image = this;
    }
  };
  global.ResizeObserver = class {
    constructor(callback) {
      this.callback = callback;
      observer = this;
    }
    observe() {}
    disconnect() {}
  };
  window.matchMedia = jestApi.fn(() => ({ matches: false }));
  width = 1200;
  workspace = document.createElement('div');
  workspace.className = 'lorehelm-chat-background';
  workspace.style.setProperty('--lorehelm-background-image', 'url("/wallpaper.png")');
  jestApi.spyOn(workspace, 'getBoundingClientRect').mockImplementation(() => ({
    width,
    height: 800,
    top: 0,
    left: 0,
    bottom: 800,
    right: width,
    x: 0,
    y: 0,
  }));
  layer = document.createElement('div');
  canvas = document.createElement('canvas');
  workspace.append(layer);
  layer.append(canvas);
  document.body.append(workspace);
  dispose = startBackground(canvas, layer, workspace);
  image.onload();
});

afterEach(() => {
  dispose();
  workspace.remove();
  jestApi.restoreAllMocks();
  jestApi.useRealTimers();
  global.Image = OriginalImage;
  delete global.ResizeObserver;
});

test('18 animation size updates allocate the canvas once after the sidebar settles', () => {
  expect(layer.dataset.status).toBe('ready');
  expect(gl.viewport).toHaveBeenCalledTimes(1);
  const initialDraws = gl.drawArrays.mock.calls.length;
  for (let i = 0; i < 18; i++) {
    width -= 12;
    observer.callback();
    jestApi.advanceTimersByTime(16);
  }
  expect(gl.viewport).toHaveBeenCalledTimes(1);
  expect(gl.drawArrays).toHaveBeenCalledTimes(initialDraws);
  jestApi.advanceTimersByTime(120);
  expect(gl.viewport).toHaveBeenCalledTimes(2);
  expect(canvas.width).toBeLessThanOrEqual(492);
  expect(canvas.height).toBeLessThanOrEqual(400);
  expect(canvas.width / canvas.height).toBeCloseTo(width / 800, 2);
  expect(gl.drawArrays.mock.calls.length).toBeGreaterThan(initialDraws);
});

test('unmounting during the animation cancels deferred allocation and rendering', () => {
  width = 1000;
  observer.callback();
  const allocations = gl.viewport.mock.calls.length;
  dispose();
  jestApi.advanceTimersByTime(1000);
  expect(gl.viewport).toHaveBeenCalledTimes(allocations);
  expect(jestApi.getTimerCount()).toBe(0);
});

const move = (target, pointerType = 'touch') => {
  const event = new MouseEvent('pointermove', {
    bubbles: true,
    cancelable: true,
    clientX: 500,
    clientY: 300,
  });
  Object.defineProperties(event, {
    pointerType: { value: pointerType },
    isPrimary: { value: true },
  });
  target.dispatchEvent(event);
  return event;
};

const useProfile = (className) => {
  dispose();
  workspace.className = className;
  dispose = startBackground(canvas, layer, workspace);
  image.onload();
};

test('chat wallpaper never allocates an ink canvas or uploads pointer trail textures', () => {
  expect(gl.createTexture).toHaveBeenCalledTimes(1);
  expect(HTMLCanvasElement.prototype.getContext.mock.calls.some(([type]) => type === '2d')).toBe(
    false,
  );
  for (let index = 0; index < 1000; index++) move(workspace, 'mouse');
  jestApi.advanceTimersByTime(1000);
  expect(gl.createTexture).toHaveBeenCalledTimes(1);
  expect(gl.texSubImage2D).not.toHaveBeenCalled();
  expect(gl.drawArrays.mock.calls.length).toBeGreaterThan(1);
});

test('a burst of 1000 touch samples performs hit testing only on animation frames', () => {
  const hitTest = jestApi.fn(() => workspace);
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: hitTest });
  try {
    const draws = gl.drawArrays.mock.calls.length;
    for (let index = 0; index < 1000; index++) move(workspace);
    expect(hitTest).not.toHaveBeenCalled();
    expect(gl.drawArrays.mock.calls.length).toBe(draws);
    jestApi.advanceTimersByTime(1000);
    const rendered = gl.drawArrays.mock.calls.length - draws;
    expect(rendered).toBeGreaterThan(0);
    expect(rendered).toBeLessThanOrEqual(37);
    expect(hitTest.mock.calls.length).toBeLessThanOrEqual(rendered * 2);
  } finally {
    delete document.elementFromPoint;
  }
});

test('interaction resumes promptly from the resting cadence and stays paused while hidden', () => {
  jestApi.advanceTimersByTime(15000);
  let draws = gl.drawArrays.mock.calls.length;
  move(workspace, 'mouse');
  jestApi.advanceTimersByTime(20);
  expect(gl.drawArrays.mock.calls.length).toBeGreaterThan(draws);
  const hidden = jestApi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  document.dispatchEvent(new Event('visibilitychange'));
  draws = gl.drawArrays.mock.calls.length;
  move(workspace, 'mouse');
  jestApi.advanceTimersByTime(1000);
  expect(gl.drawArrays.mock.calls.length).toBe(draws);
  expect(jestApi.getTimerCount()).toBe(0);
  hidden.mockReturnValue(false);
  document.dispatchEvent(new Event('visibilitychange'));
});

test.each(['touch', 'mouse'])(
  '%s movement paints the login trail without canceling gestures',
  (type) => {
    useProfile('lorehelm-auth');
    const uploads = gl.texSubImage2D.mock.calls.length;
    const event = move(workspace, type);
    jestApi.advanceTimersByTime(100);
    expect(gl.texSubImage2D.mock.calls.length).toBeGreaterThan(uploads);
    expect(event.defaultPrevented).toBe(false);
  },
);

test.each(['p', 'input', 'textarea', 'button'])(
  'touching %s does not paint over reading or form controls',
  (tag) => {
    useProfile('lorehelm-auth');
    const control = document.createElement(tag);
    workspace.append(control);
    const uploads = gl.texSubImage2D.mock.calls.length;
    move(control);
    jestApi.advanceTimersByTime(100);
    expect(gl.texSubImage2D.mock.calls.length).toBe(uploads);
  },
);

test('passive touch movement keeps the trail responsive after native scrolling cancels pointers', () => {
  useProfile('lorehelm-model-services-atmosphere');
  workspace.dispatchEvent(new Event('pointercancel'));
  const uploads = gl.texSubImage2D.mock.calls.length;
  const event = new Event('touchmove', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'touches', {
    value: { length: 1, item: () => ({ clientX: 500, clientY: 300 }) },
  });
  workspace.dispatchEvent(event);
  jestApi.advanceTimersByTime(100);
  expect(gl.texSubImage2D.mock.calls.length).toBeGreaterThan(uploads);
  expect(event.defaultPrevented).toBe(false);
});

test('disposing removes touch listeners and their GPU updates', () => {
  const remove = jestApi.spyOn(workspace, 'removeEventListener');
  dispose();
  expect(remove.mock.calls.map(([type]) => type)).toContain('touchmove');
  const uploads = gl.texSubImage2D.mock.calls.length;
  move(workspace);
  jestApi.advanceTimersByTime(100);
  expect(gl.texSubImage2D.mock.calls.length).toBe(uploads);
  expect(jestApi.getTimerCount()).toBe(0);
});

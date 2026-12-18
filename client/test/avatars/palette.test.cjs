const { jest: jestApi, afterEach, test, expect } = require('@jest/globals');
const React = require('react');
const { render, cleanup, fireEvent, waitFor } = require('@testing-library/react');
const {
  deriveResourceCardPalette,
  createResourceCardPaletteCache,
} = require('../../src/components/ui/resourceCards/palette');
const ResourceCardBackdrop = require('../../src/components/ui/ResourceCardBackdrop').default;
const { resourceCardSampleCrop } = require('../../src/components/ui/resourceCards/crop');

function pixels(...groups) {
  return new Uint8ClampedArray(
    groups.flatMap(([color, count]) => Array.from({ length: count }, () => color).flat()),
  );
}

afterEach(() => {
  cleanup();
  jestApi.restoreAllMocks();
});

test('dominant avatar blue remains icy when a neutral background and small warm accent are present', () => {
  const data = pixels(
    [[255, 255, 255, 255], 700],
    [[36, 139, 228, 255], 250],
    [[245, 135, 30, 255], 30],
  );
  expect(deriveResourceCardPalette(data)).toMatchObject({ tone: 'ice' });
});

test.each([
  [250, 190, 28, 255],
  [239, 110, 24, 255],
  [226, 36, 45, 255],
])('warm uploaded colors %j select the soft coral and orange treatment', (...color) => {
  expect(deriveResourceCardPalette(pixels([color, 128]))).toMatchObject({ tone: 'ember' });
});

test('sprite sampling follows the displayed avatar crop and preserves contain images', () => {
  expect(resourceCardSampleCrop(300, 100, { objectPosition: 'left center' })).toEqual({
    x: 0,
    y: 0,
    width: 100,
    height: 100,
  });
  expect(resourceCardSampleCrop(300, 100, { objectPosition: 'right center' })).toEqual({
    x: 200,
    y: 0,
    width: 100,
    height: 100,
  });
  expect(resourceCardSampleCrop(100, 300, { objectPosition: 'top' })).toEqual({
    x: 0,
    y: 0,
    width: 100,
    height: 100,
  });
  expect(resourceCardSampleCrop(100, 300, { objectPosition: '50% 100%', aspectRatio: 2 })).toEqual({
    x: 0,
    y: 250,
    width: 100,
    height: 50,
  });
  expect(resourceCardSampleCrop(300, 100, { objectFit: 'contain' })).toEqual({
    x: 0,
    y: 0,
    width: 300,
    height: 100,
  });
});

test('hue votes wrap around red and a separate purple avatar keeps its own tint', () => {
  expect(
    deriveResourceCardPalette(pixels([[230, 32, 50, 255], 64], [[230, 50, 32, 255], 64])),
  ).toMatchObject({ tone: 'ember' });
  expect(deriveResourceCardPalette(pixels([[145, 64, 200, 255], 128]))).toMatchObject({
    tone: 'tint',
    hue: expect.any(Number),
  });
});

test('transparent, gray, and isolated noisy pixels cannot dictate a card color', () => {
  expect(deriveResourceCardPalette(pixels([[22, 129, 237, 0], 128]))).toBeNull();
  expect(deriveResourceCardPalette(pixels([[170, 170, 170, 255], 128]))).toBeNull();
  expect(
    deriveResourceCardPalette(pixels([[255, 255, 255, 255], 1022], [[250, 100, 30, 255], 2])),
  ).toBeNull();
});

test('sampling remains bounded even if a larger pixel buffer is supplied', () => {
  expect(
    deriveResourceCardPalette(
      pixels([[24, 140, 220, 255], 48 * 48], [[246, 100, 20, 255], 10_000]),
    ),
  ).toMatchObject({ tone: 'ice' });
});

test('palette cache bounds memory, retains CORS failures, and evicts the least recently used entry', () => {
  const cache = createResourceCardPaletteCache(2);
  const ice = { tone: 'ice', hue: 205, saturation: 66 };
  cache.set('a', ice);
  cache.set('b', null);
  expect(cache.get('b')).toBeNull();
  expect(cache.has('b')).toBe(true);
  cache.get('a');
  cache.set('c', ice);
  expect(cache.has('a')).toBe(true);
  expect(cache.has('b')).toBe(false);
  cache.set('x'.repeat(4097), ice);
  expect(cache.has('x'.repeat(4097))).toBe(false);
});

test('existing loaded avatar pixels change the backdrop without creating an image request', async () => {
  const imageRequest = jestApi.spyOn(window, 'Image');
  const drawImage = jestApi.fn();
  jestApi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage,
    getImageData: () => ({ data: pixels([[245, 174, 28, 255], 32 * 32]) }),
  });
  const view = render(
    <article>
      <img
        src="/images/palette-uploaded-warm.png"
        style={{ objectPosition: 'right center' }}
        alt="Uploaded identity"
      />
      <ResourceCardBackdrop avatar="/images/palette-uploaded-warm.png" />
    </article>,
  );
  const image = view.getByRole('img');
  Object.defineProperties(image, {
    complete: { value: true, configurable: true },
    naturalWidth: { value: 96, configurable: true },
    naturalHeight: { value: 32, configurable: true },
  });
  fireEvent.load(image);
  await waitFor(() =>
    expect(view.container.querySelector('[data-resource-card-tone]').dataset.resourceCardTone).toBe(
      'ember',
    ),
  );
  expect(drawImage).toHaveBeenCalledTimes(1);
  expect(drawImage).toHaveBeenCalledWith(image, 64, 0, 32, 32, 0, 0, 32, 32);
  expect(imageRequest).not.toHaveBeenCalled();
  expect(view.container.querySelector('[aria-hidden="true"]')).toBeTruthy();
});

test('a canvas CORS error falls back quietly and an explicit preset does not sample the avatar', async () => {
  const canvas = jestApi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => {
    throw new DOMException('Cross-origin image', 'SecurityError');
  });
  const view = render(
    <article>
      <img src="/images/palette-cors-fallback.png" alt="Identity" />
      <ResourceCardBackdrop avatar="/images/palette-cors-fallback.png" />
    </article>,
  );
  Object.defineProperties(view.getByRole('img'), {
    complete: { value: true, configurable: true },
    naturalWidth: { value: 32 },
    naturalHeight: { value: 32 },
  });
  fireEvent.load(view.getByRole('img'));
  await waitFor(() => expect(canvas).toHaveBeenCalledTimes(1));
  expect(view.container.querySelector('[data-resource-card-tone]').dataset.resourceCardTone).toBe(
    'ice',
  );
  view.rerender(
    <article>
      <ResourceCardBackdrop avatar="/images/palette-explicit.png" preset="ember" />
    </article>,
  );
  expect(view.container.querySelector('[data-resource-card-tone]').dataset.resourceCardTone).toBe(
    'ember',
  );
  expect(canvas).toHaveBeenCalledTimes(1);
});

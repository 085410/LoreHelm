const React = require('react');
const ReactMarkdown = require('react-markdown').default;
const { render, cleanup, fireEvent } = require('@testing-library/react');
const { afterEach, describe, test, expect } = require('@jest/globals');
const MarkdownImage = require('../../src/components/Chat/Messages/Content/MarkdownImage').default;

const image = (props) => React.createElement(MarkdownImage, { ...props, fallback: 'Unavailable' });
const markdown = (text) => React.createElement(ReactMarkdown, { components: { img: image } }, text);
afterEach(cleanup);

describe('Markdown image tokens', () => {
  test.each(['见下方图表', '如下图', '图表见下'])('prose destination %s is a caption', (src) => {
    const view = render(markdown(`![三市PM2.5对比](${src})`));
    expect(view.container.querySelector('img')).toBeNull();
    expect(view.container.textContent).toBe('三市PM2.5对比');
  });

  test.each([
    'https://example.com/a.png',
    'http://example.com/a.png',
    '/images/attachment.png',
    '/api/files/attachment-id',
    'attachment://image-id',
    'resource://server/chart.png',
    'data:image/png;base64,AA==',
  ])('existing resource %s still reaches the image component', (src) => {
    const view = render(image({ src, alt: '正常图片', baseURL: 'https://lorehelm.example' }));
    expect(view.getByRole('img').getAttribute('src')).toBe(
      src.startsWith('/images/') ? `https://lorehelm.example${src}` : src,
    );
  });

  test('a real Markdown URL remains an image token', () => {
    const view = render(markdown('![正常图片](https://example.com/a.png)'));
    expect(view.getByRole('img').getAttribute('src')).toBe('https://example.com/a.png');
  });

  test('fenced and inline Markdown examples remain literal code', () => {
    const example = '![三市PM2.5对比](见下方图表)';
    const view = render(markdown('```markdown\n' + example + '\n```\n\n`' + example + '`'));
    expect(view.container.querySelector('img')).toBeNull();
    expect(
      [...view.container.querySelectorAll('code')].map((code) => code.textContent.trim()),
    ).toEqual([example, example]);
  });

  test('streaming token assembly and persisted reload produce the same caption', () => {
    const source = '![三市PM2.5对比](见下方图表)';
    const streaming = render(markdown(''));
    for (let size = 1; size <= source.length; size++) {
      streaming.rerender(markdown(source.slice(0, size)));
    }
    const snapshot = streaming.container.innerHTML;
    streaming.unmount();
    expect(render(markdown(source)).container.innerHTML).toBe(snapshot);
    expect(snapshot).not.toContain('<img');
  });

  test('failed real image becomes alt text and a replacement src can load', () => {
    const view = render(image({ src: 'https://example.com/old.png', alt: '风速趋势' }));
    fireEvent.error(view.getByRole('img'));
    expect(view.queryByRole('img')).toBeNull();
    expect(view.container.textContent).toBe('风速趋势');
    view.rerender(image({ src: 'https://example.com/new.png', alt: '新图' }));
    expect(view.getByRole('img').getAttribute('src')).toBe('https://example.com/new.png');
  });

  test('failed image without alt uses the supplied localized fallback', () => {
    const view = render(image({ src: 'https://example.com/missing.png' }));
    fireEvent.error(view.container.querySelector('img'));
    expect(view.container.querySelector('img')).toBeNull();
    expect(view.container.textContent).toBe('Unavailable');
  });
});

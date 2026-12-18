import { parseRateChartSpec } from '@lorehelm/data-provider';
import type { Root, RootContent, Element } from 'hast';

const windRose = (node: RootContent): Element | undefined => {
  if (node.type !== 'element' || node.tagName !== 'pre') return;
  const code = node.children[0];
  if (
    code?.type !== 'element' ||
    code.tagName !== 'code' ||
    !code.properties?.className?.toString().split(',').includes('language-ratechart') ||
    code.children.some((child) => child.type !== 'text')
  )
    return;
  const source = code.children.map((child) => (child.type === 'text' ? child.value : '')).join('');
  const type = parseRateChartSpec(source)?.type;
  return type === 'windRose' || type === 'radar' ? node : undefined;
};

/** Group adjacent complete circular charts only; prose and other chart types retain their positions. */
export const rehypeChartGroups = () => (tree: Root) => {
  const children: RootContent[] = [];
  for (let index = 0; index < tree.children.length; index++) {
    const first = windRose(tree.children[index]);
    if (!first) {
      children.push(tree.children[index]);
      continue;
    }
    const figures: Element[] = [first];
    let end = index;
    let next = index + 1;
    while (next < tree.children.length) {
      const node = tree.children[next];
      if (node.type === 'text' && !node.value.trim()) {
        next++;
        continue;
      }
      const figure = windRose(node);
      if (!figure) break;
      figures.push(figure);
      end = next++;
    }
    if (figures.length < 2) {
      children.push(first);
      continue;
    }
    children.push({
      type: 'element',
      tagName: 'div',
      properties: { className: ['lorehelm-windrose-group'] },
      children: [
        {
          type: 'element',
          tagName: 'div',
          properties: {
            className: ['lorehelm-windrose-grid'],
            'data-wide-columns': figures.length % 3 === 0 ? '3' : '2',
          },
          children: figures,
        },
      ],
    });
    index = end;
  }
  tree.children = children;
};

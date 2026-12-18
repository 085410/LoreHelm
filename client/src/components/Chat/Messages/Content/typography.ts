import { visit, SKIP } from 'unist-util-visit';
import type { Root, ElementContent } from 'hast';
import { splitPollutants } from '~/utils/pollutants';

const protectedTags = new Set(['code', 'pre', 'math', 'sub', 'sup', 'script', 'style']);

export const rehypeChatTypography = () => (tree: Root) => {
  visit(tree, (node, index, parent) => {
    if (
      node.type === 'element' &&
      (protectedTags.has(node.tagName) || node.properties?.className?.toString().includes('katex'))
    )
      return SKIP;
    if (node.type !== 'text' || index == null || !parent) return;
    const previous = parent.children[index - 1];
    if (previous?.type === 'element' && previous.tagName === 'br')
      node.value = node.value.replace(/^\r?\n/, '');
    const parts = splitPollutants(node.value);
    if (!parts.some((part) => part.subscript)) return;
    const children: ElementContent[] = parts.map((part) =>
      part.subscript
        ? {
            type: 'element',
            tagName: 'sub',
            properties: { className: ['lorehelm-pollutant-subscript'] },
            children: [{ type: 'text', value: part.text }],
          }
        : { type: 'text', value: part.text },
    );
    parent.children.splice(index, 1, ...children);
    return index + children.length;
  });
};

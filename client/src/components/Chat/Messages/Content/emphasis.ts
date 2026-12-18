import { visit, SKIP } from 'unist-util-visit';
import { gfm } from 'micromark-extension-gfm';
import { math } from 'micromark-extension-math';
import { gfmFromMarkdown } from 'mdast-util-gfm';
import { mathFromMarkdown } from 'mdast-util-math';
import { fromMarkdown } from 'mdast-util-from-markdown';
import type { Root, PhrasingContent } from 'mdast';

const protectedTypes = new Set([
  'code',
  'inlineCode',
  'link',
  'linkReference',
  'image',
  'imageReference',
  'definition',
  'html',
  'math',
  'inlineMath',
  'strong',
]);
const naturalLanguage = (text: string): boolean =>
  text === text.trim() &&
  /\p{Script=Han}|[a-z]{2,}\s+[a-z]{2,}/iu.test(text) &&
  !/[`[\]<>\\$=+×÷]|https?:|www\./i.test(text);

const readableEmphasis = (text: string): boolean =>
  text === text.trim() &&
  (/\p{Script=Han}/u.test(text) ||
    /\b[A-Za-z]{2,}[A-Za-z\d.₀-₉]*\s+\d/u.test(text) ||
    (/\d/u.test(text) && /^[\d\s.,，:：%‰°℃℉()（）+\-−–—/]+$/u.test(text))) &&
  !/[`[\]<>\\$]|https?:|www\./i.test(text);

const markerPattern = /(?<![\\*])(\\\*\*|\*{1,2})([^*\n]{1,100}?)(\*\\\*|\*{1,2})(?!\*)/gu;
const asymmetric = (opening: string, closing: string) =>
  opening.replace(/\\/g, '').length !== closing.replace(/\\/g, '').length;
const urlRanges = (text: string): Array<[number, number]> =>
  [...text.matchAll(/(?:https?:\/\/|www\.)[^\s<>]+/gi)].map((match) => [
    match.index,
    match.index + match[0].length,
  ]);

/** Display-only repair of short, asymmetric emphasis in cumulative Markdown. */
export function normalizeMarkdownEmphasis(content: string): string {
  if (!content.includes('*')) return content;
  if (
    ![...content.matchAll(markerPattern)].some(
      (match) => asymmetric(match[1], match[3]) && naturalLanguage(match[2]),
    )
  )
    return content;
  const tree = fromMarkdown(content, {
    extensions: [gfm(), math()],
    mdastExtensions: [gfmFromMarkdown(), mathFromMarkdown()],
  });
  const protectedRanges: Array<[number, number]> = [];
  visit(tree, (node) => {
    if (!protectedTypes.has(node.type)) return;
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start != null && end != null) protectedRanges.push([start, end]);
    return SKIP;
  });
  protectedRanges.push(...urlRanges(content));
  return content.replace(
    markerPattern,
    (whole: string, opening: string, text: string, closing: string, offset: number) => {
      if (!asymmetric(opening, closing) || !naturalLanguage(text)) return whole;
      if (protectedRanges.some(([start, end]) => offset < end && offset + whole.length > start))
        return whole;
      return `**${text}**`;
    },
  );
}

/** Display-only repair of literal bold around readable CJK and numeric text. */
export const remarkCjkEmphasis = () => (tree: Root, file: { toString(): string }) => {
  const source = String(file);
  visit(tree, (node, index, parent) => {
    if (protectedTypes.has(node.type) || node.type === 'emphasis') return SKIP;
    if (node.type !== 'text' || index == null || !parent) return;
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start == null || end == null || source.slice(start, end) !== node.value) return;
    const parts: PhrasingContent[] = [];
    const urls = urlRanges(node.value);
    let consumed = 0;
    for (const match of node.value.matchAll(/(?<![\\*])\*\*([^*\n]{1,100})\*\*(?!\*)/gu)) {
      const text = match[1].trim();
      if (!readableEmphasis(text)) continue;
      const following = node.value.slice(match.index + match[0].length);
      if (!/\p{Script=Han}/u.test(text) && !/^\p{Script=Han}/u.test(following)) continue;
      if (urls.some(([start, end]) => match.index < end && match.index + match[0].length > start))
        continue;
      if (match.index > consumed)
        parts.push({ type: 'text', value: node.value.slice(consumed, match.index) });
      const leadingSpace = match[1].slice(0, match[1].length - match[1].trimStart().length);
      const trailingSpace = match[1].slice(match[1].trimEnd().length);
      if (leadingSpace) parts.push({ type: 'text', value: leadingSpace });
      parts.push({ type: 'strong', children: [{ type: 'text', value: text }] });
      if (trailingSpace) parts.push({ type: 'text', value: trailingSpace });
      consumed = match.index + match[0].length;
    }
    if (!parts.length) return;
    if (consumed < node.value.length)
      parts.push({ type: 'text', value: node.value.slice(consumed) });
    parent.children.splice(index, 1, ...parts);
    return index + parts.length;
  });
};

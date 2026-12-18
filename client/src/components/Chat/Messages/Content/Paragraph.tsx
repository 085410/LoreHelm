import { memo } from 'react';
import type { ReactNode } from 'react';
import type { Element } from 'hast';

type ParagraphProps = { children: ReactNode; node?: Element };

export function businessSectionTitle(node?: Element): string | undefined {
  const content = node?.children.filter((child) => child.type !== 'text' || child.value.trim());
  if (content?.length !== 1) return;
  const strong = content[0];
  if (strong.type !== 'element' || strong.tagName !== 'strong') return;
  if (
    !strong.children.every(
      (child) =>
        child.type === 'text' ||
        (child.type === 'element' &&
          child.tagName === 'sub' &&
          child.children.every((part) => part.type === 'text')),
    )
  )
    return;
  const title = strong.children
    .map((child) => {
      if (child.type === 'text') return child.value;
      if (child.type !== 'element') return '';
      return child.children.map((part) => (part.type === 'text' ? part.value : '')).join('');
    })
    .join('')
    .trim();
  return /^【[^\r\n]+】$/.test(title) ? title : undefined;
}

const Paragraph = memo(function MarkdownParagraph({ children, node }: ParagraphProps) {
  const title = businessSectionTitle(node);
  return title ? (
    <p className="lorehelm-business-section-heading">{children}</p>
  ) : (
    <p className="mb-2 whitespace-pre-wrap">{children}</p>
  );
});

export default Paragraph;

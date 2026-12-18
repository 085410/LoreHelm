const displayName = (slug: string) => slug.split('/').pop()?.replace(/[-_]/g, ' ') || slug;

function isWikiSlug(slug: string): boolean {
  if (!slug || /[\\?#%]/.test(slug)) return false;
  for (const character of slug) {
    const code = character.charCodeAt(0);
    if (code < 32 || code === 127) return false;
  }
  return slug.split('/').every((segment) => segment && segment !== '.' && segment !== '..');
}

export function wikiMarkdown(content: string): string {
  let fence = '';
  return content
    .split('\n')
    .map((line) => {
      const marker = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
      if (marker) {
        if (!fence) fence = marker;
        else if (marker[0] === fence[0] && marker.length >= fence.length) fence = '';
        return line;
      }
      if (fence) return line;
      return line
        .split(/(`+[^`]*`+)/g)
        .map((part, index) =>
          index % 2
            ? part
            : part.replace(/\[\[([^\]\n]+)\]\]/g, (_match, inner: string) => {
                const pipe = inner.indexOf('|');
                const slug = (pipe < 0 ? inner : inner.slice(0, pipe)).trim();
                const label = (pipe < 0 ? displayName(slug) : inner.slice(pipe + 1)).trim();
                if (!isWikiSlug(slug)) return label;
                return `[${label.replace(/[\\[\]]/g, '\\$&')}](#wiki/${encodeURIComponent(slug)})`;
              }),
        )
        .join('');
    })
    .join('\n');
}

export function wikiLinkSlug(href?: string): string | undefined {
  if (!href?.startsWith('#wiki/')) return;
  try {
    const slug = decodeURIComponent(href.slice(6));
    if (!isWikiSlug(slug)) return;
    return slug;
  } catch {
    return;
  }
}

export function sourceReference(reference: string): { id: string; title: string } {
  const pipe = reference.indexOf('|');
  return pipe < 0
    ? { id: reference.trim(), title: '' }
    : { id: reference.slice(0, pipe).trim(), title: reference.slice(pipe + 1).trim() };
}

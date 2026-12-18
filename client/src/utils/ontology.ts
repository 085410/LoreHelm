import { ontologySourceIdsSchema } from '@lorehelm/data-provider';

const prefix = 'lorehelm:ontology:';

export interface WikiCitation {
  source: string;
  page: string;
}

export function parseWikiCitation(
  href: string,
  origin = window.location.origin,
): WikiCitation | undefined {
  if (!/^(?:\/\?|\/remote-knowledge\?|https?:\/\/)/i.test(href)) return;
  let url: URL;
  try {
    url = new URL(href, origin);
  } catch {
    return;
  }
  if (
    url.origin !== origin ||
    url.username ||
    url.password ||
    !['/', '/remote-knowledge'].includes(url.pathname)
  )
    return;
  const source = url.searchParams.get('source');
  const page = url.searchParams.get('page');
  if (
    !source ||
    !page ||
    page.length > 1024 ||
    !ontologySourceIdsSchema.safeParse([source]).success ||
    url.searchParams.getAll('source').length !== 1 ||
    url.searchParams.getAll('page').length !== 1 ||
    /[\\?#%]/.test(page) ||
    [...page].some(
      (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
    ) ||
    page.split('/').some((segment) => !segment || segment === '.' || segment === '..')
  )
    return;
  return { source, page };
}

export function readOntologySources(scope: string | undefined, conversationId: string): string[] {
  if (!scope) return [];
  try {
    const raw = localStorage.getItem(`${prefix}${scope}:${encodeURIComponent(conversationId)}`);
    const parsed = ontologySourceIdsSchema.safeParse(raw ? JSON.parse(raw) : []);
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

export function writeOntologySources(
  scope: string | undefined,
  conversationId: string,
  ids: string[],
): void {
  if (!scope) return;
  const parsed = ontologySourceIdsSchema.safeParse(ids);
  if (!parsed.success) return;
  try {
    localStorage.setItem(
      `${prefix}${scope}:${encodeURIComponent(conversationId)}`,
      JSON.stringify(parsed.data),
    );
  } catch {
    return;
  }
}

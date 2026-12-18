import { sanitizeTitle, DEFAULT_TITLE_FALLBACK } from './sanitizeTitle';

export const TITLE_TIMEOUT_MS = 12000;
export const AUTO_TITLE_PLACEHOLDERS: (string | null)[] = [null, '', 'New Chat', '新对话'];

/** Retry unnamed conversations after a failed first turn, without renaming existing titles. */
export function shouldGenerateConversationTitle({
  isNewConvo,
  isRootMessage,
  isTemporary,
  conversation,
}: {
  isNewConvo: boolean;
  isRootMessage: boolean;
  isTemporary?: boolean;
  conversation?: { title?: string | null } | null;
}): boolean {
  if (isTemporary) return false;
  if (isNewConvo) return isRootMessage;
  return conversation != null && AUTO_TITLE_PLACEHOLDERS.includes(conversation.title ?? null);
}

type TitleResult = {
  title?: string;
  reason: 'MODEL' | 'TIMEOUT' | 'FAILED' | 'EMPTY' | 'CANCELLED' | 'SKIPPED';
};

/** A title is optional enrichment: a slow provider must not leave a conversation unnamed. */
export async function generateBoundedTitle({
  text,
  generate,
  signal,
}: {
  text: string;
  generate: (controller: AbortController) => Promise<string | undefined>;
  signal?: AbortSignal;
}): Promise<TitleResult> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort = () => controller.abort();
  const fallback = sanitizeTitle(text);
  try {
    const cancelled = new Promise<TitleResult>((resolve) => {
      onAbort = () => {
        controller.abort();
        resolve({ reason: 'CANCELLED' });
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) onAbort();
    });
    const timeout = new Promise<TitleResult>((resolve) => {
      timer = setTimeout(() => resolve({ title: fallback, reason: 'TIMEOUT' }), TITLE_TIMEOUT_MS);
    });
    const model = Promise.resolve()
      .then(() => generate(controller))
      .then((raw): TitleResult => {
        if (raw === undefined) return { reason: 'SKIPPED' };
        const title = sanitizeTitle(raw);
        if (title === DEFAULT_TITLE_FALLBACK || title === 'New Chat') {
          return { title: fallback, reason: 'EMPTY' };
        }
        return { title, reason: 'MODEL' };
      })
      .catch((): TitleResult => ({ title: fallback, reason: 'FAILED' }));
    return await Promise.race([cancelled, timeout, model]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
    controller.abort();
  }
}

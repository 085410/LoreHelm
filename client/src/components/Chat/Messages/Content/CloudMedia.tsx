import { ImageOff } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { readExecutionTrace } from '@lorehelm/data-provider';
import type { ExecutionEvent } from '@lorehelm/data-provider';
import { useLocalize } from '~/hooks';

const descriptions = {
  CLOUD_MEDIA_REMOTE_PATH_ONLY: {
    key: 'com_ui_cloud_media_path_only',
    fallback: '服务返回的是远端文件路径；提供图片内容或下载链接后，即可在这里展示。',
  },
  CLOUD_MEDIA_UNAVAILABLE: {
    key: 'com_ui_cloud_media_unavailable',
    fallback: '图片暂时无法载入，其他已返回的内容会继续保留。',
  },
  CLOUD_MEDIA_LIMIT_EXCEEDED: {
    key: 'com_ui_cloud_media_limit',
    fallback: '部分图片超出展示限制，已成功接收的图片会继续保留。',
  },
  CLOUD_MEDIA_UNSUPPORTED: {
    key: 'com_ui_cloud_media_unsupported',
    fallback: '当前图片格式暂不支持预览，其他已返回的内容会继续保留。',
  },
} as const;

export default function CloudMedia({ trace }: { trace?: unknown }) {
  const localize = useLocalize();
  const { i18n } = useTranslation();
  const notices = new Map<string, { event: ExecutionEvent; reason: keyof typeof descriptions }>();
  for (const event of readExecutionTrace(trace)?.events ?? []) {
    if (
      event.sourceKind !== 'PERSONAL_PUBLIC_MCP' ||
      event.phase !== 'MEDIA' ||
      event.status !== 'PARTIAL'
    )
      continue;
    const reason = event.facts.find((fact) => fact.key === 'reason')?.value;
    if (typeof reason !== 'string' || !(reason in descriptions)) continue;
    notices.set(event.toolCallId ?? event.id, {
      event,
      reason: reason as keyof typeof descriptions,
    });
  }
  if (!notices.size) return null;

  return (
    <div className="my-2 grid max-w-2xl gap-2" data-cloud-media-notices>
      {[...notices].map(([id, { event, reason }]) => {
        const description = descriptions[reason];
        return (
          <div
            key={id}
            role="status"
            className="flex items-start gap-2.5 rounded-xl border border-border-light bg-surface-primary px-3 py-2.5 text-xs text-text-secondary"
          >
            <ImageOff
              size={16}
              className="mt-0.5 shrink-0"
              style={{ color: 'var(--rate-accent)' }}
              aria-hidden="true"
            />
            <div className="min-w-0 leading-5">
              {event.serverName && (
                <p className="font-medium text-text-primary">{event.serverName}</p>
              )}
              <p>
                {localize(
                  description.key,
                  /^zh(?:-|$)/i.test(i18n.language)
                    ? { defaultValue: description.fallback, fallbackLng: [] }
                    : undefined,
                )}
              </p>
            </div>
          </div>
        );
      })}
    </div>
  );
}

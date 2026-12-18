import { useEffect, useState } from 'react';
import { ExternalLink } from 'lucide-react';
import type {
  CloudListing,
  CloudCatalogEntry,
  CloudConnection,
  CloudDocument,
} from '@lorehelm/data-provider';
import SkillMarkdownRenderer from '~/components/Skills/display/SkillMarkdownRenderer';
import PluginIcon from '~/components/Plugins/Icon';
import { DEFAULT_ENTERPRISE_AGENT_AVATAR } from '~/constants/rateAssets';
import '~/components/Plugins/hub.css';
import { useCloudDetail } from '~/data-provider/Cloud';
import { useCloudImage } from '~/data-provider/Cloud/images';
import { useLocalize } from '~/hooks';
import { admissionKey } from './Status';
import CloudDialog from './Dialog';

export function CloudImage({
  path,
  alt = '',
  icon = false,
}: {
  path?: string;
  alt?: string;
  icon?: boolean;
}) {
  const t = useLocalize();
  const blob = useCloudImage(path);
  const [loaded, setLoaded] = useState<{ path: string; url: string }>();
  useEffect(() => {
    if (!blob || !path) return;
    const objectUrl = URL.createObjectURL(blob);
    setLoaded({ path, url: objectUrl });
    return () => URL.revokeObjectURL(objectUrl);
  }, [path, blob]);
  const url = loaded?.path === path ? loaded?.url : undefined;
  if (icon) return <PluginIcon url={url ?? DEFAULT_ENTERPRISE_AGENT_AVATAR} category="tool" />;
  if (!url)
    return (
      <span
        role="status"
        className="my-4 block rounded-xl bg-surface-secondary p-4 text-sm text-text-secondary"
      >
        {alt || t('com_ui_cloud_image_unavailable')}
      </span>
    );
  return (
    <img
      src={url}
      alt={alt}
      loading="lazy"
      decoding="async"
      className="my-4 h-auto max-w-full rounded-xl"
      onError={() => setLoaded(undefined)}
    />
  );
}

export function CloudConnectionImage({ connection }: { connection: CloudConnection }) {
  const detail = useCloudDetail(
    connection.provider === 'modelscope' ? connection.listingId : undefined,
  );
  return <CloudImage icon path={detail.data?.listing.iconUrl} />;
}

export function CloudMarkdown({ document }: { document: CloudDocument }) {
  return (
    <SkillMarkdownRenderer
      skipHtml
      content={document.markdown ?? ''}
      urlTransform={(value, key) => {
        if (key === 'src') {
          try {
            return document.images[new URL(value, document.sourceUrl).href] ?? '';
          } catch {
            return '';
          }
        }
        try {
          const url = new URL(value, document.sourceUrl);
          return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password
            ? url.href
            : '';
        } catch {
          return '';
        }
      }}
      components={{
        img: ({ src, alt }) => <CloudImage path={src} alt={alt} />,
        a: ({ href, children }) =>
          href ? (
            <a href={href} target="_blank" rel="noopener noreferrer nofollow">
              {children}
            </a>
          ) : (
            <span>{children}</span>
          ),
        table: ({ children }) => (
          <div className="my-4 max-w-full overflow-x-auto">
            <table>{children}</table>
          </div>
        ),
      }}
    />
  );
}

export default function CloudDetail({
  row,
  children,
  onClose,
  triggerRef,
}: {
  row: CloudListing | CloudCatalogEntry | CloudConnection;
  children: React.ReactNode;
  onClose: () => void;
  triggerRef: React.RefObject<HTMLButtonElement | null>;
}) {
  const t = useLocalize();
  const connection = 'configRevision' in row;
  const listingId = connection ? row.listingId : row.id;
  const detail = useCloudDetail(row.provider === 'modelscope' ? listingId : undefined);
  const listing = detail.data?.listing ?? (!connection ? row : undefined);
  const document = detail.data?.document;
  const marketEntry = row.provider === 'modelscope';
  const expanded = document?.status === 'AVAILABLE';
  return (
    <CloudDialog
      title={row.name}
      subtitle={
        marketEntry ? `${listing?.publisher ?? ''} · ModelScope` : t('com_ui_cloud_provider_manual')
      }
      description={t('com_ui_cloud_detail_description')}
      leading={<CloudImage icon path={listing?.iconUrl} />}
      badge={
        <span className="cloud-detail-badge">
          <span className="cloud-detail-globe" aria-hidden="true">
            🌐
          </span>
          {t('com_ui_cloud_service_badge')}
        </span>
      }
      className={expanded ? 'cloud-detail-expanded' : 'cloud-detail-compact'}
      onClose={onClose}
      triggerRef={triggerRef}
    >
      <div className="cloud-detail-grid">
        <article className="cloud-detail-description min-w-0" data-testid="cloud-document">
          <h3 className="cloud-detail-label">{t('com_ui_cloud_service_description')}</h3>
          {listing?.description && (
            <p className="cloud-detail-summary whitespace-pre-wrap text-sm text-text-secondary">
              {listing.description}
            </p>
          )}
          {marketEntry && detail.isLoading && <p role="status">{t('com_ui_loading')}</p>}
          {!marketEntry && (
            <p className="cloud-detail-summary text-sm text-text-secondary">
              {t('com_ui_cloud_personal_description')}
            </p>
          )}
          {document?.status === 'AVAILABLE' && <CloudMarkdown document={document} />}
          <div className="cloud-detail-links flex flex-wrap text-sm">
            <a
              href={row.sourceUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-1"
            >
              {t('com_ui_cloud_original')}
              <ExternalLink size={13} />
            </a>
            {listing?.documentationUrl && (
              <a href={listing.documentationUrl} target="_blank" rel="noopener noreferrer">
                {t('com_ui_cloud_documentation')}
              </a>
            )}
            {listing?.termsUrl && (
              <a href={listing.termsUrl} target="_blank" rel="noopener noreferrer">
                {t('com_ui_cloud_terms')}
              </a>
            )}
          </div>
        </article>
        <aside
          className="cloud-detail-connect min-w-0"
          aria-label={t(
            connection ? 'com_ui_cloud_connection_details' : 'com_ui_cloud_personal_panel',
          )}
        >
          <div className="cloud-connect-heading">
            <h3 className="font-semibold">
              {t(connection ? 'com_ui_cloud_connection_details' : 'com_ui_cloud_personal_panel')}
            </h3>
            <p className="text-xs text-text-secondary">
              {t(
                !connection &&
                  listing &&
                  'availability' in listing &&
                  listing.availability !== 'CONNECTABLE'
                  ? 'com_ui_cloud_access_status'
                  : 'com_ui_cloud_transport',
              )}
              :{' '}
              {!connection &&
              listing &&
              'availability' in listing &&
              listing.availability !== 'CONNECTABLE'
                ? t(admissionKey(listing))
                : 'Streamable HTTP'}
            </p>
          </div>
          {children}
        </aside>
      </div>
    </CloudDialog>
  );
}

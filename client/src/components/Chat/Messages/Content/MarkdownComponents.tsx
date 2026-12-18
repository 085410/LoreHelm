import React, { memo, useMemo, useRef, useEffect } from 'react';
import { useRecoilValue } from 'recoil';
import { useTranslation } from 'react-i18next';
import { useToastContext } from '@lorehelm/client';
import { PermissionTypes, Permissions, apiBaseUrl } from '@lorehelm/data-provider';
import type { MarkdownImageProps } from './MarkdownImage';
import Mermaid, { MermaidErrorBoundary } from '~/components/Messages/Content/Mermaid';
import RateChart, { parseRateChartSpec } from '~/components/Messages/Content/RateChart';
import CodeBlock from '~/components/Messages/Content/CodeBlock';
import AnimatedStatusText from '~/components/Chat/Messages/ui/AnimatedStatusText';
import useHasAccess from '~/hooks/Roles/useHasAccess';
import { useFileDownload } from '~/data-provider';
import { useCodeBlockContext, useMessageContext } from '~/Providers';
import { handleDoubleClick, triggerDownload } from '~/utils';
import { useLocalize } from '~/hooks';
import EvidenceLink from '~/components/RemoteKnowledge/EvidenceLink';
import { parseWikiCitation } from '~/utils/ontology';
import store from '~/store';
import MarkdownTable from './Table';
import MarkdownImage from './MarkdownImage';
export { default as p } from './Paragraph';

type TCodeProps = {
  inline?: boolean;
  className?: string;
  children: React.ReactNode;
};

type TPreProps = React.HTMLAttributes<HTMLPreElement> & {
  node?: unknown;
};

/** Remove Markdown's code-block shell only for LoreHelm's dedicated chart protocol. */
export const pre: React.ElementType = memo(function MarkdownPre({
  children,
  node: _node,
  ...props
}: TPreProps) {
  const child = React.Children.toArray(children)[0];
  const className = React.isValidElement<{ className?: string }>(child)
    ? child.props.className
    : undefined;

  if (className?.split(/\s+/).includes('language-ratechart')) {
    return <>{children}</>;
  }

  return <pre {...props}>{children}</pre>;
});
pre.displayName = 'MarkdownPre';

const isSingleLineCode = (children: React.ReactNode): boolean => {
  if (typeof children === 'string') {
    return !children.includes('\n');
  }
  if (Array.isArray(children)) {
    return children.every((child) => typeof child === 'string' && !child.includes('\n'));
  }
  return false;
};

const RateChartContent = ({ children }: { children: React.ReactNode }) => {
  const { isSubmitting = false, isLatestMessage = false } = useMessageContext();
  const localize = useLocalize();
  const source = typeof children === 'string' ? children : String(children);
  const spec = parseRateChartSpec(source);
  const isPending = isSubmitting && isLatestMessage;

  useEffect(() => {
    if (!spec && !isPending) {
      console.error('RateChart configuration could not be parsed or validated.');
    }
  }, [isPending, spec]);

  if (spec) {
    return <RateChart spec={spec} />;
  }

  if (isPending) {
    return (
      <div
        className="lorehelm-chart-status"
        role="status"
        aria-label={localize('com_ui_lorehelm_chart_pending')}
        aria-live="polite"
      >
        <AnimatedStatusText
          text={localize('com_ui_lorehelm_chart_pending')}
          className="font-medium"
        />
      </div>
    );
  }

  return (
    <div className="lorehelm-chart-status text-text-secondary" role="alert">
      {localize('com_ui_lorehelm_chart_error')}
    </div>
  );
};
RateChartContent.displayName = 'RateChartContent';

export const code: React.ElementType = memo(function MarkdownCode({
  className,
  children,
}: TCodeProps) {
  const canRunCode = useHasAccess({
    permissionType: PermissionTypes.RUN_CODE,
    permission: Permissions.USE,
  });
  const match = /language-(\w+)/.exec(className ?? '');
  const lang = match && match[1];
  const isMath = lang === 'math';
  const isMermaid = lang === 'mermaid';
  const isRateChart = lang === 'ratechart';
  const isSingleLine = isSingleLineCode(children);

  const { getNextIndex, resetCounter } = useCodeBlockContext();
  const blockIndex = useRef(
    getNextIndex(isMath || isMermaid || isRateChart || isSingleLine),
  ).current;

  useEffect(() => {
    resetCounter();
  }, [children, resetCounter]);

  if (isMath) {
    return <>{children}</>;
  } else if (isMermaid) {
    const content = typeof children === 'string' ? children : String(children);
    return (
      <MermaidErrorBoundary code={content}>
        <Mermaid id={`mermaid-${blockIndex}`}>{content}</Mermaid>
      </MermaidErrorBoundary>
    );
  } else if (isRateChart) {
    return <RateChartContent>{children}</RateChartContent>;
  } else if (isSingleLine) {
    return (
      <code onDoubleClick={handleDoubleClick} className={className}>
        {children}
      </code>
    );
  } else {
    return (
      <CodeBlock
        lang={lang ?? 'text'}
        codeChildren={children}
        blockIndex={blockIndex}
        allowExecution={canRunCode}
      />
    );
  }
});
code.displayName = 'MarkdownCode';

export const codeNoExecution: React.ElementType = memo(function MarkdownCodeNoExecution({
  className,
  children,
}: TCodeProps) {
  const match = /language-(\w+)/.exec(className ?? '');
  const lang = match && match[1];

  if (lang === 'math') {
    return children;
  } else if (lang === 'mermaid') {
    const content = typeof children === 'string' ? children : String(children);
    return <Mermaid>{content}</Mermaid>;
  } else if (lang === 'ratechart') {
    return <RateChartContent>{children}</RateChartContent>;
  } else if (isSingleLineCode(children)) {
    return (
      <code onDoubleClick={handleDoubleClick} className={className}>
        {children}
      </code>
    );
  } else {
    return <CodeBlock lang={lang ?? 'text'} codeChildren={children} allowExecution={false} />;
  }
});
codeNoExecution.displayName = 'MarkdownCodeNoExecution';

type TAnchorProps = {
  href: string;
  children: React.ReactNode;
};

export const a: React.ElementType = memo(function MarkdownAnchor({ href, children }: TAnchorProps) {
  const user = useRecoilValue(store.user);
  const { showToast } = useToastContext();
  const localize = useLocalize();

  const {
    file_id = '',
    filename = '',
    filepath,
  } = useMemo(() => {
    const pattern = new RegExp(`(?:files|outputs)/${user?.id}/([^\\s]+)`);
    const match = href.match(pattern);
    if (match && match[0]) {
      const path = match[0];
      const parts = path.split('/');
      const name = parts.pop();
      const file_id = parts.pop();
      return { file_id, filename: name, filepath: path };
    }
    return { file_id: '', filename: '', filepath: '' };
  }, [user?.id, href]);

  const { refetch: downloadFile } = useFileDownload(user?.id ?? '', file_id, { direct: false });
  const props: { target?: string; onClick?: React.MouseEventHandler } = { target: '_blank' };

  if (!file_id || !filename) {
    const citation = parseWikiCitation(href);
    if (citation) return <EvidenceLink citation={citation}>{children}</EvidenceLink>;
    return (
      <a href={href} {...props}>
        {children}
      </a>
    );
  }

  const handleDownload = async (event: React.MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    try {
      const stream = await downloadFile();
      if (stream.data == null || stream.data === '') {
        console.error('Error downloading file: No data found');
        showToast({
          status: 'error',
          message: localize('com_ui_download_error'),
        });
        return;
      }
      triggerDownload(stream.data, filename);
    } catch (error) {
      console.error('Error downloading file:', error);
    }
  };

  props.onClick = handleDownload;
  props.target = '_blank';

  const domainServerBaseUrl = `${apiBaseUrl()}/api`;

  return (
    <a
      href={
        filepath?.startsWith('files/')
          ? `${domainServerBaseUrl}/${filepath}`
          : `${domainServerBaseUrl}/files/${filepath}`
      }
      {...props}
    >
      {children}
    </a>
  );
});
a.displayName = 'MarkdownAnchor';

type TTableProps = {
  children: React.ReactNode;
};

export const table: React.ElementType = memo(function LocalizedTable({ children }: TTableProps) {
  const localize = useLocalize();
  const { i18n } = useTranslation();
  return (
    <MarkdownTable
      labels={{
        region: localize('com_ui_table_scroll'),
        previous: localize('com_ui_prev'),
        next: localize('com_ui_next'),
        pageSize: localize('com_ui_table_page_size'),
        copy: localize('com_ui_copy'),
        copied: localize('com_ui_copied'),
        copyFailed: localize('com_ui_table_copy_failed'),
        close: localize('com_ui_close'),
        manualCopy: localize(
          'com_ui_table_copy_manual',
          /^zh(?:-|$)/i.test(i18n.language)
            ? {
                defaultValue: '浏览器未允许自动复制。已选中全部表格，请按 Ctrl+C / ⌘C 复制。',
                fallbackLng: [],
              }
            : {},
        ),
        download: localize('com_ui_download'),
        range: (start, end, total) => localize('com_ui_table_range', { start, end, total }),
        page: (current, total) => localize('com_ui_table_page', { current, total }),
      }}
    >
      {children}
    </MarkdownTable>
  );
});
table.displayName = 'MarkdownTable';

export const img: React.ElementType = memo(function MarkdownImageToken(
  props: Omit<MarkdownImageProps, 'fallback' | 'baseURL'>,
) {
  const localize = useLocalize();
  return (
    <MarkdownImage {...props} baseURL={apiBaseUrl()} fallback={localize('com_ui_unavailable')} />
  );
});
img.displayName = 'MarkdownImage';

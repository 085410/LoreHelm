import { useMemo } from 'react';
import remarkGfm from 'remark-gfm';
import ReactMarkdown from 'react-markdown';
import { parseFrontmatter } from '~/components/Skills/utils/frontmatter';

export default function PluginMarkdown({ body }: { body: string }) {
  const content = useMemo(() => parseFrontmatter(body).body, [body]);
  return (
    <div className="plugin-hub-markdown">
      <ReactMarkdown
        skipHtml
        remarkPlugins={[remarkGfm]}
        components={{
          img: () => null,
          a: ({ children }) => <span>{children}</span>,
          h1: ({ children }) => <h3>{children}</h3>,
          h2: ({ children }) => <h3>{children}</h3>,
          table: ({ children }) => (
            <div className="plugin-hub-table">
              <table>{children}</table>
            </div>
          ),
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}

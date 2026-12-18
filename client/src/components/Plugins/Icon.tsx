import { useState } from 'react';
import {
  Compass,
  Bot,
  Code2,
  BarChart3,
  FileText,
  Search,
  Palette,
  Briefcase,
  Wrench,
} from 'lucide-react';

function categoryIcon(category: string) {
  if (/agent|ai-/.test(category)) return Bot;
  if (/develop|cod|program/.test(category)) return Code2;
  if (/data|analy/.test(category)) return BarChart3;
  if (/office|document|productivity/.test(category)) return FileText;
  if (/search|research/.test(category)) return Search;
  if (/design|content|media/.test(category)) return Palette;
  if (/business|professional/.test(category)) return Briefcase;
  if (/tool|automat/.test(category)) return Wrench;
  return Compass;
}
export default function PluginIcon({
  url,
  category = '',
  large = false,
}: {
  url?: string;
  category?: string;
  large?: boolean;
}) {
  const [failed, setFailed] = useState<string>();
  const Icon = categoryIcon(category);
  return (
    <span
      className={large ? 'plugin-hub-icon plugin-hub-icon-large' : 'plugin-hub-icon'}
      aria-hidden="true"
    >
      {url && failed !== url ? (
        <img
          src={url}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setFailed(url)}
        />
      ) : (
        <Icon className="size-6" data-plugin-fallback />
      )}
    </span>
  );
}

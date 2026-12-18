import {
  BarChart3,
  FileBarChart2,
  FileText,
  FileType2,
  Sheet,
  Sigma,
  Presentation,
  Blocks,
} from 'lucide-react';
import { useLocalize } from '~/hooks';

const icons = {
  'word.generate': [FileText, 'blue'],
  'pdf.convert': [FileType2, 'rose'],
  'word.report': [FileBarChart2, 'teal'],
  'word.visual': [BarChart3, 'violet'],
  'xlsx.generate': [Sheet, 'teal'],
  'data.aggregate': [Sigma, 'amber'],
  'pptx.generate': [Presentation, 'amber'],
} as const;
export default function PluginIcon({ operation }: { operation: string }) {
  const [Icon, tone] = icons[operation as keyof typeof icons] ?? [Blocks, 'blue'];
  return (
    <span className={`rate-feature-icon rate-plugin-icon rate-tone-${tone}`} aria-hidden="true">
      <Icon strokeWidth={1.7} />
    </span>
  );
}

const descriptions = {
  'word.generate': 'com_ui_builtin_word_summary',
  'pdf.convert': 'com_ui_builtin_pdf_summary',
  'word.report': 'com_ui_builtin_template_summary',
  'word.visual': 'com_ui_builtin_visual_summary',
  'xlsx.generate': 'com_ui_builtin_excel_summary',
  'data.aggregate': 'com_ui_builtin_compute_summary',
} as const;
export function usePluginDescription() {
  const localize = useLocalize();
  return (operation: string, fallback: string) => {
    const key = descriptions[operation as keyof typeof descriptions];
    return key ? localize(key) : fallback;
  };
}

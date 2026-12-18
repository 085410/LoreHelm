import { cn } from '~/utils';

type AnimatedStatusTextProps = {
  text: string;
  active?: boolean;
  className?: string;
};

/**
 * Renders a compact status label with a restrained, shared progress cue.
 * The animated dots are decorative so screen readers only receive the label.
 */
export default function AnimatedStatusText({
  text,
  active = true,
  className,
}: AnimatedStatusTextProps) {
  const label = active ? text.replace(/(?:…|\.\.\.)\s*$/u, '') : text;

  return (
    <span className={cn('lorehelm-animated-status', className)}>
      <span className={cn(active && 'lorehelm-status-label-active')}>{label}</span>
      {active && (
        <span className="lorehelm-status-dots" aria-hidden="true">
          <span />
          <span />
          <span />
        </span>
      )}
    </span>
  );
}

import type { ReactNode } from 'react';
import { cn } from '~/utils';

type SegmentedOption<T extends string> = {
  value: T;
  label: ReactNode;
  icon?: ReactNode;
};

export default function BusinessSkillSegmentedControl<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  variant = 'filter',
}: {
  value: T;
  options: Array<SegmentedOption<T>>;
  onChange: (value: T) => void;
  ariaLabel: string;
  variant?: 'filter' | 'navigation';
}) {
  if (variant === 'navigation') {
    return (
      <nav className="inline-flex max-w-full items-center" aria-label={ariaLabel}>
        {options.map((option, index) => {
          const selected = value === option.value;
          return (
            <span key={option.value} className="inline-flex items-center">
              {index > 0 ? (
                <span aria-hidden="true" className="mx-4 h-[18px] w-px bg-border-medium" />
              ) : null}
              <button
                type="button"
                aria-current={selected ? 'page' : undefined}
                className={`relative border-0 bg-transparent px-0 py-2 text-lg shadow-none focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring-primary ${
                  selected
                    ? 'font-semibold text-text-primary after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:rounded-full after:bg-[var(--rate-accent)]'
                    : 'font-normal text-text-secondary hover:text-text-primary'
                }`}
                onClick={() => onChange(option.value)}
              >
                {option.label}
              </button>
            </span>
          );
        })}
      </nav>
    );
  }

  const activeIndex = options.findIndex((option) => option.value === value);
  return (
    <div
      className="bg-surface-secondary/70 relative inline-flex max-w-full items-center rounded-full border border-border-light p-1"
      role="group"
      aria-label={ariaLabel}
    >
      <span
        aria-hidden="true"
        className={cn(
          'lorehelm-segmented-pill pointer-events-none absolute inset-y-1 left-1 rounded-full',
          'transition-transform duration-300 ease-out',
        )}
        style={{
          width: `calc((100% - 0.5rem) / ${options.length})`,
          transform: `translateX(${Math.max(activeIndex, 0) * 100}%)`,
        }}
      />
      <div
        className="relative grid min-w-0 flex-1"
        style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
      >
        {options.map((option) => {
          const selected = value === option.value;
          return (
            <button
              key={option.value}
              type="button"
              data-selected={selected ? 'true' : undefined}
              aria-pressed={selected}
              className={cn(
                'inline-flex h-8 min-w-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-sm',
                'transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring-primary',
                selected
                  ? 'font-semibold text-text-primary'
                  : 'font-medium text-text-secondary hover:text-text-primary',
              )}
              onClick={() => onChange(option.value)}
            >
              {option.icon}
              {option.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

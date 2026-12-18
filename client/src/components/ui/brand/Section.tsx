import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';

export default function Section({
  icon: Icon,
  title,
  description,
  children,
  tone = 'blue',
  variant = 'card',
  action,
  showGroupedIcon = false,
}: {
  icon?: LucideIcon;
  title: string;
  description?: string;
  children: ReactNode;
  tone?: 'blue' | 'amber' | 'violet' | 'teal' | 'rose';
  variant?: 'card' | 'grouped';
  action?: ReactNode;
  showGroupedIcon?: boolean;
}) {
  return (
    <section className={variant === 'grouped' ? 'rate-form-group' : 'rate-form-section'}>
      <div className="rate-section-heading">
        {Icon && (variant === 'card' || showGroupedIcon) && (
          <span className={`rate-feature-icon rate-tone-${tone}`}>
            <Icon aria-hidden="true" />
          </span>
        )}
        <div className="min-w-0 flex-1">
          <h2>{title}</h2>
          {description && <p>{description}</p>}
        </div>
        {action}
      </div>
      {variant === 'grouped' ? <div className="rate-form-group-body">{children}</div> : children}
    </section>
  );
}

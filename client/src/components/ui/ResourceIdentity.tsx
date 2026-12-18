import type { ReactNode } from 'react';

export default function ResourceIdentity({
  avatar,
  children,
}: {
  avatar: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="grid min-w-0 gap-5 sm:grid-cols-[6rem_minmax(0,1fr)] sm:items-start">
      <div className="min-w-0">{avatar}</div>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

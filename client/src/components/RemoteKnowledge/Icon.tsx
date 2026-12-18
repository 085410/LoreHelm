import type { ComponentPropsWithoutRef } from 'react';

export default function OntologyIcon(props: ComponentPropsWithoutRef<'svg'>) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      width="24"
      height="24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      <path d="m9.3 3.7 9.1 15.8M14.7 3.7 5.6 19.5M3.5 20h17" />
      <path d="M8.2 14.6a7.6 7.6 0 0 0 7.6 0" />
      <circle cx="12" cy="8.3" r="1.1" fill="currentColor" stroke="none" />
    </svg>
  );
}

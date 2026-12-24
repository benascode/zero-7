'use client';

import type { ReactNode } from 'react';
import { useFormStatus } from 'react-dom';

/** Submit button that shows the pending state of its form. */
export function SubmitButton({
  children,
  className = '',
  disabled = false,
}: {
  children: ReactNode;
  className?: string;
  disabled?: boolean;
}) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      disabled={pending || disabled}
      aria-busy={pending}
      className={`rounded-full bg-ink px-6 py-3 font-medium text-cream hover:bg-ink/85 disabled:opacity-50 ${className}`}
    >
      {children}
    </button>
  );
}

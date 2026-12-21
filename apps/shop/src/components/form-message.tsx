'use client';

import { useTranslations } from 'next-intl';

/** Error of a server action, translated (keys below `errors`). */
export function FormError({ error }: { error?: string }) {
  const t = useTranslations('errors');
  if (!error) return null;
  return (
    <p role="alert" className="rounded-xl bg-accent/10 px-4 py-3 text-sm text-ink">
      {t.has(error) ? t(error) : t('generic')}
    </p>
  );
}

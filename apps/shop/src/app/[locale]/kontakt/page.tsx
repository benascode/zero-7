import { getTranslations, setRequestLocale } from 'next-intl/server';
import { Shell } from '@/components/catalog-page';
import { Link } from '@/i18n/navigation';
import { operator } from '@/lib/legal';
import { OPENING_HOURS } from '@/lib/store-info';

type Props = { params: Promise<{ locale: string }> };

export default async function Contact({ params }: Props) {
  setRequestLocale((await params).locale);
  const t = await getTranslations('legal.contact');
  const s = await getTranslations('store');
  const op = operator();
  return (
    <Shell title={t('title')}>
      <div className="grid gap-10 md:grid-cols-2">
        <div className="space-y-6">
          <p className="text-lg text-muted">{t('lead')}</p>
          <section className="space-y-1">
            <h2 className="font-display text-xl font-semibold">{t('visit')}</h2>
            <p>{op.name}</p>
            <p>{s('address')}</p>
          </section>
          {(op.email || op.phone) && (
            <section className="space-y-1">
              <h2 className="font-display text-xl font-semibold">{t('reach')}</h2>
              {op.email && (
                <p>
                  <a href={`mailto:${op.email}`} className="underline">
                    {op.email}
                  </a>
                </p>
              )}
              {op.phone && (
                <p>
                  <a href={`tel:${op.phone.replace(/[^+0-9]/g, '')}`} className="underline">
                    {op.phone}
                  </a>
                </p>
              )}
            </section>
          )}
          <p>
            {t('orders')}{' '}
            <Link href="/konto" className="underline">
              {t('account')}
            </Link>
          </p>
        </div>
        <div className="rounded-[var(--radius-card)] bg-white p-6 ring-1 ring-line">
          <h2 className="font-display text-xl font-semibold">{s('hours')}</h2>
          <dl className="mt-3 space-y-1 text-sm">
            {OPENING_HOURS.map((h) => (
              <div key={h.day} className="flex justify-between">
                <dt>{s(`days.${h.day}`)}</dt>
                <dd className="tabular-nums">
                  {h.slots.length > 0
                    ? h.slots.map(([a, b]) => `${a}–${b}`).join(', ')
                    : s('closed')}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      </div>
    </Shell>
  );
}

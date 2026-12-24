import { getTranslations, setRequestLocale } from 'next-intl/server';
import { Shell } from '@/components/catalog-page';
import { Link } from '@/i18n/navigation';
import { OPENING_HOURS } from '@/lib/store-info';

type Props = { params: Promise<{ locale: string }> };

const STEPS = ['s1', 's2', 's3'] as const;

export default async function ClickCollect({ params }: Props) {
  const { locale } = await params;
  setRequestLocale(locale);
  const t = await getTranslations('pickup');
  const home = await getTranslations('home');
  const s = await getTranslations('store');
  return (
    <Shell title={home('pickupTitle')}>
      <div className="grid gap-10 md:grid-cols-2">
        <div className="space-y-6">
          <p className="text-lg text-muted">{t('lead')}</p>
          <ol className="space-y-4">
            {STEPS.map((key, i) => (
              <li key={key} className="flex gap-4">
                <span className="grid size-8 shrink-0 place-items-center rounded-full bg-accent/15 font-semibold text-accent">
                  {i + 1}
                </span>
                <span className="pt-1">{home(`pickupSteps.${key}`)}</span>
              </li>
            ))}
          </ol>
          <p>{t('hold')}</p>
          <Link
            href="/sortiment"
            className="inline-block rounded-full bg-accent px-6 py-3 font-medium text-accent-ink"
          >
            {home('ctaShop')}
          </Link>
        </div>
        <div className="rounded-[var(--radius-card)] bg-white p-6 ring-1 ring-line">
          <h2 className="font-display text-xl font-semibold">{s('title')}</h2>
          <p className="mt-2">{s('address')}</p>
          <h3 className="mt-6 font-medium">{s('hours')}</h3>
          <dl className="mt-2 space-y-1 text-sm">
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

import { getTranslations, setRequestLocale } from 'next-intl/server';
import { Link } from '@/i18n/navigation';
import { OPENING_HOURS } from '@/lib/store-info';

type Props = { params: Promise<{ locale: string }> };

const AGES = ['a0', 'a1', 'a4', 'a8', 'a12'] as const;
const STEPS = ['s1', 's2', 's3'] as const;

export default async function HomePage({ params }: Props) {
  const { locale } = await params;
  setRequestLocale(locale);
  const t = await getTranslations('home');
  const s = await getTranslations('store');

  return (
    <>
      <section className="mx-auto grid max-w-6xl gap-10 px-4 pb-16 pt-12 sm:px-6 lg:grid-cols-[1.2fr_1fr] lg:pt-20">
        <div>
          <p className="text-sm font-medium uppercase tracking-widest text-sage">{t('eyebrow')}</p>
          <h1 className="mt-4 font-display text-4xl font-semibold leading-tight tracking-tight text-balance sm:text-5xl">
            {t('title')}
          </h1>
          <p className="mt-5 max-w-xl text-lg text-muted text-pretty">{t('lead')}</p>
          <div className="mt-8 flex flex-wrap gap-3">
            <Link
              href="/sortiment"
              className="rounded-full bg-accent px-6 py-3 font-medium text-accent-ink hover:bg-accent/90"
            >
              {t('ctaShop')}
            </Link>
            <Link
              href="/click-collect"
              className="rounded-full border border-line px-6 py-3 font-medium hover:bg-sand"
            >
              {t('ctaPickup')}
            </Link>
          </div>
        </div>
        <div
          aria-hidden
          className="relative hidden aspect-[4/5] overflow-hidden rounded-[var(--radius-card)] bg-sand lg:block"
        >
          <div className="absolute -left-10 top-10 size-56 rounded-full bg-accent/25" />
          <div className="absolute bottom-8 right-8 size-40 rounded-full bg-sage/35" />
          <div className="absolute left-1/3 top-1/2 size-24 rounded-full bg-ink/10" />
        </div>
      </section>

      <section aria-labelledby="by-age" className="mx-auto max-w-6xl px-4 sm:px-6">
        <h2 id="by-age" className="font-display text-2xl font-semibold">
          {t('byAge')}
        </h2>
        <ul className="mt-5 flex gap-3 overflow-x-auto pb-2">
          {AGES.map((key) => (
            <li key={key} className="shrink-0">
              <Link
                href={`/sortiment?alter=${key}`}
                className="block rounded-full border border-line bg-white px-5 py-3 hover:border-ink"
              >
                {t(`ages.${key}`)}
              </Link>
            </li>
          ))}
        </ul>
      </section>

      <section className="mx-auto mt-16 grid max-w-6xl gap-6 px-4 sm:px-6 md:grid-cols-2">
        <div className="rounded-[var(--radius-card)] bg-white p-8 shadow-sm ring-1 ring-line">
          <h2 className="font-display text-2xl font-semibold">{t('pickupTitle')}</h2>
          <ol className="mt-6 space-y-4">
            {STEPS.map((key, i) => (
              <li key={key} className="flex gap-4">
                <span className="grid size-8 shrink-0 place-items-center rounded-full bg-accent/15 font-semibold text-accent">
                  {i + 1}
                </span>
                <span className="pt-1">{t(`pickupSteps.${key}`)}</span>
              </li>
            ))}
          </ol>
        </div>
        <div className="rounded-[var(--radius-card)] bg-ink p-8 text-cream">
          <h2 className="font-display text-2xl font-semibold">{t('adviceTitle')}</h2>
          <p className="mt-4 text-cream/80">{t('adviceText')}</p>
        </div>
      </section>

      <section aria-labelledby="visit" className="mx-auto mt-16 max-w-6xl px-4 sm:px-6">
        <div className="grid gap-8 rounded-[var(--radius-card)] bg-sand p-8 md:grid-cols-2">
          <div>
            <h2 id="visit" className="font-display text-2xl font-semibold">
              {s('title')}
            </h2>
            <p className="mt-3 text-muted">{s('address')}</p>
          </div>
          <div>
            <h3 className="font-semibold">{s('hours')}</h3>
            <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-sm">
              {OPENING_HOURS.map(({ day, slots }) => (
                <div key={day} className="contents">
                  <dt className="text-muted">{s(`days.${day}`)}</dt>
                  <dd>
                    {slots.length ? slots.map(([a, b]) => `${a}–${b}`).join(', ') : s('closed')}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        </div>
      </section>
    </>
  );
}

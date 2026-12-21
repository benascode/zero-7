import { getTranslations, setRequestLocale } from 'next-intl/server';
import { Shell } from '@/components/catalog-page';
import { operator } from '@/lib/legal';

type Props = { params: Promise<{ locale: string }> };

export default async function Imprint({ params }: Props) {
  setRequestLocale((await params).locale);
  const t = await getTranslations('legal.imprint');
  const s = await getTranslations('store');
  const op = operator();
  return (
    <Shell title={t('title')}>
      <div className="max-w-3xl space-y-8">
        <section className="space-y-1">
          <h2 className="font-display text-xl font-semibold">{t('operator')}</h2>
          <p>{op.name}</p>
          <p>{s('address')}</p>
          {op.uid && (
            <p>
              {t('uid')}: {op.uid}
            </p>
          )}
          {op.representative && (
            <p>
              {t('representative')}: {op.representative}
            </p>
          )}
        </section>
        <section className="space-y-1">
          <h2 className="font-display text-xl font-semibold">{t('contact')}</h2>
          {op.email && (
            <p>
              {t('email')}:{' '}
              <a href={`mailto:${op.email}`} className="underline">
                {op.email}
              </a>
            </p>
          )}
          {op.phone && (
            <p>
              {t('phone')}:{' '}
              <a href={`tel:${op.phone.replace(/[^+0-9]/g, '')}`} className="underline">
                {op.phone}
              </a>
            </p>
          )}
        </section>
        <section className="space-y-3">
          <h2 className="font-display text-xl font-semibold">{t('liabilityTitle')}</h2>
          <p className="leading-relaxed">{t('liability')}</p>
          <p className="leading-relaxed">{t('copyright')}</p>
        </section>
      </div>
    </Shell>
  );
}

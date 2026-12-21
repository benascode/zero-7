import { getTranslations, setRequestLocale } from 'next-intl/server';
import { Shell } from '@/components/catalog-page';
import { operator } from '@/lib/legal';

type Props = { params: Promise<{ locale: string }> };

export default async function Jobs({ params }: Props) {
  setRequestLocale((await params).locale);
  const t = await getTranslations('legal.jobs');
  const op = operator();
  return (
    <Shell title={t('title')}>
      <div className="max-w-2xl space-y-4">
        <p className="text-lg">{t('lead')}</p>
        <p>{t('none')}</p>
        {op.email && (
          <p>
            {t('apply')}{' '}
            <a href={`mailto:${op.email}`} className="underline">
              {op.email}
            </a>
          </p>
        )}
      </div>
    </Shell>
  );
}

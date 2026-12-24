import { getTranslations } from 'next-intl/server';
import { Shell } from './catalog-page';
import { fillLegal, operator, type LegalSection } from '@/lib/legal';

/** Privacy policy and terms: sections from the messages, operator from the settings. */
export async function LegalPage({ kind }: { kind: 'privacy' | 'terms' }) {
  const t = await getTranslations(`legal.${kind}`);
  const sections = fillLegal(t.raw('sections') as LegalSection[], operator());
  return (
    <Shell title={t('title')}>
      <div className="max-w-3xl space-y-8">
        <p className="text-sm text-muted">{t('updated')}</p>
        {sections.map((s) => (
          <section key={s.h} className="space-y-3">
            <h2 className="font-display text-xl font-semibold">{s.h}</h2>
            {s.p.map((p) => (
              <p key={p} className="leading-relaxed">
                {p}
              </p>
            ))}
          </section>
        ))}
      </div>
    </Shell>
  );
}

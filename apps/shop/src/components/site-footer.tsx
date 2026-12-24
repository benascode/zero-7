import { getLocale, getTranslations } from 'next-intl/server';
import { Link } from '@/i18n/navigation';
import { routing } from '@/i18n/routing';

export async function SiteFooter() {
  const t = await getTranslations('footer');
  const current = await getLocale();
  return (
    <footer className="mt-24 border-t border-line bg-sand/50">
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-10 text-sm sm:flex-row sm:items-center sm:justify-between sm:px-6">
        <nav aria-label="Fusszeile">
          <ul className="flex flex-wrap gap-x-5 gap-y-2 text-muted">
            <li>
              <Link href="/jobs" className="hover:text-ink">
                {t('jobs')}
              </Link>
            </li>
            <li>
              <Link href="/kontakt" className="hover:text-ink">
                {t('contact')}
              </Link>
            </li>
            <li>
              <Link href="/impressum" className="hover:text-ink">
                {t('imprint')}
              </Link>
            </li>
            <li>
              <Link href="/datenschutz" className="hover:text-ink">
                {t('privacy')}
              </Link>
            </li>
            <li>
              <Link href="/agb" className="hover:text-ink">
                {t('terms')}
              </Link>
            </li>
          </ul>
        </nav>
        <nav aria-label={t('language')}>
          <ul className="flex gap-1">
            {routing.locales.map((l) => (
              <li key={l}>
                <Link
                  href="/"
                  locale={l}
                  aria-current={l === current ? 'true' : undefined}
                  className="rounded-full px-3 py-1 uppercase text-muted hover:bg-sand aria-[current]:bg-ink aria-[current]:text-cream"
                >
                  {l}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      </div>
    </footer>
  );
}

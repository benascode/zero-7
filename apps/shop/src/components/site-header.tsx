import { getTranslations } from 'next-intl/server';
import { Link } from '@/i18n/navigation';
import { activeOrder } from '@/lib/order';

const NAV = ['new', 'baby', 'kids', 'shoes', 'toys', 'strollers'] as const;

export async function SiteHeader() {
  const t = await getTranslations('nav');
  // The cart count must not break the page when the commerce API is down.
  const count = await activeOrder()
    .then((o) => o?.totalQuantity ?? 0)
    .catch(() => 0);
  return (
    <header className="sticky top-0 z-40 border-b border-line bg-cream/90 backdrop-blur">
      <div className="mx-auto flex h-16 max-w-6xl items-center gap-6 px-4 sm:px-6">
        <Link
          href="/"
          className="font-display text-2xl font-semibold tracking-tight"
          aria-label="zero-7"
        >
          zero<span className="text-accent">·</span>7
        </Link>
        <nav aria-label="Hauptnavigation" className="hidden flex-1 lg:block">
          <ul className="flex gap-5 text-sm">
            {NAV.map((key) => (
              <li key={key}>
                <Link
                  href={`/sortiment/${key}`}
                  className="text-muted transition-colors hover:text-ink"
                >
                  {t(key)}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        <div className="ml-auto flex items-center gap-2 text-sm">
          <Link href="/suche" className="rounded-full px-3 py-2 hover:bg-sand">
            {t('search')}
          </Link>
          <Link href="/konto" className="rounded-full px-3 py-2 hover:bg-sand">
            {t('account')}
          </Link>
          <Link
            href="/warenkorb"
            className="rounded-full bg-ink px-4 py-2 text-cream hover:bg-ink/85"
          >
            {t('cart')}
            {count > 0 && <span className="ml-2 tabular-nums">({count})</span>}
          </Link>
        </div>
      </div>
    </header>
  );
}

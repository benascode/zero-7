import { getLocale, getTranslations } from 'next-intl/server';
import { Illustration } from '@/components/illustration';
import { Link } from '@/i18n/navigation';
import type { ProductCard } from '@/lib/catalog';
import { priceText } from '@/lib/format';

export async function ProductGrid({ items }: { items: ProductCard[] }) {
  const t = await getTranslations('catalog');
  const locale = await getLocale();
  if (items.length === 0) return <p className="py-12 text-muted">{t('empty')}</p>;
  return (
    <ul className="grid grid-cols-2 gap-x-4 gap-y-8 sm:grid-cols-3 lg:grid-cols-4">
      {items.map((p) => (
        <li key={p.slug}>
          <Link href={`/produkt/${p.slug}`} className="group block">
            <div className="aspect-[4/5] overflow-hidden rounded-[var(--radius-card)] bg-sand">
              {p.image ? (
                // Plain img: assets come from the API host (CSP img-src), no image optimiser needed
                <img
                  src={p.image}
                  alt=""
                  loading="lazy"
                  className="size-full object-cover transition-transform group-hover:scale-105"
                />
              ) : (
                <Illustration
                  category={p.category}
                  className="size-full p-6 transition-transform group-hover:scale-105"
                />
              )}
            </div>
            <h3 className="mt-3 font-medium leading-snug group-hover:underline">{p.name}</h3>
            <p className="mt-1 text-sm tabular-nums">{priceText(p.price, locale, t('from'))}</p>
            {!p.inStock && <p className="mt-1 text-sm text-muted">{t('soldOut')}</p>}
          </Link>
        </li>
      ))}
    </ul>
  );
}

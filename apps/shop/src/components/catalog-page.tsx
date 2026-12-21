import { getLocale, getTranslations } from 'next-intl/server';
import { notFound } from 'next/navigation';
import { Link } from '@/i18n/navigation';
import {
  AGE_GROUPS,
  CATEGORIES,
  facetValues,
  newProducts,
  PAGE_SIZE,
  searchProducts,
} from '@/lib/catalog';
import { ProductGrid } from './product-grid';

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** Catalogue listing: all products, a category or "Neu", filterable by age group. */
export async function CatalogPage({
  category,
  searchParams,
}: {
  category?: string;
  searchParams: Record<string, string | string[] | undefined>;
}) {
  const locale = await getLocale();
  const t = await getTranslations('catalog');
  const nav = await getTranslations('nav');
  const age = one(searchParams.alter);
  const page = Math.max(1, Number(one(searchParams.seite)) || 1);

  if (category === 'new') {
    const items = await newProducts(locale);
    return (
      <Shell title={nav('new')}>
        <ProductGrid items={items} />
      </Shell>
    );
  }
  if (category && !(CATEGORIES as readonly string[]).includes(category)) notFound();

  const facets = await facetValues(locale);
  const ids: string[] = [];
  if (category) {
    const v = facets.get('category')?.get(category);
    if (!v) notFound();
    ids.push(v.id);
  }
  const ageValue = age ? facets.get('age-group')?.get(age) : undefined;
  if (ageValue) ids.push(ageValue.id);
  const result = await searchProducts({ facetValueIds: ids, page }, locale);
  const pages = Math.ceil(result.total / PAGE_SIZE);
  const base = category ? `/sortiment/${category}` : '/sortiment';
  const query = (extra: Record<string, string | undefined>) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries({ alter: ageValue ? age : undefined, ...extra })) {
      if (v) q.set(k, v);
    }
    const s = q.toString();
    return s ? `${base}?${s}` : base;
  };

  return (
    <Shell title={category ? nav(category as (typeof CATEGORIES)[number]) : t('all')}>
      <nav aria-label={t('filterAge')} className="mb-8 flex gap-2 overflow-x-auto pb-2">
        <Link
          href={query({ alter: undefined, seite: undefined }).replace(/\?.*$/, '')}
          aria-current={!ageValue ? 'page' : undefined}
          className="shrink-0 rounded-full border border-line px-4 py-2 text-sm aria-[current=page]:border-ink aria-[current=page]:bg-ink aria-[current=page]:text-cream"
        >
          {t('allAges')}
        </Link>
        {AGE_GROUPS.map((a) => (
          <Link
            key={a}
            href={query({ alter: a, seite: undefined })}
            aria-current={age === a ? 'page' : undefined}
            className="shrink-0 rounded-full border border-line px-4 py-2 text-sm aria-[current=page]:border-ink aria-[current=page]:bg-ink aria-[current=page]:text-cream"
          >
            {facets.get('age-group')?.get(a)?.name ?? a}
          </Link>
        ))}
      </nav>
      <p className="mb-4 text-sm text-muted">{t('count', { count: result.total })}</p>
      <ProductGrid items={result.items} />
      {pages > 1 && (
        <nav aria-label={t('pages')} className="mt-10 flex justify-center gap-2">
          {Array.from({ length: pages }, (_, i) => i + 1).map((n) => (
            <Link
              key={n}
              href={query({ seite: n > 1 ? String(n) : undefined })}
              aria-current={n === page ? 'page' : undefined}
              className="grid size-10 place-items-center rounded-full border border-line aria-[current=page]:bg-ink aria-[current=page]:text-cream"
            >
              {n}
            </Link>
          ))}
        </nav>
      )}
    </Shell>
  );
}

export function Shell({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6">
      <h1 className="mb-8 font-display text-3xl font-semibold tracking-tight">{title}</h1>
      {children}
    </div>
  );
}

import { getTranslations, setRequestLocale } from 'next-intl/server';
import { Shell } from '@/components/catalog-page';
import { ProductGrid } from '@/components/product-grid';
import { Link } from '@/i18n/navigation';
import { PAGE_SIZE, searchProducts } from '@/lib/catalog';

type Props = {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ q?: string | string[]; seite?: string | string[] }>;
};

export default async function Search({ params, searchParams }: Props) {
  const { locale } = await params;
  setRequestLocale(locale);
  const t = await getTranslations('search');
  const sp = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const term = one(sp.q)?.trim().slice(0, 100) ?? '';
  const asked = Number(one(sp.seite));
  const page = Number.isInteger(asked) && asked >= 1 && asked <= 1000 ? asked : 1;
  const result = term ? await searchProducts({ term, page }, locale) : null;
  const pages = result ? Math.ceil(result.total / PAGE_SIZE) : 0;
  const catalog = await getTranslations('catalog');
  return (
    <Shell title={t('title')}>
      <form role="search" className="mb-10 flex max-w-xl gap-2">
        <label htmlFor="q" className="sr-only">
          {t('label')}
        </label>
        <input
          id="q"
          name="q"
          type="search"
          defaultValue={term}
          placeholder={t('placeholder')}
          className="h-12 min-w-0 flex-1 rounded-full border border-line bg-white px-5"
        />
        <button type="submit" className="rounded-full bg-ink px-6 text-cream hover:bg-ink/85">
          {t('submit')}
        </button>
      </form>
      {result && (
        <>
          <p className="mb-4 text-sm text-muted">{t('results', { count: result.total, term })}</p>
          <ProductGrid items={result.items} />
          {pages > 1 && (
            <nav aria-label={catalog('pages')} className="mt-10 flex justify-center gap-2">
              {Array.from({ length: pages }, (_, i) => i + 1).map((n) => (
                <Link
                  key={n}
                  href={{ pathname: '/suche', query: n > 1 ? { q: term, seite: n } : { q: term } }}
                  aria-current={n === page ? 'page' : undefined}
                  className="grid size-10 place-items-center rounded-full border border-line aria-[current=page]:bg-ink aria-[current=page]:text-cream"
                >
                  {n}
                </Link>
              ))}
            </nav>
          )}
        </>
      )}
    </Shell>
  );
}

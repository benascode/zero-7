import type { Metadata } from 'next';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { notFound } from 'next/navigation';
import { AddToCart } from '@/components/add-to-cart';
import { Illustration } from '@/components/illustration';
import { Link } from '@/i18n/navigation';
import { product } from '@/lib/catalog';
import { chf, plainParagraphs } from '@/lib/format';

type Props = { params: Promise<{ locale: string; slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { locale, slug } = await params;
  const p = await product(slug, locale);
  return p ? { title: `${p.name} – zero-7` } : {};
}

export default async function ProductPage({ params }: Props) {
  const { locale, slug } = await params;
  setRequestLocale(locale);
  const t = await getTranslations('product');
  const p = await product(slug, locale);
  if (!p) notFound();
  const variants = p.variants.map((v) => ({
    id: v.id,
    label: v.options.length > 0 ? v.options.map((o) => o.name).join(' · ') : v.name,
    price: chf(v.priceWithTax, locale),
    stockLevel: v.stockLevel,
  }));
  const brand = p.facets.find((f) => f.facet === 'brand')?.name;

  return (
    <div className="mx-auto grid max-w-6xl gap-10 px-4 py-10 sm:px-6 md:grid-cols-2">
      <div className="space-y-4">
        {p.images.length > 0 ? (
          p.images.map((src, i) => (
            // Plain img: assets come from the API host (CSP img-src)
            <img
              key={src}
              src={src}
              alt={i === 0 ? p.name : ''}
              className="w-full rounded-[var(--radius-card)] bg-sand object-cover"
            />
          ))
        ) : (
          <div className="aspect-[4/5] rounded-[var(--radius-card)] bg-sand">
            <Illustration category={p.category} className="size-full p-10" />
          </div>
        )}
      </div>
      <div>
        <Link href="/sortiment" className="text-sm text-muted hover:text-ink">
          ← {t('back')}
        </Link>
        {brand && <p className="mt-6 text-sm uppercase tracking-widest text-sage">{brand}</p>}
        <h1 className="mt-2 font-display text-3xl font-semibold tracking-tight">{p.name}</h1>
        <div className="mt-6">
          <AddToCart variants={variants} />
        </div>
        <div className="mt-8 space-y-3 text-muted">
          {plainParagraphs(p.description).map((para, i) => (
            <p key={i}>{para}</p>
          ))}
        </div>
        <p className="mt-8 rounded-[var(--radius-card)] bg-white p-5 text-sm ring-1 ring-line">
          {t('pickupHint')}
        </p>
      </div>
    </div>
  );
}

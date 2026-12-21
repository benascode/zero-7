import { setRequestLocale } from 'next-intl/server';
import { CatalogPage } from '@/components/catalog-page';

type Props = {
  params: Promise<{ locale: string; category: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export default async function Category({ params, searchParams }: Props) {
  const { locale, category } = await params;
  setRequestLocale(locale);
  return <CatalogPage category={category} searchParams={await searchParams} />;
}

import { setRequestLocale } from 'next-intl/server';
import { CatalogPage } from '@/components/catalog-page';

type Props = {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export default async function Sortiment({ params, searchParams }: Props) {
  setRequestLocale((await params).locale);
  return <CatalogPage searchParams={await searchParams} />;
}

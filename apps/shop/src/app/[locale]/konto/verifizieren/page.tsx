import { getTranslations, setRequestLocale } from 'next-intl/server';
import { TokenAction } from '@/components/account-forms';
import { Shell } from '@/components/catalog-page';

type Props = {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ token?: string }>;
};

export default async function Page({ params, searchParams }: Props) {
  const { locale } = await params;
  setRequestLocale(locale);
  const t = await getTranslations('account');
  const token = (await searchParams).token ?? '';
  return (
    <Shell title={t('title')}>
      <TokenAction token={token} kind="verify" />
    </Shell>
  );
}

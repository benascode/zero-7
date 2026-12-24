import { getTranslations, setRequestLocale } from 'next-intl/server';
import { ResetPasswordForm } from '@/components/account-forms';
import { Shell } from '@/components/catalog-page';

type Props = {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ token?: string }>;
};

export default async function ResetPassword({ params, searchParams }: Props) {
  const { locale } = await params;
  setRequestLocale(locale);
  const t = await getTranslations('account');
  return (
    <Shell title={t('resetTitle')}>
      <div className="max-w-md">
        <ResetPasswordForm token={(await searchParams).token ?? ''} />
      </div>
    </Shell>
  );
}

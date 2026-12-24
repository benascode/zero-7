import { getTranslations, setRequestLocale } from 'next-intl/server';
import { Shell } from '@/components/catalog-page';
import { PaymentReturn } from '@/components/payment-return';

type Props = {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ payment_intent?: string; redirect_status?: string }>;
};

/** Return from a payment page (TWINT, 3-D Secure): finishes the order. */
export default async function Return({ params, searchParams }: Props) {
  const { locale } = await params;
  setRequestLocale(locale);
  const t = await getTranslations('checkout');
  const q = await searchParams;
  return (
    <Shell title={t('title')}>
      <PaymentReturn intent={q.payment_intent ?? ''} failed={q.redirect_status === 'failed'} />
    </Shell>
  );
}

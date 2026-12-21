import { getTranslations, setRequestLocale } from 'next-intl/server';
import { cookies } from 'next/headers';
import { notFound } from 'next/navigation';
import { Shell } from '@/components/catalog-page';
import { OrderSummary } from '@/components/order-summary';
import { activeCustomer } from '@/lib/account';
import { orderByCode } from '@/lib/order';

type Props = { params: Promise<{ locale: string; code: string }> };

/**
 * Confirmation. Vendure hands a guest order to anyone with its code for a short time, so the
 * shop shows it only to the browser that placed it, or to the signed-in customer it belongs to.
 */
export default async function OrderPage({ params }: Props) {
  const { locale, code } = await params;
  setRequestLocale(locale);
  const t = await getTranslations('order');
  const placedHere = ((await cookies()).get('zero7_placed')?.value ?? '').split(',').includes(code);
  const order = await orderByCode(code, locale).catch(() => null);
  if (!order) notFound();
  if (!placedHere) {
    const customer = await activeCustomer().catch(() => null);
    if (!customer || customer.emailAddress !== order.customer?.emailAddress) notFound();
  }
  return (
    <Shell title={t('title')}>
      <div className="grid gap-10 lg:grid-cols-[1fr_22rem]">
        <div className="space-y-4">
          <p className="text-lg">{t('thanks', { name: order.customer?.firstName ?? '' })}</p>
          <p>
            {t('number')} <strong className="tabular-nums">{order.code}</strong>
          </p>
          <p className="text-muted">{t('mail', { email: order.customer?.emailAddress ?? '' })}</p>
          <p className="rounded-[var(--radius-card)] bg-white p-5 ring-1 ring-line">
            {t('pickup')}
          </p>
        </div>
        <OrderSummary order={order} />
      </div>
    </Shell>
  );
}

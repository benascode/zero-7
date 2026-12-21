import { getTranslations, setRequestLocale } from 'next-intl/server';
import { backToCart } from '../actions';
import { Shell } from '@/components/catalog-page';
import { CheckoutForm } from '@/components/checkout-form';
import { DemoPayment } from '@/components/demo-payment';
import { OrderSummary } from '@/components/order-summary';
import { StripePayment } from '@/components/stripe-payment';
import { Link } from '@/i18n/navigation';
import { activeCustomer } from '@/lib/account';
import { chf } from '@/lib/format';
import { activeOrder, paymentMethods, shippingMethods } from '@/lib/order';
import { env } from '@/lib/env';

type Props = { params: Promise<{ locale: string }> };

/**
 * Checkout in two steps on one page: contact and pickup, then payment (Stripe Payment
 * Element or the demo payment). Changing the cart sends the order back to the first step.
 */
export default async function Checkout({ params }: Props) {
  const { locale } = await params;
  setRequestLocale(locale);
  const t = await getTranslations('checkout');
  const order = await activeOrder(locale);
  if (!order || order.lines.length === 0) {
    return (
      <Shell title={t('title')}>
        <p className="text-muted">{t('empty')}</p>
        <Link href="/sortiment" className="mt-6 inline-block underline">
          {t('toShop')}
        </Link>
      </Shell>
    );
  }
  const paying = order.state === 'ArrangingPayment';
  const site = env().NEXT_PUBLIC_SITE_URL.replace(/\/$/, '');
  const prefix = locale === 'de' ? '' : `/${locale}`;
  const publishableKey = env().STRIPE_PUBLISHABLE_KEY;

  let step: React.ReactNode;
  if (!paying) {
    const [customer, shipping] = await Promise.all([activeCustomer(), shippingMethods(locale)]);
    step = (
      <CheckoutForm
        signedIn={!!customer}
        selected={order.shippingLines[0]?.shippingMethod.id}
        shipping={shipping.map((s) => ({
          id: s.id,
          name: s.name,
          price: chf(s.priceWithTax, locale),
        }))}
      />
    );
  } else {
    const methods = await paymentMethods(locale);
    const stripe = methods.some((m) => m.code === 'stripe') && publishableKey;
    const demo = methods.some((m) => m.code === 'demo');
    step = (
      <div className="space-y-6">
        <div className="rounded-xl bg-white p-4 text-sm ring-1 ring-line">
          <p>
            {order.customer?.firstName} {order.customer?.lastName} · {order.customer?.emailAddress}
          </p>
          <p className="text-muted">{order.shippingLines[0]?.shippingMethod.name}</p>
          <form action={backToCart} className="mt-2">
            <button type="submit" className="underline">
              {t('change')}
            </button>
          </form>
        </div>
        <h2 className="font-display text-xl font-semibold">{t('payment')}</h2>
        {stripe && (
          <StripePayment
            publishableKey={publishableKey}
            returnUrl={`${site}${prefix}/kasse/zurueck`}
          />
        )}
        {demo && <DemoPayment />}
        {!stripe && !demo && <p className="text-muted">{t('noPayment')}</p>}
        {publishableKey?.startsWith('pk_test_') && stripe && (
          <p className="text-sm text-muted">{t('testMode')}</p>
        )}
      </div>
    );
  }

  return (
    <Shell title={t('title')}>
      <div className="grid gap-10 lg:grid-cols-[1fr_22rem]">
        <div>{step}</div>
        <OrderSummary order={order} />
      </div>
    </Shell>
  );
}

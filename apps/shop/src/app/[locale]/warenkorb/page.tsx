import { getTranslations, setRequestLocale } from 'next-intl/server';
import { Shell } from '@/components/catalog-page';
import { FormError } from '@/components/form-message';
import { OrderSummary } from '@/components/order-summary';
import { Link } from '@/i18n/navigation';
import { activeOrder } from '@/lib/order';

type Props = {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ fehler?: string }>;
};

/** Errors a quantity change can report (see updateLine); anything else is not shown. */
const LINE_ERRORS = new Set([
  'insufficient_stock_error',
  'order_limit_error',
  'negative_quantity_error',
  'generic',
  'network',
]);

export default async function Cart({ params, searchParams }: Props) {
  const { locale } = await params;
  const { fehler } = await searchParams;
  const error = fehler && LINE_ERRORS.has(fehler) ? fehler : undefined;
  setRequestLocale(locale);
  const t = await getTranslations('cart');
  const order = await activeOrder(locale);
  if (!order || order.lines.length === 0) {
    return (
      <Shell title={t('title')}>
        <p className="text-muted">{t('empty')}</p>
        <Link
          href="/sortiment"
          className="mt-6 inline-block rounded-full bg-ink px-6 py-3 text-cream"
        >
          {t('continue')}
        </Link>
      </Shell>
    );
  }
  return (
    <Shell title={t('title')}>
      <div className="grid gap-8 lg:grid-cols-[1fr_20rem]">
        <div className="space-y-4">
          <FormError error={error} />
          <OrderSummary order={order} editable />
        </div>
        <div className="space-y-4">
          <Link
            href="/kasse"
            className="block rounded-full bg-accent px-6 py-3 text-center font-medium text-accent-ink hover:bg-accent/90"
          >
            {t('checkout')}
          </Link>
          <p className="text-sm text-muted">{t('pickupNote')}</p>
        </div>
      </div>
    </Shell>
  );
}

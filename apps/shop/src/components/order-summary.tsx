import { getLocale, getTranslations } from 'next-intl/server';
import { updateLine } from '@/app/[locale]/actions';
import { chf } from '@/lib/format';
import type { Order } from '@/lib/order';

/** Lines and totals of an order (cart, checkout, confirmation). */
export async function OrderSummary({
  order,
  editable = false,
}: {
  order: Order;
  editable?: boolean;
}) {
  const t = await getTranslations('cart');
  const locale = await getLocale();
  return (
    <div className="rounded-[var(--radius-card)] bg-white ring-1 ring-line">
      <ul className="divide-y divide-line">
        {order.lines.map((l) => (
          <li key={l.id} className="flex gap-4 p-4">
            <div className="size-20 shrink-0 overflow-hidden rounded-xl bg-sand">
              {l.image && <img src={l.image} alt="" className="size-full object-cover" />}
            </div>
            <div className="min-w-0 flex-1">
              <p className="font-medium">{l.productName}</p>
              {l.variantName !== l.productName && (
                <p className="text-sm text-muted">{l.variantName}</p>
              )}
              <p className="mt-1 text-sm tabular-nums text-muted">
                {l.quantity} × {chf(l.unitPriceWithTax, locale)}
              </p>
              {editable && (
                <div className="mt-2 flex gap-2">
                  {[
                    { label: '−', qty: l.quantity - 1, aria: t('less') },
                    { label: '+', qty: l.quantity + 1, aria: t('more') },
                  ].map((b) => (
                    <form key={b.label} action={updateLine}>
                      <input type="hidden" name="lineId" value={l.id} />
                      <input type="hidden" name="quantity" value={b.qty} />
                      <button
                        type="submit"
                        aria-label={`${l.productName}: ${b.aria}`}
                        className="size-9 rounded-full border border-line hover:bg-sand"
                      >
                        {b.label}
                      </button>
                    </form>
                  ))}
                  <form action={updateLine}>
                    <input type="hidden" name="lineId" value={l.id} />
                    <input type="hidden" name="quantity" value={0} />
                    <button type="submit" className="h-9 px-3 text-sm text-muted underline">
                      {t('remove')}
                    </button>
                  </form>
                </div>
              )}
            </div>
            <p className="font-medium tabular-nums">{chf(l.linePriceWithTax, locale)}</p>
          </li>
        ))}
      </ul>
      <dl className="space-y-2 border-t border-line p-4 text-sm">
        <div className="flex justify-between">
          <dt>{t('subtotal')}</dt>
          <dd className="tabular-nums">{chf(order.subTotalWithTax, locale)}</dd>
        </div>
        {order.shippingLines.length > 0 && (
          <div className="flex justify-between">
            <dt>{order.shippingLines[0]!.shippingMethod.name}</dt>
            <dd className="tabular-nums">{chf(order.shippingWithTax, locale)}</dd>
          </div>
        )}
        <div className="flex justify-between text-base font-semibold">
          <dt>{t('total')}</dt>
          <dd className="tabular-nums">{chf(order.totalWithTax, locale)}</dd>
        </div>
        {order.taxSummary
          .filter((s) => s.taxTotal > 0)
          .map((s) => (
            <div key={s.taxRate} className="flex justify-between text-muted">
              <dt>{t('vat', { rate: s.taxRate })}</dt>
              <dd className="tabular-nums">{chf(s.taxTotal, locale)}</dd>
            </div>
          ))}
      </dl>
    </div>
  );
}

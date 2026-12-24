'use client';

import { useTranslations } from 'next-intl';
import { useActionState, useState } from 'react';
import { addToCart, type ActionState } from '@/app/[locale]/actions';
import { Link } from '@/i18n/navigation';
import { FormError } from './form-message';
import { SubmitButton } from './submit-button';

export interface VariantChoice {
  id: string;
  label: string;
  price: string;
  stockLevel: string;
}

/** Variant (size/colour) and quantity; adds to the cart through a server action. */
export function AddToCart({ variants }: { variants: VariantChoice[] }) {
  const t = useTranslations('product');
  const [selected, setSelected] = useState(
    variants.find((v) => v.stockLevel !== 'OUT_OF_STOCK')?.id ?? variants[0]?.id ?? '',
  );
  const [state, action] = useActionState<ActionState, FormData>(addToCart, {});
  const variant = variants.find((v) => v.id === selected);
  const soldOut = variant?.stockLevel === 'OUT_OF_STOCK';

  return (
    <form action={action} className="space-y-5">
      {variants.length > 1 && (
        <fieldset>
          <legend className="text-sm font-medium">{t('variant')}</legend>
          <div className="mt-2 flex flex-wrap gap-2">
            {variants.map((v) => (
              <label
                key={v.id}
                className={`cursor-pointer rounded-full border px-4 py-2 text-sm has-[:checked]:border-ink has-[:checked]:bg-ink has-[:checked]:text-cream ${v.stockLevel === 'OUT_OF_STOCK' ? 'border-line text-muted line-through' : 'border-line'}`}
              >
                <input
                  type="radio"
                  name="variantId"
                  value={v.id}
                  checked={selected === v.id}
                  onChange={() => setSelected(v.id)}
                  className="sr-only"
                />
                {v.label}
              </label>
            ))}
          </div>
        </fieldset>
      )}
      {variants.length === 1 && <input type="hidden" name="variantId" value={selected} />}
      {variant && (
        <div>
          <p className="text-2xl font-semibold tabular-nums">{variant.price}</p>
          <p className="mt-1 text-sm text-muted">
            {t(`stock.${variant.stockLevel === 'LOW_STOCK' ? 'low' : soldOut ? 'out' : 'in'}`)}
          </p>
        </div>
      )}
      <div className="flex items-center gap-3">
        <label className="sr-only" htmlFor="quantity">
          {t('quantity')}
        </label>
        <select
          id="quantity"
          name="quantity"
          defaultValue="1"
          className="h-12 rounded-full border border-line bg-white px-4"
        >
          {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
        <SubmitButton
          disabled={!variant || soldOut}
          className="flex-1 bg-accent hover:bg-accent/90"
        >
          {t('add')}
        </SubmitButton>
      </div>
      <FormError error={state.error} />
      {state.ok && (
        <p role="status" className="text-sm">
          {t('added')}{' '}
          <Link href="/warenkorb" className="font-medium underline">
            {t('toCart')}
          </Link>
        </p>
      )}
    </form>
  );
}

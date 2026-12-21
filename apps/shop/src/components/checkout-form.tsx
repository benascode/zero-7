'use client';

import { useTranslations } from 'next-intl';
import { useActionState } from 'react';
import { saveCheckout, type ActionState } from '@/app/[locale]/actions';
import { FormError } from './form-message';
import { SubmitButton } from './submit-button';

export interface ShippingChoice {
  id: string;
  name: string;
  price: string;
}

/** Contact details (guests) and pickup; a signed-in customer only picks the method. */
export function CheckoutForm({
  shipping,
  signedIn,
  selected,
}: {
  shipping: ShippingChoice[];
  signedIn: boolean;
  selected?: string;
}) {
  const t = useTranslations('checkout');
  const [state, action] = useActionState<ActionState, FormData>(saveCheckout, {});
  const field = 'mt-1 h-12 w-full rounded-xl border border-line bg-white px-4';
  return (
    <form action={action} className="space-y-6">
      {!signedIn && (
        <fieldset className="grid gap-4 sm:grid-cols-2">
          <legend className="mb-2 font-display text-xl font-semibold">{t('contact')}</legend>
          <label className="block">
            <span className="text-sm">{t('firstName')}</span>
            <input
              name="firstName"
              required
              maxLength={100}
              autoComplete="given-name"
              className={field}
            />
          </label>
          <label className="block">
            <span className="text-sm">{t('lastName')}</span>
            <input
              name="lastName"
              required
              maxLength={100}
              autoComplete="family-name"
              className={field}
            />
          </label>
          <label className="block sm:col-span-2">
            <span className="text-sm">{t('email')}</span>
            <input
              name="email"
              type="email"
              required
              maxLength={200}
              autoComplete="email"
              className={field}
            />
          </label>
          <label className="block sm:col-span-2">
            <span className="text-sm">{t('phone')}</span>
            <input name="phone" type="tel" maxLength={30} autoComplete="tel" className={field} />
          </label>
        </fieldset>
      )}
      <fieldset className="space-y-2">
        <legend className="mb-2 font-display text-xl font-semibold">{t('pickup')}</legend>
        {shipping.map((s, i) => (
          <label
            key={s.id}
            className="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-line bg-white p-4 has-[:checked]:border-ink"
          >
            <span className="flex items-center gap-3">
              <input
                type="radio"
                name="shippingMethodId"
                value={s.id}
                defaultChecked={selected ? selected === s.id : i === 0}
                required
              />
              {s.name}
            </span>
            <span className="tabular-nums">{s.price}</span>
          </label>
        ))}
      </fieldset>
      <FormError error={state.error} />
      <SubmitButton className="w-full">{t('toPayment')}</SubmitButton>
    </form>
  );
}

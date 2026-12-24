'use client';

import { useTranslations } from 'next-intl';
import { useActionState } from 'react';
import { payDemo, type ActionState } from '@/app/[locale]/actions';
import { FormError } from './form-message';
import { SubmitButton } from './submit-button';

/** Demo payment (PAYMENT_DEMO): places the order without a payment provider. */
export function DemoPayment() {
  const t = useTranslations('checkout');
  const [state, action] = useActionState<ActionState, FormData>(() => payDemo(), {});
  return (
    <form action={action} className="space-y-3">
      <p className="text-sm text-muted">{t('demoNote')}</p>
      <FormError error={state.error} />
      <SubmitButton className="w-full">{t('payDemo')}</SubmitButton>
    </form>
  );
}

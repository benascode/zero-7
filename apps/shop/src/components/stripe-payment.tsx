'use client';

import type { Stripe, StripeElements } from '@stripe/stripe-js';
import { loadStripe } from '@stripe/stripe-js/pure';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { completeStripe, stripeIntent } from '@/app/[locale]/actions';
import { FormError } from './form-message';

/**
 * Stripe Payment Element: card, TWINT, Apple Pay and Google Pay in Stripe's own frames, so no
 * card data touches zero-7 (PCI SAQ A). stripe.js loads only on this page. After the
 * confirmation the server verifies the payment with Stripe before the order counts as paid.
 */
export function StripePayment({
  publishableKey,
  returnUrl,
}: {
  publishableKey: string;
  returnUrl: string;
}) {
  const t = useTranslations('checkout');
  const locale = useLocale();
  const mount = useRef<HTMLDivElement>(null);
  const stripe = useRef<Stripe | null>(null);
  const elements = useRef<StripeElements | null>(null);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [message, setMessage] = useState<string | undefined>();

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const intent = await stripeIntent();
      if (!intent.clientSecret) {
        setError(intent.error ?? 'generic');
        return;
      }
      const s = await loadStripe(publishableKey);
      if (cancelled || !s || !mount.current) return;
      const e = s.elements({
        clientSecret: intent.clientSecret,
        locale: locale as 'de' | 'en' | 'fr' | 'it',
        appearance: {
          theme: 'stripe',
          variables: {
            colorPrimary: '#2b2622',
            borderRadius: '12px',
            fontFamily: 'system-ui, sans-serif',
          },
        },
      });
      e.create('payment', { layout: 'tabs' }).mount(mount.current);
      stripe.current = s;
      elements.current = e;
      setReady(true);
    })().catch(() => setError('generic'));
    return () => {
      cancelled = true;
    };
  }, [publishableKey, locale]);

  async function pay() {
    if (!stripe.current || !elements.current) return;
    setBusy(true);
    setError(undefined);
    setMessage(undefined);
    const result = await stripe.current.confirmPayment({
      elements: elements.current,
      confirmParams: { return_url: returnUrl },
      // Cards and wallets finish here; TWINT and 3-D Secure come back through returnUrl.
      redirect: 'if_required',
    });
    if (result.error) {
      setMessage(result.error.message);
      setBusy(false);
      return;
    }
    const done = await completeStripe(result.paymentIntent.id);
    if (done?.error) {
      setError(done.error);
      // Still processing: the button stays off, a second payment would be charged too.
      if (done.error !== 'payment_processing') setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <div ref={mount} className="min-h-24" />
      {message && (
        <p role="alert" className="rounded-xl bg-accent/10 px-4 py-3 text-sm">
          {message}
        </p>
      )}
      <FormError error={error} />
      <button
        type="button"
        onClick={() => void pay()}
        disabled={!ready || busy}
        aria-busy={busy}
        className="w-full rounded-full bg-accent px-6 py-3 font-medium text-accent-ink hover:bg-accent/90 disabled:opacity-50"
      >
        {busy ? t('paying') : t('payNow')}
      </button>
    </div>
  );
}

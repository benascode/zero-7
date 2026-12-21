'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { returnFromPayment } from '@/app/[locale]/actions';
import { Link } from '@/i18n/navigation';
import { FormError } from './form-message';

export function PaymentReturn({ intent, failed }: { intent: string; failed: boolean }) {
  const t = useTranslations('checkout');
  const [error, setError] = useState<string | undefined>(
    failed ? 'payment_declined_error' : undefined,
  );
  const started = useRef(false);
  useEffect(() => {
    if (failed || started.current) return;
    started.current = true;
    // The action redirects to the confirmation; it returns only on an error.
    returnFromPayment(intent).then(
      (r) => setError(r?.error ?? 'generic'),
      () => setError('generic'),
    );
  }, [intent, failed]);
  return (
    <div className="space-y-4">
      {!error && <p role="status">{t('finishing')}</p>}
      <FormError error={error} />
      {error && error !== 'payment_processing' && (
        <Link href="/kasse" className="inline-block underline">
          {t('backToPayment')}
        </Link>
      )}
    </div>
  );
}

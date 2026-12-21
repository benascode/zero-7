'use client';

import { useTranslations } from 'next-intl';
import { useActionState, useEffect, useRef, useState } from 'react';
import {
  confirmEmail,
  forgotPassword,
  setNewPassword,
  signIn,
  signUp,
  verifyAccount,
  type ActionState,
} from '@/app/[locale]/actions';
import { FormError } from './form-message';
import { SubmitButton } from './submit-button';

const field = 'mt-1 h-12 w-full rounded-xl border border-line bg-white px-4';
const card = 'space-y-4 rounded-[var(--radius-card)] bg-white p-6 ring-1 ring-line';

export function SignInForm() {
  const t = useTranslations('account');
  const [state, action] = useActionState<ActionState, FormData>(signIn, {});
  return (
    <form action={action} className={card}>
      <h2 className="font-display text-xl font-semibold">{t('signIn')}</h2>
      <label className="block">
        <span className="text-sm">{t('email')}</span>
        <input name="email" type="email" required autoComplete="username" className={field} />
      </label>
      <label className="block">
        <span className="text-sm">{t('password')}</span>
        <input
          name="password"
          type="password"
          required
          autoComplete="current-password"
          className={field}
        />
      </label>
      <FormError error={state.error} />
      <SubmitButton className="w-full">{t('signIn')}</SubmitButton>
    </form>
  );
}

export function SignUpForm() {
  const t = useTranslations('account');
  const [state, action] = useActionState<ActionState, FormData>(signUp, {});
  if (state.ok) {
    return (
      <div className={card}>
        <h2 className="font-display text-xl font-semibold">{t('signUp')}</h2>
        <p role="status">{t('checkMail')}</p>
      </div>
    );
  }
  return (
    <form action={action} className={card}>
      <h2 className="font-display text-xl font-semibold">{t('signUp')}</h2>
      <div className="grid gap-4 sm:grid-cols-2">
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
      </div>
      <label className="block">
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
      <label className="block">
        <span className="text-sm">{t('newPassword')}</span>
        <input
          name="password"
          type="password"
          required
          minLength={10}
          autoComplete="new-password"
          className={field}
        />
      </label>
      <FormError error={state.error} />
      <SubmitButton className="w-full">{t('signUp')}</SubmitButton>
    </form>
  );
}

export function ForgotPasswordForm() {
  const t = useTranslations('account');
  const [state, action] = useActionState<ActionState, FormData>(forgotPassword, {});
  return (
    <form action={action} className={card}>
      <h2 className="font-display text-xl font-semibold">{t('forgot')}</h2>
      {state.ok ? (
        <p role="status">{t('resetSent')}</p>
      ) : (
        <>
          <label className="block">
            <span className="text-sm">{t('email')}</span>
            <input name="email" type="email" required autoComplete="email" className={field} />
          </label>
          <FormError error={state.error} />
          <SubmitButton className="w-full">{t('sendReset')}</SubmitButton>
        </>
      )}
    </form>
  );
}

export function ResetPasswordForm({ token }: { token: string }) {
  const t = useTranslations('account');
  const [state, action] = useActionState<ActionState, FormData>(setNewPassword, {});
  return (
    <form action={action} className={card}>
      <input type="hidden" name="token" value={token} />
      <label className="block">
        <span className="text-sm">{t('newPassword')}</span>
        <input
          name="password"
          type="password"
          required
          minLength={10}
          autoComplete="new-password"
          className={field}
        />
      </label>
      <FormError error={state.error} />
      <SubmitButton className="w-full">{t('savePassword')}</SubmitButton>
    </form>
  );
}

/** Runs a token action from a mail link once (it sets the session cookie, so not on render). */
export function TokenAction({ token, kind }: { token: string; kind: 'verify' | 'email' }) {
  const t = useTranslations('account');
  const [state, setState] = useState<ActionState | null>(null);
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const run = kind === 'verify' ? verifyAccount : confirmEmail;
    run(token).then(
      (r) => setState(r ?? { ok: true }),
      () => setState({ error: 'generic' }),
    );
  }, [token, kind]);
  if (!state) return <p role="status">{t('working')}</p>;
  if (state.error) return <FormError error={state.error} />;
  return <p role="status">{t(kind === 'verify' ? 'verified' : 'emailChanged')}</p>;
}

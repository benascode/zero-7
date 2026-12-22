'use server';

import { getLocale } from 'next-intl/server';
import { revalidatePath } from 'next/cache';
import { cookies } from 'next/headers';
import { redirect } from '@/i18n/navigation';
import * as account from '@/lib/account';
import * as orders from '@/lib/order';
import { dropSession, ShopApiError } from '@/lib/vendure';
import { env } from '@/lib/env';

/**
 * Server actions of the shop. Next.js checks the origin of every action call (CSRF); all
 * input is validated here again, the commerce API validates it once more.
 */

export interface ActionState {
  ok?: boolean;
  /** Key below `errors` in the message files. */
  error?: string;
}

/** Order code for the return from a payment page (TWINT, 3-D Secure). */
const ORDER_COOKIE = 'zero7_checkout';
const PLACED_COOKIE = 'zero7_placed';

const KNOWN_ERRORS = new Set([
  'PAYMENT_PROCESSING',
  'INSUFFICIENT_STOCK_ERROR',
  'NEGATIVE_QUANTITY_ERROR',
  'ORDER_LIMIT_ERROR',
  'INVALID_CREDENTIALS_ERROR',
  'NOT_VERIFIED_ERROR',
  'PASSWORD_VALIDATION_ERROR',
  'PASSWORD_RESET_TOKEN_INVALID_ERROR',
  'PASSWORD_RESET_TOKEN_EXPIRED_ERROR',
  'VERIFICATION_TOKEN_INVALID_ERROR',
  'VERIFICATION_TOKEN_EXPIRED_ERROR',
  'IDENTIFIER_CHANGE_TOKEN_INVALID_ERROR',
  'IDENTIFIER_CHANGE_TOKEN_EXPIRED_ERROR',
  'EMAIL_ADDRESS_CONFLICT_ERROR',
  'PAYMENT_DECLINED_ERROR',
  'PAYMENT_FAILED_ERROR',
  'ORDER_STATE_TRANSITION_ERROR',
  'NETWORK',
]);

function errorKey(err: unknown): string {
  const code = err instanceof ShopApiError ? err.code : undefined;
  return code && KNOWN_ERRORS.has(code) ? code.toLowerCase() : 'generic';
}

const text = (fd: FormData, key: string, max = 200) => {
  const v = fd.get(key);
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
};
/** Passwords exactly as typed (no trimming); too long is rejected, not cut. */
const password = (fd: FormData) => {
  const v = fd.get('password');
  return typeof v === 'string' && v.length <= 200 ? v : '';
};
const quantity = (fd: FormData) => {
  const n = Number(fd.get('quantity'));
  return Number.isInteger(n) && n >= 0 && n <= 99 ? n : null;
};
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function to(href: Parameters<typeof redirect>[0]['href']): Promise<never> {
  return redirect({ href, locale: await getLocale() });
}

// --- Cart -----------------------------------------------------------------------------

export async function addToCart(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const variantId = text(fd, 'variantId', 40);
  const qty = quantity(fd);
  if (!variantId || !qty) return { error: 'generic' };
  try {
    await orders.reopenForChanges(await orders.activeOrder());
    await orders.addItem(variantId, qty);
  } catch (err) {
    return { error: errorKey(err) };
  }
  revalidatePath('/', 'layout');
  return { ok: true };
}

export async function updateLine(fd: FormData): Promise<void> {
  const lineId = text(fd, 'lineId', 40);
  const qty = quantity(fd);
  if (!lineId || qty === null) return;
  let error: string | undefined;
  try {
    await orders.reopenForChanges(await orders.activeOrder());
    await orders.adjustLine(lineId, qty);
  } catch (err) {
    // Not enough stock or a stale line: the cart shows the reason and the current state.
    error = errorKey(err);
  }
  revalidatePath('/', 'layout');
  if (error) await to({ pathname: '/warenkorb', query: { fehler: error } });
}

// --- Checkout -------------------------------------------------------------------------

/** Contact details and pickup; afterwards the order waits for payment. */
export async function saveCheckout(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const shippingMethodId = text(fd, 'shippingMethodId', 40);
  if (!shippingMethodId) return { error: 'shipping' };
  try {
    const order = await orders.activeOrder();
    if (!order || order.lines.length === 0) return { error: 'empty' };
    await orders.reopenForChanges(order);
    if (!(await account.activeCustomer())) {
      const input = {
        emailAddress: text(fd, 'email', 200).toLowerCase(),
        firstName: text(fd, 'firstName', 100),
        lastName: text(fd, 'lastName', 100),
        phoneNumber: text(fd, 'phone', 30) || undefined,
      };
      if (!EMAIL.test(input.emailAddress) || !input.firstName || !input.lastName) {
        return { error: 'contact' };
      }
      await orders.setCustomer(input);
    }
    await orders.setShipping(shippingMethodId);
    const ready = await orders.transition('ArrangingPayment');
    (await cookies()).set(ORDER_COOKIE, ready.code, {
      httpOnly: true,
      secure: env().NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
      maxAge: 60 * 60 * 24,
    });
  } catch (err) {
    return { error: errorKey(err) };
  }
  return to('/kasse');
}

export async function backToCart(): Promise<void> {
  try {
    await orders.reopenForChanges(await orders.activeOrder());
  } catch {
    // Already in the cart state.
  }
  await to('/warenkorb');
}

async function placed(code: string): Promise<never> {
  const jar = await cookies();
  jar.delete(ORDER_COOKIE);
  // Guest orders are shown only to the browser that placed them (see bestellung/[code]).
  const recent = (jar.get(PLACED_COOKIE)?.value ?? '').split(',').filter((c) => c && c !== code);
  jar.set(PLACED_COOKIE, [code, ...recent].slice(0, 5).join(','), {
    httpOnly: true,
    secure: env().NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: 60 * 60 * 24,
  });
  revalidatePath('/', 'layout');
  return to(`/bestellung/${encodeURIComponent(code)}`);
}

/** Demo payment (PAYMENT_DEMO): no provider, the order is paid at once. */
export async function payDemo(): Promise<ActionState> {
  let code: string;
  try {
    code = (await orders.addPayment('demo', {}, await getLocale())).code;
  } catch (err) {
    return { error: errorKey(err) };
  }
  return placed(code);
}

/** Client secret for the Stripe Payment Element (the active order's exact total). */
export async function stripeIntent(): Promise<{ clientSecret?: string; error?: string }> {
  try {
    return { clientSecret: await orders.stripeClientSecret(await getLocale()) };
  } catch (err) {
    return { error: errorKey(err) };
  }
}

/**
 * The checkout's order if it is paid already (the webhook was faster than the browser),
 * else null. Only the order of this browser's checkout cookie is looked at.
 */
async function paidCheckout(): Promise<string | null> {
  const pending = (await cookies()).get(ORDER_COOKIE)?.value;
  if (!pending) return null;
  const order = await orders.orderByCode(pending).catch(() => null);
  return order?.payments?.some((p) => p.state === 'Settled') ? order.code : null;
}

/** After Stripe confirmed the payment in the browser: the server verifies it with Stripe. */
export async function completeStripe(paymentIntentId: string): Promise<ActionState> {
  if (!/^pi_\w{1,100}$/.test(paymentIntentId)) return { error: 'generic' };
  let code: string;
  try {
    code = (await orders.addPayment('stripe', { paymentIntentId }, await getLocale())).code;
  } catch (err) {
    const paid = await paidCheckout();
    if (paid) return placed(paid);
    return { error: errorKey(err) };
  }
  return placed(code);
}

/** Return from a redirect payment: finish the order, or show it if the webhook was faster. */
export async function returnFromPayment(paymentIntentId: string): Promise<ActionState> {
  const paid = await paidCheckout();
  if (paid) return placed(paid);
  const order = await orders.activeOrder().catch(() => null);
  if (order?.state === 'ArrangingPayment') return completeStripe(paymentIntentId);
  // The webhook may have completed it between the two reads.
  const late = await paidCheckout();
  if (late) return placed(late);
  // Not paid (yet), or the shop API failed: no confirmation without a settled payment.
  return { error: 'generic' };
}

// --- Account --------------------------------------------------------------------------

export async function signIn(_prev: ActionState, fd: FormData): Promise<ActionState> {
  try {
    await account.login(text(fd, 'email', 200).toLowerCase(), password(fd));
  } catch (err) {
    return { error: errorKey(err) };
  }
  revalidatePath('/', 'layout');
  return to('/konto');
}

export async function signOut(): Promise<void> {
  try {
    await account.logout();
  } finally {
    await dropSession();
  }
  revalidatePath('/', 'layout');
  await to('/konto');
}

export async function signUp(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const input = {
    emailAddress: text(fd, 'email', 200).toLowerCase(),
    firstName: text(fd, 'firstName', 100),
    lastName: text(fd, 'lastName', 100),
    password: password(fd),
  };
  if (!EMAIL.test(input.emailAddress) || !input.firstName || !input.lastName) {
    return { error: 'contact' };
  }
  if (input.password.length < 10) return { error: 'password_validation_error' };
  try {
    await account.register(input, await getLocale());
  } catch (err) {
    // Do not tell whether an address has an account already.
    if (!(err instanceof ShopApiError && err.code === 'EMAIL_ADDRESS_CONFLICT_ERROR')) {
      return { error: errorKey(err) };
    }
  }
  return { ok: true };
}

export async function forgotPassword(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const email = text(fd, 'email', 200).toLowerCase();
  if (!EMAIL.test(email)) return { error: 'contact' };
  try {
    await account.requestPasswordReset(email, await getLocale());
  } catch {
    // Same answer for unknown addresses.
  }
  return { ok: true };
}

export async function setNewPassword(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const newPassword = password(fd);
  if (newPassword.length < 10) return { error: 'password_validation_error' };
  try {
    await account.resetPassword(text(fd, 'token', 200), newPassword);
  } catch (err) {
    return { error: errorKey(err) };
  }
  revalidatePath('/', 'layout');
  return to('/konto');
}

/** Link from the verification mail: confirms the address and signs the customer in. */
export async function verifyAccount(token: string): Promise<ActionState> {
  try {
    await account.verify(token.slice(0, 200));
  } catch (err) {
    return { error: errorKey(err) };
  }
  revalidatePath('/', 'layout');
  return to('/konto');
}

/** Link from the mail after an address change. */
export async function confirmEmail(token: string): Promise<ActionState> {
  try {
    await account.confirmEmailChange(token.slice(0, 200));
  } catch (err) {
    return { error: errorKey(err) };
  }
  return { ok: true };
}

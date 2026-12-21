import { getTranslations, setRequestLocale } from 'next-intl/server';
import { signOut } from '../actions';
import { ForgotPasswordForm, SignInForm, SignUpForm } from '@/components/account-forms';
import { Shell } from '@/components/catalog-page';
import { Link } from '@/i18n/navigation';
import { activeCustomer } from '@/lib/account';
import { chf } from '@/lib/format';

type Props = { params: Promise<{ locale: string }> };

export default async function Account({ params }: Props) {
  const { locale } = await params;
  setRequestLocale(locale);
  const t = await getTranslations('account');
  const customer = await activeCustomer().catch(() => null);
  if (!customer) {
    return (
      <Shell title={t('title')}>
        <div className="grid gap-6 md:grid-cols-2">
          <div className="space-y-6">
            <SignInForm />
            <ForgotPasswordForm />
          </div>
          <SignUpForm />
        </div>
      </Shell>
    );
  }
  const date = new Intl.DateTimeFormat(`${locale}-CH`, { dateStyle: 'medium' });
  return (
    <Shell title={t('hello', { name: customer.firstName })}>
      <p className="text-muted">{customer.emailAddress}</p>
      <h2 className="mt-10 font-display text-xl font-semibold">{t('orders')}</h2>
      {customer.orders.length === 0 ? (
        <p className="mt-3 text-muted">{t('noOrders')}</p>
      ) : (
        <ul className="mt-4 divide-y divide-line rounded-[var(--radius-card)] bg-white ring-1 ring-line">
          {customer.orders.map((o) => (
            <li key={o.code}>
              <Link
                href={`/bestellung/${o.code}`}
                className="flex justify-between gap-4 p-4 hover:bg-sand"
              >
                <span>
                  <span className="font-medium tabular-nums">{o.code}</span>
                  <span className="block text-sm text-muted">
                    {o.orderPlacedAt ? date.format(new Date(o.orderPlacedAt)) : ''}
                  </span>
                </span>
                <span className="tabular-nums">{chf(o.totalWithTax, locale)}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      <form action={signOut} className="mt-10">
        <button type="submit" className="rounded-full border border-line px-6 py-3 hover:bg-sand">
          {t('signOut')}
        </button>
      </form>
    </Shell>
  );
}

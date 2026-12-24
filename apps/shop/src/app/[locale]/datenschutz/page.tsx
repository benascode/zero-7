import { setRequestLocale } from 'next-intl/server';
import { LegalPage } from '@/components/legal-page';

type Props = { params: Promise<{ locale: string }> };

export default async function Page({ params }: Props) {
  setRequestLocale((await params).locale);
  return <LegalPage kind="privacy" />;
}

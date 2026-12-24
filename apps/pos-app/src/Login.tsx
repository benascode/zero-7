import { useState, type FormEvent } from 'react';
import { useI18n } from './i18n';
import { LanguageSelect } from './LanguageSelect';

interface Props {
  /** Message from outside, e.g. «Keine Verbindung zum Server». */
  error?: string;
  onLogin: (username: string, password: string) => Promise<string | null>;
}

export function Login({ error, onLogin }: Props) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const { t } = useI18n();

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setFailure(await onLogin(username.trim(), password));
    setBusy(false);
  }

  // Already in the chosen language (see useSession).
  const shown = failure ?? error;
  return (
    <main className="grid min-h-full place-items-center p-6">
      <form onSubmit={submit} className="w-full max-w-sm space-y-4">
        <h1 className="text-2xl font-semibold">
          zero<span className="text-accent">·</span>7 {t('Anmeldung')}
        </h1>
        <LanguageSelect />
        <div>
          <label htmlFor="username" className="block text-sm text-muted">
            {t('Benutzername')}
          </label>
          <input
            id="username"
            autoComplete="username"
            autoCapitalize="none"
            autoCorrect="off"
            required
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            className="mt-1 min-h-12 w-full rounded-xl border border-line bg-white px-4"
          />
        </div>
        <div>
          <label htmlFor="password" className="block text-sm text-muted">
            {t('Passwort')}
          </label>
          <input
            id="password"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="mt-1 min-h-12 w-full rounded-xl border border-line bg-white px-4"
          />
        </div>
        <div role="alert" className="min-h-6 text-bad">
          {shown}
        </div>
        <button
          type="submit"
          disabled={busy}
          className="min-h-14 w-full rounded-2xl bg-ink text-lg font-medium text-cream active:bg-ink/80 disabled:opacity-50"
        >
          {busy ? t('Anmelden …') : t('Anmelden')}
        </button>
      </form>
    </main>
  );
}

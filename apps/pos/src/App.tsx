import { useState } from 'react';
import { Kasse } from './Kasse';
import { Lager } from './lager/Lager';
import { Login } from './Login';
import { useSession } from './use-session';

type View = 'kasse' | 'lager';

const VIEWS: Array<{ id: View; label: string }> = [
  { id: 'kasse', label: 'Kasse' },
  { id: 'lager', label: 'Lager' },
];

/** Auf dem Smartphone in der Hand startet die Lager-Ansicht, auf dem Tablet die Kasse. */
const initialView = (): View => (window.innerWidth < 768 ? 'lager' : 'kasse');

export function App() {
  const { session, login, logout, refresh } = useSession();
  const [view, setView] = useState<View>(initialView);
  const [logoutError, setLogoutError] = useState<string | null>(null);

  if (session.status === 'loading') {
    return <p className="grid h-full place-items-center text-muted">Lädt …</p>;
  }
  if (session.status === 'anonymous') {
    return <Login error={session.error} onLogin={login} />;
  }

  return (
    <div className="flex h-full flex-col">
      <nav className="flex items-center gap-2 border-b border-line bg-white px-3 py-2">
        {VIEWS.map((v) => (
          <button
            key={v.id}
            type="button"
            aria-current={view === v.id ? 'page' : undefined}
            onClick={() => setView(v.id)}
            className={`min-h-11 rounded-xl px-4 font-medium ${view === v.id ? 'bg-ink text-cream' : 'text-muted active:bg-sand'}`}
          >
            {v.label}
          </button>
        ))}
        <span className="ml-auto truncate text-sm text-muted">{session.user.identifier}</span>
        <button
          type="button"
          onClick={() => void logout().then(setLogoutError)}
          className="min-h-11 rounded-xl border border-line px-3 text-sm active:bg-sand"
        >
          Abmelden
        </button>
      </nav>
      {logoutError && (
        <p role="alert" className="bg-bad/10 px-4 py-2 text-bad">
          {logoutError}
        </p>
      )}
      {/* Beide Ansichten bleiben eingehängt: Ein Wechsel ins Lager verwirft den Warenkorb nicht. */}
      <div className="min-h-0 flex-1" hidden={view !== 'kasse'}>
        <Kasse active={view === 'kasse'} />
      </div>
      <div className="min-h-0 flex-1" hidden={view !== 'lager'}>
        <Lager active={view === 'lager'} user={session.user} onSessionLost={() => void refresh()} />
      </div>
    </div>
  );
}

import { useState } from 'react';
import { cameraAvailable } from './camera';
import { CameraScanner } from './CameraScanner';
import { Kasse } from './Kasse';
import { Kassen } from './Kassen';
import { useI18n, type MessageKey } from './i18n';
import { LanguageSelect } from './LanguageSelect';
import { Lager } from './lager/Lager';
import { Login } from './Login';
import { useSession } from './use-session';

type View = 'kasse' | 'lager' | 'kassen';

const VIEWS: Array<{ id: View; label: MessageKey; manage?: boolean }> = [
  { id: 'kasse', label: 'Kasse' },
  { id: 'lager', label: 'Lager' },
  // Store management only: registers and pairing codes.
  { id: 'kassen', label: 'Kassen', manage: true },
];

/** On a phone the stock view starts, on a tablet the till. */
const initialView = (): View => (window.innerWidth < 768 ? 'lager' : 'kasse');

export function App() {
  const { session, login, logout, refresh } = useSession();
  const [view, setView] = useState<View>(initialView);
  const [logoutError, setLogoutError] = useState<string | null>(null);
  const [camera, setCamera] = useState(false);
  const { t } = useI18n();

  if (session.status === 'loading') {
    return <p className="grid h-full place-items-center text-muted">{t('Lädt …')}</p>;
  }
  if (session.status === 'anonymous') {
    return <Login error={session.error} onLogin={login} />;
  }

  const canManage = ['ManagePos', 'SuperAdmin'].some((p) => session.user.permissions.includes(p));
  // After a change of user the management view may no longer be allowed.
  const shown: View = view === 'kassen' && !canManage ? 'kasse' : view;

  return (
    <div className="flex h-full flex-col">
      <nav className="flex flex-wrap items-center gap-2 border-b border-line bg-white px-3 py-2">
        {VIEWS.filter((v) => !v.manage || canManage).map((v) => (
          <button
            key={v.id}
            type="button"
            aria-current={shown === v.id ? 'page' : undefined}
            onClick={() => setView(v.id)}
            className={`min-h-11 rounded-xl px-4 font-medium ${shown === v.id ? 'bg-ink text-cream' : 'text-muted active:bg-sand'}`}
          >
            {t(v.label)}
          </button>
        ))}
        {/* Tools wrap to a second line on narrow phones instead of leaving the screen. */}
        <div className="ml-auto flex min-w-0 items-center gap-2">
          <span className="max-w-24 truncate text-sm text-muted sm:max-w-48">
            {session.user.identifier}
          </span>
          <LanguageSelect />
          {cameraAvailable() && (
            <button
              type="button"
              onClick={() => setCamera(true)}
              className="min-h-11 rounded-xl border border-line px-3 text-sm active:bg-sand"
            >
              {t('Kamera')}
            </button>
          )}
          <button
            type="button"
            onClick={() => void logout().then(setLogoutError)}
            className="min-h-11 rounded-xl border border-line px-3 text-sm active:bg-sand"
          >
            {t('Abmelden')}
          </button>
        </div>
      </nav>
      {camera && <CameraScanner onClose={() => setCamera(false)} />}
      {logoutError && (
        <p role="alert" className="bg-bad/10 px-4 py-2 text-bad">
          {logoutError}
        </p>
      )}
      {/* Both views stay mounted: switching to stock does not drop the cart. */}
      <div className="min-h-0 flex-1" hidden={shown !== 'kasse'}>
        <Kasse active={shown === 'kasse'} canManage={canManage} />
      </div>
      {canManage && (
        <div className="min-h-0 flex-1" hidden={shown !== 'kassen'}>
          <Kassen active={shown === 'kassen'} />
        </div>
      )}
      <div className="min-h-0 flex-1" hidden={shown !== 'lager'}>
        <Lager
          active={shown === 'lager'}
          user={session.user}
          onSessionLost={() => void refresh()}
        />
      </div>
    </div>
  );
}

import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, errorText } from './api/client';
import {
  fetchCurrentUser,
  login as apiLogin,
  logout as apiLogout,
  type User,
} from './api/inventory';
import { useI18n } from './i18n';
import { msg } from './translate';

export type Session =
  | { status: 'loading' }
  | { status: 'anonymous'; error?: string }
  | { status: 'active'; user: User };

/** Staff sign-in. The session lives in an httpOnly cookie of the API. */
export function useSession() {
  const [session, setSession] = useState<Session>({ status: 'loading' });
  // Messages in the language chosen when they occur; a language change does not reload the session.
  const { tr } = useI18n();
  const translate = useRef(tr);
  useEffect(() => {
    translate.current = tr;
  }, [tr]);

  /** Asks the API who is signed in; an expired session leads back to sign-in. */
  const refresh = useCallback(async () => {
    try {
      const user = await fetchCurrentUser();
      setSession(user ? { status: 'active', user } : { status: 'anonymous' });
    } catch (error) {
      const forbidden = error instanceof ApiError && error.kind === 'forbidden';
      setSession({
        status: 'anonymous',
        ...(!forbidden && { error: errorText(error, translate.current) }),
      });
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  /** Returns an error message or `null` on success. */
  const login = useCallback(async (username: string, password: string) => {
    try {
      const result = await apiLogin(username, password);
      if (typeof result === 'string') return translate.current(result);
      setSession({ status: 'active', user: result });
      return null;
    } catch (error) {
      return errorText(error, translate.current);
    }
  }, []);

  /**
   * Returns an error message or `null` on success. If sign-out fails, the session stays visibly
   * open: on a shared device it must not only seem to be closed.
   */
  const logout = useCallback(async () => {
    try {
      await apiLogout();
      setSession({ status: 'anonymous' });
      return null;
    } catch (error) {
      if (error instanceof ApiError && error.kind === 'forbidden') {
        // The session had already expired
        setSession({ status: 'anonymous' });
        return null;
      }
      return translate.current(msg('Abmelden fehlgeschlagen: {error}. Bitte erneut versuchen.'), {
        error: errorText(error, translate.current),
      });
    }
  }, []);

  return { session, login, logout, refresh };
}

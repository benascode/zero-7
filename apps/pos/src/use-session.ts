import { useCallback, useEffect, useState } from 'react';
import { ApiError, errorText } from './api/client';
import {
  fetchCurrentUser,
  login as apiLogin,
  logout as apiLogout,
  type User,
} from './api/inventory';

export type Session =
  | { status: 'loading' }
  | { status: 'anonymous'; error?: string }
  | { status: 'active'; user: User };

/** Anmeldung der Mitarbeitenden. Die Sitzung liegt in einem httpOnly-Cookie der API. */
export function useSession() {
  const [session, setSession] = useState<Session>({ status: 'loading' });

  /** Fragt die API, wer angemeldet ist; nach abgelaufener Sitzung führt das zurück zur Anmeldung. */
  const refresh = useCallback(async () => {
    try {
      const user = await fetchCurrentUser();
      setSession(user ? { status: 'active', user } : { status: 'anonymous' });
    } catch (error) {
      const forbidden = error instanceof ApiError && error.kind === 'forbidden';
      setSession({ status: 'anonymous', ...(!forbidden && { error: errorText(error) }) });
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  /** Liefert eine Fehlermeldung oder `null` bei Erfolg. */
  const login = useCallback(async (username: string, password: string) => {
    try {
      const result = await apiLogin(username, password);
      if (typeof result === 'string') return result;
      setSession({ status: 'active', user: result });
      return null;
    } catch (error) {
      return errorText(error);
    }
  }, []);

  /**
   * Liefert eine Fehlermeldung oder `null` bei Erfolg. Schlägt die Abmeldung fehl, bleibt die
   * Sitzung sichtbar bestehen: An einem geteilten Gerät darf sie nicht nur scheinbar beendet sein.
   */
  const logout = useCallback(async () => {
    try {
      await apiLogout();
      setSession({ status: 'anonymous' });
      return null;
    } catch (error) {
      if (error instanceof ApiError && error.kind === 'forbidden') {
        // Die Sitzung war bereits abgelaufen
        setSession({ status: 'anonymous' });
        return null;
      }
      return `Abmelden fehlgeschlagen: ${errorText(error)}. Bitte erneut versuchen.`;
    }
  }, []);

  return { session, login, logout, refresh };
}

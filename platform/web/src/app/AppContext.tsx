import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { AcademyScope, ApiError, fetchAcademies } from '../api/client';
import type { Academy } from '../api/types';
import type { PlayerFactory } from '../player/createPlayer';

export type SessionState =
  | { status: 'loading' }
  | { status: 'signed-out' }
  | { status: 'ok'; academies: Academy[] }
  | { status: 'error' };

interface AppValue {
  scope: AcademyScope;
  playerFactory: PlayerFactory;
  fetchImpl: typeof fetch;
  session: SessionState;
  refreshSession: () => void;
}

const AppContext = createContext<AppValue | null>(null);
const loadingSession: SessionState = { status: 'loading' };
const browserFetch: typeof fetch = (...args) => fetch(...args);

export function AppProvider({ scope, playerFactory, fetchImpl = browserFetch, children }: {
  scope: AcademyScope; playerFactory: PlayerFactory; fetchImpl?: typeof fetch; children: ReactNode;
}) {
  const [token, setToken] = useState(0);
  const [result, setResult] = useState<{ token: number; session: SessionState }>();
  const session = result?.token === token ? result.session : loadingSession;
  useEffect(() => {
    let live = true;
    fetchAcademies(fetchImpl).then(
      (academies) => live && setResult({ token, session: { status: 'ok', academies } }),
      (error) => live && setResult({
        token,
        session: error instanceof ApiError && error.unavailable ? { status: 'signed-out' } : { status: 'error' },
      }),
    );
    return () => {
      live = false;
    };
  }, [fetchImpl, token]);
  // Signing in or out changes who is asking, so nothing the last identity loaded may be shown again:
  // leaving the scope aborts its requests and clears its cache before the session reloads.
  const refreshSession = useCallback(() => {
    scope.enter(null);
    setToken((n) => n + 1);
  }, [scope]);
  const value = useMemo(() => ({ scope, playerFactory, fetchImpl, session, refreshSession }),
    [scope, playerFactory, fetchImpl, session, refreshSession]);
  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp(): AppValue {
  const value = useContext(AppContext);
  if (!value) throw new Error('useApp outside AppProvider');
  return value;
}

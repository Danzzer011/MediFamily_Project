import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';

import { authRepository } from '../repositories/authRepository';
import { trackSession, type SessionState } from './sessionTracking';

type SessionValue = SessionState;

// 1. create the context (the "shared box")
const SessionContext = createContext<SessionValue | null>(null);

// 2. the provider follows the signed-in account and wraps the whole app (see app/_layout.tsx).
//    Logging in and out is done by ViewModels through authRepository; this only listens.
export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<SessionState>({ account: null, isLoading: true });

  // read the saved session, then listen for log in / log out; stop listening when the app closes
  useEffect(() => trackSession(authRepository, setSession), []);

  return <SessionContext.Provider value={session}>{children}</SessionContext.Provider>;
}

// 3. a custom hook: any page calls useSession() to read the signed-in account
export function useSession() {
  const value = useContext(SessionContext);
  if (!value) throw new Error('useSession() must be used inside <SessionProvider>');
  return value;
}

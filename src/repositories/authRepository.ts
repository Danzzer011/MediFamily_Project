import type { Account } from '../models/Account';
import { DATA_SOURCE } from '../config/dataSource';
import { demoAuthRepository } from './demo/demoAuthRepository';
import { supabaseAuthRepository } from './supabase/supabaseAuthRepository';

export type RegisterResult = {
  /** True when the provider requires the email address to be confirmed before signing in. */
  needsEmailConfirmation: boolean;
};

/** Account registration, sign-in and the current session. */
export type AuthRepository = {
  getCurrentAccount(): Promise<Account | null>;
  signIn(email: string, password: string): Promise<Account>;
  /** Creates an account only — never a health profile (FR01). */
  register(email: string, password: string): Promise<RegisterResult>;
  signOut(): Promise<void>;
  /** Notifies on sign-in and sign-out. Returns an unsubscribe function. */
  onAccountChange(listener: (account: Account | null) => void): () => void;
};

// Demo data by default; Supabase when EXPO_PUBLIC_DATA_SOURCE=supabase (see src/config/dataSource.ts).
export const authRepository: AuthRepository = DATA_SOURCE === 'supabase' ? supabaseAuthRepository : demoAuthRepository;

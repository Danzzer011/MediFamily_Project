import type { User } from '@supabase/supabase-js';

import { getSupabase } from '../../config/supabase';
import type { Account } from '../../models/Account';
import { AppError } from '../../models/errors';
import { validateEmail, validateNewPassword } from '../../models/validation';
import type { AuthRepository } from '../authRepository';
import { toSupabaseAppError } from './supabaseErrors';

function toAccount(user: User | null | undefined): Account | null {
  if (!user) return null;
  return { id: user.id, email: user.email ?? '' };
}

// Supabase Auth gives English messages; turn the common ones into the app's own wording.
function toAuthError(error: { message?: string; code?: string }): AppError {
  const message = error.message ?? '';
  if (error.code === 'invalid_credentials' || message.includes('Invalid login credentials')) {
    return new AppError('auth', 'Incorrect email or password.');
  }
  if (error.code === 'email_not_confirmed' || message.includes('Email not confirmed')) {
    return new AppError('auth', 'Confirm your email address first, using the link we sent you.');
  }
  if (error.code === 'user_already_exists' || message.includes('already registered')) {
    return new AppError('auth', 'An account with this email already exists.');
  }
  if (error.code === 'weak_password') return new AppError('validation', message || 'Choose a stronger password.');
  const mapped = toSupabaseAppError(error);
  return mapped.code === 'unknown' ? new AppError('auth') : mapped;
}

// Accounts are managed by Supabase Auth. The app never stores passwords itself; the login
// session is saved by the Supabase client (see src/config/supabase.ts).
export const supabaseAuthRepository: AuthRepository = {
  async getCurrentAccount() {
    const { data, error } = await getSupabase().auth.getSession();
    if (error) throw toAuthError(error);
    return toAccount(data.session?.user);
  },

  async signIn(email, password) {
    const { data, error } = await getSupabase().auth.signInWithPassword({ email: email.trim(), password });
    if (error) throw toAuthError(error);
    const account = toAccount(data.user);
    if (!account) throw new AppError('auth');
    return account;
  },

  // Creates an account only; registration never creates a health profile (FR01).
  async register(email, password) {
    const problem = validateEmail(email) ?? validateNewPassword(password);
    if (problem) throw new AppError('validation', problem);
    const { data, error } = await getSupabase().auth.signUp({ email: email.trim(), password });
    if (error) throw toAuthError(error);
    // With email confirmation on, Supabase hides duplicates by returning a user with no identities.
    if (data.user && data.user.identities?.length === 0) {
      throw new AppError('auth', 'An account with this email already exists.');
    }
    // With email confirmation switched on, Supabase returns no session until the link is clicked.
    return { needsEmailConfirmation: data.session === null };
  },

  async signOut() {
    const { error } = await getSupabase().auth.signOut();
    if (error) throw toAuthError(error);
  },

  onAccountChange(listener) {
    const { data } = getSupabase().auth.onAuthStateChange((_event, session) => {
      listener(toAccount(session?.user));
    });
    return () => data.subscription.unsubscribe();
  },
};

import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { AppState } from 'react-native';

import { AppError } from '../models/errors';
import { authStorage } from './authStorage';

// The one Supabase client the whole team shares. Only the publishable key belongs in the
// app; the secret / service-role key must never be put here or committed.
const supabaseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL;
const supabaseKey = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

let client: SupabaseClient | null = null;

// Created on first use, so the app still starts in demo mode without any keys.
export function getSupabase(): SupabaseClient {
  if (client) return client;
  if (!supabaseUrl || !supabaseKey) {
    throw new Error(
      'Supabase is not configured. Add EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY to .env.local.',
    );
  }

  client = createClient(supabaseUrl, supabaseKey, {
    auth: {
      storage: authStorage,
      autoRefreshToken: true,
      persistSession: true,
      detectSessionInUrl: false,
    },
  });

  // Only refresh the login token while the app is open, as Supabase recommends for mobile.
  const supabase = client;
  AppState.addEventListener('change', (state) => {
    if (state === 'active') supabase.auth.startAutoRefresh();
    else supabase.auth.stopAutoRefresh();
  });

  return client;
}

// The signed-in account's id, or an error if nobody is logged in.
export async function requireUserId(): Promise<string> {
  const { data } = await getSupabase().auth.getSession();
  const userId = data.session?.user.id;
  if (!userId) throw new AppError('auth', 'Your session has ended. Please log in again.');
  return userId;
}

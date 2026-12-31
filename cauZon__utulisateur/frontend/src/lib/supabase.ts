import 'react-native-url-polyfill/auto';
import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createClient } from '@supabase/supabase-js';

// Clés de production avec repli automatique (sécurise EAS Build natif si non injectées par env)
const DEFAULT_SUPABASE_URL = 'https://wdipnxewpmhdksrlisix.supabase.co';
const DEFAULT_SUPABASE_ANON_KEY = 'sb_publishable_oD0zi8_KXt6grTq5PX0jiA_hYTJyZQ6';

const supabaseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL || DEFAULT_SUPABASE_URL;
const supabaseAnonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY || DEFAULT_SUPABASE_ANON_KEY;

export const SUPABASE_URL = supabaseUrl;
export const SUPABASE_ANON_KEY = supabaseAnonKey;

if (!supabaseUrl || !supabaseAnonKey) {
  console.error("ERREUR CRITIQUE: Configuration Supabase incomplète (URL ou ANON KEY indéfinie).");
}

// Stockage Web synchrone direct (évite la latence et les blocages du shim AsyncStorage sur Safari iOS)
const webStorageAdapter =
  Platform.OS === 'web' && typeof window !== 'undefined' && window.localStorage
    ? {
        getItem: (key: string) => {
          try {
            return window.localStorage.getItem(key);
          } catch {
            return null;
          }
        },
        setItem: (key: string, value: string) => {
          try {
            window.localStorage.setItem(key, value);
          } catch {}
        },
        removeItem: (key: string) => {
          try {
            window.localStorage.removeItem(key);
          } catch {}
        },
      }
    : AsyncStorage;

// Verrou mémoire léger non-bloquant sur Web : élimine définitivement les deadlocks
// `navigator.locks` de GoTrue sur Safari iOS / PWA standalone après veille.
const webInProcessLock = async <R>(
  _name: string,
  _acquireTimeout: number,
  fn: () => Promise<R>
): Promise<R> => {
  return await fn();
};

// Fetch global avec timeout strict sur Web (évite les sockets HTTP/2 zombies sur iOS Safari PWA)
const fetchSupabaseAvecTimeout: typeof fetch = async (input, init) => {
  if (Platform.OS !== 'web' || typeof AbortController === 'undefined') {
    return fetch(input, init);
  }
  if (init?.signal) {
    return fetch(input, init);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 14000);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
};

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    storage: webStorageAdapter as any,
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: Platform.OS === 'web',
    flowType: 'pkce',
    ...(Platform.OS === 'web' ? { lock: webInProcessLock } : {}),
  },
  ...(Platform.OS === 'web'
    ? {
        global: {
          fetch: fetchSupabaseAvecTimeout,
        },
      }
    : {}),
});

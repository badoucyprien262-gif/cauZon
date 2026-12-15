/**
 * Adaptateur authentification Google Web / PWA (PC, Android PWA, iOS Safari).
 * Zéro import `@react-native-google-signin/google-signin` dans le bundle Web.
 */
import * as WebBrowser from 'expo-web-browser';
import { supabase } from '../lib/supabase';
import type {
  PlateformeAppareil,
  ParametresConnexionGooglePlateforme,
} from './auth';

export type { PlateformeAppareil, ParametresConnexionGooglePlateforme };

export function completerSessionAuthInitiale(): void {
  try {
    WebBrowser.maybeCompleteAuthSession();
  } catch (_) {}
}

export function obtenirUrlRedirectionOAuthPlateforme(customRedirect?: string): string {
  if (customRedirect) return customRedirect;
  return typeof window !== 'undefined' && window?.location?.origin
    ? window.location.origin
    : 'https://app.cauzon.ci';
}

export function obtenirInfosPlateformeAppareil(): {
  deviceName: string;
  platform: PlateformeAppareil;
} {
  let isMobileWeb = false;
  let browserLabel = 'Navigateur Web';
  if (typeof navigator !== 'undefined' && navigator.userAgent) {
    const ua = navigator.userAgent;
    isMobileWeb = /Android|iPhone|iPad|iPod|Mobile/i.test(ua);
    if (/Edg\//i.test(ua)) browserLabel = 'Microsoft Edge';
    else if (/Chrome\//i.test(ua)) browserLabel = 'Google Chrome';
    else if (/Safari\//i.test(ua)) browserLabel = 'Safari';
    else if (/Firefox\//i.test(ua)) browserLabel = 'Firefox';
  }
  return {
    deviceName: isMobileWeb ? `${browserLabel} (Mobile)` : `${browserLabel} (Ordinateur)`,
    platform: isMobileWeb ? 'web_mobile' : 'web_desktop',
  };
}

export async function executerConnexionGooglePlateforme(
  params: ParametresConnexionGooglePlateforme
): Promise<{ success: boolean; error?: string }> {
  try {
    const redirectUrl = obtenirUrlRedirectionOAuthPlateforme(params.customRedirectUrl);
    const { data, error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: redirectUrl,
        queryParams: {
          access_type: 'offline',
          prompt: 'select_account',
        },
      },
    });
    if (error) return { success: false, error: error.message };
    if (data?.url && typeof window !== 'undefined') {
      window.location.href = data.url;
    }
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Erreur de connexion Google' };
  }
}

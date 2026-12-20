/**
 * Adaptateur authentification Google Mobile Natif (APK Android / iOS).
 * Conserve intégralement GoogleSignin SDK natif sur Android et WebBrowser OAuth sur iOS.
 */
import { Platform } from 'react-native';
import * as WebBrowser from 'expo-web-browser';
import { makeRedirectUri } from 'expo-auth-session';
import { GoogleSignin, statusCodes } from '@react-native-google-signin/google-signin';
import { supabase } from '../lib/supabase';
import type {
  PlateformeAppareil,
  ParametresConnexionGooglePlateforme,
} from './auth';

export type { PlateformeAppareil, ParametresConnexionGooglePlateforme };

let configuredWebClientId: string | null = null;

export function completerSessionAuthInitiale(): void {}

export function obtenirUrlRedirectionOAuthPlateforme(_customRedirect?: string): string {
  return makeRedirectUri({
    scheme: 'cauzon',
    path: 'auth/callback',
  });
}

export function obtenirInfosPlateformeAppareil(): {
  deviceName: string;
  platform: PlateformeAppareil;
} {
  if (Platform.OS === 'android') {
    return { deviceName: 'Téléphone Android', platform: 'android' };
  }
  return { deviceName: 'iPhone / iPad', platform: 'ios' };
}

export async function executerConnexionGooglePlateforme(
  params: ParametresConnexionGooglePlateforme
): Promise<{ success: boolean; error?: string }> {
  try {
    if (Platform.OS === 'android') {
      const webClientId = (params.googleWebClientId || '').trim();
      if (!webClientId) {
        return {
          success: false,
          error: 'Configuration Google Sign-In incomplète (webClientId manquant).',
        };
      }

      if (configuredWebClientId !== webClientId) {
        GoogleSignin.configure({
          webClientId,
          offlineAccess: false,
          scopes: ['email', 'profile'],
        });
        configuredWebClientId = webClientId;
      }

      await GoogleSignin.hasPlayServices({ showPlayServicesUpdateDialog: true });
      const response = await GoogleSignin.signIn();

      if (response.type === 'cancelled') {
        return { success: false, error: 'Connexion annulée' };
      }

      let idToken: string | null = (response as any)?.data?.idToken || (response as any)?.idToken || null;
      if (!idToken) {
        try {
          const tokens = await GoogleSignin.getTokens();
          idToken = tokens?.idToken || null;
        } catch (_) {}
      }

      if (!idToken) {
        throw new Error('Jeton Google (idToken) manquant. Vérifiez la configuration Google OAuth.');
      }

      const { data: authData, error: authErr } = await supabase.auth.signInWithIdToken({
        provider: 'google',
        token: idToken,
      });

      if (authErr) throw authErr;
      if (authData?.user) {
        await params.onUserAuthenticated(authData.user);
        return { success: true };
      }

      return { success: false, error: "Échec de l'authentification avec le compte Google." };
    }

    const redirectUrl = obtenirUrlRedirectionOAuthPlateforme(params.customRedirectUrl);
    const { data, error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: redirectUrl,
        skipBrowserRedirect: true,
        queryParams: {
          access_type: 'offline',
          prompt: 'select_account',
        },
      },
    });

    if (error) throw error;
    if (!data?.url) {
      return { success: false, error: 'Impossible de préparer la session de connexion Google.' };
    }

    const authResult = await WebBrowser.openAuthSessionAsync(data.url, redirectUrl, {
      showInRecents: false,
      preferEphemeralSession: false,
      toolbarColor: '#6B1124',
      secondaryToolbarColor: '#6B1124',
      enableBarCollapsing: true,
      showTitle: false,
    });

    if (authResult.type === 'success' && authResult.url) {
      const urlParams = params.extraireParams(authResult.url);
      if (urlParams.access_token && urlParams.refresh_token) {
        const { data: sessionData, error: sessionErr } = await supabase.auth.setSession({
          access_token: urlParams.access_token,
          refresh_token: urlParams.refresh_token,
        });
        if (!sessionErr && sessionData?.user) {
          await params.onUserAuthenticated(sessionData.user);
          return { success: true };
        }
      } else if (urlParams.code) {
        const { data: sessionData, error: codeErr } = await supabase.auth.exchangeCodeForSession(urlParams.code);
        if (!codeErr && sessionData?.user) {
          await params.onUserAuthenticated(sessionData.user);
          return { success: true };
        }
      }

      const success = await params.gererUrlRetour(authResult.url);
      return { success };
    } else if (authResult.type === 'dismiss') {
      await new Promise((resolve) => setTimeout(resolve, 800));
      const { data: { session } } = await supabase.auth.getSession();
      if (session?.user) {
        await params.onUserAuthenticated(session.user);
        return { success: true };
      }
      return { success: false, error: 'Connexion annulée ou fermée.' };
    } else if (authResult.type === 'cancel') {
      return { success: false, error: 'Connexion annulée' };
    }

    return { success: true };
  } catch (error: any) {
    if (
      error?.code === statusCodes?.SIGN_IN_CANCELLED ||
      error?.message?.includes('SIGN_IN_CANCELLED') ||
      error?.message?.toLowerCase().includes('cancel')
    ) {
      return { success: false, error: 'Connexion annulée' };
    }
    if (error?.code === statusCodes?.IN_PROGRESS) {
      return { success: false, error: 'Connexion Google déjà en cours...' };
    }
    if (error?.code === statusCodes?.PLAY_SERVICES_NOT_AVAILABLE) {
      return {
        success: false,
        error: 'Les services Google Play sont indisponibles ou obsolètes sur votre appareil.',
      };
    }
    if (
      String(error?.code) === '10' ||
      error?.message?.toUpperCase?.().includes('DEVELOPER_ERROR')
    ) {
      console.error(
        '❌ [GoogleSignin] DEVELOPER_ERROR (code 10) — Vérifiez que le client OAuth Android (package com.cauzon.app + SHA-1 du keystore EAS @cyprien45/cauzon) est bien enregistré dans le même projet Google Cloud que webClientId (843173177415-...).'
      );
      return {
        success: false,
        error:
          "Connexion Google temporairement indisponible sur cette version de l'application (configuration OAuth Android / SHA-1 à synchroniser).",
      };
    }

    const userMsg = error?.message?.toLowerCase().includes('network')
      ? 'Problème de connexion internet. Veuillez vérifier votre réseau.'
      : error?.message || 'Échec de la connexion avec Google. Veuillez réessayer.';
    return { success: false, error: userMsg };
  }
}

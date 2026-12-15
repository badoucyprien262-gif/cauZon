/**
 * Contrat commun d'authentification Google & identification plateforme appareil.
 * Metro résout automatiquement `auth.web.ts` sur Web/PWA et `auth.native.ts` sur APK/iOS.
 */
import { Platform } from 'react-native';

export type PlateformeAppareil = 'android' | 'ios' | 'web_desktop' | 'web_mobile';

export interface ParametresConnexionGooglePlateforme {
  customRedirectUrl?: string;
  googleWebClientId: string;
  onUserAuthenticated: (user: any) => Promise<void>;
  gererUrlRetour: (url: string) => Promise<boolean>;
  extraireParams: (url: string) => Record<string, string>;
}

export function completerSessionAuthInitiale(): void {}

export function obtenirUrlRedirectionOAuthPlateforme(customRedirect?: string): string {
  if (customRedirect) return customRedirect;
  if (Platform.OS === 'web' && typeof window !== 'undefined' && window.location?.origin) {
    return window.location.origin;
  }
  return 'https://app.cauzon.ci';
}

export function obtenirInfosPlateformeAppareil(): {
  deviceName: string;
  platform: PlateformeAppareil;
} {
  if (Platform.OS === 'android') {
    return { deviceName: 'Téléphone Android', platform: 'android' };
  }
  if (Platform.OS === 'ios') {
    return { deviceName: 'iPhone / iPad', platform: 'ios' };
  }
  return { deviceName: 'Navigateur Web', platform: 'web_desktop' };
}

export async function executerConnexionGooglePlateforme(
  _params: ParametresConnexionGooglePlateforme
): Promise<{ success: boolean; error?: string }> {
  return { success: false, error: 'Adaptateur authentification non initialisé.' };
}

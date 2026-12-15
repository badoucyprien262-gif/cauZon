/**
 * Contrat commun de détection réseau cauZon.
 * Metro résout automatiquement `network.web.ts` sur Web/PWA et `network.native.ts` sur APK/iOS.
 */
import { Platform } from 'react-native';

export type CallbackEtatReseau = (enLigne: boolean) => void;

export function estEnLigneInitial(): boolean {
  if (Platform.OS === 'web' && typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean') {
    return navigator.onLine;
  }
  return true;
}

export async function verifierConnexionReseauPlateforme(): Promise<boolean> {
  if (Platform.OS === 'web') {
    if (typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean') {
      return navigator.onLine;
    }
    return true;
  }
  return true;
}

export function abonnerEtatReseauPlateforme(onChange: CallbackEtatReseau): () => void {
  if (Platform.OS === 'web' && typeof window !== 'undefined') {
    const onOnline = () => onChange(true);
    const onOffline = () => onChange(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }
  return () => {};
}

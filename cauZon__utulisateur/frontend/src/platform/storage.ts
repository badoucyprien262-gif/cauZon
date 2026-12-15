/**
 * Contrat commun de stockage appareil / coffre PDF cloisonné par `userId`.
 * Metro résout automatiquement `storage.web.ts` sur Web/PWA et `storage.native.ts` sur APK/iOS.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

export async function obtenirEmpreinteAppareilPlateforme(): Promise<string> {
  try {
    const cached = await AsyncStorage.getItem('@cauzon_device_id_fallback');
    if (cached) return cached;
    const next = `device_${Date.now()}_${Math.random().toString(36).substring(2, 12)}`;
    await AsyncStorage.setItem('@cauzon_device_id_fallback', next);
    return next;
  } catch (_) {
    return 'cauzon-generic-device';
  }
}

export function lireCleLocaleSync(key: string): string | null {
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      return window.localStorage.getItem(key);
    } catch (_) {}
  }
  return null;
}

export function ecrireCleLocaleSync(key: string, value: string): void {
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(key, value);
    } catch (_) {}
  }
}

export function supprimerCleLocaleSync(key: string): void {
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.removeItem(key);
    } catch (_) {}
  }
}

export async function recupererPdfLocalPlateforme(
  _docId: string,
  _userId: string
): Promise<string | null> {
  return null;
}

export async function supprimerPdfLocalPlateforme(
  _docId: string,
  _userId?: string | null
): Promise<boolean> {
  return false;
}

export async function purgerPdfsLocauxPlateforme(_userId?: string | null): Promise<void> {}

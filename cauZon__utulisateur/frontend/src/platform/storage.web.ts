/**
 * Adaptateur stockage Web / PWA (PC, Android PWA, iOS Safari).
 * - Empreinte appareil persistée dans `window.localStorage` (`@cauzon_device_id_fallback`).
 * - Coffre PDF hors-ligne isolé par `userId` via IndexedDB (`gestionnaireCachePdf.ts`).
 * - Zéro import natif (`expo-file-system` / `expo-application`).
 */
import {
  recupererUrlBlobPdf,
  supprimerPdfLocal,
  purgerCachePdfUtilisateur,
} from '../services/gestionnaireCachePdf';

export async function obtenirEmpreinteAppareilPlateforme(): Promise<string> {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const existingWeb = window.localStorage.getItem('@cauzon_device_id_fallback');
      if (existingWeb) return existingWeb;
      const newWeb = `web_${Date.now()}_${Math.random().toString(36).substring(2, 12)}`;
      window.localStorage.setItem('@cauzon_device_id_fallback', newWeb);
      return newWeb;
    }
  } catch (_) {}
  return 'cauzon-generic-device';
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
  docId: string,
  userId: string
): Promise<string | null> {
  if (!docId || !userId) return null;
  return recupererUrlBlobPdf(docId, userId);
}

export async function supprimerPdfLocalPlateforme(
  docId: string,
  userId?: string | null
): Promise<boolean> {
  if (!docId) return false;
  return supprimerPdfLocal(docId, userId);
}

export async function purgerPdfsLocauxPlateforme(userId?: string | null): Promise<void> {
  await purgerCachePdfUtilisateur(userId);
}

import { verifierConnexionReseauPlateforme } from '../platform/network';

/**
 * Vérifie instantanément l'état de la connexion réseau via l'adaptateur plateforme :
 * - Web / PWA : navigator.onLine synchrone instantané (zéro NetInfo)
 * - Mobile natif : NetInfo.fetch() avec timeout de 500 ms
 */
export const verifierConnexionReseauRapide = async (): Promise<boolean> => {
  return verifierConnexionReseauPlateforme();
};

/**
 * Exécute une promesse avec un timeout strict pour éviter les blocages sur réseau instable.
 * En cas de timeout ou d'erreur, renvoie la valeur de repli (fallback).
 */
export const avecTimeoutSecurise = async <T>(
  promesse: Promise<T>,
  delaiMs: number,
  fallback: T
): Promise<T> => {
  let timer: any = null;
  try {
    const timeoutPromise = new Promise<T>((resolve) => {
      timer = setTimeout(() => {
        resolve(fallback);
      }, delaiMs);
    });

    const resultat = await Promise.race([promesse, timeoutPromise]);
    return resultat;
  } catch (_) {
    return fallback;
  } finally {
    if (timer) clearTimeout(timer);
  }
};

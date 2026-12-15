/**
 * Adaptateur réseau Web / PWA (PC, Android PWA, iOS Safari).
 * Zéro import `@react-native-community/netinfo` : utilise exclusivement `navigator.onLine`
 * et les événements natifs `window` `online` / `offline` (zéro faux hors-ligne).
 */
export type CallbackEtatReseau = (enLigne: boolean) => void;

export function estEnLigneInitial(): boolean {
  if (typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean') {
    return navigator.onLine;
  }
  return true;
}

export async function verifierConnexionReseauPlateforme(): Promise<boolean> {
  return estEnLigneInitial();
}

export function abonnerEtatReseauPlateforme(onChange: CallbackEtatReseau): () => void {
  if (typeof window === 'undefined') return () => {};
  const onOnline = () => onChange(true);
  const onOffline = () => onChange(false);
  window.addEventListener('online', onOnline);
  window.addEventListener('offline', onOffline);
  return () => {
    window.removeEventListener('online', onOnline);
    window.removeEventListener('offline', onOffline);
  };
}

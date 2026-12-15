/**
 * Adaptateur réseau Mobile Natif (APK Android / iOS).
 * Conserve le comportement natif éprouvé via `@react-native-community/netinfo`.
 */
import NetInfo from '@react-native-community/netinfo';

export type CallbackEtatReseau = (enLigne: boolean) => void;

export function estEnLigneInitial(): boolean {
  return true;
}

export async function verifierConnexionReseauPlateforme(): Promise<boolean> {
  try {
    const netState = await Promise.race([
      NetInfo.fetch(),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 500)),
    ]);
    if (!netState) return true;
    return netState.isConnected !== false && netState.isInternetReachable !== false;
  } catch (_) {
    return true;
  }
}

export function abonnerEtatReseauPlateforme(onChange: CallbackEtatReseau): () => void {
  try {
    return NetInfo.addEventListener((state) => {
      const enLigne = state.isConnected !== false && state.isInternetReachable !== false;
      onChange(enLigne);
    });
  } catch (_) {
    return () => {};
  }
}

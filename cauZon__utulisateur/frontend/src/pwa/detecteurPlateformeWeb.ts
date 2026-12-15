/**
 * Détecteur unique d'environnement client Web / PWA cauZon :
 * - 'desktop' : PC Windows, macOS, Linux
 * - 'android' : Smartphones / tablettes Android (navigateur + PWA)
 * - 'ios'     : iPhone / iPad / iPadOS (Safari + PWA standalone)
 */
export type PlateformeClientWeb = 'desktop' | 'ios' | 'android';

export function estSafariIos(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const platform = (navigator as any).userAgentData?.platform || navigator.platform || '';
  return (
    /iPhone|iPod|iPad/i.test(ua) ||
    ((/Macintosh|MacIntel/i.test(platform) || /Macintosh/i.test(ua)) &&
      typeof navigator.maxTouchPoints === 'number' &&
      navigator.maxTouchPoints > 1)
  );
}

export function estPwaStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const matchMediaStandalone = window.matchMedia?.('(display-mode: standalone)')?.matches;
    const navigatorStandalone = (window.navigator as any)?.standalone === true;
    const estAndroidApp =
      typeof document !== 'undefined' && document.referrer.includes('android-app://');
    return Boolean(matchMediaStandalone || navigatorStandalone || estAndroidApp);
  } catch {
    return false;
  }
}

export function detecterPlateformeClient(): PlateformeClientWeb {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return 'desktop';
  }

  if (estSafariIos()) return 'ios';

  const ua = navigator.userAgent || '';
  if (/Android/i.test(ua)) return 'android';

  if (
    window.innerWidth < 768 &&
    typeof navigator.maxTouchPoints === 'number' &&
    navigator.maxTouchPoints > 0
  ) {
    return 'android';
  }

  return 'desktop';
}

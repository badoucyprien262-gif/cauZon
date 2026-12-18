/**
 * ==============================================================================
 * ⌨️ cauZon — Gestionnaire Clavier Virtuel PWA Mobile (Android PWA & iOS Safari)
 * Fichier : src/pwa/clavierVirtuelPwa.ts
 *
 * - S'appuie sur `window.visualViewport` (`resize` / `scroll`) + `focusin` / `focusout`.
 * - Totalement inactif sur PC Desktop (zéro impact sur les écrans larges non tactiles).
 * - Calcule la hauteur réelle du clavier virtuel, expose `--cauzon-kb-inset` et la
 *   classe `body.cauzon-kb-open`, fait défiler le champ focalisé dans la zone visible,
 *   et repositionne proprement la fenêtre à la fermeture du clavier (y compris iOS Safari).
 * ==============================================================================
 */

import { detecterPlateformeClient, estSafariIos } from './detecteurPlateformeWeb';

type EcouteurHauteurClavier = (hauteurPx: number) => void;

const ecouteurs = new Set<EcouteurHauteurClavier>();
let hauteurCourantePx = 0;
let initialise = false;
let hauteurBaseFenetre = 0;

function estChampSaisie(el: EventTarget | null): el is HTMLElement {
  if (!el || typeof HTMLElement === 'undefined' || !(el instanceof HTMLElement)) return false;
  const tag = el.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    const inputType = (el as HTMLInputElement).type?.toLowerCase?.() || '';
    if (
      tag === 'INPUT' &&
      ['checkbox', 'radio', 'file', 'button', 'submit', 'reset', 'range', 'color'].includes(inputType)
    ) {
      return false;
    }
    return true;
  }
  return Boolean(el.isContentEditable);
}

function estMobileWebTactile(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  const plat = detecterPlateformeClient();
  return plat === 'ios' || plat === 'android';
}

function notifier(nextPx: number) {
  const clamped = Math.max(0, Math.min(Math.round(nextPx), 520));
  if (clamped === hauteurCourantePx) return;
  hauteurCourantePx = clamped;

  if (typeof document !== 'undefined') {
    try {
      document.documentElement.style.setProperty('--cauzon-kb-inset', `${clamped}px`);
      if (clamped > 0) {
        document.body.classList.add('cauzon-kb-open');
      } else {
        document.body.classList.remove('cauzon-kb-open');
      }
    } catch (_) {}
  }

  ecouteurs.forEach((cb) => {
    try {
      cb(clamped);
    } catch (_) {}
  });
}

function faireDefilerChampDansZoneVisible(el: HTMLElement | null) {
  if (!el || typeof window === 'undefined') return;
  try {
    const vv = window.visualViewport;
    const rect = el.getBoundingClientRect();
    const visibleTop = (vv?.offsetTop ?? 0) + 16;
    const visibleBottom = (vv ? vv.offsetTop + vv.height : window.innerHeight) - 20;

    if (rect.bottom > visibleBottom || rect.top < visibleTop) {
      el.scrollIntoView({
        behavior: 'smooth',
        block: 'center',
        inline: 'nearest',
      });
    }
  } catch (_) {
    try {
      el.scrollIntoView(false);
    } catch (__) {}
  }
}

export function obtenirHauteurClavierPwa(): number {
  return hauteurCourantePx;
}

export function abonnerHauteurClavierPwa(cb: EcouteurHauteurClavier): () => void {
  ecouteurs.add(cb);
  cb(hauteurCourantePx);
  return () => {
    ecouteurs.delete(cb);
  };
}

/**
 * Initialise l'écoute `visualViewport` une seule fois au montage global sur Web.
 * Sans effet sur PC Desktop ou hors navigateur.
 */
export function initialiserGestionnaireClavierPwa(): () => void {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return () => {};
  }
  if (!estMobileWebTactile()) {
    return () => {};
  }
  if (initialise) {
    return () => {};
  }
  initialise = true;
  hauteurBaseFenetre = window.innerHeight || 0;

  let timerScroll1: ReturnType<typeof setTimeout> | null = null;
  let timerScroll2: ReturnType<typeof setTimeout> | null = null;
  let timerBlurReset: ReturnType<typeof setTimeout> | null = null;

  const recalculerDepuisViewport = () => {
    const vv = window.visualViewport;
    const innerH = window.innerHeight || hauteurBaseFenetre;
    if (innerH > hauteurBaseFenetre && !estChampSaisie(document.activeElement)) {
      hauteurBaseFenetre = innerH;
    }

    if (!vv) {
      if (!estChampSaisie(document.activeElement)) notifier(0);
      return;
    }

    const diffInner = innerH - vv.height - vv.offsetTop;
    const diffBase = hauteurBaseFenetre - vv.height;
    const rawInset = Math.max(diffInner, estChampSaisie(document.activeElement) ? diffBase : 0);

    // Seuil > 95 px pour ignorer l'apparition/disparition de la barre d'adresse navigateur
    if (rawInset > 95) {
      notifier(rawInset);
      if (estChampSaisie(document.activeElement)) {
        faireDefilerChampDansZoneVisible(document.activeElement);
      }
    } else {
      notifier(0);
    }
  };

  const onFocusIn = (ev: FocusEvent) => {
    if (timerBlurReset) {
      clearTimeout(timerBlurReset);
      timerBlurReset = null;
    }
    if (!estChampSaisie(ev.target)) return;
    const targetEl = ev.target;

    if (timerScroll1) clearTimeout(timerScroll1);
    if (timerScroll2) clearTimeout(timerScroll2);
    timerScroll1 = setTimeout(() => {
      recalculerDepuisViewport();
      faireDefilerChampDansZoneVisible(targetEl);
    }, 140);
    timerScroll2 = setTimeout(() => {
      recalculerDepuisViewport();
      faireDefilerChampDansZoneVisible(targetEl);
    }, 340);
  };

  const onFocusOut = () => {
    if (timerBlurReset) clearTimeout(timerBlurReset);
    timerBlurReset = setTimeout(() => {
      if (!estChampSaisie(document.activeElement)) {
        notifier(0);
        // Corrige le léger décalage vertical parfois laissé par iOS Safari après fermeture du clavier
        if (estSafariIos()) {
          try {
            window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
          } catch (_) {}
        }
      }
    }, 120);
  };

  const onOrientationChange = () => {
    setTimeout(() => {
      hauteurBaseFenetre = window.innerHeight || hauteurBaseFenetre;
      recalculerDepuisViewport();
    }, 250);
  };

  const vv = window.visualViewport;
  vv?.addEventListener('resize', recalculerDepuisViewport);
  vv?.addEventListener('scroll', recalculerDepuisViewport);
  window.addEventListener('resize', recalculerDepuisViewport);
  window.addEventListener('orientationchange', onOrientationChange);
  document.addEventListener('focusin', onFocusIn, true);
  document.addEventListener('focusout', onFocusOut, true);

  return () => {
    initialise = false;
    if (timerScroll1) clearTimeout(timerScroll1);
    if (timerScroll2) clearTimeout(timerScroll2);
    if (timerBlurReset) clearTimeout(timerBlurReset);
    vv?.removeEventListener('resize', recalculerDepuisViewport);
    vv?.removeEventListener('scroll', recalculerDepuisViewport);
    window.removeEventListener('resize', recalculerDepuisViewport);
    window.removeEventListener('orientationchange', onOrientationChange);
    document.removeEventListener('focusin', onFocusIn, true);
    document.removeEventListener('focusout', onFocusOut, true);
    notifier(0);
  };
}

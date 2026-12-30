// ==============================================================================
// 🛡️ cauZon — Protection Anti-Capture Ciblée (PDF & Consultation de Documents)
// Fichier : src/hooks/useProtectionCaptureEcran.ts
//
// - Active FLAG_SECURE (Android) / blocage capture (iOS) UNIQUEMENT lorsque
//   le lecteur PDF ou la modale de consultation de résultat PDF est monté/actif.
// - Retire proprement la protection au démontage et au blur afin que l'accueil,
//   le fil d'actualité et la navigation générale autorisent les captures d'écran.
// ==============================================================================

import { useEffect, useCallback } from 'react';
import { Platform } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import * as ScreenCapture from 'expo-screen-capture';

const clesActives = new Set<string>();

function activerProtectionCapture(cle: string): void {
  if (Platform.OS === 'web') return;
  clesActives.add(cle);
  try {
    ScreenCapture.preventScreenCaptureAsync(cle).catch(() => {});
  } catch (_) {}
}

function desactiverProtectionCapture(cle: string): void {
  if (Platform.OS === 'web') return;
  clesActives.delete(cle);
  try {
    ScreenCapture.allowScreenCaptureAsync(cle).catch(() => {});
    if (clesActives.size === 0) {
      ScreenCapture.allowScreenCaptureAsync().catch(() => {});
    }
  } catch (_) {}
}

/**
 * Réinitialise explicitement l'autorisation de capture au démarrage de l'app
 * (navigation générale, accueil et fil d'actualité libres).
 */
export function autoriserCaptureNavigationGenerale(): void {
  if (Platform.OS === 'web') return;
  if (clesActives.size > 0) return;
  try {
    ScreenCapture.allowScreenCaptureAsync().catch(() => {});
  } catch (_) {}
}

/**
 * Active la protection anti-capture tant que le composant/modale est monté et `actif === true`,
 * puis la désactive proprement au démontage ou quand `actif` repasse à `false`.
 */
export function useProtectionCaptureEcran(actif: boolean, cle: string): void {
  useEffect(() => {
    if (!actif || Platform.OS === 'web') return;
    activerProtectionCapture(cle);
    return () => {
      desactiverProtectionCapture(cle);
    };
  }, [actif, cle]);
}

/**
 * Variante liée au cycle focus/blur React Navigation (écrans de lecture PDF).
 * Active la protection au focus et la désactive proprement au blur ou au démontage.
 */
export function useProtectionCaptureEcranFocus(cle: string, actif = true): void {
  useFocusEffect(
    useCallback(() => {
      if (!actif || Platform.OS === 'web') return;
      activerProtectionCapture(cle);
      return () => {
        desactiverProtectionCapture(cle);
      };
    }, [cle, actif])
  );
}

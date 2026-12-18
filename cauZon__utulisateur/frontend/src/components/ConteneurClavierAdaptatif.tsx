/**
 * ==============================================================================
 * ⌨️ cauZon — Conteneur & Hook Unifié d'Adaptation au Clavier Virtuel (APK + PWA)
 * Fichier : src/components/ConteneurClavierAdaptatif.tsx
 *
 * - Sur APK Android : suit la hauteur réelle du clavier (`Keyboard` events) et
 *   applique un `paddingBottom` dynamique fiable y compris à l'intérieur des `<Modal>`
 *   Android (où `adjustResize` ne redimensionne pas toujours la fenêtre Dialog).
 * - Sur iOS natif : `KeyboardAvoidingView` (`behavior="padding"`).
 * - Sur PWA Mobile (Android PWA & iOS Safari) : suit `visualViewport` via
 *   `src/pwa/clavierVirtuelPwa.ts` pour remonter la modale au-dessus du clavier
 *   et la replacer proprement à la fermeture.
 * - Sur PC Desktop : hauteur toujours 0 (zéro décalage, layout 100 % inchangé).
 * ==============================================================================
 */

import React, { useEffect, useState } from 'react';
import {
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  StyleProp,
  ViewStyle,
} from 'react-native';
import {
  abonnerHauteurClavierPwa,
  obtenirHauteurClavierPwa,
} from '../pwa/clavierVirtuelPwa';

/**
 * Retourne la hauteur actuelle du clavier virtuel en pixels :
 * - Web/PWA mobile : calculée en direct via `visualViewport` (0 sur PC Desktop).
 * - Mobile natif (Android/iOS) : calculée via `Keyboard.addListener`.
 */
export function useHauteurClavier(): number {
  const [hauteur, setHauteur] = useState<number>(() =>
    Platform.OS === 'web' ? obtenirHauteurClavierPwa() : 0
  );

  useEffect(() => {
    if (Platform.OS === 'web') {
      return abonnerHauteurClavierPwa(setHauteur);
    }

    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';

    const subShow = Keyboard.addListener(showEvent, (evt) => {
      const h = Math.max(0, Math.round(evt?.endCoordinates?.height || 0));
      setHauteur(h);
    });
    const subHide = Keyboard.addListener(hideEvent, () => {
      setHauteur(0);
    });

    return () => {
      subShow.remove();
      subHide.remove();
    };
  }, []);

  return hauteur;
}

interface ConteneurClavierAdaptatifProps {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  /** Décalage supplémentaire facultatif (ex. en-tête fixe sur iOS natif) */
  keyboardVerticalOffset?: number;
  /** Désactive le padding bas dynamique si déjà géré par l'enfant */
  desactiverPaddingBas?: boolean;
}

export default function ConteneurClavierAdaptatif({
  children,
  style,
  keyboardVerticalOffset = 0,
  desactiverPaddingBas = false,
}: ConteneurClavierAdaptatifProps) {
  const hauteurClavier = useHauteurClavier();

  // Sur iOS natif, KeyboardAvoidingView("padding") gère déjà l'animation native synchronisée.
  // Sur Android natif (surtout dans <Modal>) et PWA mobile (visualViewport), le paddingBottom dynamique
  // garantit que la modale / zone de saisie remonte toujours au-dessus du clavier.
  const paddingBasDynamique =
    desactiverPaddingBas || Platform.OS === 'ios' ? 0 : hauteurClavier;

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      keyboardVerticalOffset={keyboardVerticalOffset}
      style={[
        { flex: 1 },
        style,
        paddingBasDynamique > 0 ? { paddingBottom: paddingBasDynamique } : null,
      ]}
    >
      {children}
    </KeyboardAvoidingView>
  );
}

import React, { useEffect, useRef, useState, useCallback } from 'react';
import { View, Text, StyleSheet, Animated, Platform, Easing } from 'react-native';
import * as ExpoSplashScreen from 'expo-splash-screen';

// ─────────────────────────────────────────────────────────────────────────────
// Séquence d'ouverture strictement déterministe (zéro timer concurrent) :
//   1. Premier rendu peint (onLayout + rAF) -> masquage sans flash du splash natif
//   2. Écriture progressive des 6 lettres `c a u Z o n` (stagger 95 ms, 460 ms/lettre)
//      + révélation douce du sous-titre `EXCELLENCE ACADÉMIQUE`
//   3. Court palier de lecture (120 ms)
//   4. Agrandissement final lisible GPU centré (scale 1 -> 1.12 sur 360 ms,
//      zéro changement de dimensions de conteneur)
//   5. Dès que (agrandissement terminé ET appReady === true) :
//      fondu fluide de l'overlay (opacity 1 -> 0 sur 280 ms) -> callback `onAnimationFinish`
//      uniquement lorsque l'opacité atteint 0 (démontage sans aucun micro-saut).
// ─────────────────────────────────────────────────────────────────────────────

interface Props {
  /** Appelé uniquement après fin complète du fondu (opacity === 0) pour démonter le splash. */
  onAnimationFinish: () => void;
  /** Données/auth prêtes — déclenche le fondu dès que l'agrandissement final est achevé. */
  appReady?: boolean;
}

const LETTERS = ['c', 'a', 'u', 'Z', 'o', 'n'] as const;

let _nativeHideCalled = false;
function masquerSplashNatif(): void {
  if (_nativeHideCalled || Platform.OS === 'web') return;
  _nativeHideCalled = true;
  ExpoSplashScreen.hideAsync().catch(() => {});
}

function prefereMouvementReduitWeb(): boolean {
  if (Platform.OS !== 'web' || typeof window === 'undefined' || !window.matchMedia) {
    return false;
  }
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch (_) {
    return false;
  }
}

export default function SplashScreenCauzon({ onAnimationFinish, appReady = false }: Props) {
  const useNative = Platform.OS !== 'web';
  const reducedMotion = useRef(prefereMouvementReduitWeb()).current;

  const [scaleFinished, setScaleFinished] = useState(false);
  const [isFadingOut, setIsFadingOut] = useState(false);

  // Valeurs animées GPU-only (opacity + transform uniquement, zéro layout shift)
  const letterAnims = useRef(
    LETTERS.map(() => ({
      opacity: new Animated.Value(reducedMotion ? 1 : 0),
      translateY: new Animated.Value(reducedMotion ? 0 : 12),
      scale: new Animated.Value(reducedMotion ? 1 : 0.78),
    }))
  ).current;

  const subtitleOpacity = useRef(new Animated.Value(reducedMotion ? 1 : 0)).current;
  const logoZoomScale = useRef(new Animated.Value(1)).current;
  const overlayOpacity = useRef(new Animated.Value(1)).current;

  const unmountedRef = useRef(false);
  const fadeStartedRef = useRef(false);
  const finishCalledRef = useRef(false);
  const onFinishRef = useRef(onAnimationFinish);
  onFinishRef.current = onAnimationFinish;

  // ─── Masquage du splash natif après peinture du premier frame React ──────
  const handleRootLayout = useCallback(() => {
    if (Platform.OS === 'web' || _nativeHideCalled) return;
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        masquerSplashNatif();
      });
    });
  }, []);

  // Repli si onLayout ne s'est pas déclenché immédiatement
  useEffect(() => {
    let raf1 = 0;
    let raf2 = 0;
    if (Platform.OS !== 'web') {
      raf1 = requestAnimationFrame(() => {
        raf2 = requestAnimationFrame(() => {
          masquerSplashNatif();
        });
      });
    }
    return () => {
      unmountedRef.current = true;
      if (raf1) cancelAnimationFrame(raf1);
      if (raf2) cancelAnimationFrame(raf2);
    };
  }, []);

  // ─── Phases 1 & 2 : Écriture progressive -> palier -> agrandissement GPU ──
  useEffect(() => {
    let cancelled = false;

    if (reducedMotion) {
      setScaleFinished(true);
      return;
    }

    const EASING_PREMIUM = Easing.bezier(0.22, 1, 0.36, 1);
    const DUREE_LETTRE_MS = 460;
    const STAGGER_MS = 95;

    const ecritureLettres = Animated.stagger(
      STAGGER_MS,
      letterAnims.map((anim) =>
        Animated.parallel([
          Animated.timing(anim.opacity, {
            toValue: 1,
            duration: DUREE_LETTRE_MS,
            easing: EASING_PREMIUM,
            useNativeDriver: useNative,
          }),
          Animated.timing(anim.translateY, {
            toValue: 0,
            duration: DUREE_LETTRE_MS,
            easing: EASING_PREMIUM,
            useNativeDriver: useNative,
          }),
          Animated.timing(anim.scale, {
            toValue: 1,
            duration: DUREE_LETTRE_MS,
            easing: Easing.out(Easing.cubic),
            useNativeDriver: useNative,
          }),
        ])
      )
    );

    // Sous-titre révélé proprement dès que le mot complet finit de s'écrire
    const apparitionSousTitre = Animated.timing(subtitleOpacity, {
      toValue: 1,
      duration: 240,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: useNative,
    });

    // Agrandissement final lisible sur transformation GPU centrée (1 -> 1.12)
    const agrandissementFinal = Animated.timing(logoZoomScale, {
      toValue: 1.12,
      duration: 360,
      easing: EASING_PREMIUM,
      useNativeDriver: useNative,
    });

    const sequencePrincipale = Animated.sequence([
      Animated.delay(80),
      ecritureLettres,
      apparitionSousTitre,
      Animated.delay(120),
      agrandissementFinal,
    ]);

    let rafStart = 0;
    rafStart = requestAnimationFrame(() => {
      if (cancelled || unmountedRef.current) return;
      sequencePrincipale.start(({ finished }) => {
        if (finished && !cancelled && !unmountedRef.current) {
          setScaleFinished(true);
        }
      });
    });

    return () => {
      cancelled = true;
      if (rafStart) cancelAnimationFrame(rafStart);
      sequencePrincipale.stop();
    };
  }, [letterAnims, logoZoomScale, reducedMotion, subtitleOpacity, useNative]);

  // ─── Phase 3 : Fondu & révélation de l'accueil sur callback de fin ───────
  // Ne démarre JAMAIS avant la fin réelle de l'agrandissement final ET appReady.
  useEffect(() => {
    if (!appReady || !scaleFinished || fadeStartedRef.current) return;
    let cancelled = false;
    fadeStartedRef.current = true;
    setIsFadingOut(true);

    const terminerProprement = () => {
      if (cancelled || unmountedRef.current || finishCalledRef.current) return;
      finishCalledRef.current = true;
      onFinishRef.current();
    };

    if (reducedMotion) {
      overlayOpacity.setValue(0);
      terminerProprement();
      return;
    }

    const fadeOut = Animated.timing(overlayOpacity, {
      toValue: 0,
      duration: 280,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: useNative,
    });

    fadeOut.start(({ finished }) => {
      if (finished) {
        terminerProprement();
      }
    });

    return () => {
      cancelled = true;
      fadeOut.stop();
      if (!finishCalledRef.current) {
        fadeStartedRef.current = false;
      }
    };
  }, [appReady, overlayOpacity, reducedMotion, scaleFinished, useNative]);

  return (
    <Animated.View
      onLayout={handleRootLayout}
      pointerEvents={isFadingOut ? 'none' : 'auto'}
      style={[
        styles.container,
        { opacity: overlayOpacity },
        Platform.OS === 'web' &&
          ({
            position: 'fixed',
            inset: 0,
            willChange: 'opacity',
            backfaceVisibility: 'hidden',
            WebkitBackfaceVisibility: 'hidden',
            contain: 'layout paint style',
          } as any),
      ]}
    >
      {/* Halo d'ambiance blanc subtil */}
      <View style={styles.ambientHalo} pointerEvents="none" />

      {/* Conteneur animé du Logo cauZon : transformation GPU centrée pure */}
      <Animated.View
        style={[
          styles.logoContainer,
          { transform: [{ scale: logoZoomScale }] },
          Platform.OS === 'web' &&
            ({
              transformOrigin: 'center center',
              willChange: 'transform',
              backfaceVisibility: 'hidden',
              WebkitBackfaceVisibility: 'hidden',
            } as any),
        ]}
      >
        <View style={styles.lettersRow}>
          {LETTERS.map((letter, index) => {
            const anim = letterAnims[index];
            const isSpecialZ = letter === 'Z';

            return (
              <Animated.Text
                key={letter + index}
                style={[
                  styles.letter,
                  isSpecialZ && styles.letterZ,
                  {
                    opacity: anim.opacity,
                    transform: [
                      { translateY: anim.translateY },
                      { scale: anim.scale },
                    ],
                  },
                  Platform.OS === 'web' &&
                    ({
                      transformOrigin: 'center center',
                      willChange: 'transform, opacity',
                    } as any),
                ]}
              >
                {letter}
              </Animated.Text>
            );
          })}
        </View>

        {/* Sous-titre institutionnel cauZon révélé en fin d'écriture */}
        <Animated.View style={[styles.subtitleContainer, { opacity: subtitleOpacity }]}>
          <Text style={styles.subtitleText}>EXCELLENCE ACADÉMIQUE</Text>
        </Animated.View>
      </Animated.View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  container: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    width: '100%',
    height: '100%',
    overflow: 'hidden',
    backgroundColor: '#7F011F', // Bordeaux officiel cauZon
    justifyContent: 'center',
    alignItems: 'center',
    zIndex: 100000,
    elevation: 100,
  },
  ambientHalo: {
    position: 'absolute',
    width: 320,
    height: 320,
    borderRadius: 160,
    backgroundColor: 'rgba(255, 255, 255, 0.12)',
  },
  logoContainer: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  lettersRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
  },
  letter: {
    color: '#FFFFFF',
    fontSize: Platform.OS === 'web' ? 96 : 82,
    fontWeight: '900',
    letterSpacing: -1.5,
    includeFontPadding: false,
    textShadowColor: 'rgba(0, 0, 0, 0.35)',
    textShadowOffset: { width: 0, height: 4 },
    textShadowRadius: 16,
  },
  letterZ: {
    letterSpacing: -1,
  },
  subtitleContainer: {
    marginTop: 14,
    paddingHorizontal: 14,
    paddingVertical: 4,
    borderRadius: 12,
    backgroundColor: 'rgba(0, 0, 0, 0.15)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.12)',
  },
  subtitleText: {
    fontSize: 11,
    fontWeight: '700',
    color: 'rgba(255, 255, 255, 0.9)',
    letterSpacing: 2.2,
  },
});

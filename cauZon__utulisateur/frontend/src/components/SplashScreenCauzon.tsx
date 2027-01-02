import React, { useEffect, useRef, useState, useCallback } from 'react';
import { View, Text, StyleSheet, Animated, Platform, Easing } from 'react-native';
import * as ExpoSplashScreen from 'expo-splash-screen';

// ─────────────────────────────────────────────────────────────────────────────
// Cahier des charges ouverture cauZon (Expo / RN Animated / PWA — zéro Reanimated) :
//   - Fond officiel `#7E001F`, texte blanc `#FFFFFF`
//   - Accueil déjà monté derrière dès le départ (`App.tsx`)
//   - Police du logo prête avant affichage (`document.fonts.ready` borné 250 ms sur Web)
//   - Synchronisation `preventAutoHideAsync` / `hideAsync` sur le 1er frame peint (onLayout + rAF)
//   - Séparation stricte des nœuds animés (ZÉRO double pilotage sur un même nœud) :
//       * `overlayContainer` -> opacity uniquement (fondu final 1 -> 0)
//       * `wordZoomWrapper`  -> transform.scale uniquement (zoom d'ouverture centré GPU 1 -> 1.14)
//       * `letterWrapper[i]` -> entrée individuelle de chaque lettre (opacity + translateY + scale)
//       * `subtitleWrapper`  -> opacity uniquement
//   - Enchaînement strict : écriture complète -> zoom d'ouverture lisible -> fondu -> démontage
//   - Secours absolu max 6 s (6 000 ms) si l'accueil tarde ou si l'onglet/OS suspend l'animation
// ─────────────────────────────────────────────────────────────────────────────

interface Props {
  /** Appelé uniquement à la fin réelle du fondu (opacity === 0) pour démonter l'overlay. */
  onAnimationFinish: () => void;
  /** Signal prêt de l'accueil — autorise la séquence d'ouverture (zoom + fondu) dès la fin d'écriture. */
  appReady?: boolean;
}

const LETTERS = ['c', 'a', 'u', 'Z', 'o', 'n'] as const;
const COULEUR_FOND_SPLASH = '#7E001F';
const SECOURS_MAX_MS = 6000;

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

  const [fontsReady, setFontsReady] = useState<boolean>(Platform.OS !== 'web');
  const [writingFinished, setWritingFinished] = useState<boolean>(false);
  const [forceExitByTimeout, setForceExitByTimeout] = useState<boolean>(false);
  const [isFadingOut, setIsFadingOut] = useState<boolean>(false);

  // Nœud 3 : entrées individuelles des lettres (terminées avant le zoom global)
  const letterAnims = useRef(
    LETTERS.map(() => ({
      opacity: new Animated.Value(reducedMotion ? 1 : 0),
      translateY: new Animated.Value(reducedMotion ? 0 : 12),
      scale: new Animated.Value(reducedMotion ? 1 : 0.78),
    }))
  ).current;

  // Nœud 4 : opacité seule du sous-titre
  const subtitleOpacity = useRef(new Animated.Value(reducedMotion ? 1 : 0)).current;
  // Nœud 2 : zoom centré GPU seul du mot "cauZon"
  const logoZoomScale = useRef(new Animated.Value(1)).current;
  // Nœud 1 : opacité seule de l'overlay complet
  const overlayOpacity = useRef(new Animated.Value(1)).current;

  const unmountedRef = useRef(false);
  const openingStartedRef = useRef(false);
  const finishCalledRef = useRef(false);
  const firstFramePaintedRef = useRef(false);
  const onFinishRef = useRef(onAnimationFinish);
  onFinishRef.current = onAnimationFinish;

  const terminerProprement = useCallback(() => {
    if (unmountedRef.current || finishCalledRef.current) return;
    finishCalledRef.current = true;
    masquerSplashNatif();
    onFinishRef.current();
  }, []);

  // ─── 1. Attente police prête avant affichage sur Web (max 250 ms) ────────
  useEffect(() => {
    unmountedRef.current = false;

    if (Platform.OS !== 'web') {
      setFontsReady(true);
      return () => {
        unmountedRef.current = true;
      };
    }

    let cancelled = false;
    const docFonts = typeof document !== 'undefined' ? (document as any).fonts : null;

    if (!docFonts || !docFonts.ready) {
      setFontsReady(true);
      return () => {
        cancelled = true;
        unmountedRef.current = true;
      };
    }

    const timerPolice = setTimeout(() => {
      if (!cancelled && !unmountedRef.current) {
        setFontsReady(true);
      }
    }, 250);

    Promise.resolve(docFonts.ready)
      .catch(() => {})
      .finally(() => {
        clearTimeout(timerPolice);
        if (!cancelled && !unmountedRef.current) {
          setFontsReady(true);
        }
      });

    return () => {
      cancelled = true;
      unmountedRef.current = true;
      clearTimeout(timerPolice);
    };
  }, []);

  // ─── 2. Synchronisation `hideAsync` sur le premier frame réellement peint ─
  const declencherMasquageSplashNatif = useCallback(() => {
    if (Platform.OS === 'web' || firstFramePaintedRef.current) return;
    firstFramePaintedRef.current = true;
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        masquerSplashNatif();
      });
    });
  }, []);

  const handleRootLayout = useCallback(() => {
    if (fontsReady) {
      declencherMasquageSplashNatif();
    }
  }, [declencherMasquageSplashNatif, fontsReady]);

  useEffect(() => {
    if (!fontsReady || Platform.OS === 'web') return;
    declencherMasquageSplashNatif();
  }, [declencherMasquageSplashNatif, fontsReady]);

  // ─── 3. Secours absolu max 6 s (ne coupe jamais l'animation nominale ~1,9 s) ─
  useEffect(() => {
    let timerForceDirect: ReturnType<typeof setTimeout> | null = null;
    const timerSecours = setTimeout(() => {
      if (unmountedRef.current || finishCalledRef.current) return;
      if (openingStartedRef.current) {
        // Une animation d'ouverture déjà lancée a été suspendue par l'OS/onglet -> sortie directe
        terminerProprement();
        return;
      }
      setWritingFinished(true);
      setForceExitByTimeout(true);
      timerForceDirect = setTimeout(() => {
        terminerProprement();
      }, 900);
    }, SECOURS_MAX_MS);

    return () => {
      clearTimeout(timerSecours);
      if (timerForceDirect) clearTimeout(timerForceDirect);
    };
  }, [terminerProprement]);

  // ─── 4. Phase A : Écriture progressive des 6 lettres + sous-titre ────────
  useEffect(() => {
    if (!fontsReady) return;

    if (reducedMotion) {
      setWritingFinished(true);
      return;
    }

    let cancelled = false;
    const EASING_PREMIUM = Easing.bezier(0.22, 1, 0.36, 1);
    const DUREE_LETTRE_MS = 440;
    const STAGGER_MS = 90;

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

    const apparitionSousTitre = Animated.timing(subtitleOpacity, {
      toValue: 1,
      duration: 240,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: useNative,
    });

    const sequenceEcriture = Animated.sequence([
      Animated.delay(70),
      ecritureLettres,
      apparitionSousTitre,
      Animated.delay(110),
    ]);

    let rafStart = 0;
    rafStart = requestAnimationFrame(() => {
      if (cancelled || unmountedRef.current) return;
      sequenceEcriture.start(({ finished }) => {
        if (finished && !cancelled && !unmountedRef.current) {
          setWritingFinished(true);
        }
      });
    });

    return () => {
      cancelled = true;
      if (rafStart) cancelAnimationFrame(rafStart);
      sequenceEcriture.stop();
    };
  }, [fontsReady, letterAnims, reducedMotion, subtitleOpacity, useNative]);

  // ─── 5. Phase B -> C : Zoom d'ouverture centré GPU puis fondu de l'overlay ─
  // Démarre UNIQUEMENT après la fin réelle de l'écriture ET (appReady || secours 6 s).
  useEffect(() => {
    const pretPourOuverture = writingFinished && (appReady || forceExitByTimeout);
    if (!pretPourOuverture || openingStartedRef.current) return;

    let cancelled = false;
    openingStartedRef.current = true;

    if (reducedMotion) {
      setIsFadingOut(true);
      overlayOpacity.setValue(0);
      terminerProprement();
      return;
    }

    const EASING_ZOOM = Easing.bezier(0.22, 1, 0.36, 1);
    const zoomOuverture = Animated.timing(logoZoomScale, {
      toValue: 1.14,
      duration: 340,
      easing: EASING_ZOOM,
      useNativeDriver: useNative,
    });

    const fonduSortie = Animated.timing(overlayOpacity, {
      toValue: 0,
      duration: 280,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: useNative,
    });

    zoomOuverture.start(({ finished }) => {
      if (cancelled || unmountedRef.current) return;
      if (!finished) {
        terminerProprement();
        return;
      }

      // Libérer les interactions sur l'accueil dès le début du fondu tout en gardant l'overlay au-dessus de la nav PWA
      setIsFadingOut(true);

      fonduSortie.start(() => {
        if (!cancelled) {
          terminerProprement();
        }
      });
    });

    return () => {
      cancelled = true;
      zoomOuverture.stop();
      fonduSortie.stop();
      if (!finishCalledRef.current) {
        openingStartedRef.current = false;
      }
    };
  }, [
    appReady,
    forceExitByTimeout,
    logoZoomScale,
    overlayOpacity,
    reducedMotion,
    terminerProprement,
    useNative,
    writingFinished,
  ]);

  return (
    <Animated.View
      nativeID="cauzon-splash-overlay"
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
      {/* Halo d'ambiance subtil */}
      <View style={styles.ambientHalo} pointerEvents="none" />

      {/* Nœud 2 : Zoom centré GPU exclusif (aucun pilotage d'opacité ni de dimensions) */}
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
              /* Nœud 3 : Entrée individuelle lettre isolée sur wrapper dédié */
              <Animated.View
                key={letter + index}
                style={[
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
                <Text style={[styles.letter, isSpecialZ && styles.letterZ]}>
                  {letter}
                </Text>
              </Animated.View>
            );
          })}
        </View>

        {/* Nœud 4 : Sous-titre institutionnel révélé en fin d'écriture */}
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
    backgroundColor: COULEUR_FOND_SPLASH, // #7E001F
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
    backgroundColor: 'rgba(255, 255, 255, 0.11)',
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
    backgroundColor: 'rgba(0, 0, 0, 0.16)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.14)',
  },
  subtitleText: {
    fontSize: 11,
    fontWeight: '700',
    color: 'rgba(255, 255, 255, 0.92)',
    letterSpacing: 2.2,
  },
});

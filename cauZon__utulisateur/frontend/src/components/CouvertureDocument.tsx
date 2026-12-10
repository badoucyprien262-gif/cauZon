import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  StyleSheet,
  View,
  Image,
  Platform,
  AppState,
  StyleProp,
  ViewStyle,
} from 'react-native';
import {
  normaliserUrlCouverture,
  estCouvertureDejaChargeeSync,
  obtenirUriCouvertureCacheSync,
  marquerCouvertureChargee,
  resoudreCouverturePersistante,
  invaliderCouvertureLocaleSiCorrompue,
} from '../services/gestionnaireCacheCouvertures';

interface CouvertureDocumentProps {
  coverUrl?: string | null;
  alt?: string;
  estEnLigne?: boolean;
  placeholder: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  debugTag?: string;
}

/**
 * Composant unifié d'affichage des couvertures (parité stricte Web/PWA ↔ APK Android).
 *
 * Résout définitivement :
 *  - la course au montage `onLoad` vs `useEffect([cleanUrl])` (image déjà en cache bloquée à opacity: 0),
 *  - le double téléchargement entre l'Accueil et l'Espace Posteur,
 *  - la résilience sur connexion moyenne ou après mise en pause / retour réseau.
 */
export default function CouvertureDocument({
  coverUrl,
  alt = 'Couverture',
  estEnLigne = true,
  placeholder,
  style,
  debugTag = 'CouvertureDocument',
}: CouvertureDocumentProps) {
  const cleanUrl = normaliserUrlCouverture(coverUrl);
  const isValid = Boolean(cleanUrl);
  const isRemoteUrl = Boolean(cleanUrl && (cleanUrl.startsWith('https://') || cleanUrl.startsWith('http://')));

  const initialLocalUri = Platform.OS !== 'web' ? obtenirUriCouvertureCacheSync(cleanUrl) : null;
  const initialLoaded = Boolean(
    isValid && (initialLocalUri || estCouvertureDejaChargeeSync(cleanUrl))
  );

  const [resolvedLocalUri, setResolvedLocalUri] = useState<string | null>(initialLocalUri);
  const [nativeDiskLookupDone, setNativeDiskLookupDone] = useState<boolean>(
    Platform.OS === 'web' || !isRemoteUrl || Boolean(initialLocalUri)
  );
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<boolean>(initialLoaded);
  const [failed, setFailed] = useState(false);

  const prevUrlRef = useRef<string>(cleanUrl);
  const prevEstEnLigneRef = useRef<boolean>(estEnLigne);
  const attemptRef = useRef<number>(0);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const estEnLigneRef = useRef<boolean>(estEnLigne);
  const cleanUrlRef = useRef<string>(cleanUrl);
  const loadedRef = useRef<boolean>(loaded);
  const failedRef = useRef<boolean>(failed);
  const resolvedLocalUriRef = useRef<string | null>(resolvedLocalUri);
  const imgRef = useRef<any>(null);

  estEnLigneRef.current = estEnLigne;
  cleanUrlRef.current = cleanUrl;
  loadedRef.current = loaded;
  failedRef.current = failed;
  resolvedLocalUriRef.current = resolvedLocalUri;

  const isOnlineNow = useCallback(() => {
    if (estEnLigneRef.current === false) return false;
    if (Platform.OS === 'web' && typeof navigator !== 'undefined' && navigator.onLine === false) {
      return false;
    }
    return true;
  }, []);

  // Réinitialiser l'état UNIQUEMENT si l'URL change réellement (jamais au montage initial !)
  useEffect(() => {
    if (prevUrlRef.current === cleanUrl) return;
    prevUrlRef.current = cleanUrl;

    if (retryTimerRef.current) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }

    const nextLocal = Platform.OS !== 'web' ? obtenirUriCouvertureCacheSync(cleanUrl) : null;
    const nextLoaded = Boolean(cleanUrl && (nextLocal || estCouvertureDejaChargeeSync(cleanUrl)));

    attemptRef.current = 0;
    setAttempt(0);
    setResolvedLocalUri(nextLocal);
    setNativeDiskLookupDone(
      Platform.OS === 'web' || !isRemoteUrl || Boolean(nextLocal)
    );
    setLoaded(nextLoaded);
    setFailed(false);
  }, [cleanUrl, isRemoteUrl]);

  // Nettoyage timer au démontage
  useEffect(() => {
    return () => {
      if (retryTimerRef.current) {
        clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
    };
  }, []);

  // Résolution persistante sur disque natif (APK Android / iOS) dans `cauzon_covers_cache/`
  useEffect(() => {
    if (Platform.OS === 'web' || !isRemoteUrl || !cleanUrl) return;
    if (resolvedLocalUri) {
      setNativeDiskLookupDone(true);
      return;
    }

    let cancelled = false;
    setNativeDiskLookupDone(false);

    resoudreCouverturePersistante(cleanUrl)
      .then((localPath) => {
        if (cancelled) return;
        if (localPath) {
          setResolvedLocalUri(localPath);
          setFailed(false);
        }
        setNativeDiskLookupDone(true);
      })
      .catch(() => {
        if (!cancelled) {
          setNativeDiskLookupDone(true);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [cleanUrl, isRemoteUrl, resolvedLocalUri]);

  // Calcul de l'URI effective :
  // - attempt 0 et 1 gardent l'URL canonique (hit cache HTTP / SW / disque garanti)
  // - seul attempt 2 (dernier recours en ligne) ajoute `?_r=2`
  const effectiveUri = (() => {
    if (!isValid) return '';
    if (Platform.OS !== 'web') {
      if (resolvedLocalUri) return resolvedLocalUri;
      if (!nativeDiskLookupDone) return '';
    }
    if (!isRemoteUrl || attempt <= 1) {
      return cleanUrl;
    }
    const sep = cleanUrl.includes('?') ? '&' : '?';
    return `${cleanUrl}${sep}_r=${attempt}`;
  })();

  // Filet de sécurité Web : si l'image <img> est déjà décodée depuis le cache mémoire/disque,
  // valider immédiatement `loaded = true` même si `onLoad` s'est déclenché avant hydratation.
  useEffect(() => {
    if (Platform.OS !== 'web' || !effectiveUri) return;
    const el = imgRef.current as HTMLImageElement | null;
    if (el && el.complete && el.naturalWidth > 0) {
      marquerCouvertureChargee(cleanUrl);
      setLoaded(true);
      setFailed(false);
    }
  }, [cleanUrl, effectiveUri, attempt]);

  // Déclencher une récupération douce (sans casser le cache) lors du retour réseau ou sortie de pause
  const relancerRecuperationSiNecessaire = useCallback(() => {
    const url = cleanUrlRef.current;
    if (!url || !isOnlineNow()) return;
    if (loadedRef.current && !failedRef.current) return;

    if (retryTimerRef.current) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }

    if (Platform.OS !== 'web' && (url.startsWith('https://') || url.startsWith('http://')) && !resolvedLocalUriRef.current) {
      resoudreCouverturePersistante(url)
        .then((localPath) => {
          if (localPath && cleanUrlRef.current === url) {
            setResolvedLocalUri(localPath);
            setFailed(false);
            setNativeDiskLookupDone(true);
          }
        })
        .catch(() => {});
    }

    setFailed(false);
    // Remettre à 1 (URL canonique) pour profiter du cache si disponible, ou incrémenter proprement
    const nextAttempt = attemptRef.current >= 2 ? 1 : attemptRef.current + 1;
    attemptRef.current = nextAttempt;
    setAttempt(nextAttempt);
  }, [isOnlineNow]);

  // Reprise automatique uniquement lors d'une vraie transition hors-ligne -> en ligne
  useEffect(() => {
    const etaitHorsLigne = prevEstEnLigneRef.current === false;
    prevEstEnLigneRef.current = estEnLigne;
    if (etaitHorsLigne && estEnLigne && isValid && (failedRef.current || !loadedRef.current)) {
      relancerRecuperationSiNecessaire();
    }
  }, [estEnLigne, isValid, relancerRecuperationSiNecessaire]);

  // Reprise automatique après mise en pause / retour au premier plan (Web + APK Android/iOS)
  useEffect(() => {
    if (!isValid) return;

    if (Platform.OS === 'web') {
      if (typeof document === 'undefined' || typeof window === 'undefined') return;
      const onVisibility = () => {
        if (document.visibilityState === 'visible') {
          const el = imgRef.current as HTMLImageElement | null;
          if (el && el.complete && el.naturalWidth > 0) {
            marquerCouvertureChargee(cleanUrlRef.current);
            setLoaded(true);
            setFailed(false);
            return;
          }
          relancerRecuperationSiNecessaire();
        }
      };
      const onOnline = () => {
        relancerRecuperationSiNecessaire();
      };
      document.addEventListener('visibilitychange', onVisibility);
      window.addEventListener('online', onOnline);
      return () => {
        document.removeEventListener('visibilitychange', onVisibility);
        window.removeEventListener('online', onOnline);
      };
    }

    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        relancerRecuperationSiNecessaire();
      }
    });
    return () => {
      sub.remove();
    };
  }, [isValid, relancerRecuperationSiNecessaire]);

  const handleLoad = useCallback(() => {
    const url = cleanUrlRef.current;
    if (url) {
      marquerCouvertureChargee(url, resolvedLocalUriRef.current || undefined);
    }
    setLoaded(true);
    setFailed(false);
  }, []);

  const handleError = useCallback(() => {
    if (retryTimerRef.current) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }

    const url = cleanUrlRef.current;

    // Si un fichier local en cache natif s'avère corrompu, l'évincer puis retomber sur l'URL distante
    if (Platform.OS !== 'web' && resolvedLocalUriRef.current && url) {
      void invaliderCouvertureLocaleSiCorrompue(url);
      setResolvedLocalUri(null);
      setNativeDiskLookupDone(true);
      setLoaded(false);
      setFailed(false);
      attemptRef.current = 1;
      setAttempt(1);
      return;
    }

    const curr = attemptRef.current;
    if (isOnlineNow() && curr < 2) {
      const delayMs = curr === 0 ? 1500 : 4000;
      retryTimerRef.current = setTimeout(() => {
        attemptRef.current = curr + 1;
        setAttempt(curr + 1);
      }, delayMs);
    } else {
      if (Platform.OS === 'web' && url) {
        console.warn(`[${debugTag}] Échec chargement couverture :`, url);
      }
      setFailed(true);
    }
  }, [debugTag, isOnlineNow]);

  return (
    <View style={[styles.wrapper, style]}>
      {(!isValid || failed || !loaded) && (
        <View style={styles.placeholderLayer} pointerEvents="none">
          {placeholder}
        </View>
      )}
      {isValid && !failed && effectiveUri ? (
        Platform.OS === 'web' ? (
          React.createElement('img', {
            ref: imgRef,
            key: `${cleanUrl}_${attempt}`,
            src: effectiveUri,
            alt: alt || 'Couverture',
            loading: 'eager',
            decoding: 'async',
            referrerPolicy: 'no-referrer',
            draggable: false,
            onLoad: handleLoad,
            onError: handleError,
            style: {
              position: 'absolute',
              inset: 0,
              width: '100%',
              height: '100%',
              objectFit: 'cover',
              display: 'block',
              opacity: loaded ? 1 : 0,
              transition: loaded ? 'opacity 120ms ease-out' : 'none',
            },
          })
        ) : (
          <Image
            key={`${resolvedLocalUri || cleanUrl}_${attempt}`}
            source={{ uri: effectiveUri }}
            style={[styles.imageNative, !loaded && { opacity: 0 }]}
            resizeMode="cover"
            onLoad={handleLoad}
            onError={handleError}
          />
        )
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  placeholderLayer: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  imageNative: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    width: '100%',
    height: '100%',
  },
});

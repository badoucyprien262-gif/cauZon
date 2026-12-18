import React, { useState, useEffect, useRef } from 'react';
import { StatusBar } from 'expo-status-bar';
import { Platform, BackHandler, ToastAndroid, Animated, Easing, View, Text, TouchableOpacity, AppState } from 'react-native';
import * as ExpoSplashScreen from 'expo-splash-screen';

// Empêche Expo de cacher automatiquement le splash natif avant que
// SplashScreenCauzon ait pris le relais (appelé dès l'import du module).
try { ExpoSplashScreen.preventAutoHideAsync().catch(() => {}); } catch (_) {}
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { NavigationContainer, createNavigationContainerRef } from '@react-navigation/native';
import * as Notifications from 'expo-notifications';
import * as ScreenCapture from 'expo-screen-capture';
import NavigateurApp from './src/navigation/NavigateurApp';
import { FournisseurApp, useApp } from './src/store/ContexteApp';
import SplashScreenCauzon from './src/components/SplashScreenCauzon';
import EcranChargementAuth from './src/components/EcranChargementAuth';
import SasDesktopGatekeeper from './src/pwa/desktop/SasDesktopGatekeeper';
import EcranLimiteAppareils from './src/components/EcranLimiteAppareils';
import BanniereInstallationPwaTop from './src/pwa/mobile-android/BanniereInstallationPwaTop';
import { initialiserGestionnaireClavierPwa } from './src/pwa/clavierVirtuelPwa';
import ModaleMiseAJourApp from './src/components/ModaleMiseAJourApp';
import { initialiserGestionnaireNotifications, synchroniserNotificationsManquees } from './src/services/serviceNotifications';
import { prechargerDonneesAccueil } from './src/services/serviceDocument';
import { chargerScriptGoogleGsi } from './src/services/serviceGoogleOneTap';
import {
  verifierEtTelechargerMiseAJourOta,
  verifierVersionApkDistante,
  type InfoMiseAJourApk,
} from './src/services/serviceMiseAJour';

class CauzonErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean; message: string }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: any) {
    return {
      hasError: true,
      message: error?.message ? String(error.message) : 'Erreur inattendue au démarrage.',
    };
  }

  componentDidCatch(error: any) {
    console.error('💥 [CauzonErrorBoundary] Erreur capturée :', error);
  }

  handleReload = async () => {
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      try {
        if ('caches' in window) {
          const keys = await caches.keys();
          await Promise.all(
            keys
              .filter((k) => k !== 'cauzon-public-covers-v2')
              .map((k) => caches.delete(k).catch(() => {}))
          );
        }
      } catch (_) {}
      window.location.reload();
      return;
    }
    this.setState({ hasError: false, message: '' });
  };

  render() {
    if (this.state.hasError) {
      return (
        <View
          style={{
            flex: 1,
            backgroundColor: '#FAF6EB',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 28,
            gap: 14,
          }}
        >
          <Text style={{ fontSize: 22, fontWeight: '900', color: '#6B1124' }}>cauZon</Text>
          <Text style={{ fontSize: 15, fontWeight: '700', color: '#2D0A12', textAlign: 'center' }}>
            Une interruption momentanée s’est produite.
          </Text>
          <Text style={{ fontSize: 12.5, color: '#5C494D', textAlign: 'center', maxWidth: 340 }}>
            {this.state.message}
          </Text>
          <TouchableOpacity
            onPress={this.handleReload}
            style={{
              backgroundColor: '#6B1124',
              paddingHorizontal: 22,
              paddingVertical: 13,
              borderRadius: 14,
              marginTop: 6,
            }}
          >
            <Text style={{ color: '#FAF6EB', fontWeight: '800', fontSize: 14 }}>
              Recharger l’application
            </Text>
          </TouchableOpacity>
        </View>
      );
    }
    return this.props.children;
  }
}


const webOrigin =
  Platform.OS === 'web' && typeof window !== 'undefined' && window.location?.origin
    ? window.location.origin
    : null;

const linkingConfig = {
  prefixes: [
    ...(webOrigin ? [webOrigin] : []),
    'https://cauzon.ci',
    'https://www.cauzon.ci',
    'https://app.cauzon.ci',
    'https://cauzon.app',
    'cauzon://',
    'exp://',
  ],
  config: {
    screens: {
      MainTabs: {
        screens: {
          Accueil: '',
          Bibliothèque: 'bibliotheque',
        },
      },
      EspacePosteur: 'espace-posteur',
      PolitiqueConfidentialite: 'politique-de-confidentialite',
      ShortShareDocument: 'c/:code',
      ShareDocument: 'share/:token',
      DocumentViewer: 'document',
    },
  },
};

export const navigationRef = createNavigationContainerRef<any>();

function OverlayChargementAuth() {
  const { chargementAuth } = useApp();
  // Sur Web, SasDesktopGatekeeper gère l'overlay de chargement via SpinnerSessionWeb
  if (Platform.OS === 'web') return null;
  return <EcranChargementAuth visible={chargementAuth} />;
}


function BarreDeStatutDynamique({ splashMounted }: { splashMounted: boolean }) {
  const { modeTheme } = useApp();
  return <StatusBar style={splashMounted ? "light" : (modeTheme === 'dark' ? "light" : "dark")} />;
}

export default function App() {
  // ── Contrat de Synchronisation UX ─────────────────────────────────────────
  // appReady      : données/auth chargées (indépendant de l'animation)
  // splashMounted : le composant Splash est encore dans l'arbre React
  const [appReady, setAppReady] = useState(false);
  const [splashMounted, setSplashMounted] = useState(true);
  const [otaPrete, setOtaPrete] = useState(false);
  const [apkUpdateInfo, setApkUpdateInfo] = useState<InfoMiseAJourApk | null>(null);

  // Opacité de l'overlay Splash géré par App.tsx (fade-out 250 ms)
  const splashOverlayOpacity = useRef(new Animated.Value(1)).current;

  // 🔄 Vérification silencieuse OTA (EAS Update) + version APK (cauzon.ci/version.json) sur mobile natif
  // Exécutée au démarrage puis au retour en premier plan (throttlée toutes les 5 min)
  const derniereVerifMajRef = useRef<number>(0);

  useEffect(() => {
    if (Platform.OS === 'web') return;
    let cancelled = false;

    const verifierMisesAJour = async (forcer = false) => {
      const now = Date.now();
      if (!forcer && now - derniereVerifMajRef.current < 5 * 60 * 1000) return;
      derniereVerifMajRef.current = now;
      try {
        const [apkInfo, otaRes] = await Promise.all([
          verifierVersionApkDistante(),
          verifierEtTelechargerMiseAJourOta(),
        ]);
        if (cancelled) return;
        if (apkInfo?.updateAvailable) {
          setApkUpdateInfo(apkInfo);
        } else if (otaRes?.readyToReload) {
          setOtaPrete(true);
        }
      } catch (_) {}
    };

    const timer = setTimeout(() => {
      void verifierMisesAJour(true);
    }, 2500);

    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        void verifierMisesAJour(false);
      }
    });

    return () => {
      cancelled = true;
      clearTimeout(timer);
      sub.remove();
    };
  }, []);

  const notificationListener = useRef<Notifications.EventSubscription | undefined>(undefined);
  const responseListener = useRef<Notifications.EventSubscription | undefined>(undefined);
  const dernierAppuiRetourRef = useRef<number>(0);

  // ⌨️ Adaptation clavier virtuel PWA mobile (visualViewport Android PWA & iOS Safari, inactif sur PC)
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    return initialiserGestionnaireClavierPwa();
  }, []);

  // 🤖 Interception globale du bouton Retour sous Android (Conformité Play Store)
  useEffect(() => {
    if (Platform.OS !== 'android') return;

    const onHardwareBackPress = () => {
      if (!navigationRef.isReady()) return false;

      // 1. Si la pile de navigation peut reculer (écran secondaire)
      if (navigationRef.canGoBack()) {
        navigationRef.goBack();
        return true;
      }

      // 2. Si on est sur un onglet secondaire (ex: Bibliothèque) -> retour à l'Accueil
      const routeCourante = navigationRef.getCurrentRoute()?.name;
      if (routeCourante && routeCourante !== 'Accueil') {
        navigationRef.navigate('Accueil');
        return true;
      }

      // 3. Si on est sur l'écran d'accueil principal (racine) -> Double appui pour quitter
      const maintenant = Date.now();
      if (maintenant - dernierAppuiRetourRef.current < 2000) {
        BackHandler.exitApp();
        return true;
      }

      dernierAppuiRetourRef.current = maintenant;
      ToastAndroid.show('Appuyez à nouveau pour quitter', ToastAndroid.SHORT);
      return true;
    };

    const sub = BackHandler.addEventListener('hardwareBackPress', onHardwareBackPress);
    return () => sub.remove();
  }, []);

  // 🚀 Chargement des données/auth — NE modifie PAS l'affichage du Splash ici.
  // Seul appReady=true est positionné ; c'est onAnimationFinish qui déclenchera la sortie.
  useEffect(() => {
    async function synchroniserDemarrage() {
      // Déblocage immédiat de l'App Shell si l'appareil est hors-ligne sur le Web
      if (Platform.OS === 'web' && typeof navigator !== 'undefined' && !navigator.onLine) {
        console.log('⚡ [PWA Démarrage] Hors-ligne au lancement -> Déblocage instantané du splash');
        setAppReady(true);
        return;
      }

      // Garde-fou absolu pour garantir que le splash screen ne reste jamais bloqué
      const watchdog = setTimeout(() => {
        setAppReady(true);
      }, Platform.OS === 'web' ? 1200 : 2500);

      try {
        await Promise.all([
          // Préchargement immédiat Stale-While-Revalidate (instantané dès présence de cache)
          prechargerDonneesAccueil(),
        ]);
      } catch (err) {
        console.warn('[Init] Erreur préchargement accueil accéléré (silencieux) :', err);
      } finally {
        clearTimeout(watchdog);
        setAppReady(true);
      }
    }
    synchroniserDemarrage();
  }, []);

  // 🎬 Callback appelé par SplashScreenCauzon quand animation + hold sont terminés
  // ET que appReady est vrai. Déclenche le fade-out 250ms, puis démonte le Splash.
  const handleAnimationFinish = () => {
    Animated.timing(splashOverlayOpacity, {
      toValue: 0,
      duration: 250,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start(() => {
      setSplashMounted(false);
    });
  };

  // 🌐 Préchargement du SDK Google Identity Services sur Web
  useEffect(() => {
    if (Platform.OS === 'web') {
      chargerScriptGoogleGsi().catch(() => {});
    }
  }, []);

  useEffect(() => {
    // 🛡️ Protection Anti-Capture sur Mobile (Android / iOS)
    if (Platform.OS !== 'web') {
      try {
        ScreenCapture.preventScreenCaptureAsync().catch((err) => {
          console.warn('Anti-Capture Mobile non supporté sur cette plateforme :', err);
        });
      } catch (err) {
        console.warn('Erreur initialisation ScreenCapture :', err);
      }
    }

    // 🛡️ Bouclier Anti-Inspection sur le Web (Sécurité runtime React)
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      const handleContextMenu = (e: MouseEvent) => {
        e.preventDefault();
        return false;
      };

      const handleKeyDown = (e: KeyboardEvent) => {
        // F12
        if (e.key === 'F12' || e.keyCode === 123) {
          e.preventDefault();
          return false;
        }
        // Ctrl+U, Ctrl+S, Ctrl+Shift+I, Ctrl+Shift+J (ou équivalents Mac avec Cmd/Meta)
        const isCtrlOrMeta = e.ctrlKey || e.metaKey;
        if (
          (isCtrlOrMeta && (e.key === 'u' || e.key === 'U' || e.key === 's' || e.key === 'S')) ||
          (isCtrlOrMeta && e.shiftKey && (e.key === 'i' || e.key === 'I' || e.key === 'j' || e.key === 'J'))
        ) {
          e.preventDefault();
          return false;
        }
      };

      document.addEventListener('contextmenu', handleContextMenu);
      document.addEventListener('keydown', handleKeyDown);

      return () => {
        document.removeEventListener('contextmenu', handleContextMenu);
        document.removeEventListener('keydown', handleKeyDown);
      };
    }
  }, []);

  useEffect(() => {
    // 1. Configure le gestionnaire foreground + canal Android haute priorité
    try {
      initialiserGestionnaireNotifications().catch((e) => console.warn('Note initialisation notifications :', e));
    } catch (e) {
      console.warn('Erreur synchrone gestionnaire notifications :', e);
    }

    // ⚡ Synchronisation de rattrapage des notifications hors-ligne au lancement (Effet WhatsApp)
    try {
      synchroniserNotificationsManquees().catch(() => {});
    } catch (_) {}

    // Fonction commune de routage selon la payload de notification
    const routerNotification = async (data: any) => {
      try {
        if (!data) return;
        console.log('👆 Routage notification — data :', data);

        const documentId = data.document_id || data.documentId || data.doc_id || data.id;
        const routeCible = data.cible || data.route || data.screen;

        // Attendre que la navigation soit prête
        for (let i = 0; i < 12; i++) {
          if (navigationRef.isReady()) break;
          await new Promise((r) => setTimeout(r, 150));
        }

        if (!navigationRef.isReady()) return;

        if (documentId) {
          try {
            const { fetchCatalogueDocuments } = await import('./src/services/serviceDocument');
            const catalogue = await fetchCatalogueDocuments();
            const doc = catalogue.find((d: any) => String(d.id) === String(documentId));
            if (doc) {
              navigationRef.navigate('DocumentViewer', { document: doc });
              return;
            }
          } catch (errDoc) {
            console.warn('Erreur chargement document suite à notification :', errDoc);
          }
        }

        if (routeCible) {
          navigationRef.navigate(routeCible);
        }
      } catch (errRoute) {
        console.warn('Erreur routage notification :', errRoute);
      }
    };

    // 2. Écouteur : notification reçue au premier plan (Foreground)
    try {
      notificationListener.current = Notifications.addNotificationReceivedListener(
        (notification) => {
          console.log('📩 Notification reçue au premier plan :', notification?.request?.content?.title);
        }
      );
    } catch (e) {
      console.warn('Note enregistrement notificationReceivedListener :', e);
    }

    // 3. Écouteur : l'utilisateur a tapé sur la bannière de notification (Background)
    try {
      responseListener.current = Notifications.addNotificationResponseReceivedListener(
        (response) => {
          const data = response?.notification?.request?.content?.data;
          routerNotification(data);
        }
      );
    } catch (e) {
      console.warn('Note enregistrement notificationResponseReceivedListener :', e);
    }

    // 4. Détection clic notification au démarrage depuis état tué (Killed State)
    try {
      Notifications.getLastNotificationResponseAsync().then((response) => {
        if (response?.notification?.request?.content?.data) {
          routerNotification(response.notification.request.content.data);
        }
      }).catch((e) => console.warn('Note getLastNotificationResponseAsync :', e));
    } catch (e) {
      console.warn('Note appel synchrone getLastNotificationResponseAsync :', e);
    }

    // Nettoyage des abonnements au démontage
    return () => {
      try {
        notificationListener.current?.remove();
        responseListener.current?.remove();
      } catch (_) {}
    };
  }, []);

  return (
    <CauzonErrorBoundary>
      <SafeAreaProvider
        style={[
          { flex: 1, width: '100%', height: '100%' },
          Platform.OS === 'web' && ({
            // @ts-ignore
            touchAction: 'auto',
            WebkitOverflowScrolling: 'touch',
            userSelect: 'none',
            WebkitUserSelect: 'none',
          } as any),
        ]}
      >
        <FournisseurApp>
          <BanniereInstallationPwaTop />
          <NavigationContainer
            ref={navigationRef}
            linking={linkingConfig}
            onReady={() => {
              const estHorsLigne = Platform.OS === 'web'
                ? (typeof navigator !== 'undefined' && !navigator.onLine)
                : false;

              if (estHorsLigne) {
                console.log('⚡ [PWA Routage Initial] App hors-ligne -> Navigation directe vers Bibliothèque');
                navigationRef.navigate('MainTabs', { screen: 'Bibliothèque' });
              }
            }}
          >
            <NavigateurApp />
            <BarreDeStatutDynamique splashMounted={splashMounted} />
          </NavigationContainer>
          {/* Fade-out overlay géré par App.tsx (250 ms) — démonté après la fin du fondu */}
          {splashMounted && (
            <Animated.View
              style={[
                { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 9998 },
                { opacity: splashOverlayOpacity },
              ]}
              pointerEvents="none"
            >
              <SplashScreenCauzon
                onAnimationFinish={handleAnimationFinish}
                appReady={appReady}
              />
            </Animated.View>
          )}
          <SasDesktopGatekeeper />
          <EcranLimiteAppareils />
          <OverlayChargementAuth />
          <ModaleMiseAJourApp
            otaPrete={otaPrete}
            apkInfo={apkUpdateInfo}
            onIgnorer={() => {
              setOtaPrete(false);
              setApkUpdateInfo(null);
            }}
          />
        </FournisseurApp>
      </SafeAreaProvider>
    </CauzonErrorBoundary>
  );
}


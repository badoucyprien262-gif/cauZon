import React, { useState, useEffect, useRef } from 'react';
import {
  StyleSheet,
  Text,
  View,
  SafeAreaView,
  TouchableOpacity,
  Platform,
  StatusBar,
  ActivityIndicator,
  useWindowDimensions,
  BackHandler,
} from 'react-native';
import { useNavigation, useRoute, RouteProp } from '@react-navigation/native';
import { Ionicons } from '../components/AppIcon';
import * as ScreenOrientation from 'expo-screen-orientation';
import * as FileSystem from 'expo-file-system/legacy';
import { Accelerometer } from 'expo-sensors';
import { useApp } from '../store/ContexteApp';
import { useProtectionCaptureEcranFocus } from '../hooks/useProtectionCaptureEcran';

import { RootStackParamList } from '../navigation/NavigateurApp';
import { getDocumentPdfUrl, verifierFichierLocalExiste, telechargerFichierVersDossierPersistant, restaurerDansVaultEnArrierePlan, DOSSIER_DOCS_PERSISTANTS, normaliserCheminFichier, retrouverFichierDansSandbox, resoudreSourcePdf, sourceCacheMemoire, getCleCacheDocument, supprimerCopieLocaleDocument } from '../services/serviceDocument';
import { libererUrlBlobSession, recupererUrlBlobPdf, telechargerEtMettreEnCachePdf } from '../services/gestionnaireCachePdf';
import { classifierErreurPwa, journaliserDiagnosticPwa } from '../utils/diagnosticPwa';

import ModaleAchat from '../components/ModaleAchat';
import ModaleVip from '../components/ModaleVip';
import ModaleStockage from '../components/ModaleStockage';
import ModaleConnexionRequise from '../components/ModaleConnexionRequise';
import TransitionPage from '../components/TransitionPage';
import { verifierEligibiliteAchat } from '../services/servicePaiement';
import { LecteurPdf } from '../components/PdfViewer';

type DocumentViewerRouteProp = RouteProp<RootStackParamList, 'DocumentViewer'>;

export default function EcranLecteurDocument() {
  const navigation = useNavigation();
  const route = useRoute<DocumentViewerRouteProp>();
  const { document, onUnlock } = route.params;
  const {
    docsDebloquesIds,
    permanentDocIds,
    vipActiveDocIds,
    debloquerDocument,
    couleurs,
    estAbonneVIP,
    creditsAbonnementRestants,
    chargementVip,
    rafraichirDroitsUtilisateur,
    afficherToast,
    acquisitions,
    utilisateur,
    estConnecteGoogle,
    estEnLigne,
  } = useApp();
  const { width: screenWidth, height: screenHeight } = useWindowDimensions();
  const styles = getStyles(couleurs);

  const estWeb = Platform.OS === 'web';
  const docParams = (route.params as any)?.document || (route.params as any) || {};

  // Extraction prioritaire et propre des références Cloud (sans chemins locaux physiques mobiles)
  const listeCandidatsCloud = [
    (document as any).cloud_path,
    docParams.cloud_path,
    (document as any).file_path,
    docParams.file_path,
    (document as any).filePath,
    (route.params as any)?.file_path,
    (route.params as any)?.filePath,
    (document as any).pdf_url,
    (document as any).url,
    docParams.pdf_url,
    docParams.url,
  ];

  const cloudPathNettoye = listeCandidatsCloud.find(c =>
    Boolean(c && typeof c === 'string' && !c.startsWith('file:') && !c.startsWith('content:') && !c.startsWith('/data/') && !c.startsWith('/storage/'))
  ) || '';

  const cheminLocalPhysique = estWeb ? '' : (
    (route.params as any)?.cheminLocal ||
    (route.params as any)?.document?.cheminLocal ||
    document.cheminLocal ||
    (document as any).local_uri ||
    docParams.local_uri ||
    ''
  );

  const cheminBrut = estWeb ? (cloudPathNettoye || (document as any).file_path || '') : (cheminLocalPhysique || cloudPathNettoye || (document as any).file_path || '');

  // Détection stricte d'un document personnel importé (Stockage local ou sauvegarde Cloud privée R2)
  const estDocumentImporte = Boolean(
    (document as any).est_importe ||
    (document as any).estImporte ||
    (document as any).source_type === 'personal_import' ||
    docParams.est_importe ||
    docParams.estImporte ||
    docParams.source_type === 'personal_import' ||
    document.id?.startsWith('imported_') ||
    docParams.id?.startsWith('imported_') ||
    cheminBrut.startsWith('file:') ||
    cheminBrut.startsWith('blob:') ||
    cheminBrut.startsWith('data:') ||
    cheminBrut.startsWith('content:') ||
    cheminBrut.startsWith('/data/') ||
    cheminBrut.startsWith('/storage/') ||
    (document as any).cloud_path
  );

  // Isolation stricte de la session courante (aucun héritage de privilèges sans compte authentifié)
  const estSessionAuthentifiee = Boolean(utilisateur?.id && estConnecteGoogle);
  const estAbonneVIPReel = estSessionAuthentifiee && estAbonneVIP;
  const estDepuisLienPartage = Boolean((route.params as any)?.depuisLienPartage);

  // Détection si le document est ouvert ou acquis au titre de la formule VIP (uniquement pour le compte connecté)
  const acqDoc = estSessionAuthentifiee
    ? acquisitions?.find((a: any) => a.id === document.id || a.document_id === document.id)
    : undefined;
  const estAuTitreVip = Boolean(
    estSessionAuthentifiee &&
      !estDepuisLienPartage &&
      ((document as any).is_vip_consultation || docParams.is_vip_consultation)
  ) || Boolean(acqDoc?.is_vip_consultation);

  // 📶 Détection stricte de l'état réseau (Web & Mobile)
  const estHorsLigne = !estEnLigne || (Platform.OS === 'web' && typeof navigator !== 'undefined' && !navigator.onLine);

  // Propre publication du posteur : lecture complète libre uniquement pour le compte authentifié auteur
  const authorIdDoc = (document as any).author_id || docParams.author_id || null;
  const estAuteurDuDocument = Boolean(estSessionAuthentifiee && authorIdDoc && utilisateur.id === authorIdDoc);

  // Règle d'étanchéité stricte (séparation nette permanent vs VIP actif vs VIP expiré, toujours liée au compte courant) :
  const estAcheteDefinitivement =
    estSessionAuthentifiee &&
    (permanentDocIds.includes(document.id) || permanentDocIds.includes(docParams.id));
  const estVipActifEnBiblio =
    estSessionAuthentifiee &&
    (vipActiveDocIds.includes(document.id) || vipActiveDocIds.includes(docParams.id));
  const expiresAtDoc = acqDoc?.expires_at || (!estDepuisLienPartage ? ((document as any).expires_at || docParams.expires_at) : null) || null;
  const estVipExpire =
    estSessionAuthentifiee &&
    !estAuteurDuDocument &&
    !estAcheteDefinitivement &&
    !estDocumentImporte &&
    estAuTitreVip &&
    !estAbonneVIPReel &&
    (!expiresAtDoc || new Date(expiresAtDoc).getTime() <= Date.now());

  // Document réellement acquis & actif (propre publication, import perso connecté, achat permanent, ou VIP actif du compte courant)
  const estDejaAcquis = Boolean(
    estAuteurDuDocument ||
    (estDocumentImporte && estSessionAuthentifiee) ||
    estAcheteDefinitivement ||
    estVipActifEnBiblio ||
    (estAuTitreVip && estAbonneVIPReel)
  );

  // Aperçu verrouillé tant que le document n'est pas réellement acquis (achat permanent, acquisition VIP ou propre publication)
  const estVerrouille =
    !estAuteurDuDocument &&
    !(estDocumentImporte && estSessionAuthentifiee) &&
    (estVipExpire || (document.prix > 0 && !estDejaAcquis));
  const afficherBanniereAcquisition = !estDejaAcquis && !estAuteurDuDocument;

  const idDocumentCourant = getCleCacheDocument({
    id: document.id || docParams.id,
    library_item_id: (document as any).library_item_id || docParams.library_item_id,
    file_key: (document as any).file_key || docParams.file_key,
    file_path: cloudPathNettoye || (document as any).file_path || docParams.file_path,
    est_importe: estDocumentImporte,
    source_type: (document as any).source_type || docParams.source_type,
  });
  const cleCacheScope = idDocumentCourant ? `${utilisateur?.id || 'anon'}:${idDocumentCourant}` : '';
  const sourceInitialeCache = !estVipExpire && estDejaAcquis && cleCacheScope
    ? sourceCacheMemoire.get(cleCacheScope)
    : undefined;
  const sourcePreteEnCache = Boolean(sourceInitialeCache?.source && (Date.now() - sourceInitialeCache.timestamp < 3600000));

  const [modaleAchatVisible, setModaleAchatVisible] = useState(false);
  const [forcerAchatPermanent, setForcerAchatPermanent] = useState(false);
  const [modaleVipVisible, setModaleVipVisible] = useState(false);
  const [modaleStockageVisible, setModaleStockageVisible] = useState(false);
  const [modaleConnexionVisible, setModaleConnexionVisible] = useState(false);
  const [motifConnexion, setMotifConnexion] = useState<'achat' | 'vip'>('achat');
  const [acquisitionEnCours, setAcquisitionEnCours] = useState(false);
  const [erreurCode, setErreurCode] = useState<string>('');

  // 🎯 Action d'Acquisition via abonnement étudiant (10 cours / 30 jours) — exige un compte authentifié
  const gererAcquisitionAbonnement = async () => {
    if (acquisitionEnCours) return;
    const eligible = await verifierEligibiliteAchat({
      utilisateur,
      estConnecteGoogle,
      afficherToast,
      onDeclencherAuth: () => {
        setMotifConnexion('vip');
        setModaleConnexionVisible(true);
      },
      motif: 'vip',
    });
    if (!eligible) return;

    setAcquisitionEnCours(true);
    try {
      const { acquerirDocumentVIP } = await import('../services/serviceDocument');
      const res = await acquerirDocumentVIP(document.id);
      if (res.success) {
        debloquerDocument(document.id);
        (document as any).is_vip_consultation = true;
        (document as any).estVerrouille = false;
        derniereCleResolueRef.current = '';
        if (cleCacheScope) sourceCacheMemoire.delete(cleCacheScope);
        import('../services/serviceR2').then((m) => m.viderCacheR2()).catch(() => {});
        await rafraichirDroitsUtilisateur();
        setCleRechargement((prev) => prev + 1);
        if (onUnlock) onUnlock(document.id);
        afficherToast(
          res.message || 'Document ajouté à votre bibliothèque VIP. Consultable avec ou sans connexion.',
          'Acquisition Réussie ✨',
          'succes'
        );
      } else if (res.code === 'ALREADY_IN_LIBRARY') {
        await rafraichirDroitsUtilisateur();
        setCleRechargement((prev) => prev + 1);
        afficherToast(res.message || 'Ce document est déjà présent dans votre bibliothèque.', 'Déjà acquis', 'info');
      } else {
        afficherToast(res.message || "Impossible d'acquérir ce document.", 'Information', 'erreur');
        if (res.proposeExtension) {
          setModaleStockageVisible(true);
        }
      }
    } catch (err: any) {
      afficherToast("Connexion insuffisante pour acquérir ce document. Réessayez.", 'Erreur ⚠️', 'erreur');
    } finally {
      setAcquisitionEnCours(false);
    }
  };

  // 🛡️ Gardes universelles d'achat de document et pass VIP
  const ouvrirModaleAchatSecurisee = async (forcerPermanent = false) => {
    if (estAuteurDuDocument) return;
    const eligible = await verifierEligibiliteAchat({
      utilisateur,
      estConnecteGoogle,
      afficherToast,
      onDeclencherAuth: (m) => {
        setMotifConnexion(m === 'vip' ? 'vip' : 'achat');
        setModaleConnexionVisible(true);
      },
      motif: 'achat',
    });
    if (eligible) {
      setForcerAchatPermanent(forcerPermanent);
      setModaleAchatVisible(true);
    }
  };

  const ouvrirModaleVipSecurisee = async () => {
    const eligible = await verifierEligibiliteAchat({
      utilisateur,
      estConnecteGoogle,
      afficherToast,
      onDeclencherAuth: () => {
        setMotifConnexion('vip');
        setModaleConnexionVisible(true);
      },
      motif: 'vip',
    });
    if (eligible) {
      setModaleVipVisible(true);
    }
  };
  const [nombrePagesReel, setNombrePagesReel] = useState<number>(document.nombrePages || 1);
  const [pageState, setPageState] = useState({ current: 1, total: document.nombrePages || 1 });
  const [hasError, setHasError] = useState(false);
  const [fichierIntrouvable, setFichierIntrouvable] = useState(false);
  const [messageErreurPersonnalise, setMessageErreurPersonnalise] = useState<string>('');
  const [chargementLocal, setChargementLocal] = useState(!sourcePreteEnCache);
  const [sourcePdfData, setSourcePdfData] = useState<string>(sourcePreteEnCache ? sourceInitialeCache!.source : '');
  const [modePaysageActif, setModePaysageActif] = useState(false);
  const [cleRechargement, setCleRechargement] = useState(0);

  // Contrôles et persistance du zoom mobile natif
  const [zoomMobileActif, setZoomMobileActif] = useState<number>(1.0);

  const handleZoomIn = () => {
    setZoomMobileActif(prev => Math.min(4.0, Math.round((prev + 0.25) * 100) / 100));
  };

  const handleZoomOut = () => {
    setZoomMobileActif(prev => Math.max(1.0, Math.round((prev - 0.25) * 100) / 100));
  };

  const handleResetZoom = () => {
    setZoomMobileActif(prev => (prev > 1.05 ? 1.0 : 1.5));
  };

  // Détection dynamique et fluide du mode Paysage (asservie au bouton)
  const estPaysage = Platform.OS === 'web' ? (modePaysageActif || screenWidth > screenHeight) : modePaysageActif;

  // Paramètres de coupure dynamiques & Nombre de pages gratuites
  const limiteApercuType = document.limiteApercuType || 'page';
  const nbPagesBrutes = Number((document as any).pages_gratuites) ||
    Number(document.limiteApercuPages) ||
    Number((document as any).limite_apercu_pages) ||
    (limiteApercuType === 'page' ? Number(document.limiteApercuValeur) : 0) ||
    (limiteApercuType === 'pourcentage'
      ? Math.max(1, Math.round((Number(document.nombrePages) || 10) * ((Number(document.limiteApercuValeur) || 30) / 100)))
      : 2);
  const limiteApercuPages = Math.max(1, nbPagesBrutes || 2);
  const limiteApercuValeur = limiteApercuPages;

  // Clé d'accès déterministe : évite que la fin de synchro de session ContexteApp (compte neuf)
  // ou un micro-changement d'état ne relance `preparerSource()` en plein chargement PDF.
  const niveauAccesVoulu = estVipExpire
    ? 'expired'
    : estDejaAcquis
      ? 'full'
      : 'preview';
  const cleResolutionSource = `${idDocumentCourant || cheminBrut}|${utilisateur?.id || 'anon'}|${niveauAccesVoulu}|${estDocumentImporte ? 'imp' : 'cat'}|${cleRechargement}`;
  const derniereCleResolueRef = useRef<string>('');
  const fallbackSupabaseTenteRef = useRef<boolean>(false);
  const repliBlobFraisTenteRef = useRef<boolean>(false);
  const repliResignatureTenteRef = useRef<boolean>(false);
  const forcerFluxFraisRef = useRef<boolean>(false);
  const blobUrlsCreesRef = useRef<Set<string>>(new Set());
  const sourcePdfDataRef = useRef<string | null>(sourcePdfData);
  sourcePdfDataRef.current = sourcePdfData;

  // Préparation de la source PDF (Court-circuit hors-ligne & Cache persistant IndexedDB / Vault)
  // Parallélise le chargement de PDF.js avec la résolution de l'URL R2 sur Web/PWA.
  useEffect(() => {
    // Si la même source/accès est déjà résolue et chargée, ne rien relancer
    if (derniereCleResolueRef.current === cleResolutionSource && sourcePdfDataRef.current) {
      return;
    }

    let estMonte = true;
    const gardeTimeout = setTimeout(() => {
      if (!estMonte) return;
      setChargementLocal((prev) => {
        if (!prev) return false;
        setErreurCode('TIMEOUT');
        setMessageErreurPersonnalise(
          'Le chargement de ce document dépasse le délai normal (connexion lente). Appuyez sur Réessayer.'
        );
        setFichierIntrouvable(true);
        return false;
      });
    }, 35000);

    async function preparerSource() {
      try {
        if (!sourcePdfDataRef.current) {
          setChargementLocal(true);
        }
        setHasError(false);
        setFichierIntrouvable(false);
        setMessageErreurPersonnalise('');
        setErreurCode('');

        // Préchauffer PDF.js en parallèle de la signature R2 sur Web/PWA (zéro attente en série)
        if (Platform.OS === 'web') {
          import('../components/PdfViewer/pdfjsLoader')
            .then((m) => m.chargerPdfJs())
            .catch(() => {});
        }

        // Bloque immédiatement un document VIP expiré (et purge sa copie locale hors-ligne)
        if (estVipExpire) {
          if (idDocumentCourant) {
            supprimerCopieLocaleDocument(idDocumentCourant, utilisateur?.id).catch(() => {});
          }
          if (estMonte) {
            setErreurCode('VIP_EXPIRED');
            setMessageErreurPersonnalise(
              "Votre Pass VIP a expiré. Renouvelez votre Pass VIP (1 000 FCFA / mois) ou achetez ce document à l'acte (200 FCFA) pour continuer la lecture."
            );
            setFichierIntrouvable(true);
            setChargementLocal(false);
          }
          return;
        }

        const idDoc = idDocumentCourant;

        // 1. Espace privé Web (IndexedDB cloisonnée par userId) : lecture instantanée UNIQUEMENT si le compte courant détient réellement ce document
        //    (court-circuité si un rechargement en flux frais a été demandé après un échec Blob)
        const sauterCacheBlobLocal = forcerFluxFraisRef.current;
        forcerFluxFraisRef.current = false;
        if (Platform.OS === 'web' && idDoc && estDejaAcquis && utilisateur?.id && !sauterCacheBlobLocal) {
          const blobUrlLocal = await recupererUrlBlobPdf(idDoc, utilisateur.id);
          if (blobUrlLocal) {
            if (estMonte) {
              derniereCleResolueRef.current = cleResolutionSource;
              setSourcePdfData(blobUrlLocal);
              setChargementLocal(false);
            }
            return;
          }

          if (estHorsLigne) {
            if (estMonte) {
              setErreurCode('OFFLINE');
              setMessageErreurPersonnalise(
                'Ce document nécessite une première ouverture avec connexion pour être disponible hors-ligne.'
              );
              setFichierIntrouvable(true);
              setChargementLocal(false);
            }
            return;
          }
        }

        // 2. Résolution transparente de la source sécurisée (toujours évaluée sur la session réelle courante)
        const resolution = await resoudreSourcePdf({
          id: document.id || docParams.id,
          library_item_id: estSessionAuthentifiee ? ((document as any).library_item_id || docParams.library_item_id) : undefined,
          source_type: estSessionAuthentifiee ? ((document as any).source_type || docParams.source_type) : undefined,
          library_type: estSessionAuthentifiee
            ? (estAcheteDefinitivement ? 'permanent' : estVipActifEnBiblio ? 'vip' : (estAuTitreVip ? 'vip' : undefined))
            : undefined,
          expires_at: expiresAtDoc,
          hasActiveVip: estAbonneVIPReel,
          author_id: authorIdDoc,
          currentUserId: estSessionAuthentifiee ? utilisateur?.id : null,
          est_importe: estDocumentImporte && estSessionAuthentifiee,
          titre: document.titre || docParams.titre,
          file_key: (document as any).file_key || docParams.file_key,
          storage_provider: (document as any).storage_provider || docParams.storage_provider,
          file_path: cloudPathNettoye || (document as any).file_path || docParams.file_path,
          cheminLocal: estDejaAcquis ? cheminLocalPhysique : '',
          local_uri: estWeb || !estDejaAcquis ? '' : ((document as any).local_uri || docParams.local_uri),
          cloud_path: cloudPathNettoye || (document as any).cloud_path || docParams.cloud_path,
        });

        if (!resolution.uri) {
          if (estMonte) {
            setErreurCode(resolution.codeErreur || 'NETWORK_ERROR');
            setMessageErreurPersonnalise(
              resolution.messageErreur ||
                'Connexion insuffisante pour charger ce document. Réessayez dès que votre réseau sera stable.'
            );
            setFichierIntrouvable(true);
            setChargementLocal(false);
          }
          return;
        }

        if (estMonte) {
          const uriFinale = (resolution.isLocal && Platform.OS !== 'web' && !resolution.uri.startsWith('file://'))
            ? `file://${resolution.uri}`
            : resolution.uri;
          derniereCleResolueRef.current = cleResolutionSource;
          setSourcePdfData(uriFinale);
          setChargementLocal(false);
        }
      } catch (err) {
        if (idDocumentCourant) {
          supprimerCopieLocaleDocument(idDocumentCourant, utilisateur?.id).catch(() => {});
        }
        if (estMonte) {
          setHasError(true);
          setChargementLocal(false);
        }
      }
    }

    preparerSource().finally(() => {
      clearTimeout(gardeTimeout);
    });
    return () => {
      estMonte = false;
      clearTimeout(gardeTimeout);
    };
  }, [cleResolutionSource]);

  // Synchronisation du nombre réel de pages et réceptions des messages sur Web
  useEffect(() => {
    if (Platform.OS === 'web') {
      const handleWebMessage = (event: MessageEvent) => {
        if (event.data) {
          try {
            const data = typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
            if (data.type === 'pageChange') {
              const total = data.totalCount || data.totalPages || data.total;
              if (total && total > 0) {
                setNombrePagesReel(total);
                setPageState({
                  current: data.currentPage || 1,
                  total: total,
                });
              }
            } else if (data.type === 'buy') {
              ouvrirModaleAchatSecurisee(false);
            } else if (data.type === 'vip') {
              ouvrirModaleVipSecurisee();
            }
          } catch (e) {
            // Message non JSON, ignorer
          }
        }
      };
      window.addEventListener('message', handleWebMessage);
      return () => window.removeEventListener('message', handleWebMessage);
    }
  }, [estAbonneVIPReel, estSessionAuthentifiee, estAuteurDuDocument, utilisateur?.id]);

  // Gestion de la Rotation : Verrouillage strict en Portrait par défaut,
  // et capteurs dynamiques actifs UNIQUEMENT si le mode paysage est activé par le bouton
  useEffect(() => {
    if (Platform.OS === 'web') return;

    if (!modePaysageActif) {
      // 1. État par défaut : strictement verrouillé en Portrait vertical
      ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(() => {});
      return;
    }

    // 2. Si le mode paysage est activé : débloquer la bascule bidirectionnelle (Gauche / Droite)
    let subscriptionSensor: any = null;
    let timerDebounce: any = null;
    let sensActuel: 'left' | 'right' | null = null;

    ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.LANDSCAPE).catch(() => {});
    Accelerometer.setUpdateInterval(150);

    subscriptionSensor = Accelerometer.addListener(({ x, y, z }) => {
      // Dans le mode paysage actif, adapter l'orientation selon l'axe horizontal (gauche ou droite)
      if (x > 0.40 && sensActuel !== 'right') {
        if (timerDebounce) clearTimeout(timerDebounce);
        timerDebounce = setTimeout(() => {
          sensActuel = 'right';
          ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.LANDSCAPE_RIGHT).catch(() => {});
        }, 150);
      } else if (x < -0.40 && sensActuel !== 'left') {
        if (timerDebounce) clearTimeout(timerDebounce);
        timerDebounce = setTimeout(() => {
          sensActuel = 'left';
          ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.LANDSCAPE_LEFT).catch(() => {});
        }, 150);
      }
    });

    return () => {
      if (timerDebounce) clearTimeout(timerDebounce);
      if (subscriptionSensor) subscriptionSensor.remove();
    };
  }, [modePaysageActif]);

  // 🛡️ Bouclier Anti-Capture ciblé uniquement tant que ce lecteur PDF est affiché (focus/blur + démontage)
  useProtectionCaptureEcranFocus(`document-viewer-${document?.id || 'pdf'}`, true);

  // Réinitialisation & libération propre des Blob URLs au démontage de l'écran
  useEffect(() => {
    const docIdNettoyage = idDocumentCourant;
    const uidNettoyage = utilisateur?.id;
    return () => {
      if (Platform.OS !== 'web') {
        ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(() => {});
      } else {
        if (docIdNettoyage && uidNettoyage) {
          libererUrlBlobSession(docIdNettoyage, uidNettoyage);
        }
        blobUrlsCreesRef.current.forEach((u) => {
          try {
            if (u.startsWith('blob:')) URL.revokeObjectURL(u);
          } catch (_) {}
        });
        blobUrlsCreesRef.current.clear();
      }
    };
  }, [idDocumentCourant, utilisateur?.id]);

  const handleBack = () => {
    if (navigation.canGoBack()) {
      navigation.goBack();
    } else {
      (navigation as any).replace('MainTabs');
    }
  };

  // 🤖 Interception rigoureuse du bouton Retour physique sous Android
  useEffect(() => {
    if (Platform.OS !== 'android') return;

    const onHardwareBackPress = () => {
      if (modaleAchatVisible) {
        setModaleAchatVisible(false);
        return true;
      }
      if (modaleVipVisible) {
        setModaleVipVisible(false);
        return true;
      }
      handleBack();
      return true;
    };

    const sub = BackHandler.addEventListener('hardwareBackPress', onHardwareBackPress);
    return () => sub.remove();
  }, [modaleAchatVisible, modaleVipVisible, navigation]);

  const handleUnlockSuccess = async () => {
    debloquerDocument(document.id);
    derniereCleResolueRef.current = '';
    if (cleCacheScope) sourceCacheMemoire.delete(cleCacheScope);
    import('../services/serviceR2').then((m) => m.viderCacheR2()).catch(() => {});
    await rafraichirDroitsUtilisateur();
    setCleRechargement((prev) => prev + 1);
    if (onUnlock) {
      onUnlock(document.id);
    }
  };

  const basculerOrientationManuelle = async () => {
    if (Platform.OS === 'web') {
      setModePaysageActif(!modePaysageActif);
      return;
    }

    try {
      if (modePaysageActif) {
        // Retour direct et verrouillé en Portrait vertical
        await ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP);
        setModePaysageActif(false);
      } else {
        // Activation intentionnelle du mode Paysage
        await ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.LANDSCAPE);
        setModePaysageActif(true);
      }
    } catch (err) {
      console.log('Erreur bascule orientation manuelle :', err);
    }
  };

  return (
    <TransitionPage style={{ flex: 1 }}>
      <SafeAreaView style={styles.container}>
      <StatusBar 
        barStyle="light-content" 
        backgroundColor={couleurs.fondEntete} 
      />
      {/* Entête Adaptatif (Uniquement sur Mobile Natif ; sur Web Desktop, le lecteur possède sa barre d'outils fixe dédiée) */}
      {Platform.OS !== 'web' && (
        <View style={[styles.header, estPaysage && styles.headerPaysage]}>
          <TouchableOpacity style={styles.backBtn} onPress={handleBack}>
            <Ionicons name="arrow-back" size={estPaysage ? 20 : 24} color="#FFFFFF" />
          </TouchableOpacity>
          
          <View style={styles.headerTitleContainer}>
            <Text style={[styles.headerTitle, estPaysage && styles.headerTitlePaysage]} numberOfLines={1}>
              {document.titre}
            </Text>
            <Text style={[styles.headerSubtitle, estPaysage && styles.headerSubtitlePaysage]} numberOfLines={1}>
              {document.categorie} • {nombrePagesReel} page{nombrePagesReel > 1 ? 's' : ''}
            </Text>
          </View>

          {document.estCertifie && (
            <View style={[styles.certifiedBadge, estPaysage && { paddingVertical: 1, paddingHorizontal: 4 }]}>
              <Text style={[styles.certifiedBadgeText, estPaysage && { fontSize: 8 }]}>🎓 Certifié</Text>
            </View>
          )}

          {/* Bouton Rotation Paysage/Portrait : Uniquement sur Mobile (iOS/Android) */}
          {(Platform.OS as string) !== 'web' && (
            <TouchableOpacity 
              style={[styles.rotateBtn, estPaysage && styles.rotateBtnPaysage]} 
              onPress={basculerOrientationManuelle}
            >
              <Ionicons 
                name={estPaysage ? "phone-portrait" : "phone-landscape"} 
                size={estPaysage ? 15 : 18} 
                color="#FFFFFF" 
              />
              <Text style={[styles.rotateBtnText, estPaysage && styles.rotateBtnTextPaysage]}>
                {estPaysage ? "Portrait" : "Paysage"}
              </Text>
            </TouchableOpacity>
          )}
        </View>
      )}

      {/* Zone du document */}
      <View style={styles.pdfContainer}>
        {chargementLocal ? (
          <View style={styles.emptyContainer}>
            <ActivityIndicator size="large" color={couleurs.primaire} />
            <Text style={[styles.emptyText, { marginTop: 12 }]}>Ouverture du document…</Text>
          </View>
        ) : fichierIntrouvable ? (
          <View style={styles.emptyContainer}>
            <Ionicons
              name={erreurCode === 'VIP_EXPIRED' ? 'lock-closed-outline' : 'cloud-offline-outline'}
              size={54}
              color={erreurCode === 'VIP_EXPIRED' ? '#D97706' : '#E74C3C'}
            />
            <Text
              style={[
                styles.emptyText,
                {
                  color: erreurCode === 'VIP_EXPIRED' ? '#D97706' : '#E74C3C',
                  fontWeight: 'bold',
                  fontSize: 16,
                  marginTop: 12,
                },
              ]}
            >
              {erreurCode === 'VIP_EXPIRED' ? 'Pass VIP expiré' : 'Chargement interrompu'}
            </Text>
            <Text style={[styles.emptyText, { fontSize: 13, marginTop: 6, paddingHorizontal: 24, textAlign: 'center' }]}>
              {messageErreurPersonnalise || 'Connexion insuffisante pour ouvrir ce document. Réessayez dès que votre réseau sera stable.'}
            </Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 10, marginTop: 16 }}>
              {erreurCode === 'VIP_EXPIRED' ? (
                <>
                  <TouchableOpacity
                    style={[styles.buyBtn, { paddingHorizontal: 16, backgroundColor: '#10B981' }]}
                    onPress={() => ouvrirModaleAchatSecurisee(true)}
                  >
                    <Text style={styles.buyBtnText}>Acheter à vie (200 F)</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.buyBtn, { paddingHorizontal: 16, backgroundColor: couleurs.primaire }]}
                    onPress={ouvrirModaleVipSecurisee}
                  >
                    <Text style={styles.buyBtnText}>Renouveler Pass VIP (1 000 F)</Text>
                  </TouchableOpacity>
                </>
              ) : (
                <TouchableOpacity
                  style={[styles.buyBtn, { paddingHorizontal: 16, backgroundColor: couleurs.primaire }]}
                  onPress={() => {
                    derniereCleResolueRef.current = '';
                    fallbackSupabaseTenteRef.current = false;
                    repliBlobFraisTenteRef.current = false;
                    repliResignatureTenteRef.current = false;
                    forcerFluxFraisRef.current = true;
                    if (cleCacheScope) sourceCacheMemoire.delete(cleCacheScope);
                    import('../services/serviceR2').then((m) => m.viderCacheR2()).catch(() => {});
                    setFichierIntrouvable(false);
                    setHasError(false);
                    setMessageErreurPersonnalise('');
                    setCleRechargement((prev) => prev + 1);
                  }}
                >
                  <Text style={styles.buyBtnText}>🔄 Réessayer</Text>
                </TouchableOpacity>
              )}
              <TouchableOpacity
                style={[styles.buyBtn, { paddingHorizontal: 16, backgroundColor: couleurs.fondCarte }]}
                onPress={handleBack}
              >
                <Text style={[styles.buyBtnText, { color: couleurs.texte }]}>Retour</Text>
              </TouchableOpacity>
            </View>
          </View>
        ) : sourcePdfData && !hasError ? (
          <View style={{ flex: 1, width: '100%', height: '100%', overflow: 'hidden' }}>
            <LecteurPdf
              documentId={document.id || docParams.id}
              titre={document.titre || docParams.titre}
              nombrePages={document.nombrePages || (document as any).nombre_pages || nombrePagesReel || 1}
              document={document}
              urlFichier={sourcePdfData}
              estVerrouille={estVerrouille}
              limiteApercuPages={limiteApercuPages}
              limiteApercuType={limiteApercuType}
              limiteApercuValeur={limiteApercuValeur}
              prix={document.prix}
              estSombre={couleurs.estSombre}
              scale={zoomMobileActif}
              estAbonneVIP={estAbonneVIPReel}
              creditsAbonnementRestants={estAbonneVIPReel ? creditsAbonnementRestants : 0}
              onAcquerir={gererAcquisitionAbonnement}
              onAcheter={() => ouvrirModaleAchatSecurisee(false)}
              onVip={ouvrirModaleVipSecurisee}
              onFermer={handleBack}
              onPageChange={(current, total) => {
                const totalCatalogue = Math.max(
                  total,
                  Number(document.nombrePages || (document as any).nombre_pages || 0)
                );
                setPageState({ current, total: estVerrouille ? totalCatalogue : total });
                setNombrePagesReel(estVerrouille ? totalCatalogue : total);
              }}
              onDocumentLoad={(total) => {
                const totalCatalogue = Math.max(
                  total,
                  Number(document.nombrePages || (document as any).nombre_pages || 0)
                );
                const totalAffiche = estVerrouille ? totalCatalogue : total;
                setNombrePagesReel(totalAffiche);
                setPageState(prev => ({ ...prev, total: totalAffiche }));
                setChargementLocal(false);
                setHasError(false);

                // Mise en cache IndexedDB différée APRÈS l'affichage réussi de la page 1
                // (zéro double téléchargement concurrent sur PC / Android / iOS PWA).
                if (
                  Platform.OS === 'web' &&
                  idDocumentCourant &&
                  utilisateur?.id &&
                  sourcePdfData &&
                  !sourcePdfData.startsWith('blob:') &&
                  estDejaAcquis
                ) {
                  setTimeout(() => {
                    telechargerEtMettreEnCachePdf(
                      idDocumentCourant,
                      sourcePdfData,
                      document.titre || docParams.titre,
                      utilisateur.id
                    ).catch(() => {});
                  }, 2000);
                } else if (
                  Platform.OS !== 'web' &&
                  fallbackSupabaseTenteRef.current &&
                  idDocumentCourant &&
                  utilisateur?.id &&
                  sourcePdfData &&
                  sourcePdfData.startsWith('http') &&
                  estDejaAcquis
                ) {
                  restaurerDansVaultEnArrierePlan(sourcePdfData, idDocumentCourant, utilisateur.id);
                }
              }}
              onError={(err: any) => {
                const errMsg = typeof err === 'string' ? err : (err?.message || '');
                const diagCode = classifierErreurPwa(err);
                journaliserDiagnosticPwa('lecteur-pdf', diagCode, errMsg || 'Erreur lecteur PDF', {
                  docId: idDocumentCourant || document?.id || '',
                  source: sourcePdfData,
                  plateforme: Platform.OS,
                });

                // Étape 1 (PWA) : si la source en échec était un Blob IndexedDB corrompu/révoqué,
                // purger la copie locale et basculer automatiquement 1 fois sur un flux réseau frais.
                if (
                  Platform.OS === 'web' &&
                  sourcePdfData.startsWith('blob:') &&
                  !repliBlobFraisTenteRef.current &&
                  !estHorsLigne
                ) {
                  repliBlobFraisTenteRef.current = true;
                  forcerFluxFraisRef.current = true;
                  if (idDocumentCourant) {
                    libererUrlBlobSession(idDocumentCourant, utilisateur?.id);
                    supprimerCopieLocaleDocument(idDocumentCourant, utilisateur?.id).catch(() => {});
                  }
                  if (cleCacheScope) sourceCacheMemoire.delete(cleCacheScope);
                  derniereCleResolueRef.current = '';
                  setHasError(false);
                  setFichierIntrouvable(false);
                  setMessageErreurPersonnalise('');
                  setCleRechargement((prev) => prev + 1);
                  return;
                }

                // Étape 2 (PWA) : si l'URL signée R2 a expiré (401/403) ou a subi un timeout transitoire,
                // purger le cache R2 et re-signer automatiquement 1 fois un flux frais.
                if (
                  Platform.OS === 'web' &&
                  sourcePdfData.includes('.r2.cloudflarestorage.com') &&
                  !repliResignatureTenteRef.current &&
                  !estHorsLigne &&
                  (diagCode === 'HTTP_401' || diagCode === 'HTTP_403' || diagCode === 'TIMEOUT')
                ) {
                  repliResignatureTenteRef.current = true;
                  forcerFluxFraisRef.current = true;
                  if (cleCacheScope) sourceCacheMemoire.delete(cleCacheScope);
                  import('../services/serviceR2').then((m) => m.viderCacheR2()).catch(() => {});
                  derniereCleResolueRef.current = '';
                  setHasError(false);
                  setFichierIntrouvable(false);
                  setMessageErreurPersonnalise('');
                  setCleRechargement((prev) => prev + 1);
                  return;
                }

                // Nettoyer toute copie partielle cloisonnée userId en cas d'échec
                if (idDocumentCourant && !sourcePdfData.startsWith('blob:') && !sourcePdfData.startsWith('file://')) {
                  supprimerCopieLocaleDocument(idDocumentCourant, utilisateur?.id).catch(() => {});
                }

                // Étape 3 : Repli automatique 1 fois vers Supabase Storage (`cours-documents`) pour les anciens
                // documents dont la ligne DB porte `storage_provider = 'r2'` par défaut mais le PDF
                // n'est présent que sur l'ancien bucket Supabase.
                const estR2Signed = sourcePdfData.includes('.r2.cloudflarestorage.com');
                const cheminLegacy = (document as any).file_path || docParams.file_path || (document as any).file_key || '';
                const erreurEligibleRepliLegacy =
                  Platform.OS !== 'web' ||
                  diagCode === 'HTTP_404' ||
                  diagCode === 'FORMAT_PDF' ||
                  /404|introuvable|pas un document pdf valide|corrupted|not in pdf format/i.test(errMsg);
                if (
                  estR2Signed &&
                  !estDocumentImporte &&
                  !fallbackSupabaseTenteRef.current &&
                  cheminLegacy &&
                  erreurEligibleRepliLegacy
                ) {
                  const urlLegacy = getDocumentPdfUrl(cheminLegacy);
                  if (urlLegacy && urlLegacy !== sourcePdfData) {
                    fallbackSupabaseTenteRef.current = true;
                    if (cleCacheScope) {
                      sourceCacheMemoire.set(cleCacheScope, {
                        source: urlLegacy,
                        isLocal: false,
                        timestamp: Date.now(),
                      });
                    }
                    setHasError(false);
                    setFichierIntrouvable(false);
                    setMessageErreurPersonnalise('');
                    setSourcePdfData(urlLegacy);
                    return;
                  }
                }

                if (errMsg) {
                  setMessageErreurPersonnalise(errMsg);
                }
                setHasError(true);
                setChargementLocal(false);
              }}
              onReessayer={() => {
                derniereCleResolueRef.current = '';
                fallbackSupabaseTenteRef.current = false;
                repliBlobFraisTenteRef.current = false;
                repliResignatureTenteRef.current = false;
                forcerFluxFraisRef.current = true;
                if (cleCacheScope) sourceCacheMemoire.delete(cleCacheScope);
                import('../services/serviceR2').then((m) => m.viderCacheR2()).catch(() => {});
                setHasError(false);
                setFichierIntrouvable(false);
                setMessageErreurPersonnalise('');
                setCleRechargement((prev) => prev + 1);
              }}
            />

            {/* Barre flottante mobile : Indicateur de Page & Contrôles Zoom */}
            {Platform.OS !== 'web' && (
              <View
                style={[
                  styles.floatingControlsContainer,
                  {
                    bottom: afficherBanniereAcquisition ? 80 : 24,
                  },
                ]}
              >
                {/* Indicateur de Page */}
                <View style={styles.floatingPagePill}>
                  <Text style={styles.pageIndicatorText}>
                    Page {pageState.current} / {nombrePagesReel}
                  </Text>
                </View>

                {/* Contrôles d'Accessibilité Zoom */}
                <View style={styles.floatingZoomPill}>
                  <TouchableOpacity
                    style={styles.zoomButton}
                    onPress={handleZoomOut}
                    activeOpacity={0.7}
                    accessibilityLabel="Dézoomer"
                  >
                    <Ionicons name="remove" size={16} color="#FFFFFF" />
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={styles.zoomResetButton}
                    onPress={handleResetZoom}
                    activeOpacity={0.7}
                    accessibilityLabel="Réinitialiser le zoom"
                  >
                    <Text style={styles.zoomResetText}>
                      {Math.round(zoomMobileActif * 100)}%
                    </Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={styles.zoomButton}
                    onPress={handleZoomIn}
                    activeOpacity={0.7}
                    accessibilityLabel="Zoomer"
                  >
                    <Ionicons name="add" size={16} color="#FFFFFF" />
                  </TouchableOpacity>
                </View>
              </View>
            )}
          </View>
        ) : (
          <View style={styles.emptyContainer}>
            <Ionicons name={hasError ? "alert-circle-outline" : "document-text-outline"} size={48} color={hasError ? "#E74C3C" : couleurs.texteSecondaire} />
            <Text style={[styles.emptyText, hasError && { color: '#E74C3C', fontWeight: 'bold' }]}>
              {hasError ? "Impossible de charger le document" : "Aucun fichier PDF disponible"}
            </Text>
            {hasError && Boolean(messageErreurPersonnalise) && (
              <Text style={[styles.emptyText, { fontSize: 13, marginTop: 6, paddingHorizontal: 24, textAlign: 'center' }]}>
                {messageErreurPersonnalise}
              </Text>
            )}
            {hasError && (
              <TouchableOpacity
                style={[styles.buyBtn, { marginTop: 14, paddingHorizontal: 18, paddingVertical: 8, backgroundColor: couleurs.primaire }]}
                onPress={() => {
                  derniereCleResolueRef.current = '';
                  fallbackSupabaseTenteRef.current = false;
                  if (cleCacheScope) sourceCacheMemoire.delete(cleCacheScope);
                  import('../services/serviceR2').then((m) => m.viderCacheR2()).catch(() => {});
                  setHasError(false);
                  setFichierIntrouvable(false);
                  setMessageErreurPersonnalise('');
                  setCleRechargement((prev) => prev + 1);
                }}
              >
                <Ionicons name="refresh-outline" size={16} color="#FFFFFF" />
                <Text style={styles.buyBtnText}>Réessayer le chargement</Text>
              </TouchableOpacity>
            )}
          </View>
        )}

        {/* Panneau d'action intelligent superposé au bas de l'écran si le cours n'est pas encore acquis */}
        {afficherBanniereAcquisition && (
          <View style={styles.lockOverlayPanel}>
            <View style={styles.lockIconContainer}>
              <Ionicons
                name={
                  estAbonneVIPReel && (creditsAbonnementRestants > 0 || chargementVip)
                    ? "sparkles"
                    : estAbonneVIPReel
                      ? "alert-circle"
                      : "lock-closed"
                }
                size={20}
                color={
                  estAbonneVIPReel && (creditsAbonnementRestants > 0 || chargementVip)
                    ? "#10B981"
                    : estAbonneVIPReel
                      ? "#F59E0B"
                      : couleurs.accent
                }
              />
            </View>
            <View style={styles.lockTextContainer}>
              <Text style={styles.lockTitle}>
                {estAbonneVIPReel && creditsAbonnementRestants > 0
                  ? 'Inclus dans votre abonnement'
                  : estAbonneVIPReel && chargementVip
                    ? 'Pass VIP actif'
                    : estAbonneVIPReel && creditsAbonnementRestants <= 0
                      ? 'Quota mensuel de 10 cours atteint'
                      : `Aperçu Limité (${limiteApercuPages} p.)`}
              </Text>
              <Text style={styles.lockSubtitle}>
                {estAbonneVIPReel && creditsAbonnementRestants > 0
                  ? `Aperçu limité (${limiteApercuPages} p.) · Acquérir pour débloquer (${creditsAbonnementRestants} crédit${creditsAbonnementRestants > 1 ? 's' : ''} sur 10)`
                  : estAbonneVIPReel && chargementVip
                    ? `Aperçu limité (${limiteApercuPages} p.) · Vérification de vos crédits VIP…`
                    : estAbonneVIPReel && creditsAbonnementRestants <= 0
                      ? `Aperçu limité (${limiteApercuPages} p.) · Achetez ce cours à vie ou renouvelez votre Pass VIP.`
                      : !estSessionAuthentifiee
                        ? `Connectez-vous pour acquérir ou acheter ce cours (${nombrePagesReel} pages).`
                        : `Débloquez le cours complet de ${nombrePagesReel} pages.`}
              </Text>
            </View>

            <View style={styles.ctaContainer}>
              {estAbonneVIPReel && creditsAbonnementRestants > 0 ? (
                <>
                  <TouchableOpacity
                    style={[styles.buyBtn, { backgroundColor: '#10B981' }]}
                    onPress={gererAcquisitionAbonnement}
                    disabled={acquisitionEnCours}
                    activeOpacity={0.85}
                  >
                    <Ionicons name="sparkles" size={14} color="#FFFFFF" />
                    <Text style={styles.buyBtnText}>
                      {acquisitionEnCours ? 'Acquisition...' : `Acquérir (${creditsAbonnementRestants}/10)`}
                    </Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={[styles.vipBtn, { borderColor: couleurs.primaire }]}
                    onPress={() => ouvrirModaleAchatSecurisee(true)}
                    activeOpacity={0.85}
                  >
                    <Ionicons name="cart" size={14} color={couleurs.primaire} />
                    <Text style={[styles.vipBtnText, { color: couleurs.primaire }]}>Acheter ({document.prix ?? 200} F)</Text>
                  </TouchableOpacity>
                </>
              ) : estAbonneVIPReel && chargementVip ? (
                <TouchableOpacity
                  style={styles.buyBtn}
                  onPress={() => ouvrirModaleAchatSecurisee(true)}
                >
                  <Ionicons name="cart" size={14} color={couleurs.blanc} />
                  <Text style={styles.buyBtnText}>Acheter ({document.prix ?? 200} F)</Text>
                </TouchableOpacity>
              ) : estAbonneVIPReel && creditsAbonnementRestants <= 0 ? (
                <>
                  <TouchableOpacity
                    style={styles.buyBtn}
                    onPress={() => ouvrirModaleAchatSecurisee(true)}
                  >
                    <Ionicons name="cart" size={14} color={couleurs.blanc} />
                    <Text style={styles.buyBtnText}>Acheter ({document.prix ?? 200} F)</Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={styles.vipBtn}
                    onPress={ouvrirModaleVipSecurisee}
                  >
                    <Ionicons name="refresh" size={14} color={couleurs.primaire} />
                    <Text style={styles.vipBtnText}>Renouveler (1 000 F)</Text>
                  </TouchableOpacity>
                </>
              ) : (
                <>
                  <TouchableOpacity
                    style={styles.buyBtn}
                    onPress={() => ouvrirModaleAchatSecurisee(false)}
                  >
                    <Ionicons name="cart" size={14} color={couleurs.blanc} />
                    <Text style={styles.buyBtnText}>Acheter ({document.prix ?? 200} F)</Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={styles.vipBtn}
                    onPress={ouvrirModaleVipSecurisee}
                  >
                    <Ionicons name="gift" size={14} color={couleurs.primaire} />
                    <Text style={styles.vipBtnText}>Pass VIP (1 000 F)</Text>
                  </TouchableOpacity>
                </>
              )}
            </View>
          </View>
        )}
      </View>

      {/* Modales de paiement */}
      <ModaleAchat
        visible={modaleAchatVisible}
        onClose={() => {
          setModaleAchatVisible(false);
          setForcerAchatPermanent(false);
        }}
        onSuccess={handleUnlockSuccess}
        documentTitle={document.titre}
        documentId={document.id}
        documentPrix={document.prix ?? 200}
        documentAuthorId={(document as any).author_id}
        forcerAchatPermanent={forcerAchatPermanent}
        onOuvrirExtensionStockage={() => setModaleStockageVisible(true)}
      />

      <ModaleStockage
        visible={modaleStockageVisible}
        onClose={() => setModaleStockageVisible(false)}
        onSuccess={() => {
          setModaleStockageVisible(false);
          rafraichirDroitsUtilisateur();
        }}
      />


      <ModaleVip
        visible={modaleVipVisible}
        onClose={() => setModaleVipVisible(false)}
        onSuccess={handleUnlockSuccess}
      />

      <ModaleConnexionRequise
        visible={modaleConnexionVisible}
        onClose={() => setModaleConnexionVisible(false)}
        motif={motifConnexion}
      />
      </SafeAreaView>
    </TransitionPage>
  );
}

const getStyles = (couleurs: any) => StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: couleurs.fond,
    width: '100%',
    height: '100%',
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: couleurs.fondEntete,
    paddingTop: Platform.OS === 'android' ? (StatusBar.currentHeight ? StatusBar.currentHeight + 8 : 36) : (Platform.OS === 'ios' ? 14 : 12),
    paddingBottom: 16,
    paddingHorizontal: 16,
    borderBottomWidth: 1,
    borderBottomColor: couleurs.bordure,
    gap: 8,
    zIndex: 1000,
    elevation: 10,
    flexShrink: 0,
  },
  headerPaysage: {
    paddingTop: Platform.OS === 'android' ? (StatusBar.currentHeight ? StatusBar.currentHeight + 4 : 14) : (Platform.OS === 'ios' ? 8 : 8),
    paddingBottom: 8,
    paddingHorizontal: 16,
    gap: 6,
  },

  backBtn: {
    padding: 6,
  },
  headerTitleContainer: {
    flex: 1,
  },
  headerTitle: {
    fontSize: 15,
    fontWeight: 'bold',
    color: '#FFFFFF',
  },
  headerTitlePaysage: {
    fontSize: 13,
  },
  headerSubtitle: {
    fontSize: 11,
    color: couleurs.accent,
    marginTop: 2,
  },
  headerSubtitlePaysage: {
    fontSize: 9,
    marginTop: 0,
  },
  certifiedBadge: {
    backgroundColor: 'rgba(255, 255, 255, 0.1)',
    paddingHorizontal: 6,
    paddingVertical: 3,
    borderRadius: 4,
    borderWidth: 0.5,
    borderColor: couleurs.accent,
  },
  certifiedBadgeText: {
    fontSize: 9,
    fontWeight: 'bold',
    color: '#FFFFFF',
  },
  rotateBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(255, 255, 255, 0.15)',
    paddingVertical: 6,
    paddingHorizontal: 10,
    borderRadius: 8,
    gap: 4,
  },
  rotateBtnPaysage: {
    paddingVertical: 4,
    paddingHorizontal: 8,
    borderRadius: 6,
    gap: 3,
  },
  rotateBtnText: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: 'bold',
  },
  rotateBtnTextPaysage: {
    fontSize: 10,
  },
  pdfContainer: {
    flex: 1,
    backgroundColor: couleurs.fond,
    position: 'relative',
    overflow: 'hidden',
  },


  emptyContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  emptyText: {
    marginTop: 8,
    color: couleurs.texteSecondaire,
    fontSize: 14,
  },
  floatingControlsContainer: {
    position: 'absolute',
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    zIndex: 100,
  },
  floatingPagePill: {
    backgroundColor: 'rgba(0, 0, 0, 0.80)',
    paddingVertical: 7,
    paddingHorizontal: 14,
    borderRadius: 20,
    elevation: 4,
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 4,
  },
  floatingZoomPill: {
    backgroundColor: 'rgba(0, 0, 0, 0.80)',
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 4,
    paddingHorizontal: 6,
    borderRadius: 20,
    elevation: 4,
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 4,
    gap: 4,
  },
  zoomButton: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: 'rgba(255, 255, 255, 0.15)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  zoomResetButton: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 12,
    backgroundColor: 'rgba(255, 255, 255, 0.20)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  zoomResetText: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '800',
  },
  floatingPageIndicator: {
    position: 'absolute',
    alignSelf: 'center',
    backgroundColor: 'rgba(0, 0, 0, 0.78)',
    paddingVertical: 6,
    paddingHorizontal: 16,
    borderRadius: 20,
    zIndex: 100,
    elevation: 4,
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 4,
  },
  pageIndicatorText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: 'bold',
  },
  lockOverlayPanel: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    backgroundColor: couleurs.estSombre ? 'rgba(28, 28, 30, 0.96)' : 'rgba(255, 255, 255, 0.96)',
    borderTopWidth: 1.5,
    borderColor: couleurs.bordure,
    paddingHorizontal: 16,
    paddingVertical: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    elevation: 10,
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: -5 },
    shadowOpacity: 0.12,
    shadowRadius: 10,
  },
  lockIconContainer: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: couleurs.primaire,
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 8,
  },
  lockTextContainer: {
    flex: 1,
    marginRight: 8,
  },
  lockTitle: {
    fontSize: 13,
    fontWeight: 'bold',
    color: couleurs.texte,
  },
  lockSubtitle: {
    fontSize: 11,
    color: couleurs.texteSecondaire,
    marginTop: 2,
    lineHeight: 14,
  },
  ctaContainer: {
    flexDirection: 'column',
    gap: 4,
  },
  buyBtn: {
    backgroundColor: couleurs.primaire,
    borderRadius: 8,
    paddingVertical: 6,
    paddingHorizontal: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
  buyBtnText: {
    color: '#FFFFFF',
    fontWeight: 'bold',
    fontSize: 11,
  },
  vipBtn: {
    backgroundColor: couleurs.accent,
    borderRadius: 8,
    paddingVertical: 6,
    paddingHorizontal: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
  vipBtnText: {
    color: couleurs.primaire,
    fontWeight: 'bold',
    fontSize: 11,
  },
  vipFloatingBar: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    backgroundColor: couleurs.estSombre ? 'rgba(20, 20, 22, 0.95)' : 'rgba(255, 255, 255, 0.96)',
    borderTopWidth: 1.5,
    borderTopColor: 'rgba(212, 175, 55, 0.4)',
    paddingHorizontal: 16,
    paddingVertical: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    elevation: 12,
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: -4 },
    shadowOpacity: 0.15,
    shadowRadius: 8,
  },
  vipFloatingIcon: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: 'rgba(16, 185, 129, 0.12)',
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 10,
  },
  vipFloatingTitle: {
    fontSize: 13,
    fontWeight: '800',
    color: '#10B981',
  },
  vipFloatingSub: {
    fontSize: 11,
    color: couleurs.texteSecondaire,
    marginTop: 1,
  },
  vipFloatingBtn: {
    backgroundColor: '#6B1124',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
    paddingHorizontal: 16,
    borderRadius: 12,
    shadowColor: '#6B1124',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.3,
    shadowRadius: 4,
    elevation: 3,
  },
  vipFloatingBtnText: {
    fontSize: 13,
    fontWeight: '900',
    color: '#FAF6EB',
  },
});

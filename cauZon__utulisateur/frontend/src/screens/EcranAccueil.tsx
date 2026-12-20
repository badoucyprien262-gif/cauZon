import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  StyleSheet,
  Text,
  View,
  SafeAreaView,
  TextInput,
  ScrollView,
  TouchableOpacity,
  FlatList,
  Platform,
  StatusBar,
  useWindowDimensions,
  ActivityIndicator,
  Image,
  Modal,
  RefreshControl,
  NativeSyntheticEvent,
  NativeScrollEvent,
  LayoutAnimation,
  UIManager,
  Animated,
  Easing,
  PanResponder,
  Linking,
  Share,
} from 'react-native';


if (Platform.OS === 'android' && UIManager.setLayoutAnimationEnabledExperimental) {
  UIManager.setLayoutAnimationEnabledExperimental(true);
}


import { Ionicons } from '../components/AppIcon';
import { useNavigation, useFocusEffect } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { Document } from '../types';
import { RootStackParamList } from '../navigation/NavigateurApp';
import { useApp } from '../store/ContexteApp';
import CarteDocument from '../components/CarteDocument';
import CarteResultatNeutre from '../components/CarteResultatNeutre';
import ModaleConsultationResultat from '../components/ModaleConsultationResultat';
import {
  estRequeteCleResultatExamen,
  rechercherResultatExamenExact,
} from '../services/serviceResultatsExamens';
import type { ResultatExamenNeutre } from '../types/resultatsExamens';
import TransitionPage from '../components/TransitionPage';
import { ANIMATIONS } from '../theme/animations';
import SkeletonCarte from '../components/SkeletonCarte';
import AvatarDynamique from '../components/AvatarDynamique';
import ModaleParametres from '../components/ModaleParametres';
import ModaleDemandeNotification from '../components/ModaleDemandeNotification';
import ModaleConnexionRequise, { MotifGating } from '../components/ModaleConnexionRequise';
import ModaleVip from '../components/ModaleVip';
import ModaleAchat, { LotDocumentAchat } from '../components/ModaleAchat';
import ModaleStockage from '../components/ModaleStockage';
import MenuAppuiLongDocument from '../components/MenuAppuiLongDocument';
import BandeauAlerteVip from '../components/BandeauAlerteVip';
import { verifierEligibiliteAchat } from '../services/servicePaiement';
import { 
  fetchCatalogueDocuments, 
  souscrireChangementsDocuments, 
  getCacheAccueilInstantane, 
  mapperDbDocVersDocument,
  genererLienPartageDocument,
  prechaufferApercuPartage,
  abonnerCacheAccueil,
} from '../services/serviceDocument';
import { aDejaReponduInviteNotification } from '../services/serviceNotifications';
import { supabase } from '../lib/supabase';



type NavigationProp = NativeStackNavigationProp<RootStackParamList>;

export default function EcranAccueil() {
  const navigation = useNavigation<NavigationProp>();
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('Tout');
  const { 
    docsDebloquesIds,
    permanentDocIds,
    vipActiveDocIds,
    vipExpiredDocIds,
    acquisitions,
    documentsImportes,
    libraryStatus,
    limiteStockage,
    demanderOngletBibliotheque,
    debloquerDocument, 
    couleurs, 
    photoProfil, 
    aReponseNonLue, 
    estVip,
    creditsAbonnementRestants,
    utilisateur,
    estConnecteGoogle,
    estSuspendu,
    dateFinSuspension,
    motifSuspension,
    estEnLigne,
    afficherToast,
    rafraichirDroitsUtilisateur,
  } = useApp();

  // Gating authentification pour nouveaux utilisateurs / utilisateurs anonymes
  const [modaleGatingVisible, setModaleGatingVisible] = useState<boolean>(false);
  const [motifGating, setMotifGating] = useState<MotifGating>('achat');
  const [cibleGating, setCibleGating] = useState<{ id: string; prix: number; titre?: string } | null>(null);

  const [settingsVisible, setSettingsVisible] = useState(false);
  const [notifInviteVisible, setNotifInviteVisible] = useState(false);
  const [vipModalVisible, setVipModalVisible] = useState(false);
  const [storageModalVisible, setStorageModalVisible] = useState(false);
  const [modaleAchatVisible, setModaleAchatVisible] = useState(false);
  const [forcerAchatPermanent, setForcerAchatPermanent] = useState(false);
  const [documentPourAchat, setDocumentPourAchat] = useState<Document | null>(null);
  const [lotPourAchat, setLotPourAchat] = useState<LotDocumentAchat[] | undefined>(undefined);

  // Appui long & mode sélection multiple
  const [docMenuAppuiLong, setDocMenuAppuiLong] = useState<Document | null>(null);
  const [modeSelection, setModeSelection] = useState(false);
  const [selectedDocIds, setSelectedDocIds] = useState<string[]>([]);
  const [partageLotEnCours, setPartageLotEnCours] = useState(false);
  const [acquisitionVipLotEnCours, setAcquisitionVipLotEnCours] = useState(false);

  // Module isolé : recherche exacte de résultat d'examen temporaire (`PREFIXE-ANNEE:MATRICULE`)
  const estModeRechercheResultat = useMemo(
    () => estRequeteCleResultatExamen(searchQuery),
    [searchQuery]
  );
  const [rechercheResultatEnCours, setRechercheResultatEnCours] = useState(false);
  const [resultatExamenTrouve, setResultatExamenTrouve] = useState<ResultatExamenNeutre | null>(null);
  const [resultatExamenMessageVide, setResultatExamenMessageVide] = useState<string | null>(null);
  const [resultatExamenAuthRequise, setResultatExamenAuthRequise] = useState(false);
  const [resultatExamenErreurReseau, setResultatExamenErreurReseau] = useState(false);
  const [tentativeRechercheResultat, setTentativeRechercheResultat] = useState(0);
  const [modaleResultatVisible, setModaleResultatVisible] = useState(false);
  const authResultatDejaProposeeRef = useRef(false);

  useEffect(() => {
    if (!estModeRechercheResultat) {
      setRechercheResultatEnCours(false);
      setResultatExamenTrouve(null);
      setResultatExamenMessageVide(null);
      setResultatExamenAuthRequise(false);
      setResultatExamenErreurReseau(false);
      authResultatDejaProposeeRef.current = false;
      return;
    }

    // Interdiction stricte sans compte Google connecté (aucun appel RPC anonyme)
    if (!estConnecteGoogle) {
      setRechercheResultatEnCours(false);
      setResultatExamenTrouve(null);
      setResultatExamenAuthRequise(true);
      setResultatExamenErreurReseau(false);
      setResultatExamenMessageVide(
        'Connectez-vous avec votre compte Google pour rechercher et consulter un résultat d’examen.'
      );
      if (!authResultatDejaProposeeRef.current) {
        authResultatDejaProposeeRef.current = true;
        setMotifGating('resultat');
        setModaleGatingVisible(true);
      }
      return;
    }

    let cancelled = false;
    setResultatExamenAuthRequise(false);
    setResultatExamenErreurReseau(false);
    setRechercheResultatEnCours(true);
    setResultatExamenMessageVide(null);

    const timer = setTimeout(async () => {
      const res = await rechercherResultatExamenExact(searchQuery);
      if (cancelled) return;
      setRechercheResultatEnCours(false);

      if (res.unauthenticated) {
        setResultatExamenTrouve(null);
        setResultatExamenAuthRequise(true);
        setResultatExamenErreurReseau(false);
        setResultatExamenMessageVide(
          res.error ||
            'Connectez-vous avec votre compte Google pour rechercher et consulter un résultat d’examen.'
        );
        setMotifGating('resultat');
        setModaleGatingVisible(true);
      } else if (res.found && res.resultat) {
        setResultatExamenTrouve(res.resultat);
        setResultatExamenMessageVide(null);
        setResultatExamenErreurReseau(false);
      } else if (res.notYetActive && res.activatesAt) {
        setResultatExamenTrouve(null);
        setResultatExamenErreurReseau(false);
        let libelleDate = '';
        try {
          const d = new Date(res.activatesAt);
          const dateFr = d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' });
          const hh = String(d.getHours()).padStart(2, '0');
          const mm = String(d.getMinutes()).padStart(2, '0');
          libelleDate = `${dateFr} à ${hh}h${mm}`;
        } catch {
          libelleDate = res.activatesAt;
        }
        setResultatExamenMessageVide(
          `Résultats disponibles à partir du ${libelleDate} pour "${res.normalizedKey || searchQuery.trim()}". Revenez à l'heure d'ouverture prévue.`
        );
      } else {
        setResultatExamenTrouve(null);
        setResultatExamenErreurReseau(Boolean(res.error));
        setResultatExamenMessageVide(
          res.error ||
            `Aucun résultat actif trouvé pour "${res.normalizedKey || searchQuery.trim()}". Vérifiez la clé (PREFIXE-ANNEE:MATRICULE) ou la durée de validité.`
        );
      }
    }, 350);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [searchQuery, estModeRechercheResultat, estConnecteGoogle, tentativeRechercheResultat]);

  // 🚀 Initialisation instantanée depuis le cache de préchargement
  const cacheInitial = getCacheAccueilInstantane();
  const docsInitiaux = useMemo(() => {
    if (cacheInitial.documents && cacheInitial.documents.length > 0) {
      return cacheInitial.documents.map(mapperDbDocVersDocument);
    }
    return [];
  }, []);

  const [documents, setDocuments] = useState<Document[]>(docsInitiaux);
  const [categories, setCategories] = useState<string[]>(() => {
    if (docsInitiaux.length > 0) {
      const matieres = Array.from(new Set(docsInitiaux.map((d: any) => d.categorie).filter(Boolean))) as string[];
      return ['Tout', ...matieres];
    }
    return ['Tout'];
  });
  const [loading, setLoading] = useState<boolean>(() => docsInitiaux.length === 0);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [promoConfig, setPromoConfig] = useState<any>(() => cacheInitial.promoConfig);

  // États pour les bannières d'annonces dynamiques (Système de Pile / Swipe Stack)
  const [annonces, setAnnonces] = useState<any[]>(() => cacheInitial.annonces || []);
  const [selectedAnnonce, setSelectedAnnonce] = useState<any | null>(null);
  const [annonceModalVisible, setAnnonceModalVisible] = useState(false);
  const [activeBannerIndex, setActiveBannerIndex] = useState(0);
  const bannerPanX = useRef(new Animated.Value(0)).current;

  // 🔄 Header dynamique au scroll One UI (Physique de Ressort / Spring & Positionnement Absolu)
  const headerAnim = useRef(new Animated.Value(0)).current; // 0 = visible, 1 = masqué
  const estMasqueRef = useRef<boolean>(false);
  const [barreFiltresVisible, setBarreFiltresVisible] = useState<boolean>(true);
  const dernierScrollY = useRef<number>(0);

  const animerHeader = useCallback((masquer: boolean) => {
    if (estMasqueRef.current === masquer) return;
    estMasqueRef.current = masquer;
    setBarreFiltresVisible(!masquer);

    if (masquer) {
      // Glissement net et rapide vers le haut lors de la descente
      Animated.timing(headerAnim, {
        toValue: 1,
        duration: 160,
        easing: Easing.out(Easing.quad),
        useNativeDriver: Platform.OS !== 'web',
      }).start();
    } else {
      // Réapparition instantanée avec physique de ressort One UI (Spring)
      Animated.spring(headerAnim, {
        toValue: 0,
        friction: 8,
        tension: 85,
        useNativeDriver: Platform.OS !== 'web',
      }).start();
    }
  }, [headerAnim]);

  const handleScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const currentY = event.nativeEvent.contentOffset.y;

    // 1. En haut de l'écran ou rebond élastique : toujours visible
    if (currentY <= 10) {
      animerHeader(false);
      dernierScrollY.current = Math.max(0, currentY);
      return;
    }

    const diff = currentY - dernierScrollY.current;

    // 2. Déclenchement réactif One UI :
    if (diff > 8 && currentY > 40) {
      // Scroll vers le bas : masquer le header flottant
      animerHeader(true);
    } else if (diff < -3) {
      // Dès qu'on amorce la remontée d'un seul pixel : réapparition immédiate One UI
      animerHeader(false);
    }

    dernierScrollY.current = currentY;
  };

  // Interpolations visuelles One UI Compact
  const headerTranslateY = headerAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [0, -102],
  });

  const headerOpacity = headerAnim.interpolate({
    inputRange: [0, 0.7, 1],
    outputRange: [1, 0.4, 0],
  });






  // Dimensions dynamiques pour le rendu Web plein écran
  const { width } = useWindowDimensions();
  const nombreColonnes = width > 1200 ? 5 : width > 900 ? 4 : width > 600 ? 3 : 2;
  const paddingGlobal = 40;
  const margeCartes = 16;
  const largeurCarte = (width - paddingGlobal - (nombreColonnes - 1) * margeCartes) / nombreColonnes;

  const styles = getStyles(couleurs);
  const { getEmojiAvatar } = require('../components/ModaleParametres');

  useEffect(() => {
    loadDocuments(true);
    loadPromoConfig();
    loadAnnonces();

    // 📡 SYNCHRONISATION EN TEMPS RÉEL (Supabase Realtime ciblé + debouncé + patch 0 ms)
    // Met à jour automatiquement les compteurs `downloads_count` et l'état des cours entre comptes
    const unsubscribe = souscrireChangementsDocuments({
      debounceMs: 450,
      onDocumentPatch: ({ eventType, record, oldRecord }) => {
        const targetId = record?.id || oldRecord?.id;
        if (!targetId) return;

        // Retrait immédiat si supprimé / soft-deleted / dépublié
        if (
          eventType === 'DELETE' ||
          record?.deleted_at ||
          (record?.status && record.status !== 'published')
        ) {
          setDocuments((prev) => prev.filter((d) => d.id !== targetId));
          setSelectedDocIds((prev) => prev.filter((id) => id !== targetId));
          return;
        }

        // Mise à jour en direct (0 ms) des compteurs d'acquisitions/achats et métadonnées
        if (eventType === 'UPDATE' && record) {
          setDocuments((prev) =>
            prev.map((d) =>
              d.id === targetId
                ? {
                    ...d,
                    downloads_count:
                      typeof record.downloads_count === 'number'
                        ? record.downloads_count
                        : d.downloads_count,
                    titre: record.titre || d.titre,
                    prix: typeof record.prix === 'number' ? record.prix : d.prix,
                    coverUrl: record.cover_url || d.coverUrl,
                    estCertifie:
                      typeof record.est_certifie === 'boolean'
                        ? record.est_certifie
                        : d.estCertifie,
                  }
                : d
            )
          );
        }
      },
      onChangementCatalogue: () => {
        loadDocuments(true);
      },
      onChangementAnnonces: () => {
        loadAnnonces();
        loadPromoConfig();
      },
    });

    // ⚡ SYNCHRONISATION LOCALE INSTANTANÉE (0 ms après suppression ou publication depuis Espace Posteur)
    const unsubscribeCache = abonnerCacheAccueil((evt) => {
      if (evt.type === 'remove') {
        setDocuments((prev) => prev.filter((d) => d.id !== evt.documentId));
        setSelectedDocIds((prev) => prev.filter((id) => id !== evt.documentId));
        setDocumentPourAchat((prev) => {
          if (prev?.id === evt.documentId) {
            setModaleAchatVisible(false);
            return null;
          }
          return prev;
        });
      } else if (evt.type === 'invalidate') {
        loadDocuments(true);
      }
    });

    return () => {
      unsubscribe();
      unsubscribeCache();
    };
  }, [docsDebloquesIds]);

  useFocusEffect(
    useCallback(() => {
      loadDocuments(true);
      loadAnnonces();
      loadPromoConfig();
    }, [docsDebloquesIds])
  );

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await Promise.all([loadDocuments(true), loadPromoConfig(), loadAnnonces()]);
    setRefreshing(false);
  }, [docsDebloquesIds]);


  // Si le compte est suspendu par l'administrateur
  if (estSuspendu) {
    return (
      <View style={[styles.container, { justifyContent: 'center', alignItems: 'center', padding: 24 }]}>
        <StatusBar barStyle="light-content" backgroundColor="#DC2626" />
        <View style={{
          backgroundColor: couleurs.blanc,
          borderRadius: 24,
          padding: 28,
          alignItems: 'center',
          borderWidth: 2,
          borderColor: '#EF4444',
          shadowColor: '#EF4444',
          shadowOffset: { width: 0, height: 8 },
          shadowOpacity: 0.15,
          shadowRadius: 16,
          elevation: 6,
          width: '100%',
          maxWidth: 420,
        }}>
          <View style={{
            width: 72,
            height: 72,
            borderRadius: 36,
            backgroundColor: 'rgba(239, 68, 68, 0.12)',
            justifyContent: 'center',
            alignItems: 'center',
            marginBottom: 16,
          }}>
            <Ionicons name="shield-outline" size={40} color="#DC2626" />
          </View>

          <Text style={{ fontSize: 20, fontWeight: '900', color: '#DC2626', textAlign: 'center', marginBottom: 8 }}>
            Accès Temporairement Suspendu
          </Text>

          <Text style={{ fontSize: 13.5, color: couleurs.texteSecondaire, textAlign: 'center', lineHeight: 20, marginBottom: 20 }}>
            Votre compte cauZon a été suspendu par l'équipe de modération suite à un signalement ou un non-respect des conditions d'utilisation.
          </Text>

          {/* Boîte Motif */}
          <View style={{
            width: '100%',
            backgroundColor: couleurs.estSombre ? 'rgba(255,255,255,0.05)' : '#F9FAFB',
            borderRadius: 14,
            padding: 16,
            borderWidth: 1,
            borderColor: couleurs.bordure,
            marginBottom: 16,
          }}>
            <Text style={{ fontSize: 11, fontWeight: '700', color: '#DC2626', textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 4 }}>
              Motif de la suspension
            </Text>
            <Text style={{ fontSize: 13, color: couleurs.texte, fontWeight: '600', fontStyle: 'italic' }}>
              « {motifSuspension || "Non-respect des règles de partage"} »
            </Text>
          </View>

          {/* Boîte Date de fin */}
          <View style={{
            width: '100%',
            backgroundColor: 'rgba(239, 68, 68, 0.08)',
            borderRadius: 14,
            padding: 16,
            borderWidth: 1,
            borderColor: 'rgba(239, 68, 68, 0.2)',
            marginBottom: 24,
            alignItems: 'center',
          }}>
            <Text style={{ fontSize: 11, fontWeight: '700', color: '#DC2626', textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 4 }}>
              Rétablissement de l'accès
            </Text>
            <Text style={{ fontSize: 14, color: '#DC2626', fontWeight: '800' }}>
              {dateFinSuspension ? `Le ${dateFinSuspension}` : 'Suspension Définitive'}
            </Text>
          </View>

          <Text style={{ fontSize: 11.5, color: couleurs.texteSecondaire, textAlign: 'center', fontStyle: 'italic' }}>
            La levée de la suspension s'effectuera automatiquement à l'issue de cette période.
          </Text>
        </View>
      </View>
    );
  }


  const loadPromoConfig = async () => {
    if (estEnLigne === false) return;
    try {
      const { data, error } = await supabase
        .from('settings')
        .select('value')
        .eq('key', 'global_config')
        .maybeSingle();
      
      if (!error && data && data.value) {
        setPromoConfig(data.value);
      }
    } catch (err) {
      console.log('Erreur chargement bannière promo :', err);
    }
  };

  const loadAnnonces = async () => {
    if (estEnLigne === false) {
      setAnnonces([]);
      return;
    }
    try {
      const { fetchAnnoncesActives } = require('../services/serviceDocument');
      const data = await fetchAnnoncesActives();
      setAnnonces(data || []);
    } catch (err) {
      console.log('Erreur chargement des bannières d\'annonces :', err);
    }
  };

  const loadDocuments = async (forceNetwork: boolean = false) => {
    try {
      if (documents.length === 0) {
        // Tenter d'injecter immédiatement le cache s'il est devenu disponible
        const cacheInstantane = getCacheAccueilInstantane();
        if (cacheInstantane.documents && cacheInstantane.documents.length > 0) {
          const mapped = cacheInstantane.documents.map(mapperDbDocVersDocument);
          setDocuments(mapped);
          const matieresUnique = Array.from(new Set(mapped.map((d: any) => d.categorie).filter(Boolean))) as string[];
          setCategories(['Tout', ...matieresUnique]);
          setLoading(false);
        } else {
          setLoading(true);
        }
      }
      setError(null);

      // Si hors-ligne : préserver le cache local existant sans vider le feed
      if (estEnLigne === false) {
        if (documents.length === 0) {
          const cacheInstantane = getCacheAccueilInstantane();
          if (cacheInstantane.documents && cacheInstantane.documents.length > 0) {
            const mapped = cacheInstantane.documents.map(mapperDbDocVersDocument);
            setDocuments(mapped);
          } else {
            setError("Mode Hors-ligne actif. Consultez vos cours dans la Bibliothèque.");
          }
        }
        setLoading(false);
        return;
      }

      // Chargement réel des documents Supabase (forceNetwork = true contourne l'ancien cache mémoire)
      const data = await fetchCatalogueDocuments(forceNetwork);

      if (Array.isArray(data)) {
        const mapped = data.map(mapperDbDocVersDocument);
        setDocuments(mapped);

        // Extraire dynamiquement les matières uniques
        const matieresUnique = Array.from(new Set(mapped.map((d: any) => d.categorie).filter(Boolean))) as string[];
        setCategories(['Tout', ...matieresUnique]);
      }
    } catch (err: any) {
      console.error("ERREUR CHARGEMENT CATALOGUE SUPABASE:", err);
      if (documents.length === 0) {
        setError("Impossible de charger les cours. Vérifiez votre connexion.");
      }
    } finally {
      setLoading(false);
    }
  };

  // 📚 Système de Pile de Notifications : Tri par urgence + expiration + rôle + filtrage intelligent document
  const IMPORTANCE_WEIGHT: Record<string, number> = { urgent: 3, promo: 2, info: 1 };
  const annoncesFiltrees = useMemo(() => {
    const now = Date.now();
    return annonces
      .filter((annonce) => {
        if (annonce.statut === 'inactif') return false;
        if (annonce.date_fin) {
          const expTime = new Date(annonce.date_fin).getTime();
          if (!isNaN(expTime) && expTime < now) return false;
        }
        if (annonce.ciblage_role === 'non_abonnes' && estVip) return false;
        if (annonce.ciblage_role === 'abonnes' && !estVip) return false;

        // 🎯 Règle de filtrage intelligent des bannières liées à un document PDF :
        // 1. Si la bannière promeut un document PDF spécifique (document_id_associe ou document_id non nul) :
        //    Ne l'afficher QUE SI le document correspondant N'EST PAS possédé/débloqué par l'utilisateur (achat permanent ou dossier VIP).
        // 2. Si le document a été supprimé de la bibliothèque, son ID n'est plus dans docsDebloquesIds,
        //    la bannière réapparaît automatiquement dans le fil si elle est toujours active et non expirée.
        // 3. Les bannières générales (vidéos, images, annonces informatives sans PDF lié) restent toujours visibles.
        const docAssocieId = annonce.document_id_associe || annonce.document_id;
        if (docAssocieId && docsDebloquesIds && docsDebloquesIds.includes(docAssocieId)) {
          return false;
        }

        return true;
      })
      .sort((a, b) => {
        const weightA = IMPORTANCE_WEIGHT[a.type_importance] || 0;
        const weightB = IMPORTANCE_WEIGHT[b.type_importance] || 0;
        if (weightA !== weightB) return weightB - weightA;
        return new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime();
      });
  }, [annonces, estVip, docsDebloquesIds]);

  const totalBanners = annoncesFiltrees.length;
  const currBannerIdx = totalBanners > 0 ? ((activeBannerIndex % totalBanners) + totalBanners) % totalBanners : 0;
  const currentAnnonce = totalBanners > 0 ? annoncesFiltrees[currBannerIdx] : null;
  const nextAnnonce = totalBanners > 1 ? annoncesFiltrees[(currBannerIdx + 1) % totalBanners] : null;

  const rotateToNextBanner = useCallback(() => {
    if (annoncesFiltrees.length <= 1) return;
    Animated.timing(bannerPanX, {
      toValue: -260,
      duration: 160,
      easing: Easing.out(Easing.quad),
      useNativeDriver: Platform.OS !== 'web',
    }).start(() => {
      bannerPanX.setValue(260);
      setActiveBannerIndex((prev) => (prev + 1) % annoncesFiltrees.length);
      Animated.spring(bannerPanX, {
        toValue: 0,
        friction: 8,
        tension: 80,
        useNativeDriver: Platform.OS !== 'web',
      }).start();
    });
  }, [annoncesFiltrees.length, bannerPanX]);

  const rotateToPrevBanner = useCallback(() => {
    if (annoncesFiltrees.length <= 1) return;
    Animated.timing(bannerPanX, {
      toValue: 260,
      duration: 160,
      easing: Easing.out(Easing.quad),
      useNativeDriver: Platform.OS !== 'web',
    }).start(() => {
      bannerPanX.setValue(-260);
      setActiveBannerIndex((prev) => (prev - 1 + annoncesFiltrees.length) % annoncesFiltrees.length);
      Animated.spring(bannerPanX, {
        toValue: 0,
        friction: 8,
        tension: 80,
        useNativeDriver: Platform.OS !== 'web',
      }).start();
    });
  }, [annoncesFiltrees.length, bannerPanX]);

  const bannerPanResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => false,
        onStartShouldSetPanResponderCapture: () => false,
        onMoveShouldSetPanResponderCapture: () => false,
        onMoveShouldSetPanResponder: (_, gestureState) => {
          return (
            annoncesFiltrees.length > 1 &&
            Math.abs(gestureState.dx) > 10 &&
            Math.abs(gestureState.dx) > Math.abs(gestureState.dy) + 10
          );
        },
        onPanResponderTerminationRequest: () => true,
        onPanResponderMove: (_, gestureState) => {
          bannerPanX.setValue(gestureState.dx);
        },
        onPanResponderRelease: (_, gestureState) => {
          if (gestureState.dx < -45 || gestureState.vx < -0.35) {
            rotateToNextBanner();
          } else if (gestureState.dx > 45 || gestureState.vx > 0.35) {
            rotateToPrevBanner();
          } else {
            Animated.spring(bannerPanX, {
              toValue: 0,
              friction: 7,
              tension: 85,
              useNativeDriver: Platform.OS !== 'web',
            }).start();
          }
        },
      }),
    [annoncesFiltrees.length, rotateToNextBanner, rotateToPrevBanner, bannerPanX]
  );

  // Filtrer les documents par catégorie, recherche intelligente (Titre, Description, Tags, Catégorie) et état d'acquisition
  const filteredDocuments = documents.filter((doc) => {
    const matchesCategory =
      selectedCategory === 'Tout' || doc.categorie === selectedCategory;

    // Normalisation d'un texte pour recherche tolérante (retrait de '#', minuscules, suppression accents)
    const normaliserTexte = (texte: string = '') =>
      texte
        .replace(/#/g, '')
        .trim()
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');

    const queryNormalisee = normaliserTexte(searchQuery);

    let matchesSearch = true;
    if (queryNormalisee.length > 0) {
      const titreNorm = normaliserTexte(doc.titre);
      const descNorm = normaliserTexte(doc.description);
      const tagsNorm = normaliserTexte(doc.tags);
      const catNorm = normaliserTexte(doc.categorie);

      matchesSearch =
        titreNorm.includes(queryNormalisee) ||
        descNorm.includes(queryNormalisee) ||
        tagsNorm.includes(queryNormalisee) ||
        catNorm.includes(queryNormalisee);
    }
    
    // Règle de filtrage : document actif et non encore présent dans la bibliothèque de cet utilisateur
    const dejaEnBibliotheque =
      permanentDocIds.includes(doc.id) ||
      vipActiveDocIds.includes(doc.id) ||
      vipExpiredDocIds.includes(doc.id);
    const matchesFilter = doc.statut !== 'inactif' && !dejaEnBibliotheque;
    
    return matchesCategory && matchesSearch && matchesFilter;
  });

  // Calculs temps réel pour la sélection multiple (préserve l'ordre de sélection pour l'aperçu du 1er document)
  const docsSelectionnes = useMemo(
    () =>
      selectedDocIds
        .map((id) => documents.find((d) => d.id === id))
        .filter((d): d is Document => Boolean(d)),
    [documents, selectedDocIds]
  );
  const docsAchetablesSelection = useMemo(
    () =>
      docsSelectionnes.filter((d) => {
        const isOwn = Boolean(utilisateur?.id && d.author_id && d.author_id === utilisateur.id);
        return !isOwn && !permanentDocIds.includes(d.id);
      }),
    [docsSelectionnes, utilisateur?.id, permanentDocIds]
  );
  const docsPartageablesSelection = useMemo(
    () => docsSelectionnes.filter((d) => !d.estImporte),
    [docsSelectionnes]
  );
  const capaciteBiblioMax = libraryStatus?.library_quota_limit ?? limiteStockage ?? 21;
  const occupeBiblio = libraryStatus?.library_count ?? (acquisitions.length + documentsImportes.length);
  const placesRestantesBiblio = libraryStatus?.available_slots ?? Math.max(0, capaciteBiblioMax - occupeBiblio);
  const depasseQuotaSelection = estConnecteGoogle && docsAchetablesSelection.length > placesRestantesBiblio;
  const montantLotSelection = docsAchetablesSelection.length * 200;

  const quitterSelection = useCallback(() => {
    setModeSelection(false);
    setSelectedDocIds([]);
  }, []);

  const activerSelectionDirecte = useCallback((doc: Document) => {
    setModeSelection(true);
    setSelectedDocIds((prev) => (prev.includes(doc.id) ? prev : [...prev, doc.id]));
  }, []);

  const toggleSelectionDocument = useCallback((doc: Document) => {
    setSelectedDocIds((prev) => {
      const next = prev.includes(doc.id) ? prev.filter((id) => id !== doc.id) : [...prev, doc.id];
      if (next.length === 0) setModeSelection(false);
      return next;
    });
  }, []);

  const partagerDocument = useCallback(
    async (doc: Document) => {
      if (doc.estImporte) return;
      if (!utilisateur?.id) {
        setMotifGating('partage');
        setModaleGatingVisible(true);
        return;
      }
      const res = await genererLienPartageDocument(doc.id);
      if (!res.success || !res.share_url) {
        afficherToast(res.message || 'Impossible de générer le lien de partage.', 'Partage', 'erreur');
        return;
      }
      // Pré-réchauffage instantané du cache Edge Vercel (`cauzon.ci` + `app.cauzon.ci`) + couverture R2
      await prechaufferApercuPartage(res.short_code || res.token, {
        coverUrl: doc.coverUrl || (doc as any).cover_url || null,
        maxWaitMs: 650,
      });
      const extraitDesc = (doc.description || '').replace(/\s+/g, ' ').trim();
      const descCourte = extraitDesc
        ? extraitDesc.length > 90
          ? `${extraitDesc.slice(0, 89).trimEnd()}…`
          : extraitDesc
        : '';
      // Lien seul sur sa propre ligne pour une détection OpenGraph immédiate côté WhatsApp & Facebook
      const messagePartage = descCourte
        ? `📘 ${doc.titre}\n${descCourte}\n\n${res.share_url}`
        : `📘 ${doc.titre} — Consulte ce cours sur cauZon :\n\n${res.share_url}`;
      let partageNatifEffectue = false;
      if (Platform.OS === 'web') {
        if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(res.share_url).catch(() => {});
        }
        if (typeof navigator !== 'undefined' && typeof (navigator as any).share === 'function') {
          try {
            await (navigator as any).share({
              title: `${doc.titre} — cauZon`,
              text: descCourte ? `📘 ${doc.titre} — ${descCourte}` : `📘 ${doc.titre} — Consulte ce cours sur cauZon`,
              url: res.share_url,
            });
            partageNatifEffectue = true;
          } catch (_) {}
        }
      } else {
        try {
          await Share.share({
            title: `${doc.titre} — cauZon`,
            message: messagePartage,
            url: res.share_url,
          });
          partageNatifEffectue = true;
        } catch (_) {}
      }
      afficherToast(
        res.rotated_previous
          ? partageNatifEffectue
            ? `Nouveau lien prêt (${res.share_url}) ! L’ancien lien de ce document a été remplacé.`
            : `Nouveau lien copié (${res.share_url}) ! L’ancien lien de ce document a été remplacé.`
          : partageNatifEffectue
            ? 'Lien cauZon prêt à être envoyé à vos camarades !'
            : `Lien copié (${res.share_url}) ! Partagez-le facilement avec vos camarades.`,
        'Partage cauZon',
        'succes'
      );
    },
    [utilisateur?.id, afficherToast]
  );

  const notifierSuccesAvecBoutonBiblio = useCallback(
    (onglet: 'permanent' | 'vip', titreToast: string, msg: string) => {
      afficherToast({
        type: 'succes',
        titre: titreToast,
        message: msg,
        dureeMs: 5500,
        actionLabel: 'Ouvrir dans ma Bibliothèque',
        onActionPress: () => {
          demanderOngletBibliotheque(onglet);
          (navigation as any).navigate('Bibliothèque');
        },
      });
    },
    [afficherToast, demanderOngletBibliotheque, navigation]
  );

  const handleAcheterLotSelection = async () => {
    if (docsAchetablesSelection.length === 0) {
      afficherToast(
        'Les documents sélectionnés vous appartiennent déjà ou ne nécessitent pas d’achat.',
        'Sélection',
        'info'
      );
      return;
    }

    const eligible = await verifierEligibiliteAchat({
      utilisateur,
      estConnecteGoogle,
      afficherToast,
      onDeclencherAuth: (m) => {
        setMotifGating(m || 'achat');
        setModaleGatingVisible(true);
      },
      motif: 'achat',
    });
    if (!eligible) return;

    if (docsAchetablesSelection.length > placesRestantesBiblio) {
      afficherToast(
        placesRestantesBiblio === 0
          ? `Votre bibliothèque est pleine (${occupeBiblio}/${capaciteBiblioMax}). Ajoutez +21 places (1 500 FCFA) ou libérez de la place.`
          : `Il ne reste que ${placesRestantesBiblio} place${placesRestantesBiblio > 1 ? 's' : ''} dans votre bibliothèque pour ${docsAchetablesSelection.length} documents sélectionnés. Ajustez votre sélection ou ajoutez +21 places (1 500 FCFA).`,
        'Capacité insuffisante 📦',
        'erreur'
      );
      setStorageModalVisible(true);
      return;
    }

    if (docsAchetablesSelection.length === 1) {
      const seul = docsAchetablesSelection[0];
      setLotPourAchat(undefined);
      setDocumentPourAchat(seul);
      setForcerAchatPermanent(true);
      setModaleAchatVisible(true);
      return;
    }

    setDocumentPourAchat(docsAchetablesSelection[0]);
    setLotPourAchat(
      docsAchetablesSelection.map((d) => ({
        id: d.id,
        titre: d.titre,
        prix: 200,
      }))
    );
    setForcerAchatPermanent(true);
    setModaleAchatVisible(true);
  };

  const handlePartagerLotSelection = async () => {
    if (partageLotEnCours) return;
    if (docsPartageablesSelection.length === 0) {
      afficherToast('Aucun document partageable dans votre sélection.', 'Partage', 'info');
      return;
    }
    if (!utilisateur?.id) {
      setMotifGating('partage');
      setModaleGatingVisible(true);
      return;
    }

    if (docsPartageablesSelection.length === 1) {
      setPartageLotEnCours(true);
      try {
        await partagerDocument(docsPartageablesSelection[0]);
        quitterSelection();
      } finally {
        setPartageLotEnCours(false);
      }
      return;
    }

    setPartageLotEnCours(true);
    try {
      const resultats = await Promise.all(
        docsPartageablesSelection.map(async (doc) => {
          const res = await genererLienPartageDocument(doc.id);
          return { doc, res };
        })
      );
      const valides = resultats.filter((r) => r.res.success && r.res.share_url);
      if (valides.length === 0) {
        afficherToast('Impossible de générer les liens de partage pour cette sélection.', 'Partage', 'erreur');
        return;
      }

      // Pré-réchauffer l'aperçu du 1er document du lot (avec `?n=N`) avant l'ouverture de WhatsApp
      const premier = valides[0];
      await prechaufferApercuPartage(premier.res.short_code || premier.res.token, {
        batchCount: valides.length,
        coverUrl: premier.doc.coverUrl || (premier.doc as any).cover_url || null,
        maxWaitMs: 350,
      });

      // Le 1er lien embarque `?n=N` pour que WhatsApp affiche la couverture du 1er document + le total de la sélection
      const lignes = valides.map(({ doc, res }, index) => {
        const url = index === 0 ? `${res.share_url}?n=${valides.length}` : res.share_url;
        return `${index + 1}. ${doc.titre}\n${url}`;
      });
      const messageLot = `📚 Sélection de ${valides.length} cours sur cauZon :\n\n${lignes.join('\n\n')}`;
      let partageNatifEffectue = false;

      if (Platform.OS === 'web') {
        if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(messageLot).catch(() => {});
        }
        if (typeof navigator !== 'undefined' && typeof (navigator as any).share === 'function') {
          try {
            await (navigator as any).share({
              title: `Sélection de ${valides.length} documents cauZon`,
              text: messageLot,
            });
            partageNatifEffectue = true;
          } catch (_) {}
        }
      } else {
        try {
          await Share.share({
            title: `Sélection de ${valides.length} documents cauZon`,
            message: messageLot,
          });
          partageNatifEffectue = true;
        } catch (_) {}
      }

      quitterSelection();
      afficherToast(
        partageNatifEffectue
          ? `${valides.length} liens cauZon prêts à être envoyés à vos camarades !`
          : `${valides.length} liens cauZon copiés dans le presse-papiers !`,
        'Partage groupé',
        'succes'
      );
    } finally {
      setPartageLotEnCours(false);
    }
  };

  const handleAcquerirLotVipSelection = async () => {
    if (acquisitionVipLotEnCours) return;
    if (docsAchetablesSelection.length === 0) {
      afficherToast(
        'Les documents sélectionnés vous appartiennent déjà ou sont déjà dans votre bibliothèque.',
        'Sélection',
        'info'
      );
      return;
    }

    const eligible = await verifierEligibiliteAchat({
      utilisateur,
      estConnecteGoogle,
      afficherToast,
      onDeclencherAuth: (m) => {
        setMotifGating(m || 'vip');
        setModaleGatingVisible(true);
      },
      motif: 'vip',
    });
    if (!eligible) return;

    if (!estVip || creditsAbonnementRestants <= 0) {
      afficherToast(
        'Aucun crédit d’acquisition VIP disponible. Vous pouvez acheter ce lot à l’acte ou activer le Pass VIP.',
        'Pass VIP',
        'info'
      );
      return;
    }

    if (docsAchetablesSelection.length > creditsAbonnementRestants) {
      afficherToast(
        `Il vous reste ${creditsAbonnementRestants} crédit${creditsAbonnementRestants > 1 ? 's' : ''} VIP pour ${docsAchetablesSelection.length} documents sélectionnés. Réduisez la sélection ou achetez le lot à l'acte.`,
        'Crédits VIP insuffisants 👑',
        'info'
      );
      return;
    }

    if (docsAchetablesSelection.length > placesRestantesBiblio) {
      afficherToast(
        placesRestantesBiblio === 0
          ? `Votre bibliothèque est pleine (${occupeBiblio}/${capaciteBiblioMax}). Ajoutez +21 places (1 500 FCFA) ou libérez de la place.`
          : `Il ne reste que ${placesRestantesBiblio} place${placesRestantesBiblio > 1 ? 's' : ''} dans votre bibliothèque pour ${docsAchetablesSelection.length} documents sélectionnés.`,
        'Capacité insuffisante 📦',
        'erreur'
      );
      setStorageModalVisible(true);
      return;
    }

    setAcquisitionVipLotEnCours(true);
    try {
      const { acquerirDocumentVIP } = require('../services/serviceDocument');
      let acquisCount = 0;
      let extensionDemandee = false;
      let dernierMessageErreur = '';

      for (const doc of docsAchetablesSelection) {
        const res = await acquerirDocumentVIP(doc.id);
        if (res.success) {
          acquisCount += 1;
          debloquerDocument(doc.id);
        } else {
          dernierMessageErreur = res.message || '';
          if (res.proposeExtension) {
            extensionDemandee = true;
            break;
          }
          break;
        }
      }

      await rafraichirDroitsUtilisateur();
      loadDocuments(true);
      quitterSelection();

      if (acquisCount > 0) {
        notifierSuccesAvecBoutonBiblio(
          'vip',
          'Bibliothèque VIP 👑',
          acquisCount === 1
            ? `1 document a été ajouté à votre bibliothèque VIP. Consultable avec ou sans connexion.`
            : `${acquisCount} documents ont été ajoutés à votre bibliothèque VIP. Consultables avec ou sans connexion.`
        );
      } else if (extensionDemandee) {
        afficherToast(dernierMessageErreur || 'Votre bibliothèque est pleine.', 'Bibliothèque pleine 📦', 'erreur');
        setStorageModalVisible(true);
      } else if (dernierMessageErreur) {
        afficherToast(dernierMessageErreur, 'Acquisition VIP', 'info');
      }
    } finally {
      setAcquisitionVipLotEnCours(false);
    }
  };

  const handleUnlock = async (docId: string, docPrix: number) => {
    const docCible = documents.find((d) => d.id === docId);

    // 🛡️ Garde universelle : vérifie connectivité Internet et authentification
    const eligible = await verifierEligibiliteAchat({
      utilisateur,
      estConnecteGoogle,
      afficherToast,
      onDeclencherAuth: (m) => {
        setCibleGating({ id: docId, prix: docPrix, titre: docCible?.titre });
        setMotifGating(m || 'achat');
        setModaleGatingVisible(true);
      },
      motif: 'achat',
    });
    if (!eligible) return;

    // Propre publication du posteur : ouverture directe en lecture libre
    if (utilisateur?.id && docCible?.author_id && docCible.author_id === utilisateur.id) {
      navigation.navigate('DocumentViewer', { document: docCible });
      return;
    }

    // Si l'utilisateur est abonné VIP avec crédits disponibles (> 0) : acquisition directe dans l'espace VIP
    if (estVip && creditsAbonnementRestants > 0) {
      const { acquerirDocumentVIP } = require('../services/serviceDocument');
      const result = await acquerirDocumentVIP(docId);
      if (result.success) {
        debloquerDocument(docId);
        await rafraichirDroitsUtilisateur();
        notifierSuccesAvecBoutonBiblio(
          'vip',
          'Ajouté à votre bibliothèque VIP 👑',
          `"${docCible?.titre || 'Ce document'}" est prêt, consultable avec ou sans connexion.`
        );
      } else if (result.code === 'ALREADY_IN_LIBRARY') {
        await rafraichirDroitsUtilisateur();
        afficherToast(result.message || 'Ce document est déjà présent dans votre bibliothèque.', 'Déjà acquis', 'info');
      } else if (result.proposeExtension) {
        afficherToast(result.message, 'Bibliothèque pleine 📦', 'erreur');
        setStorageModalVisible(true);
      } else {
        afficherToast(result.message || "Vos 10 acquisitions VIP sont utilisées. Vous pouvez acheter ce document à l'acte (200 FCFA).", 'Information 👑', 'info');
        setLotPourAchat(undefined);
        setDocumentPourAchat(docCible || null);
        setForcerAchatPermanent(true);
        setModaleAchatVisible(true);
      }
      return;
    }

    // Contrôle capacité en amont avant d'ouvrir l'achat à l'acte (200 FCFA)
    if (placesRestantesBiblio <= 0) {
      afficherToast(
        `Votre bibliothèque est pleine (${occupeBiblio}/${capaciteBiblioMax}). Étendez votre capacité (+21 documents pour 1 500 FCFA) ou libérez une place.`,
        'Capacité atteinte 📦',
        'erreur'
      );
      setStorageModalVisible(true);
      return;
    }

    setLotPourAchat(undefined);
    setDocumentPourAchat(docCible || null);
    setForcerAchatPermanent(estVip && creditsAbonnementRestants <= 0);
    setModaleAchatVisible(true);
  };

  // 🛡️ Garde universelle d'ouverture du Pass VIP
  const handleOuvrirVip = async () => {
    const eligible = await verifierEligibiliteAchat({
      utilisateur,
      estConnecteGoogle,
      afficherToast,
      onDeclencherAuth: (m) => {
        setMotifGating(m || 'vip');
        setModaleGatingVisible(true);
      },
      motif: 'vip',
    });
    if (eligible) {
      setVipModalVisible(true);
    }
  };

  // 🔔 Invite contextuelle pour les notifications après connexion Google
  useEffect(() => {
    if (estConnecteGoogle) {
      aDejaReponduInviteNotification().then((fait) => {
        if (!fait) {
          const timer = setTimeout(() => {
            setNotifInviteVisible(true);
          }, 1500);
          return () => clearTimeout(timer);
        }
      }).catch(() => {});
    }
  }, [estConnecteGoogle]);

  const renderDocumentCard = ({ item }: { item: Document }) => (
    <CarteDocument
      document={item}
      largeur={largeurCarte}
      modeSelection={modeSelection}
      estSelectionne={selectedDocIds.includes(item.id)}
      onToggleSelection={toggleSelectionDocument}
      onActiverSelectionDirecte={activerSelectionDirecte}
      onLongPressMenu={(doc) => setDocMenuAppuiLong(doc)}
      onPartagerDirect={partagerDocument}
      onPress={() =>
        navigation.navigate('DocumentViewer', {
          document: item,
          onUnlock: (id) => {
            debloquerDocument(id);
          },
        })
      }
      onUnlockPress={() => handleUnlock(item.id, item.prix)}
    />
  );

  const docAssocieId = selectedAnnonce?.document_id_associe || selectedAnnonce?.document_id;
  const docAssocie = docAssocieId
    ? documents.find((d) => d.id === docAssocieId)
    : null;

  const naviguerVersDocAssocie = () => {
    if (!docAssocie) return;
    setAnnonceModalVisible(false);
    navigation.navigate('DocumentViewer', {
      document: docAssocie,
      onUnlock: (id) => {
        debloquerDocument(id);
      },
    });
  };



  const RenderSkeletonCard = () => (
    <View style={[styles.skeletonCard, { backgroundColor: couleurs.blanc, borderColor: couleurs.bordure }]}>
      <View style={[styles.skeletonCover, { backgroundColor: couleurs.estSombre ? '#2A2A2E' : '#E8ECEF' }]} />
      <View style={styles.skeletonContent}>
        <View style={[styles.skeletonLineShort, { backgroundColor: couleurs.estSombre ? '#3A3A3F' : '#DFE4E8' }]} />
        <View style={[styles.skeletonLineLong, { backgroundColor: couleurs.estSombre ? '#3A3A3F' : '#DFE4E8' }]} />
        <View style={[styles.skeletonLineMedium, { backgroundColor: couleurs.estSombre ? '#3A3A3F' : '#DFE4E8' }]} />
        <View style={styles.skeletonRow}>
          <View style={[styles.skeletonBadge, { backgroundColor: couleurs.estSombre ? '#3A3A3F' : '#DFE4E8' }]} />
          <View style={[styles.skeletonPrice, { backgroundColor: couleurs.estSombre ? '#3A3A3F' : '#DFE4E8' }]} />
        </View>
      </View>
    </View>
  );

  return (
    <TransitionPage style={{ flex: 1 }}>
      <View style={styles.container}>
        <StatusBar 
          barStyle="light-content" 
          backgroundColor={couleurs.fondEntete} 
        />
      {/* 1. Entête supérieur fixe (cauZon + profil) */}
      <View style={[styles.header, { zIndex: 30 }]}>
        <Text style={styles.appName}>cauZon</Text>
        <TouchableOpacity
          onPress={() => navigation.navigate('EspacePosteur')}
          style={styles.posteurBtn}
          activeOpacity={0.8}
          accessibilityLabel="Espace Posteur"
        >
          <Ionicons name="videocam" size={20} color={couleurs.accent} />
          <View style={styles.posteurBadge}>
            <Ionicons name="sparkles" size={9} color="#FFFFFF" />
          </View>
        </TouchableOpacity>
        <TouchableOpacity onPress={() => setSettingsVisible(true)} style={styles.profileBtn} activeOpacity={0.8}>
          <AvatarDynamique 
            taille={34} 
            aNotification={aReponseNonLue} 
            estVip={estVip} 
          />
          <View style={styles.profileSettingsGearBadge}>
            <Ionicons name="settings-sharp" size={10} color="#FFFFFF" />
          </View>
        </TouchableOpacity>
      </View>

      {/* 2. Zone principale avec Header Flottant One UI et ScrollView stable */}
      <View
        style={[
          { flex: 1, position: 'relative' },
          Platform.OS === 'web' && ({
            height: '100%',
            minHeight: 0,
            overflow: 'hidden',
          } as any),
        ]}
      >
        {/* Barre de Recherche et Matières Flottante One UI (Superposition absolue sans Layout Shift) */}
        <Animated.View
          style={{
            position: 'absolute',
            top: 0,
            left: 0,
            right: 0,
            zIndex: 20,
            backgroundColor: couleurs.fond,
            transform: [{ translateY: headerTranslateY }],
            opacity: headerOpacity,
            shadowColor: '#000',
            shadowOffset: { width: 0, height: 3 },
            shadowOpacity: 0.08,
            shadowRadius: 5,
            elevation: 4,
          }}
          pointerEvents={barreFiltresVisible ? 'box-none' : 'none'}
        >
          <View style={{ paddingTop: 4, paddingBottom: 4 }} pointerEvents="box-none">
            {/* 1. Barre de Recherche Dynamique Compacte */}
            <View style={styles.searchContainer} pointerEvents="auto">
              <View style={styles.searchBar}>
                <Ionicons name="search-outline" size={18} color={couleurs.texteSecondaire} />
                <TextInput
                  placeholder="Rechercher un cours ou PREFIXE-ANNEE:MATRICULE..."
                  placeholderTextColor={couleurs.texteSecondaire}
                  value={searchQuery}
                  onChangeText={setSearchQuery}
                  style={styles.searchInput}
                />
                {searchQuery.length > 0 && (
                  <TouchableOpacity onPress={() => setSearchQuery('')}>
                    <Ionicons name="close-circle" size={16} color={couleurs.texteSecondaire} />
                  </TouchableOpacity>
                )}
              </View>
            </View>

            {/* 2. Catégories Horizontales Dynamiques Compactes */}
            <View style={styles.categoriesContainer} pointerEvents="auto">
              <ScrollView
                horizontal
                keyboardShouldPersistTaps="handled"
                showsHorizontalScrollIndicator={false}
                style={[
                  styles.categoryScroll,
                  Platform.OS === 'web' && ({
                    touchAction: 'pan-x',
                    WebkitOverflowScrolling: 'touch',
                    overscrollBehaviorX: 'contain',
                  } as any),
                ]}
                contentContainerStyle={styles.categoriesList}
              >
                {categories.map((cat) => (
                  <TouchableOpacity
                    key={cat}
                    style={[
                      styles.categoryBtn,
                      selectedCategory === cat && styles.categoryBtnActive,
                      Platform.OS === 'web' && ({
                        touchAction: 'manipulation',
                        cursor: 'pointer',
                        WebkitTapHighlightColor: 'transparent',
                      } as any),
                    ]}
                    onPress={() => setSelectedCategory(cat)}
                    activeOpacity={0.75}
                    delayPressIn={0}
                  >
                    <Text
                      style={[
                        styles.categoryBtnText,
                        selectedCategory === cat && styles.categoryBtnTextActive,
                      ]}
                    >
                      {cat}
                    </Text>
                  </TouchableOpacity>
                ))}
              </ScrollView>
            </View>
          </View>
        </Animated.View>

        {/* 3. Liste Défilante 100% Native & Fluide (Zéro Layout Shift, paddingTop calibré) */}
        <ScrollView 
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          style={[
            { flex: 1 },
            Platform.OS === 'web' && ({
              overflowY: 'auto',
              touchAction: 'pan-y',
              WebkitOverflowScrolling: 'touch',
              overscrollBehaviorY: 'contain',
            } as any),
          ]}
          showsVerticalScrollIndicator={Platform.OS === 'web'} 
          contentContainerStyle={[
            styles.scrollContent, 
            { paddingTop: 96, flexGrow: 1 },
            Platform.OS === 'web' && ({ paddingBottom: 100 } as any),
          ]}
          onScroll={handleScroll}
          scrollEventThrottle={16}
          bounces={true}
          {...(Platform.OS !== 'web' ? { overScrollMode: 'never', nestedScrollEnabled: true } : {})}
          refreshControl={
            <RefreshControl 
              refreshing={refreshing} 
              onRefresh={onRefresh} 
              colors={[couleurs.primaire]} 
              tintColor={couleurs.primaire}
              progressViewOffset={90}
            />
          }
        >

        {/* ⚠️ Bandeau d'alerte expiration VIP à J-2 / J-1 */}
        <BandeauAlerteVip 
          onRenouveler={handleOuvrirVip}
          style={{ marginBottom: 14 }}
        />

        {/* Pile de Bannières d'Annonces (Stack / Swipe Carousel) — Signature cauZon */}
        {annoncesFiltrees.length > 0 && currentAnnonce && (() => {
          const isUrgent = currentAnnonce.type_importance === 'urgent';
          const isPromo = currentAnnonce.type_importance === 'promo';
          const isDark = couleurs.estSombre;

          const bandBg = isUrgent
            ? '#8B0000'
            : isPromo
            ? '#065F46'
            : (isDark ? '#2D0A14' : '#6B1124');

          const borderColor = isUrgent
            ? 'rgba(231, 76, 60, 0.6)'
            : isPromo
            ? 'rgba(16, 185, 129, 0.5)'
            : (isDark ? 'rgba(245, 235, 208, 0.25)' : 'rgba(245, 235, 208, 0.4)');

          const badgeBg = isUrgent
            ? 'rgba(231, 76, 60, 0.35)'
            : isPromo
            ? 'rgba(16, 185, 129, 0.3)'
            : 'rgba(255, 255, 255, 0.18)';

          const badgeText = isUrgent ? 'URGENT' : isPromo ? 'PROMO' : 'ANNONCE';
          const iconName = isUrgent ? 'alert-circle' : isPromo ? 'gift' : 'megaphone';

          // Couleur de la carte arrière-plan pour l'effet empilé
          let nextCardBg = '#4A0D1A';
          if (nextAnnonce) {
            nextCardBg = nextAnnonce.type_importance === 'urgent'
              ? '#6B0000'
              : nextAnnonce.type_importance === 'promo'
              ? '#044A36'
              : (isDark ? '#21060E' : '#4E0C1B');
          }

          const rotateInterpolate = bannerPanX.interpolate({
            inputRange: [-200, 0, 200],
            outputRange: ['-5deg', '0deg', '5deg'],
            extrapolate: 'clamp',
          });

          const opacityInterpolate = bannerPanX.interpolate({
            inputRange: [-220, 0, 220],
            outputRange: [0.75, 1, 0.75],
            extrapolate: 'clamp',
          });

          // Extraction et parsing du média attaché s'il existe
          const mediaMatch = currentAnnonce.contenu_detaille?.match(/\[MEDIA:(image|video):([^\]]+)\]/);
          const mediaType = mediaMatch ? (mediaMatch[1] as 'image' | 'video') : null;
          const mediaUrl = mediaMatch ? mediaMatch[2] : null;
          const cleanDesc = currentAnnonce.contenu_detaille?.replace(/\[MEDIA:(image|video):([^\]]+)\]/, '').trim();

          return (
            <View style={styles.bannerStackContainer}>
              {/* Carte d'arrière-plan simulant l'effet d'empilement / Stack (Widget iOS/Samsung) */}
              {totalBanners > 1 && (
                <View
                  style={[
                    styles.bannerStackedBackCard,
                    {
                      backgroundColor: nextCardBg,
                      borderColor: 'rgba(245, 235, 208, 0.18)',
                    },
                  ]}
                />
              )}

              {/* Carte Supérieure Active / Déplaçable au Swipe Tactile */}
              <Animated.View
                style={[
                  styles.announcementBand,
                  {
                    backgroundColor: bandBg,
                    borderColor: borderColor,
                    transform: [{ translateX: bannerPanX }, { rotate: rotateInterpolate }],
                    opacity: opacityInterpolate,
                  },
                ]}
                {...(Platform.OS !== 'web' ? bannerPanResponder.panHandlers : {})}
              >
                <TouchableOpacity
                  activeOpacity={0.9}
                  onPress={() => {
                    setSelectedAnnonce(currentAnnonce);
                    setAnnonceModalVisible(true);
                  }}
                  style={styles.announcementBandContent}
                >
                  {/* Pastille Icône & Badge */}
                  <View style={[styles.announcementIconBadge, { backgroundColor: badgeBg }]}>
                    <Ionicons name={iconName} size={15} color="#FAF6EB" />
                    <Text style={styles.announcementBadgeLabel}>{badgeText}</Text>
                  </View>

                  {/* Vignette miniature du média si présent */}
                  {mediaUrl && (
                    <View style={styles.bannerThumbnailWrapper}>
                      {mediaType === 'video' ? (
                        <View style={styles.bannerVideoThumbnailPlaceholder}>
                          <Ionicons name="play" size={13} color="#FAF6EB" />
                        </View>
                      ) : (
                        <Image source={{ uri: mediaUrl }} style={styles.bannerImageThumbnail} resizeMode="cover" />
                      )}
                    </View>
                  )}

                  {/* Titre & Aperçu enveloppant nettoyé */}
                  <View style={{ flex: 1, marginHorizontal: 10 }}>
                    <Text style={styles.announcementBandText} numberOfLines={2}>
                      {currentAnnonce.titre_bande}
                    </Text>
                    {cleanDesc ? (
                      <Text style={styles.announcementBandSubText} numberOfLines={2}>
                        {cleanDesc}
                      </Text>
                    ) : null}
                  </View>

                  {/* Compteur de Pile / Navigation interactive si > 1 */}
                  {totalBanners > 1 ? (
                    <View style={styles.stackIndicatorPill}>
                      <TouchableOpacity
                        onPress={(e) => {
                          e.stopPropagation();
                          rotateToPrevBanner();
                        }}
                        hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                      >
                        <Ionicons name="chevron-back" size={13} color="#FAF6EB" />
                      </TouchableOpacity>
                      <Text style={styles.stackCountText}>
                        {currBannerIdx + 1}/{totalBanners}
                      </Text>
                      <TouchableOpacity
                        onPress={(e) => {
                          e.stopPropagation();
                          rotateToNextBanner();
                        }}
                        hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                      >
                        <Ionicons name="chevron-forward" size={13} color="#FAF6EB" />
                      </TouchableOpacity>
                    </View>
                  ) : (
                    <View style={styles.announcementChevronCircle}>
                      <Ionicons name="chevron-forward" size={14} color="#FAF6EB" />
                    </View>
                  )}
                </TouchableOpacity>
              </Animated.View>
            </View>
          );
        })()}

        {/* 4. Module Isolé Résultats (recherche exacte PREFIXE-ANNEE:MATRICULE) OU Grille Classique */}
        {estModeRechercheResultat ? (
          <View style={{ paddingHorizontal: 16, paddingBottom: 24, gap: 14 }}>
            <View style={styles.gridHeader}>
              <Text style={styles.sectionTitle}>Recherche exacte de résultat</Text>
              <Text style={styles.resultCount}>
                {rechercheResultatEnCours ? 'Vérification…' : resultatExamenTrouve ? '1 résultat' : '0 résultat'}
              </Text>
            </View>

            {rechercheResultatEnCours ? (
              <View style={styles.emptyContainer}>
                <ActivityIndicator size="large" color={couleurs.primaire} />
                <Text style={styles.emptyText}>Recherche sécurisée en cours…</Text>
              </View>
            ) : resultatExamenAuthRequise || !estConnecteGoogle ? (
              <View style={styles.emptyContainer}>
                <Ionicons name="lock-closed-outline" size={44} color={couleurs.primaire} />
                <Text style={[styles.emptyText, { textAlign: 'center', paddingHorizontal: 16, fontWeight: '700' }]}>
                  {resultatExamenMessageVide ||
                    'Connectez-vous avec votre compte Google pour rechercher et consulter un résultat d’examen.'}
                </Text>
                <TouchableOpacity
                  style={{
                    marginTop: 14,
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 8,
                    backgroundColor: '#6B1124',
                    paddingHorizontal: 18,
                    paddingVertical: 12,
                    borderRadius: 14,
                  }}
                  activeOpacity={0.85}
                  onPress={() => {
                    setMotifGating('resultat');
                    setModaleGatingVisible(true);
                  }}
                >
                  <Ionicons name="logo-google" size={18} color="#FAF6EB" />
                  <Text style={{ color: '#FAF6EB', fontSize: 13.5, fontWeight: '800' }}>
                    Se connecter avec Google
                  </Text>
                </TouchableOpacity>
              </View>
            ) : resultatExamenTrouve ? (
              <CarteResultatNeutre
                resultat={resultatExamenTrouve}
                onPress={() => setModaleResultatVisible(true)}
              />
            ) : (
              <View style={styles.emptyContainer}>
                <Ionicons
                  name={resultatExamenErreurReseau ? 'cloud-offline-outline' : 'search-outline'}
                  size={44}
                  color={resultatExamenErreurReseau ? couleurs.primaire : couleurs.texteSecondaire}
                />
                <Text style={[styles.emptyText, { textAlign: 'center', paddingHorizontal: 16 }]}>
                  {resultatExamenMessageVide || 'Aucun résultat actif trouvé pour cette clé.'}
                </Text>
                {resultatExamenErreurReseau && (
                  <TouchableOpacity
                    style={{
                      marginTop: 12,
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 6,
                      backgroundColor: '#6B1124',
                      paddingHorizontal: 16,
                      paddingVertical: 10,
                      borderRadius: 12,
                    }}
                    activeOpacity={0.85}
                    onPress={() => setTentativeRechercheResultat((k) => k + 1)}
                  >
                    <Ionicons name="refresh" size={16} color="#FAF6EB" />
                    <Text style={{ color: '#FAF6EB', fontSize: 13, fontWeight: '800' }}>Réessayer</Text>
                  </TouchableOpacity>
                )}
              </View>
            )}
          </View>
        ) : (
          <>
            <View style={styles.gridHeader}>
              <Text style={styles.sectionTitle}>Documents disponibles</Text>
              <Text style={styles.resultCount}>
                {loading ? '...' : `${filteredDocuments.length} document${filteredDocuments.length > 1 ? 's' : ''}`}
              </Text>
            </View>

            {loading ? (
              <View style={styles.gridContainer}>
                <View style={styles.columnWrapper}>
                  <SkeletonCarte largeur={largeurCarte} />
                  <SkeletonCarte largeur={largeurCarte} />
                </View>
                <View style={styles.columnWrapper}>
                  <SkeletonCarte largeur={largeurCarte} />
                  <SkeletonCarte largeur={largeurCarte} />
                </View>
              </View>
            ) : error ? (
              <View style={styles.errorContainer}>
                <Ionicons name="cloud-offline-outline" size={48} color="#E74C3C" />
                <Text style={styles.errorText}>{error}</Text>
                <TouchableOpacity style={styles.retryBtn} onPress={() => loadDocuments(true)}>
                  <Text style={styles.retryBtnText}>Réessayer</Text>
                </TouchableOpacity>
              </View>
            ) : filteredDocuments.length === 0 ? (
              <View style={styles.emptyContainer}>
                <Ionicons name="document-text-outline" size={48} color={couleurs.texteSecondaire} />
                <Text style={styles.emptyText}>Aucun document disponible pour le moment</Text>
              </View>
            ) : (
              <View style={styles.gridContainer}>
                {Platform.OS === 'web' ? (
                  Array.from({ length: Math.ceil(filteredDocuments.length / nombreColonnes) }).map((_, rowIndex) => {
                    const sliceStart = rowIndex * nombreColonnes;
                    const rowItems = filteredDocuments.slice(sliceStart, sliceStart + nombreColonnes);
                    return (
                      <View key={`grid-row-${rowIndex}`} style={[styles.columnWrapper, { marginBottom: 16 }]}>
                        {rowItems.map((item) => (
                          <CarteDocument
                            key={item.id}
                            document={item}
                            largeur={largeurCarte}
                            modeSelection={modeSelection}
                            estSelectionne={selectedDocIds.includes(item.id)}
                            onToggleSelection={toggleSelectionDocument}
                            onLongPressMenu={(doc) => setDocMenuAppuiLong(doc)}
                            onPartagerDirect={partagerDocument}
                            onPress={() =>
                              navigation.navigate('DocumentViewer', {
                                document: item,
                                onUnlock: (id) => {
                                  debloquerDocument(id);
                                },
                              })
                            }
                            onUnlockPress={() => handleUnlock(item.id, item.prix)}
                          />
                        ))}
                      </View>
                    );
                  })
                ) : (
                  <FlatList
                    key={nombreColonnes}
                    keyboardShouldPersistTaps="handled"
                    data={filteredDocuments}
                    extraData={{ modeSelection, selectedDocIds }}
                    renderItem={renderDocumentCard}
                    keyExtractor={(item) => item.id}
                    numColumns={nombreColonnes}
                    scrollEnabled={false}
                    columnWrapperStyle={styles.columnWrapper}
                  />
                )}
              </View>
            )}
          </>
        )}

        {/* ─── Pied de Page (Footer) Accessible & Conforme Google Play ───── */}
        <View style={styles.footerContainer}>
          <View style={styles.footerBrandRow}>
            <Text style={[styles.footerBrandText, { color: couleurs.texte }]}>cauZon</Text>
            <View style={styles.footerDot} />
            <Text style={[styles.footerTagline, { color: couleurs.texteSecondaire }]}>
              Plateforme Académique Certifiée
            </Text>
          </View>

          <View style={styles.footerLinksRow}>
            <TouchableOpacity
              onPress={() => navigation.navigate('PolitiqueConfidentialite')}
              style={styles.footerLinkTouch}
              activeOpacity={0.7}
              accessibilityLabel="Consulter la Politique de Confidentialité"
              accessibilityRole="link"
            >
              <Ionicons name="shield-checkmark-outline" size={13} color={couleurs.primaire} />
              <Text style={[styles.footerLinkText, { color: couleurs.primaire }]}>
                Politique de Confidentialité
              </Text>
            </TouchableOpacity>

            <Text style={[styles.footerLinkSeparator, { color: couleurs.texteSecondaire }]}>•</Text>

            <TouchableOpacity
              onPress={() => setSettingsVisible(true)}
              style={styles.footerLinkTouch}
              activeOpacity={0.7}
              accessibilityLabel="Consulter les Mentions Légales et CGU"
              accessibilityRole="link"
            >
              <Text style={[styles.footerLinkText, { color: couleurs.texteSecondaire }]}>
                CGU & Mentions Légales
              </Text>
            </TouchableOpacity>

            <Text style={[styles.footerLinkSeparator, { color: couleurs.texteSecondaire }]}>•</Text>

            <TouchableOpacity
              onPress={() => {
                Linking.openURL('mailto:support@cauzon.ci').catch(() => {});
              }}
              style={styles.footerLinkTouch}
              activeOpacity={0.7}
              accessibilityLabel="Écrire au support cauZon"
              accessibilityRole="link"
            >
              <Text style={[styles.footerLinkText, { color: couleurs.texteSecondaire }]}>
                support@cauzon.ci
              </Text>
            </TouchableOpacity>
          </View>

          <Text style={[styles.footerCopyrightText, { color: couleurs.texteSecondaire }]}>
            © 2026 cauZon. Tous droits réservés. Conforme aux exigences Google Play.
          </Text>
        </View>

        <View style={styles.spacer} />
      </ScrollView>
    </View>


      <ModaleParametres
        visible={settingsVisible}
        onClose={() => setSettingsVisible(false)}
      />

      {/* 🔔 Modale d'invite contextuelle pour les notifications push */}
      <ModaleDemandeNotification
        visible={notifInviteVisible}
        onClose={() => setNotifInviteVisible(false)}
      />

      {/* Modale Lecteur de Notification (Annonce Signature cauZon) */}
      <Modal
        visible={annonceModalVisible}
        transparent={true}
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => setAnnonceModalVisible(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={[styles.modalCard, { backgroundColor: couleurs.blanc, borderColor: couleurs.bordure }]}>
            {/* Header Bordeaux Signature cauZon */}
            <View style={[styles.modalHeader, { backgroundColor: '#6B1124' }]}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <View style={{ width: 34, height: 34, borderRadius: 17, backgroundColor: 'rgba(255,255,255,0.18)', justifyContent: 'center', alignItems: 'center' }}>
                  <Ionicons
                    name={
                      selectedAnnonce?.type_importance === 'urgent'
                        ? 'alert-circle'
                        : selectedAnnonce?.type_importance === 'promo'
                        ? 'gift'
                        : 'megaphone'
                    }
                    size={18}
                    color="#FAF6EB"
                  />
                </View>
                <View>
                  <Text style={[styles.modalHeaderTitle, { color: '#FAF6EB' }]}>
                    {selectedAnnonce?.type_importance === 'urgent'
                      ? 'Alerte Urgente'
                      : selectedAnnonce?.type_importance === 'promo'
                      ? 'Offre Spéciale'
                      : 'Annonce Officielle'}
                  </Text>
                  <Text style={{ fontSize: 11, color: 'rgba(250,246,235,0.7)', fontWeight: '600' }}>
                    Université cauZon
                  </Text>
                </View>
              </View>
              <TouchableOpacity onPress={() => setAnnonceModalVisible(false)} style={styles.closeModalBtn}>
                <Ionicons name="close" size={20} color="#FAF6EB" />
              </TouchableOpacity>
            </View>

            <ScrollView contentContainerStyle={styles.modalBody}>
              {(() => {
                const selectedMediaMatch = selectedAnnonce?.contenu_detaille?.match(/\[MEDIA:(image|video):([^\]]+)\]/);
                const selectedMediaType = selectedMediaMatch ? (selectedMediaMatch[1] as 'image' | 'video') : null;
                const selectedMediaUrl = selectedMediaMatch ? selectedMediaMatch[2] : null;
                const selectedCleanDesc = selectedAnnonce?.contenu_detaille?.replace(/\[MEDIA:(image|video):([^\]]+)\]/, '').trim();

                return (
                  <>
                    <Text style={[styles.annonceTitre, { color: couleurs.texte }]}>
                      {selectedAnnonce?.titre_bande}
                    </Text>

                    {/* Média visuel attaché (Photo promotionnelle ou Vidéo marketing) */}
                    {selectedMediaUrl && (
                      <View style={styles.modalMediaContainer}>
                        {selectedMediaType === 'video' ? (
                          Platform.OS === 'web' ? (
                            <video
                              src={selectedMediaUrl}
                              controls
                              autoPlay
                              muted
                              style={{ width: '100%', maxHeight: 240, borderRadius: 12, backgroundColor: '#000', outline: 'none' }}
                            />
                          ) : (
                            <View style={{ width: '100%', height: 180, backgroundColor: '#000', borderRadius: 12, justifyContent: 'center', alignItems: 'center' }}>
                              <Ionicons name="play-circle" size={54} color="#FAF6EB" />
                              <Text style={{ color: '#FAF6EB', fontSize: 12, fontWeight: '700', marginTop: 6 }}>Vidéo Marketing</Text>
                            </View>
                          )
                        ) : (
                          <Image
                            source={{ uri: selectedMediaUrl }}
                            style={styles.modalBannerImage}
                            resizeMode="cover"
                          />
                        )}
                      </View>
                    )}
                    
                    <Text style={[styles.annonceContenu, { color: couleurs.texteSecondaire }]}>
                      {selectedCleanDesc || selectedAnnonce?.contenu_detaille}
                    </Text>
                  </>
                );
              })()}

              {docAssocie && (
                <View style={[styles.promotedDocCard, { backgroundColor: couleurs.fond, borderColor: '#6B1124' }]}>
                  <Text style={styles.promotedLabel}>📘 Document Associé</Text>
                  <View style={styles.promotedDocInfo}>
                    <View style={{ width: 44, height: 44, borderRadius: 10, backgroundColor: 'rgba(107,17,36,0.1)', justifyContent: 'center', alignItems: 'center' }}>
                      <Ionicons name="document-text" size={26} color="#6B1124" />
                    </View>
                    <View style={{ flex: 1, marginLeft: 12 }}>
                      <Text style={[styles.promotedDocTitle, { color: couleurs.texte }]} numberOfLines={1}>
                        {docAssocie.titre}
                      </Text>
                      <Text style={styles.promotedDocMeta}>
                        {docAssocie.categorie} • {(docAssocie.nombrePages || (docAssocie as any).total_pages || (docAssocie as any).page_count || (docAssocie as any).nombre_pages || 0) > 0 ? `${docAssocie.nombrePages || (docAssocie as any).total_pages || (docAssocie as any).page_count || (docAssocie as any).nombre_pages} pages` : 'Document complet'}
                      </Text>
                    </View>
                  </View>
                  <TouchableOpacity
                    style={[styles.promotedActionBtn, { backgroundColor: '#6B1124' }]}
                    onPress={naviguerVersDocAssocie}
                  >
                    <Text style={[styles.promotedActionText, { color: '#FAF6EB' }]}>
                      Accéder au cours
                    </Text>
                    <Ionicons name="arrow-forward" size={16} color="#FAF6EB" style={{ marginLeft: 6 }} />
                  </TouchableOpacity>
                </View>
              )}
            </ScrollView>

            <View style={styles.modalFooter}>
              <TouchableOpacity
                style={[styles.modalCloseFooterBtn, { backgroundColor: '#6B1124' }]}
                onPress={() => setAnnonceModalVisible(false)}
              >
                <Text style={[styles.modalCloseFooterText, { color: '#FAF6EB' }]}>J'ai compris</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* Pop-up de verrouillage (Gating) pour les utilisateurs non connectés */}
      <ModaleConnexionRequise
        visible={modaleGatingVisible}
        onClose={() => {
          setModaleGatingVisible(false);
          setCibleGating(null);
        }}
        motif={motifGating}
        titreDocument={cibleGating?.titre}
        onConnexionReussie={() => {
          setModaleGatingVisible(false);
          if (cibleGating) {
            const cible = cibleGating;
            setCibleGating(null);
            handleUnlock(cible.id, cible.prix);
          }
        }}
      />

      {/* Barre flottante de sélection multiple (Acheter / Acquérir VIP / Partager en lot + Sortie rapide) */}
      {modeSelection && (
        <View
          style={{
            position: 'absolute',
            left: 12,
            right: 12,
            bottom: Platform.OS === 'web' ? 16 : 12,
            zIndex: 60,
            backgroundColor: couleurs.fondCarte,
            borderRadius: 20,
            padding: 12,
            borderWidth: 1.5,
            borderColor: couleurs.primaire,
            shadowColor: '#000',
            shadowOffset: { width: 0, height: 6 },
            shadowOpacity: 0.22,
            shadowRadius: 14,
            elevation: 10,
            gap: 8,
          }}
        >
          {/* En-tête : compteur + bouton Annuler */}
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <Text style={{ fontSize: 13.5, fontWeight: '900', color: couleurs.texte }}>
              {selectedDocIds.length} document{selectedDocIds.length > 1 ? 's' : ''} sélectionné{selectedDocIds.length > 1 ? 's' : ''}
            </Text>
            <TouchableOpacity
              onPress={quitterSelection}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              accessibilityLabel="Quitter la sélection"
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 4,
                paddingHorizontal: 10,
                paddingVertical: 5,
                borderRadius: 10,
                borderWidth: 1,
                borderColor: couleurs.bordure,
                backgroundColor: couleurs.fond,
              }}
            >
              <Ionicons name="close" size={14} color={couleurs.texteSecondaire} />
              <Text style={{ fontSize: 12, fontWeight: '800', color: couleurs.texte }}>Annuler</Text>
            </TouchableOpacity>
          </View>

          {/* Alerte capacité bibliothèque en amont si dépassement */}
          {depasseQuotaSelection && (
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 8,
                padding: 8,
                borderRadius: 12,
                backgroundColor: 'rgba(239, 68, 68, 0.12)',
                borderWidth: 1,
                borderColor: 'rgba(239, 68, 68, 0.4)',
              }}
            >
              <Ionicons name="alert-circle" size={16} color="#DC2626" />
              <Text style={{ flex: 1, fontSize: 11.5, fontWeight: '700', color: '#DC2626' }}>
                {placesRestantesBiblio === 0
                  ? `Bibliothèque pleine (${occupeBiblio}/${capaciteBiblioMax}). Étendez (+21 docs · 1 500 F).`
                  : `${placesRestantesBiblio} place${placesRestantesBiblio > 1 ? 's' : ''} restante${placesRestantesBiblio > 1 ? 's' : ''} pour ${docsAchetablesSelection.length} documents. Ajustez ou ajoutez +21 places.`}
              </Text>
              <TouchableOpacity
                onPress={() => setStorageModalVisible(true)}
                style={{ backgroundColor: '#DC2626', paddingHorizontal: 8, paddingVertical: 5, borderRadius: 8 }}
              >
                <Text style={{ color: '#FFFFFF', fontSize: 11, fontWeight: '800' }}>+21 (1 500 F)</Text>
              </TouchableOpacity>
            </View>
          )}

          {/* Suggestion Pass VIP dès 4 documents sélectionnés */}
          {docsAchetablesSelection.length >= 4 && !estVip && (
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 8,
                padding: 8,
                borderRadius: 12,
                backgroundColor: 'rgba(245, 158, 11, 0.14)',
                borderWidth: 1,
                borderColor: 'rgba(245, 158, 11, 0.45)',
              }}
            >
              <Ionicons name="sparkles" size={16} color="#B45309" />
              <Text style={{ flex: 1, fontSize: 11.5, fontWeight: '600', color: couleurs.texte }}>
                Avec le Pass VIP (1 000 F / mois · 30 j), profitez de 10 acquisitions incluses + consultation libre !
              </Text>
              <TouchableOpacity
                onPress={handleOuvrirVip}
                style={{ backgroundColor: '#B45309', paddingHorizontal: 9, paddingVertical: 5, borderRadius: 8 }}
              >
                <Text style={{ color: '#FFFFFF', fontSize: 11, fontWeight: '800' }}>Pass VIP</Text>
              </TouchableOpacity>
            </View>
          )}

          {/* Actions groupées : Partager + Acquérir VIP (si VIP avec crédits) + Acheter N x 200 F */}
          <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            <TouchableOpacity
              onPress={handlePartagerLotSelection}
              disabled={partageLotEnCours || docsPartageablesSelection.length === 0}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 5,
                paddingVertical: 11,
                paddingHorizontal: 13,
                borderRadius: 12,
                borderWidth: 1.5,
                borderColor: couleurs.primaire,
                backgroundColor: couleurs.fond,
                opacity: partageLotEnCours || docsPartageablesSelection.length === 0 ? 0.5 : 1,
              }}
            >
              {partageLotEnCours ? (
                <ActivityIndicator size="small" color={couleurs.primaire} />
              ) : (
                <Ionicons name="share-social-outline" size={16} color={couleurs.primaire} />
              )}
              <Text style={{ fontSize: 13, fontWeight: '800', color: couleurs.primaire }}>
                Partager
              </Text>
            </TouchableOpacity>

            {estVip && creditsAbonnementRestants > 0 && docsAchetablesSelection.length > 0 && (
              <TouchableOpacity
                onPress={handleAcquerirLotVipSelection}
                disabled={acquisitionVipLotEnCours}
                style={{
                  flex: 1,
                  minWidth: 120,
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 5,
                  paddingVertical: 11,
                  paddingHorizontal: 12,
                  borderRadius: 12,
                  backgroundColor: '#B45309',
                  opacity: acquisitionVipLotEnCours ? 0.65 : 1,
                }}
              >
                {acquisitionVipLotEnCours ? (
                  <ActivityIndicator size="small" color="#FFFFFF" />
                ) : (
                  <Ionicons name="sparkles" size={15} color="#FAF6EB" />
                )}
                <Text style={{ fontSize: 13, fontWeight: '900', color: '#FAF6EB' }} numberOfLines={1}>
                  Acquérir VIP ({docsAchetablesSelection.length})
                </Text>
              </TouchableOpacity>
            )}

            <TouchableOpacity
              onPress={handleAcheterLotSelection}
              disabled={docsAchetablesSelection.length === 0}
              style={{
                flex: 1,
                minWidth: 130,
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 6,
                paddingVertical: 11,
                paddingHorizontal: 14,
                borderRadius: 12,
                backgroundColor: couleurs.primaire,
                opacity: docsAchetablesSelection.length === 0 ? 0.5 : 1,
              }}
            >
              <Ionicons name="cart" size={16} color="#FFFFFF" />
              <Text style={{ fontSize: 13, fontWeight: '900', color: '#FFFFFF' }} numberOfLines={1}>
                Acheter ({montantLotSelection.toLocaleString('fr-FR')} F)
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      )}

      {/* Menu d'appui long (2–4 s) : 1) Partager  2) Sélectionner */}
      <MenuAppuiLongDocument
        visible={Boolean(docMenuAppuiLong)}
        titreDocument={docMenuAppuiLong?.titre || ''}
        peutPartager={!docMenuAppuiLong?.estImporte}
        onPartager={() => {
          if (docMenuAppuiLong) partagerDocument(docMenuAppuiLong);
        }}
        onSelectionner={() => {
          if (docMenuAppuiLong) {
            setModeSelection(true);
            setSelectedDocIds((prev) =>
              prev.includes(docMenuAppuiLong.id) ? prev : [...prev, docMenuAppuiLong.id]
            );
          }
        }}
        onClose={() => setDocMenuAppuiLong(null)}
      />

      {/* Modale d'abonnement / renouvellement Pass VIP */}
      <ModaleVip
        visible={vipModalVisible}
        onClose={() => setVipModalVisible(false)}
        onSuccess={() => {
          rafraichirDroitsUtilisateur();
          loadDocuments(true);
          quitterSelection();
        }}
      />

      {/* Modale d'extension bibliothèque (+21 documents · 1 500 FCFA) */}
      <ModaleStockage
        visible={storageModalVisible}
        onClose={() => setStorageModalVisible(false)}
        onSuccess={() => {
          setStorageModalVisible(false);
          rafraichirDroitsUtilisateur();
        }}
      />

      {/* Modale d'achat à l'acte (200 FCFA ou lot N x 200 FCFA) */}
      {documentPourAchat && (
        <ModaleAchat
          visible={modaleAchatVisible}
          onClose={() => {
            setModaleAchatVisible(false);
            setDocumentPourAchat(null);
            setLotPourAchat(undefined);
            setForcerAchatPermanent(false);
          }}
          onSuccess={(mode) => {
            const estLot = Boolean(lotPourAchat && lotPourAchat.length > 1);
            const nb = estLot ? lotPourAchat!.length : 1;
            const titre = documentPourAchat.titre;
            setModaleAchatVisible(false);
            setDocumentPourAchat(null);
            setLotPourAchat(undefined);
            setForcerAchatPermanent(false);
            quitterSelection();
            rafraichirDroitsUtilisateur();
            loadDocuments(true);
            if (mode === 'vip') {
              notifierSuccesAvecBoutonBiblio(
                'vip',
                'Bibliothèque VIP 👑',
                `"${titre}" a été ajouté à votre bibliothèque VIP. Consultable avec ou sans connexion.`
              );
            } else {
              notifierSuccesAvecBoutonBiblio(
                'permanent',
                'Achat confirmé 🎉',
                estLot
                  ? `${nb} documents ajoutés à votre bibliothèque permanente. Consultables avec ou sans connexion.`
                  : `"${titre}" est dans votre bibliothèque permanente à vie. Consultable avec ou sans connexion.`
              );
            }
          }}
          documentTitle={documentPourAchat.titre}
          documentId={documentPourAchat.id}
          documentPrix={documentPourAchat.prix ?? 200}
          documentAuthorId={(documentPourAchat as any).author_id}
          forcerAchatPermanent={forcerAchatPermanent}
          documentsLot={lotPourAchat}
          onOuvrirExtensionStockage={() => setStorageModalVisible(true)}
        />
      )}

      {/* Modale isolée de consultation & téléchargement PDF d'une page (résultats d'examens temporaires) */}
      <ModaleConsultationResultat
        visible={modaleResultatVisible}
        resultatNeutre={resultatExamenTrouve}
        onClose={() => setModaleResultatVisible(false)}
        onTelechargementTermine={() => {
          setModaleResultatVisible(false);
          setResultatExamenTrouve(null);
          setSearchQuery('');
        }}
      />
      </View>
    </TransitionPage>
  );
}

const getStyles = (couleurs: any) => StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: couleurs.fond,
    width: '100%',
  },
  header: {
    backgroundColor: couleurs.fondEntete,
    paddingHorizontal: 20,
    paddingTop: Platform.OS === 'ios' ? 54 : (StatusBar.currentHeight ? StatusBar.currentHeight + 8 : 32),
    paddingBottom: 12,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
    borderBottomWidth: 1,
    borderBottomColor: couleurs.bordure,
  },
  posteurBtn: {
    position: 'absolute',
    left: 20,
    top: Platform.OS === 'ios' ? 56 : (StatusBar.currentHeight ? StatusBar.currentHeight + 10 : 34),
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: couleurs.estSombre ? 'rgba(255, 255, 255, 0.08)' : 'rgba(245, 235, 208, 0.15)',
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 1.5,
    borderColor: couleurs.accent,
  },
  posteurBadge: {
    position: 'absolute',
    right: -3,
    bottom: -3,
    width: 17,
    height: 17,
    borderRadius: 9,
    backgroundColor: '#10B981',
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 1.5,
    borderColor: couleurs.fondEntete,
  },
  profileBtn: {
    position: 'absolute',
    right: 20,
    top: Platform.OS === 'ios' ? 56 : (StatusBar.currentHeight ? StatusBar.currentHeight + 10 : 34),
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: couleurs.estSombre ? 'rgba(255, 255, 255, 0.08)' : 'rgba(245, 235, 208, 0.15)',
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 1.5,
    borderColor: couleurs.accent,
  },
  profileEmoji: {
    fontSize: 22,
  },
  profileSettingsGearBadge: {
    position: 'absolute',
    bottom: -2,
    right: -2,
    backgroundColor: couleurs.primaire,
    width: 16,
    height: 16,
    borderRadius: 8,
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: couleurs.blanc,
  },
  appName: {
    fontSize: 48,
    fontWeight: '900',
    color: couleurs.texteEntete,
    letterSpacing: 1,
    textAlign: 'center',
    lineHeight: Platform.OS === 'ios' ? 56 : 52,
  },
  searchContainer: {
    paddingHorizontal: 16,
    marginTop: 6,
    marginBottom: 4,
  },
  searchBar: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: couleurs.blanc,
    borderRadius: 20,
    paddingHorizontal: 12,
    height: 38,
    borderWidth: 1,
    borderColor: couleurs.bordure,
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.04,
    shadowRadius: 4,
    elevation: 2,
  },
  searchInput: {
    flex: 1,
    marginLeft: 8,
    color: couleurs.texte,
    fontSize: 13,
    fontWeight: '500',
  },
  scrollContent: {
    paddingTop: 10,
    flexGrow: 1,
  },
  categoriesContainer: {
    marginBottom: 4,
    ...(Platform.OS === 'web' ? ({
      touchAction: 'pan-x',
    } as any) : {}),
  },
  categoryScroll: {
    flexGrow: 0,
    ...(Platform.OS === 'web' ? ({
      touchAction: 'pan-x',
      WebkitOverflowScrolling: 'touch',
      overscrollBehaviorX: 'contain',
    } as any) : {}),
  },
  sectionTitle: {
    fontSize: 18,
    fontWeight: 'bold',
    color: couleurs.primaire,
    marginHorizontal: 20,
    marginBottom: 10,
  },
  categoriesList: {
    paddingHorizontal: 12,
  },
  categoryBtn: {
    paddingHorizontal: 13,
    paddingVertical: 6,
    borderRadius: 15,
    backgroundColor: couleurs.blanc,
    marginHorizontal: 3,
    borderWidth: 1,
    borderColor: couleurs.bordure,
  },
  categoryBtnActive: {
    backgroundColor: couleurs.primaire,
    borderColor: couleurs.primaire,
  },
  categoryBtnText: {
    fontSize: 12,
    fontWeight: '600',
    color: couleurs.texte,
  },
  categoryBtnTextActive: {
    color: couleurs.accent,
  },

  gridHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 20,
    marginBottom: 10,
  },
  resultCount: {
    fontSize: 12,
    color: couleurs.texteSecondaire,
    fontWeight: '600',
  },
  gridContainer: {
    paddingHorizontal: 12,
  },
  columnWrapper: {
    justifyContent: 'flex-start',
    gap: 16,
    paddingHorizontal: 8,
    flexDirection: 'row',
  },
  emptyContainer: {
    padding: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyText: {
    marginTop: 10,
    fontSize: 14,
    color: couleurs.texteSecondaire,
  },
  spacer: {
    height: 40,
  },
  skeletonCard: {
    flex: 1,
    margin: 8,
    borderRadius: 16,
    borderWidth: 1,
    overflow: 'hidden',
    height: 230,
  },
  skeletonCover: {
    width: '100%',
    height: 110,
  },
  skeletonContent: {
    padding: 12,
    gap: 8,
  },
  skeletonLineShort: {
    height: 10,
    width: '40%',
    borderRadius: 4,
  },
  skeletonLineLong: {
    height: 12,
    width: '90%',
    borderRadius: 4,
  },
  skeletonLineMedium: {
    height: 10,
    width: '70%',
    borderRadius: 4,
  },
  skeletonRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 12,
  },
  skeletonBadge: {
    height: 16,
    width: 50,
    borderRadius: 8,
  },
  skeletonPrice: {
    height: 16,
    width: 40,
    borderRadius: 4,
  },
  errorContainer: {
    paddingVertical: 40,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
  },
  errorText: {
    fontSize: 14,
    color: couleurs.texte,
    fontWeight: '500',
    textAlign: 'center',
    paddingHorizontal: 24,
  },
  retryBtn: {
    backgroundColor: couleurs.primaire,
    paddingVertical: 10,
    paddingHorizontal: 24,
    borderRadius: 20,
  },
  retryBtnText: {
    color: '#FFFFFF',
    fontWeight: 'bold',
    fontSize: 13,
  },

  // Styles de la bande d'annonce dynamiques — Format Large, Enveloppant & Signature cauZon
  bannerStackContainer: {
    position: 'relative',
    marginHorizontal: 16,
    marginTop: 10,
    marginBottom: 16,
  },
  bannerStackedBackCard: {
    position: 'absolute',
    top: 6,
    left: 10,
    right: 10,
    bottom: -6,
    borderRadius: 18,
    borderWidth: 1,
    opacity: 0.6,
    transform: [{ scaleX: 0.96 }],
  },
  announcementBand: {
    borderRadius: 18,
    borderWidth: 1.5,
    overflow: 'hidden',
    shadowColor: '#6B1124',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.28,
    shadowRadius: 14,
    elevation: 6,
  },
  stackIndicatorPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: 'rgba(0, 0, 0, 0.32)',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.2)',
  },
  stackCountText: {
    fontSize: 11.5,
    fontWeight: '800',
    color: '#FAF6EB',
    letterSpacing: 0.5,
  },
  announcementBandContent: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 15,
  },
  announcementIconBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 20,
  },
  announcementBadgeLabel: {
    color: '#FAF6EB',
    fontSize: 10.5,
    fontWeight: '800',
    letterSpacing: 0.6,
  },
  announcementBandText: {
    fontSize: 15,
    fontWeight: '800',
    color: '#FAF6EB',
    lineHeight: 20,
    letterSpacing: 0.2,
  },
  announcementBandSubText: {
    fontSize: 12.5,
    color: 'rgba(250, 246, 235, 0.88)',
    marginTop: 3,
    lineHeight: 17,
    fontWeight: '500',
  },
  announcementChevronCircle: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: 'rgba(255, 255, 255, 0.2)',
    justifyContent: 'center',
    alignItems: 'center',
    flexShrink: 0,
  },
  bannerThumbnailWrapper: {
    width: 36,
    height: 36,
    borderRadius: 9,
    overflow: 'hidden',
    marginLeft: 6,
    borderWidth: 1,
    borderColor: 'rgba(250, 246, 235, 0.3)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  bannerImageThumbnail: {
    width: 32,
    height: 32,
    borderRadius: 8,
  },
  bannerVideoThumbnailPlaceholder: {
    width: 32,
    height: 32,
    borderRadius: 8,
    backgroundColor: 'rgba(0, 0, 0, 0.45)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  modalMediaContainer: {
    width: '100%',
    borderRadius: 14,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: couleurs.bordure,
    marginBottom: 16,
    backgroundColor: '#000',
  },
  modalBannerImage: {
    width: '100%',
    height: 200,
    borderRadius: 14,
  },

  // Modale Notification/Lecteur d'annonce — Signature cauZon
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.65)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  modalCard: {
    width: '100%',
    maxWidth: 520,
    maxHeight: '85%',
    borderRadius: 24,
    borderWidth: 1,
    overflow: 'hidden',
    elevation: 12,
    shadowColor: '#6B1124',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.25,
    shadowRadius: 20,
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 22,
    paddingVertical: 18,
  },
  modalHeaderTitle: {
    fontSize: 16,
    fontWeight: '800',
    letterSpacing: 0.3,
  },
  closeModalBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: 'rgba(255, 255, 255, 0.18)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  modalBody: {
    padding: 24,
  },
  annonceTitre: {
    fontSize: 20,
    fontWeight: '800',
    marginBottom: 14,
    lineHeight: 26,
    fontFamily: 'Outfit, sans-serif',
  },
  annonceContenu: {
    fontSize: 15,
    lineHeight: 23,
    marginBottom: 24,
  },
  promotedDocCard: {
    padding: 16,
    borderRadius: 16,
    borderWidth: 1.5,
    marginTop: 8,
  },
  promotedLabel: {
    fontSize: 11,
    fontWeight: '800',
    color: couleurs.primaire,
    textTransform: 'uppercase',
    letterSpacing: 0.6,
    marginBottom: 12,
  },
  promotedDocInfo: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 16,
  },
  promotedDocTitle: {
    fontSize: 14.5,
    fontWeight: '700',
  },
  promotedDocMeta: {
    fontSize: 12,
    color: '#7D6B6E',
    marginTop: 3,
  },
  promotedActionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 12,
    borderRadius: 12,
    shadowColor: '#6B1124',
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.2,
    shadowRadius: 6,
    elevation: 3,
  },
  promotedActionText: {
    fontSize: 13.5,
    fontWeight: 'bold',
    letterSpacing: 0.3,
  },
  modalFooter: {
    padding: 18,
    borderTopWidth: 1,
    borderTopColor: 'rgba(0, 0, 0, 0.06)',
    flexDirection: 'row',
    justifyContent: 'flex-end',
  },
  modalCloseFooterBtn: {
    paddingVertical: 11,
    paddingHorizontal: 24,
    borderRadius: 12,
  },
  modalCloseFooterText: {
    fontSize: 13.5,
    fontWeight: '800',
  },
  footerContainer: {
    paddingVertical: 24,
    paddingHorizontal: 16,
    alignItems: 'center',
    justifyContent: 'center',
    borderTopWidth: 1,
    borderTopColor: couleurs.bordure,
    marginTop: 20,
    gap: 8,
  },
  footerBrandRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  footerBrandText: {
    fontSize: 14,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  footerDot: {
    width: 4,
    height: 4,
    borderRadius: 2,
    backgroundColor: '#7F011F',
  },
  footerTagline: {
    fontSize: 12,
    fontWeight: '500',
  },
  footerLinksRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    marginTop: 4,
  },
  footerLinkTouch: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingVertical: 4,
    paddingHorizontal: 6,
  },
  footerLinkText: {
    fontSize: 12,
    fontWeight: '600',
  },
  footerLinkSeparator: {
    fontSize: 11,
    opacity: 0.6,
  },
  footerCopyrightText: {
    fontSize: 11,
    textAlign: 'center',
    marginTop: 4,
    opacity: 0.8,
  },
});

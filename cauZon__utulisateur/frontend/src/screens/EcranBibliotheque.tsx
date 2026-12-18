import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  StyleSheet,
  Text,
  View,
  SafeAreaView,
  ScrollView,
  TouchableOpacity,
  Pressable,
  Platform,
  StatusBar,
  TextInput,
  ActivityIndicator,
  Share,
  Vibration,
} from 'react-native';
import { useNavigation, useFocusEffect } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import * as DocumentPicker from 'expo-document-picker';
import { Ionicons } from '../components/AppIcon';
import { Document, DocumentCourse } from '../types';
import { RootStackParamList } from '../navigation/NavigateurApp';
import { useApp } from '../store/ContexteApp';
import TransitionPage from '../components/TransitionPage';
import ListeDossiers from '../components/ListeDossiers';
import JaugeStockage from '../components/JaugeStockage';
import ModaleVip from '../components/ModaleVip';
import BandeauAlerteVip from '../components/BandeauAlerteVip';
import ModaleStockage from '../components/ModaleStockage';
import ModaleAchat, { LotDocumentAchat } from '../components/ModaleAchat';
import ModaleImportDocument, { FichierImporte } from '../components/ModaleImportDocument';
import ModaleConnexionRequise from '../components/ModaleConnexionRequise';
import ModaleConfirmationCauzon from '../components/ModaleConfirmationCauzon';
import MenuAppuiLongDocument from '../components/MenuAppuiLongDocument';
import { verifierEligibiliteAchat } from '../services/servicePaiement';
import {
  fetchMesDocuments,
  chargerBibliothequeLocale,
  chargerDocumentsImportes,
  copierFichierVersDossierPersistant,
  stockerDansCoffreFortLocal,
  preparerSourceEnArrierePlan,
  genererLienPartageDocument,
  prechaufferApercuPartage,
  supprimerDocumentsBibliothequeLot,
} from '../services/serviceDocument';
import { useSynchronisationHorsLigne } from '../services/serviceSynchronisationHorsLigne';

type NavigationProp = NativeStackNavigationProp<RootStackParamList>;




export default function EcranBibliotheque() {
  const navigation = useNavigation<NavigationProp>();
  const {
    docsDebloquesIds,
    permanentDocIds,
    ongletBibliothequeDemande,
    demanderOngletBibliotheque,
    setDocsDebloquesIds,
    setAcquisitions: setAcquisitionsContexte,
    setDocumentsImportes: setDocumentsImportesContexte,
    couleurs,
    retirerDocumentDebloque,
    estVip,
    estAbonneVIP,
    aAccesVip,
    limiteStockage,
    aStockageEtendu,
    afficherToast,
    dateExpirationAbonnement,
    estEnLigne,
    debloquerDocument,
    utilisateur,
    estConnecteGoogle,
    rafraichirDroitsUtilisateur,
  } = useApp();
  
  const [dossierActif, setDossierActif] = useState<'permanent' | 'vip'>('permanent');
  const [vipModalVisible, setVipModalVisible] = useState(false);
  const [storageModalVisible, setStorageModalVisible] = useState(false);
  const [achatModalVisible, setAchatModalVisible] = useState(false);
  const [forcerAchatPermanent, setForcerAchatPermanent] = useState(false);
  const [importModalVisible, setImportModalVisible] = useState(false);
  const [fichierImportSelectionne, setFichierImportSelectionne] = useState<FichierImporte | null>(null);
  const [connexionModalVisible, setConnexionModalVisible] = useState(false);
  const [connexionMotif, setConnexionMotif] = useState<'achat' | 'vip' | 'import' | 'extension'>('import');
  const [documentPourAchat, setDocumentPourAchat] = useState<Document | null>(null);
  const [lotPourAchat, setLotPourAchat] = useState<LotDocumentAchat[] | undefined>(undefined);

  // Appui long & mode sélection multiple dans la bibliothèque
  const [docMenuAppuiLong, setDocMenuAppuiLong] = useState<Document | null>(null);
  const [modeSelection, setModeSelection] = useState(false);
  const [selectedLibIds, setSelectedLibIds] = useState<string[]>([]);
  const [modaleSuppressionLotVisible, setModaleSuppressionLotVisible] = useState(false);
  const [partageLotEnCours, setPartageLotEnCours] = useState(false);
  const lastLongPressLibAtRef = useRef<number>(0);

  // Modale de confirmation de suppression personnalisée CauZon
  const [modaleSuppressionVisible, setModaleSuppressionVisible] = useState(false);
  const [docASupprimer, setDocASupprimer] = useState<{
    id: string;
    libraryItemId?: string;
    titre: string;
    estImporte: boolean;
    horsCatalogue: boolean;
  } | null>(null);
  const [vipMotifOuverture, setVipMotifOuverture] = useState<'general' | 'import'>('general');

  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string | null>(null);
  const [mesDocs, setMesDocs] = useState<Document[]>([]);
  const [documentsImportes, setDocumentsImportes] = useState<Document[]>([]);
  const [acquisitions, setAcquisitions] = useState<Document[]>([]);
  const [loading, setLoading] = useState(true);
  const styles = getStyles(couleurs);

  const isVipActive = aAccesVip ?? (estVip || estAbonneVIP);

  // ⚡ Gestionnaire Offline-First & Auto-Sync
  const {
    idsEnCache,
    idsEnCours,
    estEnSynchronisation,
    progression,
    lancerSynchronisationComplete,
    synchroniserUnDocument,
    documentsEnCacheCount,
    totalDocuments,
  } = useSynchronisationHorsLigne(mesDocs, {
    autoSync: true,
    estEnLigne,
    onToast: afficherToast,
  });

  // 🛡️ Garde universelle d'ouverture du stockage
  const handleOuvrirStockage = async () => {
    const eligible = await verifierEligibiliteAchat({
      utilisateur,
      estConnecteGoogle,
      afficherToast,
      onDeclencherAuth: () => {
        setConnexionMotif('extension');
        setConnexionModalVisible(true);
      },
      motif: 'extension',
    });
    if (eligible) {
      setStorageModalVisible(true);
    }
  };

  // 🛡️ Garde universelle d'achat / transfert permanent
  const handleOuvrirAchatPermanent = async (doc: Document) => {
    const eligible = await verifierEligibiliteAchat({
      utilisateur,
      estConnecteGoogle,
      afficherToast,
      onDeclencherAuth: () => {
        setConnexionMotif('achat');
        setConnexionModalVisible(true);
      },
      motif: 'achat',
    });
    if (eligible) {
      setDocumentPourAchat(doc);
      setForcerAchatPermanent(true);
      setAchatModalVisible(true);
    }
  };

  // 🛡️ Garde universelle d'ouverture VIP
  const handleOuvrirVip = async () => {
    const eligible = await verifierEligibiliteAchat({
      utilisateur,
      estConnecteGoogle,
      afficherToast,
      onDeclencherAuth: () => {
        setConnexionMotif('vip');
        setConnexionModalVisible(true);
      },
      motif: 'vip',
    });
    if (eligible) {
      setVipMotifOuverture('general');
      setVipModalVisible(true);
    }
  };

  const executerSuppression = async (docId: string, estImporte: boolean = false, libraryItemId?: string) => {
    try {
      const { supprimerDocumentLocal } = await import('../services/serviceDocument');
      const result = await supprimerDocumentLocal(libraryItemId || docId);
      if (result.success) {
        retirerDocumentDebloque(docId);
        // Mise à jour optimiste immédiate de la liste locale
        setMesDocs((prev) => prev.filter((d) => d.id !== docId && (d as any).library_item_id !== libraryItemId));
        await Promise.all([loadLibrary(), rafraichirDroitsUtilisateur()]);
        afficherToast(
          result.message ||
            (estImporte
              ? "Le document importé a été supprimé de votre bibliothèque."
              : result.reappears_in_feed
              ? "Le cours a été retiré et est de nouveau visible dans le fil d'accueil."
              : "Le cours a été définitivement retiré de votre bibliothèque."),
          "Succès 🗑️",
          "succes"
        );
      } else {
        afficherToast(result.message || "Impossible de supprimer le document.", "Erreur ⚠️", "erreur");
      }
    } catch (err: any) {
      console.error('Erreur exécution suppression :', err);
      afficherToast("Une erreur est survenue lors de la suppression.", "Erreur ⚠️", "erreur");
    }
  };

  const confirmerSuppression = (doc: Document) => {
    const horsCatalogue = Boolean(
      doc.estImporte ||
      (doc as any).deleted_at ||
      ((doc as any).status && (doc as any).status !== 'published')
    );
    setDocASupprimer({
      id: doc.id,
      libraryItemId: (doc as any).library_item_id,
      titre: doc.titre,
      estImporte: Boolean(doc.estImporte),
      horsCatalogue,
    });
    setModaleSuppressionVisible(true);
  };

  const quitterSelectionBiblio = () => {
    setModeSelection(false);
    setSelectedLibIds([]);
  };

  const toggleSelectionLibDoc = (doc: Document) => {
    const key = doc.id;
    setSelectedLibIds((prev) => {
      const next = prev.includes(key) ? prev.filter((id) => id !== key) : [...prev, key];
      if (next.length === 0) setModeSelection(false);
      return next;
    });
  };

  const partagerDocumentBiblio = async (doc: Document) => {
    if (doc.estImporte) {
      afficherToast('Les documents personnels importés restent strictement privés.', 'Partage', 'info');
      return;
    }
    if (!utilisateur?.id) {
      setConnexionMotif('achat');
      setConnexionModalVisible(true);
      return;
    }
    const res = await genererLienPartageDocument(doc.id);
    if (!res.success || !res.share_url) {
      afficherToast(res.message || "Ce document n'est plus partageable (retiré du catalogue).", 'Partage', 'info');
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
          ? `Nouveau lien prêt (${res.share_url}) ! L’ancien lien a été remplacé.`
          : `Nouveau lien copié (${res.share_url}) ! L’ancien lien a été remplacé.`
        : partageNatifEffectue
          ? 'Lien cauZon prêt à être envoyé à vos camarades !'
          : `Lien copié (${res.share_url}) ! Partagez-le facilement avec vos camarades.`,
      'Partage cauZon',
      'succes'
    );
  };

  const docsSelectionnesBiblio = selectedLibIds
    .map((id) => mesDocs.find((d) => d.id === id))
    .filter((d): d is Document => Boolean(d));
  const docsVipTransferablesLot = docsSelectionnesBiblio.filter(
    (d) => (d.is_vip_consultation || d.library_type === 'vip') && !permanentDocIds.includes(d.id) && !d.estImporte
  );
  const docsPartageablesLotBiblio = docsSelectionnesBiblio.filter(
    (d) => !d.estImporte && !Boolean((d as any).deleted_at)
  );
  const nbHorsCatalogueDansLot = docsSelectionnesBiblio.filter(
    (d) => d.estImporte || Boolean((d as any).deleted_at) || ((d as any).status && (d as any).status !== 'published')
  ).length;

  const handlePartagerLotBiblio = async () => {
    if (partageLotEnCours) return;
    if (docsPartageablesLotBiblio.length === 0) {
      afficherToast(
        'Les documents importés ou archivés sélectionnés restent strictement privés et ne peuvent pas être partagés.',
        'Partage',
        'info'
      );
      return;
    }
    if (!utilisateur?.id) {
      setConnexionMotif('achat');
      setConnexionModalVisible(true);
      return;
    }
    if (docsPartageablesLotBiblio.length === 1) {
      setPartageLotEnCours(true);
      try {
        await partagerDocumentBiblio(docsPartageablesLotBiblio[0]);
        quitterSelectionBiblio();
      } finally {
        setPartageLotEnCours(false);
      }
      return;
    }

    setPartageLotEnCours(true);
    try {
      const resultats = await Promise.all(
        docsPartageablesLotBiblio.map(async (doc) => {
          const res = await genererLienPartageDocument(doc.id);
          return { doc, res };
        })
      );
      const valides = resultats.filter((r) => r.res.success && r.res.share_url);
      if (valides.length === 0) {
        afficherToast('Aucun des documents sélectionnés ne peut être partagé actuellement.', 'Partage', 'info');
        return;
      }

      // Pré-réchauffer l'aperçu du 1er document du lot (avec `?n=N`) avant l'ouverture de WhatsApp
      const premier = valides[0];
      await prechaufferApercuPartage(premier.res.short_code || premier.res.token, {
        batchCount: valides.length,
        coverUrl: premier.doc.coverUrl || (premier.doc as any).cover_url || null,
        maxWaitMs: 650,
      });

      // Le 1er lien embarque `?n=N` pour que WhatsApp affiche la couverture du 1er document + le total de la sélection
      const lignes = valides.map(({ doc, res }, i) => {
        const url = i === 0 ? `${res.share_url}?n=${valides.length}` : res.share_url;
        return `${i + 1}. ${doc.titre}\n${url}`;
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

      quitterSelectionBiblio();
      afficherToast(
        partageNatifEffectue
          ? `${valides.length} liens cauZon prêts à être envoyés !`
          : `${valides.length} liens cauZon copiés dans le presse-papiers !`,
        'Partage groupé',
        'succes'
      );
    } finally {
      setPartageLotEnCours(false);
    }
  };

  const executerSuppressionLot = async () => {
    const itemIds = docsSelectionnesBiblio
      .map((d) => (d as any).library_item_id || d.id)
      .filter(Boolean) as string[];
    const docIds = docsSelectionnesBiblio.map((d) => d.id);
    setModaleSuppressionLotVisible(false);
    const res = await supprimerDocumentsBibliothequeLot(itemIds, docIds);
    if (res.success) {
      docIds.forEach((id) => retirerDocumentDebloque(id));
      quitterSelectionBiblio();
      await Promise.all([loadLibrary(), rafraichirDroitsUtilisateur()]);
      afficherToast(res.message, 'Bibliothèque mise à jour 🗑️', 'succes');
    } else {
      afficherToast(res.message, 'Erreur ⚠️', 'erreur');
    }
  };

  const handleAcheterLotVipBiblio = async () => {
    if (docsVipTransferablesLot.length === 0) return;
    const eligible = await verifierEligibiliteAchat({
      utilisateur,
      estConnecteGoogle,
      afficherToast,
      onDeclencherAuth: () => {
        setConnexionMotif('achat');
        setConnexionModalVisible(true);
      },
      motif: 'achat',
    });
    if (!eligible) return;

    if (docsVipTransferablesLot.length === 1) {
      setLotPourAchat(undefined);
      setDocumentPourAchat(docsVipTransferablesLot[0]);
      setForcerAchatPermanent(true);
      setAchatModalVisible(true);
      return;
    }

    setDocumentPourAchat(docsVipTransferablesLot[0]);
    setLotPourAchat(
      docsVipTransferablesLot.map((d) => ({
        id: d.id,
        titre: d.titre,
        prix: 200,
      }))
    );
    setForcerAchatPermanent(true);
    setAchatModalVisible(true);
  };

  // Routage direct vers l'onglet demandé (ex. clic sur "Ouvrir dans ma Bibliothèque" depuis l'Accueil)
  useEffect(() => {
    if (ongletBibliothequeDemande) {
      setDossierActif(ongletBibliothequeDemande);
      setSelectedCategory(null);
      demanderOngletBibliotheque(null);
    }
  }, [ongletBibliothequeDemande, demanderOngletBibliotheque]);

  useEffect(() => {
    loadLibrary();
  }, [docsDebloquesIds]);

  useFocusEffect(
    useCallback(() => {
      loadLibrary();
    }, [docsDebloquesIds])
  );


  const formaterDocsPourAffichage = (data: any[]) => {
    return data.map((dbDoc: any) => {
      const rawType = (dbDoc.limite_apercu_type || 'pourcentage').toLowerCase().trim();
      let parsedType: 'page' | 'pourcentage' | 'fluide' | 'neutre' = 'pourcentage';
      let parsedVal = dbDoc.limite_apercu_valeur ?? 30;

      if (rawType.startsWith('fluide:') || rawType.startsWith('neutre:')) {
        parsedType = 'fluide';
        const dec = parseFloat(rawType.split(':')[1]);
        if (!isNaN(dec)) parsedVal = dec;
      } else if (rawType === 'fluide' || rawType === 'neutre') {
        parsedType = 'fluide';
      } else if (rawType === 'page') {
        parsedType = 'page';
      }

      return {
        id: dbDoc.id,
        library_item_id: dbDoc.library_item_id,
        library_type: dbDoc.library_type ?? (dbDoc.is_vip_consultation ? 'vip' : 'permanent'),
        source_type: dbDoc.source_type ?? (dbDoc.est_importe ? 'personal_import' : 'purchase'),
        expires_at: dbDoc.expires_at ?? null,
        deleted_at: dbDoc.deleted_at ?? null,
        file_key: dbDoc.file_key ?? null,
        storage_provider: dbDoc.storage_provider ?? 'r2',
        author_id: dbDoc.author_id ?? null,
        titre: dbDoc.titre,
        categorie: dbDoc.categorie,
        estCertifie: dbDoc.est_certifie ?? false,
        estPretHorsLigne: dbDoc.est_pret_hors_ligne ?? true,
        prix: dbDoc.prix ?? 200,
        estVerrouille: false,
        nombrePages: dbDoc.total_pages || dbDoc.page_count || dbDoc.nombre_pages || dbDoc.pages || dbDoc.nombrePages || 1,
        tailleMo: dbDoc.taille_mo ?? 1.5,
        limiteApercuPages: dbDoc.pages_gratuites ?? dbDoc.limite_apercu_pages ?? 2,
        limiteApercuType: parsedType,
        limiteApercuValeur: parsedVal,
        description: dbDoc.description ?? '',
        cheminLocal: dbDoc.cheminLocal || dbDoc.file_path || '',
        file_path: dbDoc.file_path || dbDoc.cheminLocal || '',
        is_vip_consultation: dbDoc.is_vip_consultation ?? (dbDoc.library_type === 'vip'),
        estImporte: Boolean(dbDoc.est_importe ?? (dbDoc.source_type === 'personal_import' || dbDoc.id?.startsWith('imported_'))),
      };
    });
  };

  const loadLibrary = async () => {
    try {
      // 1. Chargement instantané des documents importés locaux et du cache de la bibliothèque
      const imported = await chargerDocumentsImportes();
      const cached = await chargerBibliothequeLocale();

      // Les documents importés sont TOUJOURS valides et accessibles sur cet appareil
      const cachedOfficiels = (cached || []).filter(
        (d: any) => !d.id?.startsWith('imported_') && !d.est_importe && !d.estImporte
      );

      // TOUS les documents de la bibliothèque (permanents ET VIP, même expirés) restent visibles
      // tant que l'utilisateur ne les retire pas volontairement.
      const localCombines = [...(imported || []), ...cachedOfficiels];

      if (localCombines.length > 0) {
        const formates = formaterDocsPourAffichage(localCombines);
        setMesDocs(formates);
        setDocumentsImportes(formates.filter((d) => d.estImporte));
        setAcquisitions(formates.filter((d) => !d.estImporte));
        setAcquisitionsContexte(formates.filter((d) => !d.estImporte));
        setDocumentsImportesContexte(formates.filter((d) => d.estImporte));
        setLoading(false);

        // ⚡ Warm-up immédiat dès lecture du cache local
        formates.slice(0, 3).forEach((d) => preparerSourceEnArrierePlan(d));
      } else {
        setMesDocs([]);
        setDocumentsImportes([]);
        setAcquisitions([]);
        setAcquisitionsContexte([]);
        setDocumentsImportesContexte([]);
      }

      // 2. Si hors-ligne, s'arrêter immédiatement sans attendre de requêtes distantes
      const estHorsLigne = estEnLigne === false || (Platform.OS === 'web' && typeof navigator !== 'undefined' && !navigator.onLine);
      if (estHorsLigne) {
        setLoading(false);
        return;
      }

      // 3. Si en ligne, rafraîchir en arrière-plan avec la base distante Supabase
      const data = await fetchMesDocuments();
      if (data && data.length > 0) {
        // Toujours re-fusionner avec le stockage local des documents importés pour ne jamais les effacer
        const importsLocaux = await chargerDocumentsImportes();
        
        // Documents importés provenant du Cloud (user_library_items / source_type = personal_import)
        const serverImports = data.filter(
          (d: any) => d.est_importe || d.estImporte || d.id?.startsWith('imported_')
        );

        // Fusion des imports : priorité au cache local si chemin local présent, enrichi par les imports distants
        const mapImports = new Map<string, any>();
        serverImports.forEach((d: any) => mapImports.set(d.id, d));
        (importsLocaux || []).forEach((d: any) => {
          const cloudDoc = mapImports.get(d.id);
          mapImports.set(d.id, { ...(cloudDoc || {}), ...d });
        });
        const tousImports = Array.from(mapImports.values());

        // Tous les documents de la bibliothèque (Permanente + VIP, actifs ou expirés) restent affichés
        // jusqu'à suppression volontaire par l'utilisateur.
        const serverOfficiels = data.filter(
          (d: any) => !d.id?.startsWith('imported_') && !d.est_importe && !d.estImporte
        );

        const fusionFinale = [...tousImports, ...serverOfficiels];
        const formates = formaterDocsPourAffichage(fusionFinale);
        setMesDocs(formates);
        setDocumentsImportes(formates.filter((d) => d.estImporte));
        setAcquisitions(formates.filter((d) => !d.estImporte));
        setAcquisitionsContexte(formates.filter((d) => !d.estImporte));
        setDocumentsImportesContexte(formates.filter((d) => d.estImporte));

        // ⚡ Pré-résolution optimiste (Warm-up en mémoire RAM pour les 3 premiers documents récents)
        formates.slice(0, 3).forEach((d) => preparerSourceEnArrierePlan(d));
      } else if (localCombines.length === 0) {
        setMesDocs([]);
        setDocumentsImportes([]);
        setAcquisitions([]);
        setAcquisitionsContexte([]);
        setDocumentsImportesContexte([]);
      }
    } catch (error) {
      if (__DEV__) console.error('Erreur lors du chargement de la bibliothèque réelle :', error);
    } finally {
      setLoading(false);
    }
  };

  const handleImportSuccess = async (nouveauDoc?: DocumentCourse) => {
    // 📁 Basculer immédiatement vers l'onglet Permanent
    setDossierActif('permanent');
    setSearchQuery('');

    if (nouveauDoc) {
      if (debloquerDocument) {
        debloquerDocument(nouveauDoc.id);
      }
      const formates = formaterDocsPourAffichage([nouveauDoc]);
      const docFormate = formates[0];
      setMesDocs((prev) => [docFormate, ...prev.filter((d) => d.id !== nouveauDoc.id)]);
      setDocumentsImportes((prev) => [docFormate, ...prev.filter((d) => d.id !== nouveauDoc.id)]);
      if (setDocumentsImportesContexte) {
        setDocumentsImportesContexte((prev) => [docFormate, ...prev.filter((d: any) => d.id !== nouveauDoc.id)]);
      }
      // 📂 Ouvrir directement le dossier de destination du document importé
      // afin que l'utilisateur voie son document immédiatement dans le bon dossier.
      if (nouveauDoc.categorie) {
        setSelectedCategory(nouveauDoc.categorie);
      } else {
        setSelectedCategory(null);
      }
    } else {
      setSelectedCategory(null);
    }
    // Synchronisation en tâche de fond
    await loadLibrary();
  };


  // Séparation en deux grands dossiers
  const docsPermanents = mesDocs.filter(d => !d.is_vip_consultation);
  const docsVip = mesDocs.filter(d => d.is_vip_consultation);

  // Bascule automatique vers le dossier VIP si l'étudiant a acquis des cours VIP et n'a aucun document permanent
  React.useEffect(() => {
    if (dossierActif === 'permanent' && docsPermanents.length === 0 && docsVip.length > 0) {
      setDossierActif('vip');
    }
  }, [docsPermanents.length, docsVip.length, dossierActif]);

  // Docs de la vue active
  const docsDeLaVue = dossierActif === 'permanent' ? docsPermanents : docsVip;

  // Filtrage global pour l'affichage
  const docsFiltresGlobaux = docsDeLaVue.filter((doc) =>
    doc.titre.toLowerCase().includes(searchQuery.toLowerCase()) ||
    doc.categorie.toLowerCase().includes(searchQuery.toLowerCase())
  );

  // Filtrage spécifique à l'intérieur d'une catégorie
  const docsCategorie = docsDeLaVue.filter(
    (doc) => doc.categorie === selectedCategory
  );
  const docsFiltresCategorie = docsCategorie.filter((doc) =>
    doc.titre.toLowerCase().includes(searchQuery.toLowerCase())
  );

  if (loading) {
    return (
      <View style={[styles.container, { justifyContent: 'center', alignItems: 'center' }]}>
        <ActivityIndicator size="large" color={couleurs.primaire} />
      </View>
    );
  }

  const ouvrirDocument = (doc: Document) => {
    const estAchetePermanent =
      permanentDocIds.includes(doc.id) || Boolean(doc.estImporte) || doc.library_type === 'permanent';
    const estVipItemExpire =
      Boolean(doc.is_vip_consultation || doc.library_type === 'vip') &&
      !estAchetePermanent &&
      !isVipActive &&
      (!doc.expires_at || new Date(doc.expires_at).getTime() <= Date.now());

    // Document VIP expiré : lecture bloquée -> proposition d'achat à l'acte (200 F) ou renouvellement Pass VIP
    if (estVipItemExpire) {
      handleOuvrirAchatPermanent(doc);
      return;
    }

    const cheminFichier = doc.cheminLocal || (doc as any).file_path || '';
    const estDocImporte = Boolean(
      (doc as any).estImporte ||
      (doc as any).est_importe ||
      doc.id.startsWith('imported_') ||
      cheminFichier.startsWith('file:') ||
      cheminFichier.startsWith('content:') ||
      cheminFichier.startsWith('blob:') ||
      cheminFichier.startsWith('data:')
    );

    // Ouverture directe et garantie dans le lecteur PDF intégré
    navigation.navigate('DocumentViewer', { 
      document: { 
        ...doc, 
        estVerrouille: false,
        cheminLocal: cheminFichier,
        file_path: doc.file_path || (doc as any).file_path || cheminFichier,
        estImporte: estDocImporte
      } 
    });
  };




  const ouvrirDossier = (categorie: string) => {
    setSelectedCategory(categorie);
    setSearchQuery('');
  };

  // 📥 Processus d'importation PDF sécurisé & vérifié (strictement réservé VIP actif + quota)
  const demarrerProcessusImport = async () => {
    // 1. Vérification stricte de la connexion Google (ne jamais ouvrir le sélecteur de fichier sans compte connecté)
    if (!estConnecteGoogle || !utilisateur?.id) {
      setConnexionMotif('import');
      setConnexionModalVisible(true);
      return;
    }

    // 2. Règle métier stricte : import PDF personnel réservé exclusivement aux abonnés Pass VIP actifs
    //    Bloquer immédiatement l'importation (ne jamais ouvrir le sélecteur de fichier) et ouvrir directement la modale d'abonnement VIP
    if (!isVipActive) {
      afficherToast(
        "L'importation de documents PDF personnels est réservée aux abonnés VIP actifs (1 000 FCFA / mois).",
        "Abonnement VIP requis 👑",
        "info"
      );
      setVipMotifOuverture('import');
      setVipModalVisible(true);
      return;
    }

    // 3. Vérification du quota de stockage utilisateur (base 21 documents / extension +21 docs à 1 500 FCFA)
    const limiteEffective = typeof limiteStockage === 'number' && limiteStockage > 0 ? limiteStockage : (aStockageEtendu ? 42 : 21);
    if (mesDocs.length >= limiteEffective) {
      afficherToast(
        `Quota de stockage atteint (${mesDocs.length}/${limiteEffective} documents). Étendez votre espace pour +21 documents supplémentaires (1 500 FCFA).`,
        "Stockage Saturé 📦",
        "erreur"
      );
      handleOuvrirStockage();
      return;
    }

    // 3. Ouverture du sélecteur natif de PDF (DocumentPicker)
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: ['application/pdf'],
        copyToCacheDirectory: true,
      });

      if (!result.canceled && result.assets && result.assets.length > 0) {
        const asset = result.assets[0];
        const nomFichier = (asset.name || '').toLowerCase();

        // Validation stricte du format PDF
        if (!nomFichier.endsWith('.pdf') && asset.mimeType !== 'application/pdf') {
          afficherToast("Seuls les fichiers PDF (.pdf) sont acceptés sur cauZon.", "Format Non Supporté 📄", "erreur");
          return;
        }

        // 🔒 Copie immédiate dans le coffre-fort documentaire indépendant cauzon_vault/
        const persistentUri = await stockerDansCoffreFortLocal(
          asset.uri,
          `import_${Date.now()}_${nomFichier.replace(/\.pdf$/, '')}`
        );

        // Fichier sélectionné : on prépare les données et on ouvre la modale de configuration
        setFichierImportSelectionne({
          name: asset.name,
          uri: persistentUri,
          size: asset.size,
        });
        setImportModalVisible(true);
      }
    } catch (err: any) {
      console.error('Erreur sélection document dans EcranBibliotheque :', err);
      afficherToast("Impossible d'accéder aux fichiers de votre appareil.", "Erreur ⚠️", "erreur");
    }
  };

  return (
    <TransitionPage style={{ flex: 1 }}>
      <SafeAreaView style={styles.container}>
      {/* 1. Entête avec Switch Double Dossier & Bouton Importer */}
      <View style={styles.header}>
        <View style={styles.headerTopRow}>
          <View style={styles.headerTitleContainer}>
            <Text style={styles.title} numberOfLines={1}>Ma Bibliothèque</Text>
            <Text style={styles.subtitle} numberOfLines={1}>Gérez vos espaces d'apprentissage</Text>
          </View>

          <View style={styles.headerActionsContainer}>
            {/* ⚡ Badge / Bouton de synchronisation hors-ligne compact */}
            <TouchableOpacity
              style={[
                styles.boutonSyncHeader,
                estEnSynchronisation && styles.boutonSyncHeaderActif,
                documentsEnCacheCount === totalDocuments && totalDocuments > 0 && styles.boutonSyncHeaderComplet,
              ]}
              onPress={lancerSynchronisationComplete}
              disabled={estEnSynchronisation || (documentsEnCacheCount === totalDocuments && totalDocuments > 0)}
              activeOpacity={0.8}
            >
              {estEnSynchronisation ? (
                <ActivityIndicator size={12} color="#0D9488" />
              ) : (
                <Ionicons
                  name={documentsEnCacheCount === totalDocuments && totalDocuments > 0 ? "checkmark-circle" : "cloud-download-outline"}
                  size={13}
                  color={documentsEnCacheCount === totalDocuments && totalDocuments > 0 ? "#047857" : "#0D9488"}
                />
              )}
              <Text
                style={[
                  styles.texteBoutonSync,
                  documentsEnCacheCount === totalDocuments && totalDocuments > 0 && styles.texteBoutonSyncComplet,
                ]}
                numberOfLines={1}
              >
                {estEnSynchronisation
                  ? `${progression?.faits || 0}/${progression?.total || totalDocuments}`
                  : (documentsEnCacheCount === totalDocuments && totalDocuments > 0 ? 'Synchronisé' : 'Sync tout')}
              </Text>
            </TouchableOpacity>

            {/* 📥 Bouton Importer un Document (Strictement réservé aux abonnés VIP actifs) */}
            <TouchableOpacity
              style={[
                styles.boutonImporterHeader,
                !isVipActive && { backgroundColor: '#92400E' },
              ]}
              onPress={demarrerProcessusImport}
              activeOpacity={0.8}
            >
              <Ionicons name={isVipActive ? 'cloud-upload' : 'lock-closed'} size={13} color="#FFFFFF" />
              <Text style={styles.texteBoutonImporter}>
                {isVipActive ? 'Importer' : 'Importer (VIP)'}
              </Text>
            </TouchableOpacity>
          </View>
        </View>

        {/* 📊 Barre de progression interactive si synchronisation en cours */}
        {estEnSynchronisation && progression && (
          <View style={styles.barreProgressionSyncConteneur}>
            <View style={styles.barreProgressionSyncEntete}>
              <Text style={styles.barreProgressionSyncTitre} numberOfLines={1}>
                ⚡ Synchronisation : {progression.docCourantTitre || 'Téléchargement sécurisé...'}
              </Text>
              <Text style={styles.barreProgressionSyncPourcent}>
                {Math.round((progression.faits / Math.max(1, progression.total)) * 100)}% ({progression.faits}/{progression.total})
              </Text>
            </View>
            <View style={styles.barreProgressionSyncPiste}>
              <View
                style={[
                  styles.barreProgressionSyncRemplissage,
                  { width: `${Math.round((progression.faits / Math.max(1, progression.total)) * 100)}%` },
                ]}
              />
            </View>
          </View>
        )}

        {/* ⚠️ Bandeau d'alerte expiration VIP à J-2 / J-1 */}
        <BandeauAlerteVip 
          onRenouveler={handleOuvrirVip} 
          style={{ marginHorizontal: 0, marginTop: 8, marginBottom: 10 }}
        />

        {/* Double Dossier Switch */}
        <View style={styles.folderSwitchContainer}>

          <TouchableOpacity
            style={[
              styles.folderSwitchTab,
              dossierActif === 'permanent' && styles.folderSwitchTabActive
            ]}
            onPress={() => {
              setDossierActif('permanent');
              setSelectedCategory(null);
            }}
          >
            <Ionicons 
              name="folder" 
              size={18} 
              color={dossierActif === 'permanent' ? '#FFFFFF' : couleurs.texteSecondaire} 
            />
            <Text style={[
              styles.folderSwitchText,
              dossierActif === 'permanent' && styles.folderSwitchTextActive
            ]}>
              📁 Permanente ({docsPermanents.length})
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[
              styles.folderSwitchTab,
              dossierActif === 'vip' && styles.folderSwitchTabActiveVip
            ]}
            onPress={() => {
              setDossierActif('vip');
              setSelectedCategory(null);
            }}
          >
            <Ionicons 
              name="gift" 
              size={18} 
              color={dossierActif === 'vip' ? '#6B1124' : '#E5C158'} 
            />
            <Text style={[
              styles.folderSwitchText,
              dossierActif === 'vip' && styles.folderSwitchTextActiveVip
            ]}>
              👑 Accès VIP ({docsVip.length})
            </Text>
          </TouchableOpacity>
        </View>

        {/* Bandeau d'information contextuel du dossier */}
        {dossierActif === 'permanent' ? (
          <View style={styles.infoBannerPermanent}>
            <Ionicons name="shield-checkmark-outline" size={16} color="#15803D" />
            <Text style={styles.infoBannerPermanentText}>
              Accès permanent illimité à vie • Lecture sécurisée hors-ligne dans l'application
            </Text>
          </View>
        ) : (
          <View style={[styles.infoBannerVip, !isVipActive && styles.infoBannerVipExpired]}>
            <Ionicons 
              name={isVipActive ? "sparkles" : "lock-closed"} 
              size={16} 
              color={isVipActive ? "#B45309" : "#DC2626"} 
            />
            <Text style={[styles.infoBannerVipText, !isVipActive && { color: "#DC2626" }]}>
              {isVipActive 
                ? `Pass VIP actif jusqu'au ${dateExpirationAbonnement || 'prochaine échéance'}. Lecture libre avec ou sans connexion.`
                : "Pass VIP expiré. Renouvelez votre Pass VIP (1 000 FCFA) ou achetez vos documents à l'acte (200 FCFA) pour les débloquer à vie."}
            </Text>
          </View>
        )}
      </View>

      {/* 2. Recherche */}
      <View style={styles.searchContainer}>
        <View style={styles.searchBar}>
          <Ionicons name="search-outline" size={20} color={couleurs.texteSecondaire} />
          <TextInput
            placeholder={
              selectedCategory 
                ? `Rechercher dans ${selectedCategory}...` 
                : dossierActif === 'permanent' ? "Rechercher un cours permanent..." : "Rechercher un cours en location..."
            }
            placeholderTextColor={couleurs.texteSecondaire}
            value={searchQuery}
            onChangeText={setSearchQuery}
            style={styles.searchInput}
          />
          {searchQuery.length > 0 && (
            <TouchableOpacity onPress={() => setSearchQuery('')}>
              <Ionicons name="close-circle" size={18} color={couleurs.texteSecondaire} />
            </TouchableOpacity>
          )}
        </View>
      </View>

      {/* 3. Contenu (Vue Dossiers ou Vue Catégorie) */}
      {selectedCategory === null ? (
        <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" contentContainerStyle={styles.scrollContent}>
          {/* Jauge de capacité */}
          <JaugeStockage 
            nombreDocuments={mesDocs.length} 
            surClicAmeliorer={handleOuvrirStockage} 
          />

          {/* 📶 Bandeau d'état hors-ligne interactif */}
          <View style={styles.banniereEtatSync}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1 }}>
              <Ionicons
                name={documentsEnCacheCount === totalDocuments && totalDocuments > 0 ? "checkmark-circle" : "cloud-done-outline"}
                size={18}
                color={documentsEnCacheCount === totalDocuments && totalDocuments > 0 ? "#15803D" : "#0F766E"}
              />
              <Text style={styles.banniereEtatSyncTexte}>
                {totalDocuments === 0
                  ? 'Aucun document dans la bibliothèque'
                  : documentsEnCacheCount === totalDocuments
                  ? `Tous vos documents (${documentsEnCacheCount}) sont prêts hors-ligne 💾`
                  : `${documentsEnCacheCount} sur ${totalDocuments} document${totalDocuments > 1 ? 's' : ''} disponible${documentsEnCacheCount > 1 ? 's' : ''} hors-ligne`}
              </Text>
            </View>
            {documentsEnCacheCount < totalDocuments && !estEnSynchronisation && (
              <TouchableOpacity
                style={styles.boutonSyncRapide}
                onPress={lancerSynchronisationComplete}
                activeOpacity={0.8}
              >
                <Ionicons name="cloud-download-outline" size={13} color="#FFFFFF" />
                <Text style={styles.texteBoutonSyncRapide}>Synchroniser tout</Text>
              </TouchableOpacity>
            )}
          </View>

          {/* Grille de Dossiers */}
          <View style={styles.sectionContainer}>
            <Text style={styles.sectionTitle}>
              {dossierActif === 'permanent' ? 'Matières & Catégories Permanentes' : 'Matières & Catégories en Location'}
            </Text>
            {docsDeLaVue.length === 0 ? (
              <View style={styles.emptyContainer}>
                <Ionicons 
                  name={dossierActif === 'permanent' ? "folder-open-outline" : "gift-outline"} 
                  size={48} 
                  color={couleurs.texteSecondaire} 
                />
                <Text style={styles.emptyText}>
                  {dossierActif === 'permanent'
                    ? "Aucun cours permanent pour le moment.\nVos achats individuels à 200 FCFA apparaîtront ici à vie."
                    : "Aucun cours consulté en mode Location.\nLes cours consultés pendant votre période de location s'affichent ici."}
                </Text>
              </View>
            ) : (
              <ListeDossiers 
                documents={docsFiltresGlobaux} 
                surClicDossier={ouvrirDossier} 
              />
            )}
          </View>
        </ScrollView>
      ) : (
        /* Vue Contenu de la Catégorie */
        <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" contentContainerStyle={styles.scrollContent}>
          <View style={styles.folderHeader}>
            <TouchableOpacity 
              onPress={() => { setSelectedCategory(null); setSearchQuery(''); }} 
              style={styles.backBtn}
            >
              <Ionicons name="arrow-back" size={24} color={couleurs.primaire} />
            </TouchableOpacity>
            <View style={styles.headerTextContainer}>
              <Text style={styles.title} numberOfLines={1}>{selectedCategory}</Text>
              <Text style={styles.subtitle}>
                {dossierActif === 'permanent' ? 'Dossier Permanent • À vie' : 'Dossier Accès VIP'}
              </Text>
            </View>
          </View>

          <View style={styles.sectionContainer}>
            <View style={styles.listHeader}>
              <Text style={styles.sectionTitle}>Documents ({docsFiltresCategorie.length})</Text>
              <View style={styles.offlineStatus}>
                <View style={[styles.statusDot, { backgroundColor: dossierActif === 'permanent' ? '#22C55E' : (isVipActive ? '#E5C158' : '#EF4444') }]} />
                <Text style={styles.statusText}>
                  {dossierActif === 'permanent' ? 'Permanent' : (isVipActive ? 'VIP Actif' : 'VIP Expiré')}
                </Text>
              </View>
            </View>

            <View style={styles.docsList}>
              {docsFiltresCategorie.length === 0 ? (
                <View style={styles.emptyContainer}>
                  <Ionicons name="search-outline" size={40} color={couleurs.texteSecondaire} />
                  <Text style={styles.emptyText}>Aucun document ne correspond dans ce dossier</Text>
                </View>
              ) : (
                docsFiltresCategorie.map((doc) => {
                  const estAchetePermanent =
                    permanentDocIds.includes(doc.id) || Boolean(doc.estImporte) || doc.library_type === 'permanent';
                  const estVerrouilleVip =
                    Boolean(doc.is_vip_consultation || doc.library_type === 'vip') &&
                    !estAchetePermanent &&
                    !isVipActive &&
                    (!doc.expires_at || new Date(doc.expires_at).getTime() <= Date.now());
                  const estEnCoursSync = idsEnCours.has(doc.id);
                  const estPretHorsLigne = idsEnCache.has(doc.id);
                  const estSelectionne = selectedLibIds.includes(doc.id);

                  return (
                    <Pressable
                      key={doc.id}
                      delayLongPress={500}
                      onLongPress={() => {
                        lastLongPressLibAtRef.current = Date.now();
                        if (Platform.OS !== 'web') {
                          try {
                            Vibration.vibrate(25);
                          } catch (_) {}
                        }
                        const estWebTactile =
                          Platform.OS === 'web' &&
                          typeof navigator !== 'undefined' &&
                          (/iPhone|iPad|iPod|Android/i.test(navigator.userAgent || '') ||
                            (typeof navigator.maxTouchPoints === 'number' && navigator.maxTouchPoints > 0 && typeof window !== 'undefined' && window.innerWidth < 1024));
                        if (modeSelection) {
                          toggleSelectionLibDoc(doc);
                        } else if (Platform.OS !== 'web' || estWebTactile) {
                          setModeSelection(true);
                          setSelectedLibIds((prev) =>
                            prev.includes(doc.id) ? prev : [...prev, doc.id]
                          );
                        } else {
                          setDocMenuAppuiLong(doc);
                        }
                      }}
                      onPress={() => {
                        if (Date.now() - lastLongPressLibAtRef.current < 500) {
                          return;
                        }
                        if (modeSelection) {
                          toggleSelectionLibDoc(doc);
                        } else {
                          ouvrirDocument(doc);
                        }
                      }}
                      style={({ pressed }) => [
                        styles.docItemCard,
                        estVerrouilleVip && styles.docItemCardLocked,
                        estSelectionne && { borderWidth: 2, borderColor: couleurs.primaire },
                        pressed && { opacity: 0.94, transform: [{ scale: 0.99 }] },
                        Platform.OS === 'web' && ({
                          touchAction: 'manipulation',
                          cursor: 'pointer',
                          WebkitTapHighlightColor: 'transparent',
                          WebkitTouchCallout: 'none',
                          WebkitUserSelect: 'none',
                          userSelect: 'none',
                        } as any),
                      ]}
                    >
                      <View style={styles.docItemInfo}>
                        {modeSelection && (
                          <View
                            style={{
                              width: 24,
                              height: 24,
                              borderRadius: 12,
                              borderWidth: 2,
                              borderColor: estSelectionne ? couleurs.primaire : couleurs.texteSecondaire,
                              backgroundColor: estSelectionne ? couleurs.primaire : 'transparent',
                              justifyContent: 'center',
                              alignItems: 'center',
                              marginRight: 8,
                            }}
                          >
                            {estSelectionne && <Ionicons name="checkmark" size={14} color="#FFFFFF" />}
                          </View>
                        )}
                        <View style={[styles.iconContainer, estVerrouilleVip && { backgroundColor: 'rgba(239, 68, 68, 0.12)' }]}>
                          <Ionicons 
                            name={estVerrouilleVip ? "lock-closed" : (doc.is_vip_consultation ? "gift" : "document-text")} 
                            size={24} 
                            color={estVerrouilleVip ? "#DC2626" : (doc.is_vip_consultation ? "#E5C158" : couleurs.primaire)} 
                          />
                        </View>
                        <View style={styles.docTextContainer}>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <Text style={styles.docTitle} numberOfLines={1}>
                              {doc.titre}
                            </Text>
                            {!modeSelection && Platform.OS === 'web' && (
                              <TouchableOpacity
                                onPress={(e) => {
                                  e.stopPropagation();
                                  setDocMenuAppuiLong(doc);
                                }}
                                style={{ paddingHorizontal: 5, paddingVertical: 2 }}
                                accessibilityLabel="Options du document"
                              >
                                <Ionicons name="ellipsis-horizontal" size={16} color={couleurs.texteSecondaire} />
                              </TouchableOpacity>
                            )}
                            {doc.estImporte && (
                              <View style={styles.badgeImporte}>
                                <Ionicons name="document-attach" size={12} color="#7F011F" />
                                <Text style={styles.texteBadgeImporte}>Document Importé</Text>
                              </View>
                            )}
                            {Boolean((doc as any).deleted_at) && (
                              <View style={[styles.badgeImporte, { backgroundColor: 'rgba(217, 119, 6, 0.14)' }]}>
                                <Ionicons name="shield-checkmark" size={11} color="#B45309" />
                                <Text style={[styles.texteBadgeImporte, { color: '#B45309' }]}>Conservé (Archivé)</Text>
                              </View>
                            )}

                            {!estVerrouilleVip && (
                              estEnCoursSync ? (
                                <View style={styles.badgeTelechargementHorsLigne}>
                                  <ActivityIndicator size={10} color="#2563EB" style={{ marginRight: 3 }} />
                                  <Text style={styles.texteBadgeTelechargement}>Enregistrement...</Text>
                                </View>
                              ) : estPretHorsLigne ? (
                                <View style={styles.badgeHorsLignePret}>
                                  <Ionicons name="cloud-done" size={12} color="#15803D" />
                                  <Text style={styles.texteBadgeHorsLignePret}>Prêt hors-ligne</Text>
                                </View>
                              ) : (
                                <TouchableOpacity
                                  style={styles.badgeNonSynchronise}
                                  onPress={(e) => {
                                    e.stopPropagation();
                                    synchroniserUnDocument(doc);
                                  }}
                                  activeOpacity={0.7}
                                >
                                  <Ionicons name="cloud-download-outline" size={12} color="#B45309" />
                                  <Text style={styles.texteBadgeNonSynchronise}>Rendre hors-ligne</Text>
                                </TouchableOpacity>
                              )
                            )}
                          </View>
                          <Text style={styles.docMeta}>
                            {doc.categorie} • {(doc.nombrePages || (doc as any).total_pages || (doc as any).page_count || (doc as any).nombre_pages || 0) > 0 ? `${doc.nombrePages || (doc as any).total_pages || (doc as any).page_count || (doc as any).nombre_pages} p.` : 'Document'} • {doc.tailleMo ? `${doc.tailleMo} Mo` : '1.5 Mo'}
                          </Text>
                          {estVerrouilleVip ? (
                            <Text style={styles.lockedWarningText}>
                              🔒 Pass VIP expiré : renouvelez votre Pass VIP ou achetez ce document à 200 FCFA pour le lire à vie
                            </Text>
                          ) : doc.description ? (
                            <Text style={styles.docDescription} numberOfLines={2}>
                              {doc.description}
                            </Text>
                          ) : null}
                        </View>
                      </View>

                      {/* Boutons d'Action */}
                      {!modeSelection && (
                        <View style={styles.actionsRow}>
                          {!estVerrouilleVip ? (
                            <>
                              <TouchableOpacity 
                                style={[styles.actionBtn, styles.readBtn]} 
                                onPress={() => ouvrirDocument(doc)}
                              >
                                <Ionicons name="eye-outline" size={14} color={couleurs.accent} style={{ marginRight: 4 }} />
                                <Text style={styles.readBtnText}>Lire</Text>
                              </TouchableOpacity>

                              {dossierActif === 'vip' && (
                                <TouchableOpacity 
                                  style={[styles.actionBtn, styles.buyTransferBtn]}
                                  onPress={() => handleOuvrirAchatPermanent(doc)}
                                >
                                  <Ionicons name="shield-checkmark" size={14} color="#15803D" style={{ marginRight: 4 }} />
                                  <Text style={styles.buyTransferBtnText}>Acheter à vie ({doc.prix ?? 200} F)</Text>
                                </TouchableOpacity>
                              )}

                              <TouchableOpacity 
                                style={[styles.actionBtn, styles.deleteBtn]}
                                onPress={() => confirmerSuppression(doc)}
                              >
                                <Ionicons name="trash-outline" size={14} color="#C0392B" style={{ marginRight: 4 }} />
                                <Text style={styles.deleteBtnText}>Retirer</Text>
                              </TouchableOpacity>
                            </>
                          ) : (
                            <>
                              <TouchableOpacity 
                                style={[styles.actionBtn, styles.buyNowLockedBtn]}
                                onPress={() => handleOuvrirAchatPermanent(doc)}
                              >
                                <Ionicons name="cart-outline" size={15} color="#FFFFFF" style={{ marginRight: 5 }} />
                                <Text style={styles.buyNowLockedBtnText}>Acheter ({doc.prix ?? 200} F)</Text>
                              </TouchableOpacity>

                              <TouchableOpacity 
                                style={[styles.actionBtn, styles.buyTransferBtn]}
                                onPress={handleOuvrirVip}
                              >
                                <Ionicons name="sparkles" size={14} color="#B45309" style={{ marginRight: 4 }} />
                                <Text style={[styles.buyTransferBtnText, { color: '#B45309' }]}>Pass VIP</Text>
                              </TouchableOpacity>

                              <TouchableOpacity 
                                style={[styles.actionBtn, styles.deleteBtn]}
                                onPress={() => confirmerSuppression(doc)}
                              >
                                <Ionicons name="trash-outline" size={14} color="#C0392B" style={{ marginRight: 4 }} />
                                <Text style={styles.deleteBtnText}>Retirer</Text>
                              </TouchableOpacity>
                            </>
                          )}
                        </View>
                      )}
                    </Pressable>
                  );
                })
              )}
            </View>
          </View>
        </ScrollView>
      )}

      {/* Barre flottante de sélection multiple (Partager / Transférer VIP à vie / Supprimer en lot / Sortie rapide) */}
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
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <Text style={{ fontSize: 13.5, fontWeight: '900', color: couleurs.texte }}>
              {selectedLibIds.length} document{selectedLibIds.length > 1 ? 's' : ''} sélectionné{selectedLibIds.length > 1 ? 's' : ''}
            </Text>
            <TouchableOpacity
              onPress={quitterSelectionBiblio}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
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

          {docsVipTransferablesLot.length >= 4 && !isVipActive && (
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
              <Ionicons name="sparkles" size={15} color="#B45309" />
              <Text style={{ flex: 1, fontSize: 11.5, color: couleurs.texte, fontWeight: '600' }}>
                Astuce : le Pass VIP (1 000 F / mois) réactive tous vos documents VIP pendant 30 jours + 10 nouvelles acquisitions.
              </Text>
              <TouchableOpacity
                onPress={handleOuvrirVip}
                style={{ backgroundColor: '#B45309', paddingHorizontal: 8, paddingVertical: 5, borderRadius: 8 }}
              >
                <Text style={{ color: '#FFFFFF', fontSize: 11, fontWeight: '800' }}>Pass VIP</Text>
              </TouchableOpacity>
            </View>
          )}

          <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            {docsPartageablesLotBiblio.length > 0 && (
              <TouchableOpacity
                onPress={handlePartagerLotBiblio}
                disabled={partageLotEnCours}
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 5,
                  paddingVertical: 10,
                  paddingHorizontal: 12,
                  borderRadius: 12,
                  borderWidth: 1.5,
                  borderColor: couleurs.primaire,
                  backgroundColor: couleurs.fond,
                  opacity: partageLotEnCours ? 0.5 : 1,
                }}
              >
                {partageLotEnCours ? (
                  <ActivityIndicator size="small" color={couleurs.primaire} />
                ) : (
                  <Ionicons name="share-social-outline" size={15} color={couleurs.primaire} />
                )}
                <Text style={{ fontSize: 12.5, fontWeight: '800', color: couleurs.primaire }}>
                  Partager
                </Text>
              </TouchableOpacity>
            )}

            {docsVipTransferablesLot.length > 0 && (
              <TouchableOpacity
                onPress={handleAcheterLotVipBiblio}
                style={{
                  flex: 1,
                  minWidth: 115,
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 5,
                  paddingVertical: 10,
                  paddingHorizontal: 10,
                  borderRadius: 12,
                  backgroundColor: '#15803D',
                }}
              >
                <Ionicons name="cart" size={14} color="#FFFFFF" />
                <Text style={{ fontSize: 12, fontWeight: '800', color: '#FFFFFF' }} numberOfLines={1}>
                  Acheter ({(docsVipTransferablesLot.length * 200).toLocaleString('fr-FR')} F)
                </Text>
              </TouchableOpacity>
            )}

            <TouchableOpacity
              onPress={() => setModaleSuppressionLotVisible(true)}
              disabled={selectedLibIds.length === 0}
              style={{
                flex: 1,
                minWidth: 110,
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 5,
                paddingVertical: 10,
                paddingHorizontal: 12,
                borderRadius: 12,
                backgroundColor: '#DC2626',
              }}
            >
              <Ionicons name="trash-outline" size={15} color="#FFFFFF" />
              <Text style={{ fontSize: 12.5, fontWeight: '800', color: '#FFFFFF' }} numberOfLines={1}>
                Supprimer ({selectedLibIds.length})
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      )}

      {/* Menu d'appui long (2–4 s) : 1) Partager  2) Sélectionner */}
      <MenuAppuiLongDocument
        visible={Boolean(docMenuAppuiLong)}
        titreDocument={docMenuAppuiLong?.titre || ''}
        peutPartager={!docMenuAppuiLong?.estImporte && !Boolean((docMenuAppuiLong as any)?.deleted_at)}
        onPartager={() => {
          if (docMenuAppuiLong) partagerDocumentBiblio(docMenuAppuiLong);
        }}
        onSelectionner={() => {
          if (docMenuAppuiLong) {
            setModeSelection(true);
            setSelectedLibIds((prev) =>
              prev.includes(docMenuAppuiLong.id) ? prev : [...prev, docMenuAppuiLong.id]
            );
          }
        }}
        onClose={() => setDocMenuAppuiLong(null)}
      />

      {/* Modale d'achat direct (conversion VIP -> Permanent, simple ou lot) */}
      {documentPourAchat && (
        <ModaleAchat
          visible={achatModalVisible}
          onClose={() => {
            setAchatModalVisible(false);
            setDocumentPourAchat(null);
            setLotPourAchat(undefined);
            setForcerAchatPermanent(false);
          }}
          onSuccess={() => {
            setAchatModalVisible(false);
            setDocumentPourAchat(null);
            setLotPourAchat(undefined);
            setForcerAchatPermanent(false);
            quitterSelectionBiblio();
            setDossierActif('permanent');
            loadLibrary();
          }}
          documentId={documentPourAchat.id}
          documentTitle={documentPourAchat.titre}
          documentPrix={documentPourAchat.prix ?? 200}
          documentAuthorId={(documentPourAchat as any).author_id}
          forcerAchatPermanent={forcerAchatPermanent}
          documentsLot={lotPourAchat}
          onOuvrirExtensionStockage={() => setStorageModalVisible(true)}
        />
      )}

      {/* Modale VIP */}
      <ModaleVip 
        visible={vipModalVisible} 
        motifOuverture={vipMotifOuverture}
        onClose={() => {
          setVipModalVisible(false);
          setVipMotifOuverture('general');
        }} 
        onSuccess={() => {
          setVipModalVisible(false);
          setVipMotifOuverture('general');
          loadLibrary();
        }} 
      />

      {/* Modale Stockage */}
      <ModaleStockage
        visible={storageModalVisible}
        onClose={() => setStorageModalVisible(false)}
        onSuccess={() => {
          setStorageModalVisible(false);
          loadLibrary();
        }}
      />

      {/* Modale d'Importation de Document */}
      <ModaleImportDocument
        visible={importModalVisible}
        onClose={() => {
          setImportModalVisible(false);
          setFichierImportSelectionne(null);
        }}
        onSuccess={(doc) => {
          setFichierImportSelectionne(null);
          handleImportSuccess(doc);
        }}
        categoriesExistantes={Array.from(new Set(mesDocs.map(d => d.categorie).filter(Boolean)))}
        initialFile={fichierImportSelectionne}
      />

      {/* Modale de Connexion Requise pour Sauvegarde Cloud */}
      <ModaleConnexionRequise
        visible={connexionModalVisible}
        onClose={() => setConnexionModalVisible(false)}
        motif={connexionMotif}
        onConnexionReussie={async () => {
          setConnexionModalVisible(false);
          await rafraichirDroitsUtilisateur();
          if (connexionMotif === 'import' && !isVipActive) {
            setVipMotifOuverture('import');
            setVipModalVisible(true);
          }
        }}
      />

      {/* Modale de Confirmation de Suppression unitaire (messages adaptés sans jargon technique) */}
      <ModaleConfirmationCauzon
        visible={modaleSuppressionVisible}
        titre={docASupprimer?.horsCatalogue ? 'Supprimer définitivement ? ⚠️' : 'Retirer de votre bibliothèque ?'}
        message={
          docASupprimer?.horsCatalogue
            ? `Attention : "${docASupprimer?.titre}" n'est plus disponible dans le catalogue (ou est un document personnel). Si vous le supprimez maintenant, il disparaîtra définitivement et vous ne pourrez plus le retrouver ni le reprendre plus tard.`
            : `"${docASupprimer?.titre}" va quitter votre bibliothèque et libérer une place. Ce document étant toujours disponible au catalogue, vous pourrez le retrouver, l'acquérir ou l'acheter à nouveau plus tard.`
        }
        texteConfirmer={docASupprimer?.horsCatalogue ? 'Oui, supprimer définitivement' : 'Oui, retirer'}
        texteAnnuler="Annuler"
        type="danger"
        icone="trash-outline"
        onConfirmer={() => {
          if (docASupprimer) {
            const { id, estImporte, libraryItemId } = docASupprimer;
            setModaleSuppressionVisible(false);
            setDocASupprimer(null);
            executerSuppression(id, estImporte, libraryItemId);
          }
        }}
        onAnnuler={() => {
          setModaleSuppressionVisible(false);
          setDocASupprimer(null);
        }}
      />

      {/* Modale de Confirmation de Suppression groupée */}
      <ModaleConfirmationCauzon
        visible={modaleSuppressionLotVisible}
        titre={`Retirer ${selectedLibIds.length} document${selectedLibIds.length > 1 ? 's' : ''} ?`}
        message={
          nbHorsCatalogueDansLot > 0
            ? `Parmi votre sélection, ${nbHorsCatalogueDansLot} document${nbHorsCatalogueDansLot > 1 ? 's ne sont' : " n'est"} plus disponible${nbHorsCatalogueDansLot > 1 ? 's' : ''} au catalogue (ou sont des imports personnels) : ils disparaîtront définitivement et ne pourront plus être retrouvés. Les autres quitteront votre bibliothèque en libérant de la place et resteront accessibles au catalogue.`
            : `Ces ${selectedLibIds.length} documents quitteront votre bibliothèque et libéreront autant de places. Ils restent disponibles au catalogue si vous souhaitez les retrouver, les acquérir ou les acheter plus tard.`
        }
        texteConfirmer={`Retirer (${selectedLibIds.length})`}
        texteAnnuler="Annuler"
        type="danger"
        icone="trash-outline"
        onConfirmer={executerSuppressionLot}
        onAnnuler={() => setModaleSuppressionLotVisible(false)}
      />
      </SafeAreaView>
    </TransitionPage>
  );
}


const getStyles = (couleurs: any) => StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: couleurs.fond,
    paddingTop: Platform.OS === 'android' ? (StatusBar.currentHeight ? StatusBar.currentHeight + 8 : 28) : 0,
    width: '100%',
  },
  header: {
    paddingHorizontal: 20,
    paddingTop: 15,
    paddingBottom: 10,
  },
  headerTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 4,
  },
  headerTitleContainer: {
    flex: 1,
    marginRight: 8,
    minWidth: 0,
  },
  headerActionsContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 0,
  },
  boutonImporterHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: couleurs.primaire,
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 20,
    flexShrink: 0,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.12,
    shadowRadius: 2,
    elevation: 2,
  },
  texteBoutonImporter: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '700',
  },
  boutonSyncHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: couleurs.estSombre ? 'rgba(13, 148, 136, 0.12)' : '#F0FDFA',
    borderWidth: 1,
    borderColor: couleurs.estSombre ? 'rgba(13, 148, 136, 0.3)' : '#99F6E4',
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 16,
    flexShrink: 0,
  },
  boutonSyncHeaderActif: {
    backgroundColor: couleurs.estSombre ? 'rgba(13, 148, 136, 0.25)' : '#CCFBF1',
    borderColor: '#0D9488',
  },
  boutonSyncHeaderComplet: {
    backgroundColor: couleurs.estSombre ? 'rgba(16, 185, 129, 0.12)' : '#ECFDF5',
    borderColor: couleurs.estSombre ? 'rgba(16, 185, 129, 0.25)' : '#A7F3D0',
  },
  texteBoutonSync: {
    color: '#0F766E',
    fontSize: 11,
    fontWeight: '700',
  },
  texteBoutonSyncComplet: {
    color: '#047857',
  },
  barreProgressionSyncConteneur: {
    backgroundColor: couleurs.estSombre ? 'rgba(15, 118, 110, 0.15)' : '#F0FDFA',
    borderWidth: 1,
    borderColor: couleurs.estSombre ? 'rgba(15, 118, 110, 0.3)' : '#CCFBF1',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
    marginTop: 10,
    gap: 6,
  },
  barreProgressionSyncEntete: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  barreProgressionSyncTitre: {
    fontSize: 11.5,
    fontWeight: '700',
    color: '#0F766E',
    flex: 1,
  },
  barreProgressionSyncPourcent: {
    fontSize: 11.5,
    fontWeight: '800',
    color: '#0F766E',
    marginLeft: 8,
  },
  barreProgressionSyncPiste: {
    height: 6,
    backgroundColor: couleurs.estSombre ? 'rgba(255, 255, 255, 0.1)' : '#E2E8F0',
    borderRadius: 3,
    overflow: 'hidden',
  },
  barreProgressionSyncRemplissage: {
    height: '100%',
    backgroundColor: '#0D9488',
    borderRadius: 3,
  },
  banniereEtatSync: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: couleurs.estSombre ? 'rgba(15, 118, 110, 0.12)' : '#F0FDFA',
    borderWidth: 1,
    borderColor: couleurs.estSombre ? 'rgba(15, 118, 110, 0.25)' : '#CCFBF1',
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginBottom: 4,
    gap: 8,
  },
  banniereEtatSyncTexte: {
    fontSize: 12,
    color: '#0F766E',
    fontWeight: '600',
    flex: 1,
  },
  boutonSyncRapide: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#0F766E',
    paddingVertical: 6,
    paddingHorizontal: 10,
    borderRadius: 8,
  },
  texteBoutonSyncRapide: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '700',
  },
  badgeHorsLignePret: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: couleurs.estSombre ? 'rgba(34, 197, 94, 0.15)' : '#DCFCE7',
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: couleurs.estSombre ? 'rgba(34, 197, 94, 0.35)' : '#86EFAC',
  },
  texteBadgeHorsLignePret: {
    fontSize: 10,
    color: '#15803D',
    fontWeight: '700',
  },
  badgeTelechargementHorsLigne: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: couleurs.estSombre ? 'rgba(37, 99, 235, 0.15)' : '#EFF6FF',
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: couleurs.estSombre ? 'rgba(37, 99, 235, 0.35)' : '#BFDBFE',
  },
  texteBadgeTelechargement: {
    fontSize: 10,
    color: '#2563EB',
    fontWeight: '700',
  },
  badgeNonSynchronise: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: couleurs.estSombre ? 'rgba(217, 119, 6, 0.12)' : '#FEF3C7',
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: couleurs.estSombre ? 'rgba(217, 119, 6, 0.3)' : '#FDE68A',
  },
  texteBadgeNonSynchronise: {
    fontSize: 10,
    color: '#B45309',
    fontWeight: '700',
  },
  badgeImporte: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#FAF6EB',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#D4AF37',
  },
  texteBadgeImporte: {
    fontSize: 10,
    color: '#7F011F',
    fontWeight: '700',
    letterSpacing: 0.2,
  },
  // Double Dossier Switch & Bannières

  folderSwitchContainer: {
    flexDirection: 'row',
    backgroundColor: couleurs.estSombre ? '#1e1e1e' : '#F1F5F9',
    borderRadius: 14,
    padding: 4,
    marginTop: 14,
    gap: 6,
    borderWidth: 1,
    borderColor: couleurs.bordure,
  },
  folderSwitchTab: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
    borderRadius: 10,
    gap: 6,
  },
  folderSwitchTabActive: {
    backgroundColor: couleurs.primaire,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.12,
    shadowRadius: 4,
    elevation: 2,
  },
  folderSwitchTabActiveVip: {
    backgroundColor: '#E5C158',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.15,
    shadowRadius: 4,
    elevation: 2,
  },
  folderSwitchText: {
    fontSize: 13,
    fontWeight: '700',
    color: couleurs.texteSecondaire,
  },
  folderSwitchTextActive: {
    color: '#FFFFFF',
  },
  folderSwitchTextActiveVip: {
    color: '#6B1124',
  },
  infoBannerPermanent: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: couleurs.estSombre ? 'rgba(34, 197, 94, 0.1)' : '#F0FDF4',
    borderWidth: 1,
    borderColor: couleurs.estSombre ? 'rgba(34, 197, 94, 0.25)' : '#BBF7D0',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    marginTop: 10,
    gap: 8,
  },
  infoBannerPermanentText: {
    fontSize: 11.5,
    color: '#15803D',
    fontWeight: '600',
    flex: 1,
  },
  infoBannerVip: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: couleurs.estSombre ? 'rgba(229, 193, 88, 0.12)' : '#FFFBEB',
    borderWidth: 1,
    borderColor: couleurs.estSombre ? 'rgba(229, 193, 88, 0.3)' : '#FDE68A',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    marginTop: 10,
    gap: 8,
  },
  infoBannerVipExpired: {
    backgroundColor: couleurs.estSombre ? 'rgba(239, 68, 68, 0.12)' : '#FEF2F2',
    borderColor: couleurs.estSombre ? 'rgba(239, 68, 68, 0.3)' : '#FECACA',
  },
  infoBannerVipText: {
    fontSize: 11.5,
    color: '#B45309',
    fontWeight: '600',
    flex: 1,
  },
  docItemCardLocked: {
    borderColor: '#EF4444',
    borderWidth: 1.5,
    backgroundColor: couleurs.estSombre ? '#1A1414' : '#FFFBFB',
  },
  lockedWarningText: {
    fontSize: 11,
    color: '#DC2626',
    fontWeight: '700',
    marginTop: 4,
  },
  buyTransferBtn: {
    backgroundColor: 'rgba(34, 197, 94, 0.15)',
    borderWidth: 1,
    borderColor: '#15803D',
  },
  buyTransferBtnText: {
    color: '#15803D',
    fontSize: 11.5,
    fontWeight: 'bold',
  },
  buyNowLockedBtn: {
    backgroundColor: '#DC2626',
  },
  buyNowLockedBtnText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: 'bold',
  },

  folderHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingTop: 15,
    paddingBottom: 10,
    gap: 12,
  },
  backBtn: {
    padding: 6,
    borderRadius: 8,
    backgroundColor: couleurs.estSombre ? 'rgba(255, 255, 255, 0.08)' : 'rgba(127, 1, 31, 0.05)',
  },
  headerTextContainer: {
    flex: 1,
  },
  title: {
    fontSize: 28,
    fontWeight: '900',
    color: couleurs.primaire,
    letterSpacing: -0.5,
  },
  subtitle: {
    fontSize: 14,
    color: couleurs.texteSecondaire,
    marginTop: 2,
  },
  searchContainer: {
    paddingHorizontal: 20,
    marginTop: 10,
    marginBottom: 10,
  },
  searchBar: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: couleurs.blanc,
    borderRadius: 25,
    paddingHorizontal: 15,
    height: 48,
    borderWidth: 1.5,
    borderColor: couleurs.bordure,
    shadowColor: couleurs.primaire,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 8,
    elevation: 2,
  },
  searchInput: {
    flex: 1,
    marginLeft: 10,
    color: couleurs.texte,
    fontSize: 14,
    fontWeight: '500',
  },
  scrollContent: {
    paddingHorizontal: 20,
    paddingTop: 10,
    paddingBottom: 40,
    gap: 24,
  },
  sectionContainer: {
    gap: 12,
  },
  sectionTitle: {
    fontSize: 18,
    fontWeight: 'bold',
    color: couleurs.primaire,
  },
  listHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  offlineStatus: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: couleurs.estSombre ? 'rgba(255, 255, 255, 0.08)' : 'rgba(12, 30, 27, 0.08)',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 12,
    gap: 6,
  },
  statusDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: '#38A169',
  },
  statusText: {
    fontSize: 10,
    fontWeight: 'bold',
    color: couleurs.primaire,
  },
  docsList: {
    gap: 12,
  },
  docItemCard: {
    backgroundColor: couleurs.blanc,
    borderRadius: 16,
    padding: 14,
    borderWidth: 1,
    borderColor: couleurs.bordure,
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.04,
    shadowRadius: 8,
    elevation: 2,
    gap: 14,
  },
  docItemInfo: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  iconContainer: {
    width: 44,
    height: 44,
    borderRadius: 12,
    backgroundColor: couleurs.fond,
    justifyContent: 'center',
    alignItems: 'center',
  },
  docTextContainer: {
    flex: 1,
  },
  docTitle: {
    fontSize: 14,
    fontWeight: 'bold',
    color: couleurs.texte,
  },
  docMeta: {
    fontSize: 11,
    color: couleurs.texteSecondaire,
    marginTop: 2,
  },
  docDescription: {
    fontSize: 11,
    color: couleurs.texteSecondaire,
    marginTop: 6,
    lineHeight: 15,
    fontStyle: 'italic',
  },
  actionsRow: {
    flexDirection: 'row',
    gap: 10,
    borderTopWidth: 1,
    borderTopColor: couleurs.bordure,
    paddingTop: 12,
  },
  actionBtn: {
    flex: 1,
    flexDirection: 'row',
    height: 36,
    borderRadius: 8,
    justifyContent: 'center',
    alignItems: 'center',
  },
  readBtn: {
    backgroundColor: couleurs.primaire,
  },
  readBtnText: {
    color: couleurs.accent,
    fontSize: 12,
    fontWeight: 'bold',
  },
  exportBtn: {
    backgroundColor: 'transparent',
    borderWidth: 1,
    borderColor: couleurs.primaire,
  },
  exportBtnText: {
    color: couleurs.primaire,
    fontSize: 12,
    fontWeight: 'bold',
  },
  deleteBtn: {
    backgroundColor: 'transparent',
    borderWidth: 1,
    borderColor: '#C0392B',
  },
  deleteBtnText: {
    color: '#C0392B',
    fontSize: 12,
    fontWeight: 'bold',
  },
  emptyContainer: {
    padding: 30,
    alignItems: 'center',
    backgroundColor: couleurs.blanc,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: couleurs.bordure,
    borderStyle: 'dashed',
  },
  emptyText: {
    fontSize: 12,
    color: couleurs.texteSecondaire,
    marginTop: 8,
    fontWeight: '500',
    textAlign: 'center',
  },
});

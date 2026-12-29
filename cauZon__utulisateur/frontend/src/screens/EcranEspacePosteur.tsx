import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  StyleSheet,
  Text,
  View,
  ScrollView,
  TouchableOpacity,
  Image,
  TextInput,
  ActivityIndicator,
  Platform,
  SafeAreaView,
  RefreshControl,
} from 'react-native';
import { useNavigation, useFocusEffect } from '@react-navigation/native';
import * as ImagePicker from 'expo-image-picker';
import { Ionicons } from '../components/AppIcon';
import ConteneurClavierAdaptatif, { useHauteurClavier } from '../components/ConteneurClavierAdaptatif';
import CouvertureDocument from '../components/CouvertureDocument';
import { useApp } from '../store/ContexteApp';
import { supabase } from '../lib/supabase';
import TransitionPage from '../components/TransitionPage';
import ModaleExtensionPosteur from '../components/ModaleExtensionPosteur';
import ModalePublicationPosteur from '../components/ModalePublicationPosteur';
import ModalePublicationResultats from '../components/ModalePublicationResultats';
import ModaleRectificationResultats from '../components/ModaleRectificationResultats';
import ModaleRetraitPosteur from '../components/ModaleRetraitPosteur';
import ModaleParametresPosteur from '../components/ModaleParametresPosteur';
import {
  listerMesLotsResultatsPosteur,
  supprimerLotResultatsPosteur,
} from '../services/serviceResultatsExamens';
import type { LotResultatPosteur } from '../types/resultatsExamens';
import ModaleConfirmationCauzon from '../components/ModaleConfirmationCauzon';
import ModaleConnexionRequise from '../components/ModaleConnexionRequise';
import { televerserAvatarSecurise } from '../services/serviceAvatar';
import {
  mapperDbDocVersDocument,
  retirerDocumentDuCacheAccueil,
  invaliderCacheAccueil,
} from '../services/serviceDocument';
import {
  EspacePosteur,
  PublicationPosteur,
  chargerEspacePosteur,
  activerEspacePosteur,
  mettreAJourProfilPosteur,
  mettreAJourPreferenceDetectionPosteur,
  supprimerPublicationPosteur,
  SEUIL_RETRAIT_FCFA,
  calculerFraisRetraitEstimes,
  calculerTotalDebiteRetrait,
  GAIN_PAR_ACQUISITION_FCFA,
  QUOTA_POSTEUR_BASE_MO,
  SEUIL_ALERTE_POSTEUR_BASE_MO,
  TAILLE_MAX_PDF_MO,
} from '../services/serviceEspacePosteur';

const fcfa = (n: number) => `${Math.round(n).toLocaleString('fr-FR')} FCFA`;

const extraireHashtags = (tags?: string | null): string[] =>
  (tags || '')
    .split(/[,\s#]+/)
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, 3);

const formaterDateCourte = (iso?: string | null) => {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString('fr-FR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
};

const formaterStatutMouvement = (statut?: string | null): string => {
  switch ((statut || '').toLowerCase()) {
    case 'complete':
    case 'valide':
      return 'Validé';
    case 'en_traitement':
      return 'En cours';
    case 'en_attente':
      return 'En attente';
    case 'rejete':
      return 'Rejeté';
    default:
      return statut || '—';
  }
};

const formaterLibelleMouvement = (categorie: string, details?: string | null): string => {
  if (categorie === 'retrait') return `Retrait ${details || 'Mobile Money'}`;
  if (categorie === 'vente_acte') return `Vente directe : ${details || 'Document commercial'}`;
  if (categorie === 'acquisition_vip') return `Acquisition VIP : ${details || 'Document commercial'}`;
  if (categorie === 'vente_resultat') return `Vente résultat : ${details || "Résultat d'examen"}`;
  if (categorie === 'acquisition_vip_resultat') return `Résultat VIP : ${details || "Résultat d'examen"}`;
  return details || 'Document commercial';
};

export default function EcranEspacePosteur() {
  const { couleurs, utilisateur, estConnecteGoogle, nomUtilisateur, photoProfil, definirPhotoProfilLocale, afficherToast, estEnLigne } = useApp();
  const hauteurClavier = useHauteurClavier();
  const styles = getStyles(couleurs);
  const navigation = useNavigation<any>();
  const retour = useCallback(() => {
    if (navigation.canGoBack()) navigation.goBack();
    else navigation.navigate('MainTabs');
  }, [navigation]);

  const [espace, setEspace] = useState<EspacePosteur | null>(null);
  const [chargement, setChargement] = useState(true);
  const [erreurChargement, setErreurChargement] = useState<string | null>(null);
  const [rafraichissement, setRafraichissement] = useState(false);
  const [modaleExtension, setModaleExtension] = useState(false);
  const [modalePublication, setModalePublication] = useState(false);
  const [modaleResultats, setModaleResultats] = useState(false);
  const [modaleRetrait, setModaleRetrait] = useState(false);
  const [modaleParametres, setModaleParametres] = useState(false);
  const [majPrefDetectionEnCours, setMajPrefDetectionEnCours] = useState(false);
  const [modaleConnexionVisible, setModaleConnexionVisible] = useState(false);
  const [uploadAvatarEnCours, setUploadAvatarEnCours] = useState(false);
  const [historiqueOuvert, setHistoriqueOuvert] = useState(false);
  const [docASupprimer, setDocASupprimer] = useState<PublicationPosteur | null>(null);
  const [lotsResultats, setLotsResultats] = useState<LotResultatPosteur[]>([]);
  const [lotResultatASupprimer, setLotResultatASupprimer] = useState<LotResultatPosteur | null>(null);
  const [lotResultatARectifier, setLotResultatARectifier] = useState<LotResultatPosteur | null>(null);

  const [pseudo, setPseudo] = useState('');
  const [bio, setBio] = useState('');
  const [avatarPerso, setAvatarPerso] = useState<string | null>(null);
  const [activationEnCours, setActivationEnCours] = useState(false);
  const [edition, setEdition] = useState(false);

  const userId: string | undefined = utilisateur?.id;
  const wallet = espace?.wallet ?? null;
  const fin = espace?.financier ?? null;
  const posteurActif = Boolean(wallet?.est_posteur_actif || fin?.est_posteur_actif);
  const posteurBloque = Boolean(wallet?.est_bloque);
  const motifBlocagePosteur = wallet?.motif_blocage || null;
  const autoDetectResultsEnabled = wallet?.auto_detect_results_enabled !== false;

  const basculerAutoDetectResultats = useCallback(
    async (nextValue: boolean) => {
      if (!userId || majPrefDetectionEnCours) return;
      const previous = autoDetectResultsEnabled;
      setMajPrefDetectionEnCours(true);
      setEspace((prev) =>
        prev?.wallet
          ? { ...prev, wallet: { ...prev.wallet, auto_detect_results_enabled: nextValue } }
          : prev
      );
      const res = await mettreAJourPreferenceDetectionPosteur(userId, nextValue);
      setMajPrefDetectionEnCours(false);
      if (!res.success) {
        setEspace((prev) =>
          prev?.wallet
            ? { ...prev, wallet: { ...prev.wallet, auto_detect_results_enabled: previous } }
            : prev
        );
        afficherToast(res.message, 'Erreur', 'erreur');
        return;
      }
      afficherToast(res.message, 'Paramètres Espace Posteur', 'succes');
    },
    [userId, majPrefDetectionEnCours, autoDetectResultsEnabled, afficherToast]
  );

  const charger = useCallback(
    async (silencieux = false) => {
      if (!userId) {
        setChargement(false);
        return;
      }
      if (!silencieux) {
        setChargement(true);
        setErreurChargement(null);
      }
      try {
        const data = await chargerEspacePosteur(userId);
        setEspace(data);
        setErreurChargement(null);
        if (data.wallet?.avatar_url) {
          setAvatarPerso(data.wallet.avatar_url);
        }

        // Ne charger les lots de résultats annexes que si l'espace posteur est actif (non bloquant)
        const estActifServeur = Boolean(data.wallet?.est_posteur_actif || data.financier?.est_posteur_actif);
        if (estActifServeur) {
          listerMesLotsResultatsPosteur()
            .then((mesLots) => setLotsResultats(mesLots))
            .catch(() => {});
        } else {
          setLotsResultats([]);
        }
      } catch (err: any) {
        const msg =
          err?.message === 'TIMEOUT_WALLET'
            ? 'Le serveur met trop de temps à répondre. Vérifiez votre connexion et réessayez.'
            : 'Impossible de charger votre espace posteur pour le moment.';
        if (!silencieux) {
          setErreurChargement(msg);
        }
        afficherToast(msg, 'Connexion instable', 'erreur');
      } finally {
        setChargement(false);
        setRafraichissement(false);
      }
    },
    [userId, afficherToast]
  );

  useEffect(() => {
    charger();
  }, [charger]);

  // Rafraîchit silencieusement le solde & l'historique dès que le posteur revient sur l'écran
  const premierFocusRef = useRef(true);
  useFocusEffect(
    useCallback(() => {
      if (premierFocusRef.current) {
        premierFocusRef.current = false;
        return;
      }
      if (userId) {
        charger(true);
      }
    }, [userId, charger])
  );

  // 📡 Temps réel : n'ouvrir le canal dédié qu'une fois le posteur actif (zéro WebSocket inutile sur compte neuf)
  const realtimeTimerRef = useRef<any>(null);
  useEffect(() => {
    if (!userId || !posteurActif) return;
    const planifierRefresh = () => {
      if (realtimeTimerRef.current) clearTimeout(realtimeTimerRef.current);
      realtimeTimerRef.current = setTimeout(() => {
        charger(true);
      }, 450);
    };
    const channel = supabase
      .channel(`espace-posteur-${userId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'posteurs_wallets', filter: `user_id=eq.${userId}` }, planifierRefresh)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'documents', filter: `author_id=eq.${userId}` }, planifierRefresh)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'demandes_retrait_posteurs', filter: `posteur_id=eq.${userId}` }, planifierRefresh)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'ledger_transactions', filter: `posteur_id=eq.${userId}` }, planifierRefresh)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'exam_result_batches', filter: `author_id=eq.${userId}` }, planifierRefresh)
      .subscribe();
    return () => {
      if (realtimeTimerRef.current) clearTimeout(realtimeTimerRef.current);
      supabase.removeChannel(channel);
    };
  }, [userId, posteurActif, charger]);

  const choisirPhotoProfil = async () => {
    if (uploadAvatarEnCours) return;
    try {
      if (Platform.OS !== 'web') {
        const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
        if (status === 'denied') {
          afficherToast("Activez l'accès aux photos dans les réglages.", 'Galerie Photos', 'erreur');
          return;
        }
      }
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
        allowsEditing: true,
        aspect: [1, 1],
        quality: 0.8,
        base64: Platform.OS !== 'web',
      });
      if (!result.canceled && result.assets?.[0]?.uri) {
        const asset = result.assets[0];
        setUploadAvatarEnCours(true);
        const upRes = await televerserAvatarSecurise({
          uri: asset.uri,
          base64: asset.base64,
          fileSize: asset.fileSize,
          webFile: (asset as any).file ?? null,
        });
        setUploadAvatarEnCours(false);

        if (!upRes.success || !upRes.avatarUrl) {
          afficherToast(upRes.message, 'Image refusée ⚠️', 'erreur');
          return;
        }

        setAvatarPerso(upRes.avatarUrl);
        definirPhotoProfilLocale(upRes.avatarUrl);
        afficherToast('Photo de profil enregistrée !', 'Photo 📸', 'succes');
        charger(true);
      }
    } catch (_) {
      setUploadAvatarEnCours(false);
      afficherToast("Impossible d'ouvrir la galerie photos.", 'Erreur', 'erreur');
    }
  };

  const activer = async () => {
    setActivationEnCours(true);
    const res = await activerEspacePosteur(pseudo || nomUtilisateur, bio, avatarPerso || photoProfil || null);
    setActivationEnCours(false);
    if (res.success) {
      afficherToast(res.message, 'Bienvenue créateur 🎬', 'succes');
      charger(true);
    } else {
      afficherToast(res.message || 'Activation impossible.', 'Erreur', 'erreur');
    }
  };

  const sauverProfil = async () => {
    if (!userId) return;
    const res = await mettreAJourProfilPosteur(userId, pseudo, bio, avatarPerso);
    afficherToast(res.message, res.success ? 'Profil' : 'Erreur', res.success ? 'succes' : 'erreur');
    if (res.success) {
      setEdition(false);
      charger(true);
    }
  };

  const confirmerSuppressionDoc = async () => {
    if (!docASupprimer) return;
    const target = docASupprimer;
    setDocASupprimer(null);
    const res = await supprimerPublicationPosteur(target.id);
    afficherToast(res.message, res.success ? 'Document retiré' : 'Erreur', res.success ? 'succes' : 'erreur');
    if (res.success) {
      // Répercussion immédiate (0 ms) dans l'espace posteur ET dans le cache / fil d'actualité
      setEspace((prev) => {
        if (!prev) return prev;
        const nouvellesPubs = prev.publications.filter((p) => p.id !== target.id);
        const nouvelEspaceMo = Number(
          nouvellesPubs.reduce((acc, d) => acc + (Number(d.taille_mo) || 0), 0).toFixed(2)
        );
        return {
          ...prev,
          publications: nouvellesPubs,
          espaceUtiliseMo: nouvelEspaceMo,
        };
      });
      retirerDocumentDuCacheAccueil(target.id);
      charger(true);
    }
  };

  const confirmerSuppressionLotResultat = async () => {
    if (!lotResultatASupprimer) return;
    const cible = lotResultatASupprimer;
    setLotResultatASupprimer(null);
    setLotsResultats((prev) => prev.filter((l) => l.id !== cible.id));
    const res = await supprimerLotResultatsPosteur(cible.id);
    if (!res.success) {
      afficherToast(res.message, 'Suppression impossible', 'erreur');
      charger(true);
      return;
    }
    afficherToast(res.message, 'Résultats retirés', 'succes');
    charger(true);
  };

  const ouvrirMaPublication = useCallback(
    (doc: PublicationPosteur) => {
      if (!userId) return;
      const docMapped = mapperDbDocVersDocument({
        ...doc,
        author_id: doc.author_id || userId,
        author_pseudo: doc.author_pseudo || wallet?.pseudo_createur || nomUtilisateur,
        author_avatar_url: doc.author_avatar_url || avatarPerso || wallet?.avatar_url || photoProfil || null,
        prix: doc.prix ?? 200,
        status: doc.status || 'published',
      });
      navigation.navigate('DocumentViewer', { document: docMapped });
    },
    [userId, wallet, nomUtilisateur, avatarPerso, photoProfil, navigation]
  );

  if (!userId || !estConnecteGoogle) {
    return (
      <TransitionPage>
        <SafeAreaView style={styles.container}>
          <EnteteSousPage styles={styles} couleurs={couleurs} onRetour={retour} />
          <View style={styles.centre}>
            <Ionicons name="person-circle-outline" size={64} color={couleurs.texteSecondaire} />
            <Text style={styles.centreTitre}>Connectez-vous pour accéder à l'Espace Posteur</Text>
            <Text style={styles.centreTexte}>
              Votre compte Google suffit : vous conservez tous vos droits de lecteur et pouvez aussi publier vos documents.
            </Text>
            <TouchableOpacity
              style={[styles.boutonPrimaire, { marginTop: 16, paddingHorizontal: 24 }]}
              onPress={() => setModaleConnexionVisible(true)}
              activeOpacity={0.85}
            >
              <Ionicons name="logo-google" size={18} color="#FFFFFF" style={{ marginRight: 8 }} />
              <Text style={styles.boutonPrimaireTxt}>Se connecter avec Google</Text>
            </TouchableOpacity>
          </View>
          <ModaleConnexionRequise
            visible={modaleConnexionVisible}
            motif="posteur"
            onClose={() => setModaleConnexionVisible(false)}
            onConnexionReussie={() => setModaleConnexionVisible(false)}
          />
        </SafeAreaView>
      </TransitionPage>
    );
  }

  if (chargement) {
    return (
      <TransitionPage>
        <SafeAreaView style={styles.container}>
          <EnteteSousPage styles={styles} couleurs={couleurs} onRetour={retour} />
          <View style={styles.centre}>
            <ActivityIndicator size="large" color={couleurs.primaire} />
          </View>
        </SafeAreaView>
      </TransitionPage>
    );
  }

  if (erreurChargement && !espace) {
    return (
      <TransitionPage>
        <SafeAreaView style={styles.container}>
          <EnteteSousPage styles={styles} couleurs={couleurs} onRetour={retour} />
          <View style={styles.centre}>
            <Ionicons name="cloud-offline-outline" size={56} color={couleurs.texteSecondaire} />
            <Text style={styles.centreTitre}>Chargement ralenti ou interrompu</Text>
            <Text style={styles.centreTexte}>{erreurChargement}</Text>
            <TouchableOpacity
              style={[styles.boutonPrimaire, { marginTop: 16, paddingHorizontal: 24 }]}
              onPress={() => charger(false)}
              activeOpacity={0.85}
            >
              <Ionicons name="refresh" size={16} color="#FFFFFF" style={{ marginRight: 8 }} />
              <Text style={styles.boutonPrimaireTxt}>Réessayer</Text>
            </TouchableOpacity>
          </View>
        </SafeAreaView>
      </TransitionPage>
    );
  }

  if (!posteurActif) {
    const avatarApercu = avatarPerso || photoProfil;
    return (
      <TransitionPage>
        <SafeAreaView style={styles.container}>
          <EnteteSousPage styles={styles} couleurs={couleurs} onRetour={retour} />
          <ConteneurClavierAdaptatif desactiverPaddingBas>
          <ScrollView
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            contentContainerStyle={{ padding: 20, paddingBottom: 120 + hauteurClavier }}
          >
            <View style={styles.activationCarte}>
              <TouchableOpacity onPress={choisirPhotoProfil} style={styles.avatarPickerWrap} activeOpacity={0.8}>
                {avatarApercu ? (
                  <Image source={{ uri: avatarApercu }} style={styles.avatarGrand} />
                ) : (
                  <View style={[styles.avatarGrand, styles.avatarVide]}>
                    <Ionicons name="person" size={44} color={couleurs.texteSecondaire} />
                  </View>
                )}
                <View style={styles.cameraBadge}>
                  <Ionicons name="camera" size={16} color="#FFFFFF" />
                </View>
              </TouchableOpacity>

              <Text style={styles.centreTitre}>Devenez posteur cauZon</Text>
              <Text style={styles.centreTexte}>
                Publiez vos PDF en mode Commercial (+{GAIN_PAR_ACQUISITION_FCFA} FCFA / acquisition) ou Bénévole (solidaire). Votre statut lambda reste 100 % actif.
              </Text>

              <TextInput
                style={styles.input}
                value={pseudo}
                onChangeText={setPseudo}
                placeholder={`Nom de créateur ou d'organisation (${nomUtilisateur})`}
                placeholderTextColor={couleurs.texteSecondaire}
                maxLength={40}
              />
              <TextInput
                style={[styles.input, { height: 80, textAlignVertical: 'top' }]}
                value={bio}
                onChangeText={setBio}
                placeholder="Bio : école, filière, spécialités, niveau…"
                placeholderTextColor={couleurs.texteSecondaire}
                multiline
                maxLength={160}
              />

              {activationEnCours ? (
                <ActivityIndicator color={couleurs.primaire} />
              ) : (
                <TouchableOpacity style={styles.boutonPrimaire} onPress={activer} activeOpacity={0.85}>
                  <Text style={styles.boutonPrimaireTxt}>Activer mon espace posteur</Text>
                </TouchableOpacity>
              )}
            </View>
            <ReglesPublication styles={styles} couleurs={couleurs} />
          </ScrollView>
          </ConteneurClavierAdaptatif>
        </SafeAreaView>
      </TransitionPage>
    );
  }

  // ── Indicateurs Live consolidés (serveur) ──────────────────────────────────
  const quota = Number(fin?.quota_stockage_mo ?? wallet?.quota_stockage_mo) || QUOTA_POSTEUR_BASE_MO;
  const seuilAlerte = Number(fin?.seuil_alerte_stockage_mo ?? wallet?.seuil_alerte_stockage_mo) || Math.max(SEUIL_ALERTE_POSTEUR_BASE_MO, quota - 20);
  const utilise = espace?.espaceUtiliseMo || 0;
  const pctEspace = Math.min(100, (utilise / quota) * 100);
  const alerteStockage = Boolean(fin?.alerte_stockage_proche || utilise >= seuilAlerte);
  const espacePlein = utilise >= quota;

  const solde = Number(fin?.solde_retirable ?? wallet?.solde_retirable ?? 0);
  const seuilRetraitNet = Math.max(SEUIL_RETRAIT_FCFA, Number(fin?.seuil_retrait ?? SEUIL_RETRAIT_FCFA));
  const fraisSeuilMin = calculerFraisRetraitEstimes(seuilRetraitNet);
  const seuilSoldeMin = calculerTotalDebiteRetrait(seuilRetraitNet);
  const retraitAutorise = solde >= seuilSoldeMin;
  const manque = Math.max(0, seuilSoldeMin - solde);
  const couleurSolde = retraitAutorise ? '#10B981' : '#EF4444';
  const pctSeuil = Math.min(100, (solde / seuilSoldeMin) * 100);

  const nomAffiche = wallet?.pseudo_createur || nomUtilisateur;
  const avatar = avatarPerso || wallet?.avatar_url || photoProfil;
  const publications = espace?.publications ?? [];
  const totalTelechargements = publications.reduce((sum, p) => sum + (Number(p.downloads_count) || 0), 0);
  const historique = fin?.historique ?? [];

  return (
    <TransitionPage>
      <SafeAreaView style={styles.container}>
        <EnteteSousPage
          styles={styles}
          couleurs={couleurs}
          onRetour={retour}
          onOuvrirParametres={() => setModaleParametres(true)}
        />
        <ScrollView
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          contentContainerStyle={{ paddingBottom: 140 + hauteurClavier }}
          refreshControl={
            <RefreshControl
              refreshing={rafraichissement}
              onRefresh={() => {
                setRafraichissement(true);
                charger(true);
              }}
              tintColor={couleurs.primaire}
            />
          }
        >
          {/* 1. PROFIL CRÉATEUR */}
          <View style={styles.profilEntete}>
            <TouchableOpacity onPress={choisirPhotoProfil} style={styles.avatarPickerWrap} activeOpacity={0.85}>
              {avatar ? (
                <Image source={{ uri: avatar }} style={styles.avatarGrand} />
              ) : (
                <View style={[styles.avatarGrand, styles.avatarVide]}>
                  <Ionicons name="person" size={44} color={couleurs.texteSecondaire} />
                </View>
              )}
              <View style={styles.cameraBadge}>
                <Ionicons name="camera" size={14} color="#FFFFFF" />
              </View>
            </TouchableOpacity>

            <Text style={styles.profilNom}>{nomAffiche}</Text>
            <Text style={styles.profilBio}>
              {wallet?.bio_createur || 'Ajoutez une bio pour présenter votre école, filière et vos cours.'}
            </Text>

            <View style={styles.statsLigne}>
              <View style={styles.stat}>
                <Text style={styles.statValeur}>{publications.length}</Text>
                <Text style={styles.statLabel}>Documents</Text>
              </View>
              <View style={styles.statSep} />
              <View style={styles.stat}>
                <Text style={styles.statValeur}>{Math.max(totalTelechargements, wallet?.total_acquisitions_recues ?? 0)}</Text>
                <Text style={styles.statLabel}>Téléchargements</Text>
              </View>
              <View style={styles.statSep} />
              <View style={styles.stat}>
                <Text style={styles.statValeur}>{fcfa(Number(fin?.cumul_gains_historique ?? wallet?.cumul_gains_historique ?? 0))}</Text>
                <Text style={styles.statLabel}>Gains cumulés</Text>
              </View>
            </View>

            <View style={styles.actionsProfilLigne}>
              <TouchableOpacity
                style={styles.boutonSecondaire}
                onPress={() => {
                  setPseudo(wallet?.pseudo_createur || '');
                  setBio(wallet?.bio_createur || '');
                  setEdition((e) => !e);
                }}
              >
                <Ionicons name="pencil-outline" size={13} color={couleurs.texte} style={{ marginRight: 5 }} />
                <Text style={styles.boutonSecondaireTxt}>{edition ? 'Annuler' : 'Modifier le profil'}</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.badgeStockageCompact, alerteStockage && styles.badgeStockageCompactAlerte]}
                onPress={() => setModaleExtension(true)}
              >
                <Ionicons
                  name="server-outline"
                  size={13}
                  color={alerteStockage ? '#EF4444' : couleurs.primaire}
                  style={{ marginRight: 5 }}
                />
                <Text style={[styles.badgeStockageCompactTxt, alerteStockage && { color: '#EF4444' }]}>
                  {utilise.toFixed(1)} / {quota} Mo · +400 Mo
                </Text>
              </TouchableOpacity>
            </View>

            {edition && (
              <View style={{ width: '100%', gap: 8, marginTop: 12 }}>
                <TextInput
                  style={styles.input}
                  value={pseudo}
                  onChangeText={setPseudo}
                  placeholder="Nom de créateur ou d'organisation"
                  placeholderTextColor={couleurs.texteSecondaire}
                  maxLength={40}
                />
                <TextInput
                  style={[styles.input, { height: 70, textAlignVertical: 'top' }]}
                  value={bio}
                  onChangeText={setBio}
                  placeholder="Bio : filière, spécialités, école…"
                  placeholderTextColor={couleurs.texteSecondaire}
                  multiline
                  maxLength={160}
                />
                <TouchableOpacity style={styles.boutonPrimaire} onPress={sauverProfil}>
                  <Text style={styles.boutonPrimaireTxt}>Enregistrer les modifications</Text>
                </TouchableOpacity>
              </View>
            )}
          </View>

          {/* 2-0. BANNIÈRE BLOCAGE GRANULAIRE POSTEUR */}
          {posteurBloque && (
            <View style={styles.alerteStockageCarte}>
              <Ionicons name="lock-closed" size={22} color="#6B1124" />
              <View style={{ flex: 1 }}>
                <Text style={[styles.alerteStockageTitre, { color: '#6B1124' }]}>
                  Espace posteur temporairement bloqué
                </Text>
                <Text style={styles.alerteStockageTxt}>
                  {motifBlocagePosteur || "Vos nouvelles publications et retraits sont suspendus par l'administration."} Vos documents déjà acquis dans votre bibliothèque étudiante restent pleinement accessibles.
                </Text>
              </View>
            </View>
          )}

          {/* 2. ALERTE STOCKAGE PROCHE (~380 Mo / seuil palier) */}
          {alerteStockage && (
            <View style={styles.alerteStockageCarte}>
              <Ionicons name="warning" size={22} color="#DC2626" />
              <View style={{ flex: 1 }}>
                <Text style={styles.alerteStockageTitre}>
                  {espacePlein ? 'Espace de publication saturé' : `Espace presque plein (${utilise.toFixed(1)} / ${quota} Mo)`}
                </Text>
                <Text style={styles.alerteStockageTxt}>
                  Vous avez atteint le seuil d'alerte ({seuilAlerte} Mo). Agrandissez votre espace (+400 Mo pour 1 500 FCFA) pour continuer à publier.
                </Text>
                <View style={[styles.barreFond, { marginTop: 8 }]}>
                  <View style={[styles.barreRemplie, { width: `${pctEspace}%`, backgroundColor: '#DC2626' }]} />
                </View>
                <TouchableOpacity style={styles.btnExtensionAlerte} onPress={() => setModaleExtension(true)}>
                  <Text style={styles.btnExtensionAlerteTxt}>Étendre mon espace (+400 Mo · 1 500 F)</Text>
                </TouchableOpacity>
              </View>
            </View>
          )}

          {/* 3. BLOC SOLDE LIVE (ROUGE < 5 000 F / VERT >= 5 000 F) + RETRAIT */}
          <View
            style={[
              styles.soldeCarte,
              {
                borderColor: couleurSolde,
                backgroundColor: retraitAutorise ? 'rgba(16,185,129,0.08)' : 'rgba(239,68,68,0.07)',
              },
            ]}
          >
            <View style={styles.carteLigne}>
              <View>
                <Text style={styles.carteLabel}>SOLDE RETIRABLE EN TEMPS RÉEL</Text>
                <Text style={[styles.soldeValeur, { color: couleurSolde }]}>{fcfa(solde)}</Text>
              </View>
              <View
                style={[
                  styles.seuilBadge,
                  { backgroundColor: retraitAutorise ? '#10B981' : '#EF4444' },
                ]}
              >
                <Ionicons name={retraitAutorise ? 'checkmark-circle' : 'lock-closed'} size={13} color="#FFFFFF" />
                <Text style={styles.seuilBadgeTxt}>
                  {retraitAutorise ? 'Retrait disponible' : `Min. ${fcfa(seuilSoldeMin)}`}
                </Text>
              </View>
            </View>

            <View style={styles.barreFond}>
              <View style={[styles.barreRemplie, { width: `${pctSeuil}%`, backgroundColor: couleurSolde }]} />
            </View>

            <Text style={[styles.soldeInfoTxt, { color: retraitAutorise ? '#059669' : '#DC2626' }]}>
              {retraitAutorise
                ? `Vous pouvez retirer dès ${fcfa(seuilRetraitNet)} net (+ ${fcfa(fraisSeuilMin)} de frais estimés à votre charge) par Mobile Money.`
                : `Il vous manque ${fcfa(manque)} pour atteindre le seuil minimum (${fcfa(seuilRetraitNet)} net + ${fcfa(fraisSeuilMin)} de frais estimés, soit ${fcfa(seuilSoldeMin)}).`}
            </Text>

            <TouchableOpacity
              style={[
                styles.boutonRetrait,
                { backgroundColor: retraitAutorise && !posteurBloque ? '#10B981' : couleurs.bordure },
              ]}
              disabled={!retraitAutorise || posteurBloque}
              onPress={() => setModaleRetrait(true)}
              activeOpacity={0.85}
            >
              <Ionicons name="cash-outline" size={18} color={retraitAutorise && !posteurBloque ? '#FFFFFF' : couleurs.texteSecondaire} />
              <Text style={[styles.boutonRetraitTxt, (!retraitAutorise || posteurBloque) && { color: couleurs.texteSecondaire }]}>
                {posteurBloque
                  ? 'Retrait bloqué par l’administration'
                  : retraitAutorise
                    ? 'Retirer mes gains via Mobile Money'
                    : `Seuil de ${fcfa(seuilRetraitNet)} net + frais non atteint`}
              </Text>
            </TouchableOpacity>

            {/* ACCORDÉON HISTORIQUE FINANCIER & PREUVES COMPTABLES */}
            <TouchableOpacity
              style={styles.historiqueToggle}
              onPress={() => setHistoriqueOuvert((o) => !o)}
              activeOpacity={0.75}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <Ionicons name="receipt-outline" size={16} color={couleurs.texte} />
                <Text style={styles.historiqueToggleTxt}>
                  Historique financier & preuves comptables ({historique.length})
                </Text>
              </View>
              <Ionicons
                name={historiqueOuvert ? 'chevron-up' : 'chevron-down'}
                size={18}
                color={couleurs.texteSecondaire}
              />
            </TouchableOpacity>

            {historiqueOuvert && (
              <View style={styles.historiqueListe}>
                {historique.length === 0 ? (
                  <Text style={styles.historiqueVide}>
                    Aucun mouvement financier enregistré pour le moment. Vos ventes commerciales (+50 F) et retraits apparaîtront ici.
                  </Text>
                ) : (
                  historique.map((m) => {
                    const estRetrait = m.categorie === 'retrait';
                    const couleurMvt = estRetrait
                      ? m.statut === 'rejete'
                        ? '#F59E0B'
                        : '#EF4444'
                      : '#10B981';
                    return (
                      <View key={`${m.categorie}-${m.id}`} style={styles.historiqueItem}>
                        <View style={{ flex: 1 }}>
                          <Text style={styles.historiqueTitre} numberOfLines={1}>
                            {formaterLibelleMouvement(m.categorie, m.details)}
                          </Text>
                          <Text style={styles.historiqueMeta}>
                            {formaterDateCourte(m.date_operation)} · Statut : {formaterStatutMouvement(m.statut)}
                            {m.reference_paiement ? ` · Réf: ${m.reference_paiement.slice(0, 16)}` : ''}
                          </Text>
                          {m.motif ? <Text style={styles.historiqueMotif}>Note : {m.motif}</Text> : null}
                        </View>
                        <Text style={[styles.historiqueMontant, { color: couleurMvt }]}>
                          {m.montant >= 0 ? `+${fcfa(m.montant)}` : fcfa(m.montant)}
                        </Text>
                      </View>
                    );
                  })
                )}
              </View>
            )}
          </View>

          {/* 4. MES DOCUMENTS PUBLIÉS */}
          <View style={styles.sectionTitreLigne}>
            <Text style={styles.sectionTitre}>Mes documents publiés ({publications.length})</Text>
            <TouchableOpacity
              style={[styles.boutonPublierEntete, posteurBloque && { opacity: 0.45 }]}
              onPress={() => {
                if (posteurBloque) {
                  afficherToast(motifBlocagePosteur || "Votre espace posteur est bloqué par l'administration.", 'Publication bloquée', 'erreur');
                  return;
                }
                setModalePublication(true);
              }}
              activeOpacity={0.85}
            >
              <Ionicons name="cloud-upload" size={14} color="#FFFFFF" style={{ marginRight: 5 }} />
              <Text style={styles.boutonPublierEnteteTxt}>{posteurBloque ? 'Bloqué' : 'Publier un cours'}</Text>
            </TouchableOpacity>
          </View>

          {publications.length === 0 ? (
            <View style={styles.vide}>
              <Ionicons name="document-text-outline" size={48} color={couleurs.texteSecondaire} />
              <Text style={styles.centreTitre}>Aucun document publié</Text>
              <Text style={styles.centreTexte}>
                Publiez votre premier PDF en mode Commercial (+{GAIN_PAR_ACQUISITION_FCFA} FCFA par téléchargement) ou Bénévole.
              </Text>
              <TouchableOpacity
                style={[styles.boutonPublierPremier, posteurBloque && { opacity: 0.45 }]}
                onPress={() => {
                  if (posteurBloque) {
                    afficherToast(motifBlocagePosteur || "Votre espace posteur est bloqué par l'administration.", 'Publication bloquée', 'erreur');
                    return;
                  }
                  setModalePublication(true);
                }}
              >
                <Ionicons name="add-circle" size={18} color="#FFFFFF" style={{ marginRight: 6 }} />
                <Text style={styles.boutonPublierPremierTxt}>Publier mon premier cours</Text>
              </TouchableOpacity>
            </View>
          ) : (
            <View style={styles.grille}>
              {publications.map((doc) => {
                const isCommercial = doc.nature_publication === 'commercial';
                return (
                  <TouchableOpacity
                    key={doc.id}
                    style={[
                      styles.carteDoc,
                      Platform.OS === 'web' && ({ cursor: 'pointer' } as any),
                    ]}
                    activeOpacity={0.82}
                    onPress={() => ouvrirMaPublication(doc)}
                    accessibilityRole="button"
                    accessibilityLabel={`Ouvrir ${doc.titre}`}
                  >
                    <View style={styles.couverture}>
                      <CouvertureDocument
                        coverUrl={doc.cover_url}
                        alt={doc.titre || 'Couverture'}
                        estEnLigne={estEnLigne}
                        debugTag="EcranEspacePosteur"
                        placeholder={<Ionicons name="document-text" size={36} color={couleurs.primaire} />}
                      />
                      <View
                        style={[
                          styles.badgeNature,
                          { backgroundColor: isCommercial ? 'rgba(16,185,129,0.92)' : 'rgba(59,130,246,0.92)' },
                        ]}
                      >
                        <Text style={styles.badgeNatureTxt}>{isCommercial ? 'Commercial · +50F' : 'Bénévole'}</Text>
                      </View>
                      <TouchableOpacity
                        style={styles.btnSupprDoc}
                        onPress={(e) => {
                          e?.stopPropagation?.();
                          setDocASupprimer(doc);
                        }}
                        accessibilityLabel="Retirer du catalogue"
                      >
                        <Ionicons name="trash-outline" size={14} color="#FFFFFF" />
                      </TouchableOpacity>
                    </View>

                    <Text style={styles.docTitre} numberOfLines={2}>
                      {doc.titre}
                    </Text>

                    <View style={styles.docDlRow}>
                      <Ionicons name="download-outline" size={12} color={couleurs.primaire} />
                      <Text style={styles.docDlTxt}>
                        {doc.downloads_count} téléchargement{doc.downloads_count > 1 ? 's' : ''}
                      </Text>
                    </View>

                    <View style={styles.hashtags}>
                      {extraireHashtags(doc.tags).map((t) => (
                        <Text key={t} style={styles.hashtag}>
                          #{t}
                        </Text>
                      ))}
                    </View>

                    <View style={styles.docPiedRow}>
                      <Text style={styles.docMeta} numberOfLines={1}>
                        {(Number(doc.taille_mo) || 0).toFixed(1)} Mo · {doc.pages_gratuites || 2} p. gratuites
                      </Text>
                      <View style={styles.badgeLireAuteur}>
                        <Ionicons name="book-outline" size={11} color={couleurs.primaire} />
                        <Text style={styles.badgeLireAuteurTxt}>Lire</Text>
                      </View>
                    </View>
                  </TouchableOpacity>
                );
              })}
            </View>
          )}

          {/* 4B. MES RÉSULTATS D'EXAMENS TEMPORAIRES (VISIBLE UNIQUEMENT CHEZ LE POSTEUR · <= 45 JOURS) */}
          <View style={styles.sectionTitreLigne}>
            <Text style={styles.sectionTitre}>Résultats temporaires ({lotsResultats.length})</Text>
            <TouchableOpacity
              style={[styles.boutonPublierEntete, posteurBloque && { opacity: 0.45 }]}
              onPress={() => {
                if (posteurBloque) {
                  afficherToast(
                    motifBlocagePosteur || "Votre espace posteur est bloqué par l'administration.",
                    'Publication bloquée',
                    'erreur'
                  );
                  return;
                }
                setModaleResultats(true);
              }}
              activeOpacity={0.85}
            >
              <Ionicons name="school-outline" size={14} color="#FFFFFF" style={{ marginRight: 5 }} />
              <Text style={styles.boutonPublierEnteteTxt}>{posteurBloque ? 'Bloqué' : 'Publier résultats'}</Text>
            </TouchableOpacity>
          </View>

          {lotsResultats.length === 0 ? (
            <View style={styles.carte}>
              <Text style={{ fontSize: 12.5, color: couleurs.texteSecondaire, lineHeight: 18 }}>
                Publiez un tableau Excel (.xlsx) ou CSV de résultats d'examens/contrôles (optionnel : .zip photos). Aucune apparition dans le fil public : vos candidats accèdent uniquement par recherche exacte <Text style={{ fontWeight: '800', color: couleurs.primaire }}>PREFIXE-ANNEE:MATRICULE</Text> pendant 45 jours maximum.
              </Text>
            </View>
          ) : (
            <View style={{ paddingHorizontal: 16, gap: 10, marginBottom: 14 }}>
              {lotsResultats.map((lot) => {
                const estProgramme =
                  Boolean(lot.est_programme) ||
                  (Boolean(lot.activates_at) && new Date(lot.activates_at!).getTime() > Date.now());
                const libelleDebutProgramme = (() => {
                  if (!estProgramme || !lot.activates_at) return '';
                  try {
                    const d = new Date(lot.activates_at);
                    const datePart = d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' });
                    const hh = String(d.getHours()).padStart(2, '0');
                    const mm = String(d.getMinutes()).padStart(2, '0');
                    return `Débute le ${datePart} à ${hh}h${mm} · ${lot.duree_jours} j`;
                  } catch {
                    return `Programmé · ${lot.duree_jours} j`;
                  }
                })();

                return (
                  <View key={lot.id} style={styles.carteResultatSuivi}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap', flex: 1 }}>
                        <View style={styles.badgeCleResultat}>
                          <Text style={styles.badgeCleResultatTxt}>{lot.cle_campagne_norm}:MATRICULE</Text>
                        </View>
                        <View
                          style={[
                            styles.badgeAccesResultat,
                            {
                              backgroundColor: estProgramme
                                ? 'rgba(217,119,6,0.14)'
                                : 'rgba(16,185,129,0.14)',
                            },
                          ]}
                        >
                          <Text
                            style={[
                              styles.badgeAccesResultatTxt,
                              { color: estProgramme ? '#B45309' : '#059669' },
                            ]}
                          >
                            {estProgramme ? 'Programmé' : 'Actif'}
                          </Text>
                        </View>
                        <View
                          style={[
                            styles.badgeAccesResultat,
                            { backgroundColor: lot.est_gratuit ? 'rgba(16,185,129,0.14)' : 'rgba(107,17,36,0.12)' },
                          ]}
                        >
                          <Text
                            style={[
                              styles.badgeAccesResultatTxt,
                              { color: lot.est_gratuit ? '#059669' : couleurs.primaire },
                            ]}
                          >
                            {lot.est_gratuit
                              ? 'Gratuit'
                              : `200 F · ${lot.nature_publication === 'commercial' ? '+50 F' : 'Bénévole'}`}
                          </Text>
                        </View>
                      </View>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                        <TouchableOpacity
                          style={[
                            styles.btnSupprResultat,
                            { backgroundColor: couleurs.primaire },
                            posteurBloque && { opacity: 0.45 },
                          ]}
                          onPress={() => {
                            if (posteurBloque) {
                              afficherToast(
                                motifBlocagePosteur || "Votre espace posteur est bloqué par l'administration.",
                                'Rectification bloquée',
                                'erreur'
                              );
                              return;
                            }
                            setLotResultatARectifier(lot);
                          }}
                          accessibilityLabel="Rectifier les notes ou photos de ce lot"
                        >
                          <Ionicons name="create-outline" size={14} color="#FFFFFF" />
                        </TouchableOpacity>
                        <TouchableOpacity
                          style={styles.btnSupprResultat}
                          onPress={() => setLotResultatASupprimer(lot)}
                          accessibilityLabel="Supprimer ce lot de résultats"
                        >
                          <Ionicons name="trash-outline" size={14} color="#FFFFFF" />
                        </TouchableOpacity>
                      </View>
                    </View>

                    <Text style={styles.docTitre} numberOfLines={2}>
                      {lot.titre}
                    </Text>
                    {lot.etablissement ? (
                      <Text style={styles.docMeta} numberOfLines={1}>
                        {lot.etablissement}
                      </Text>
                    ) : null}

                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 4, gap: 8 }}>
                      <Text style={styles.docMeta}>
                        {lot.total_candidats} candidat{lot.total_candidats > 1 ? 's' : ''} · {lot.downloads_count} téléchargement{lot.downloads_count > 1 ? 's' : ''}
                      </Text>
                      <Text style={{ fontSize: 11, fontWeight: '800', color: estProgramme ? '#B45309' : couleurs.primaire }}>
                        {estProgramme ? libelleDebutProgramme : `Expire dans ${lot.jours_restants} j`}
                      </Text>
                    </View>
                  </View>
                );
              })}
            </View>
          )}

          <ReglesPublication styles={styles} couleurs={couleurs} />
        </ScrollView>

        <ModalePublicationPosteur
          visible={modalePublication}
          onClose={() => setModalePublication(false)}
          onSuccess={() => {
            invaliderCacheAccueil();
            charger(true);
          }}
          quotaActuelMo={quota}
          espaceUtiliseMo={utilise}
          authorPseudo={nomAffiche}
          authorAvatarUrl={avatar}
          onDemanderExtension={() => setModaleExtension(true)}
        />
        <ModalePublicationResultats
          visible={modaleResultats}
          autoDetectResultsEnabled={autoDetectResultsEnabled}
          onClose={() => setModaleResultats(false)}
          onSuccess={() => charger(true)}
        />
        <ModaleParametresPosteur
          visible={modaleParametres}
          autoDetectEnabled={autoDetectResultsEnabled}
          saving={majPrefDetectionEnCours}
          onToggleAutoDetect={basculerAutoDetectResultats}
          onClose={() => setModaleParametres(false)}
        />
        <ModaleRectificationResultats
          visible={Boolean(lotResultatARectifier)}
          lot={lotResultatARectifier}
          onClose={() => setLotResultatARectifier(null)}
          onSuccess={() => charger(true)}
        />
        <ModaleExtensionPosteur
          visible={modaleExtension}
          quotaActuelMo={quota}
          onClose={() => setModaleExtension(false)}
          onPaiementTermine={() => charger(true)}
        />
        <ModaleRetraitPosteur
          visible={modaleRetrait}
          soldeRetirable={solde}
          onClose={() => setModaleRetrait(false)}
          onRetraitTermine={() => charger(true)}
        />
        <ModaleConfirmationCauzon
          visible={Boolean(docASupprimer)}
          titre="Retirer du catalogue ?"
          message={
            docASupprimer
              ? `Le document "${docASupprimer.titre}" ne sera plus visible dans le fil public et libérera votre espace posteur. Les étudiants qui l'ont déjà dans leur bibliothèque conserveront leur accès (règle d'immunité).`
              : ''
          }
          texteConfirmer="Retirer du catalogue"
          onAnnuler={() => setDocASupprimer(null)}
          onConfirmer={confirmerSuppressionDoc}
          type="danger"
        />
        <ModaleConfirmationCauzon
          visible={Boolean(lotResultatASupprimer)}
          titre="Supprimer ces résultats temporaires ?"
          message={
            lotResultatASupprimer
              ? `La publication "${lotResultatASupprimer.titre}" (${lotResultatASupprimer.cle_campagne_norm}) et ses photos associées seront définitivement supprimées avant la fin des ${lotResultatASupprimer.duree_jours} jours.`
              : ''
          }
          texteConfirmer="Supprimer définitivement"
          onAnnuler={() => setLotResultatASupprimer(null)}
          onConfirmer={confirmerSuppressionLotResultat}
          type="danger"
        />
      </SafeAreaView>
    </TransitionPage>
  );
}

function EnteteSousPage({
  styles,
  couleurs,
  onRetour,
  onOuvrirParametres,
}: {
  styles: any;
  couleurs: any;
  onRetour: () => void;
  onOuvrirParametres?: () => void;
}) {
  return (
    <View style={styles.enteteSousPage}>
      <TouchableOpacity onPress={onRetour} style={styles.boutonRetour} activeOpacity={0.8} accessibilityLabel="Retour">
        <Ionicons name="arrow-back" size={22} color={couleurs.texte} />
      </TouchableOpacity>
      <Text style={styles.enteteSousPageTitre}>Espace Posteur</Text>
      {onOuvrirParametres ? (
        <TouchableOpacity
          onPress={onOuvrirParametres}
          style={styles.boutonRetour}
          activeOpacity={0.8}
          accessibilityLabel="Paramètres de l'Espace Posteur"
        >
          <Ionicons name="settings-outline" size={22} color={couleurs.texte} />
        </TouchableOpacity>
      ) : (
        <View style={styles.boutonRetour} />
      )}
    </View>
  );
}

function ReglesPublication({ styles, couleurs }: { styles: any; couleurs: any }) {
  const regles = [
    `PDF uniquement (${TAILLE_MAX_PDF_MO} Mo max/fichier), stocké sur Cloudflare R2 privé.`,
    `Choix obligatoire : Commercial (+${GAIN_PAR_ACQUISITION_FCFA} FCFA / acquisition) ou Bénévole (0 FCFA, 100 % cauZon).`,
    `Retrait partiel ou total disponible dès ${SEUIL_RETRAIT_FCFA.toLocaleString('fr-FR')} FCFA sans conservation de votre numéro.`,
    "Anti-fraude : impossible d'acheter ou d'acquérir vos propres documents.",
  ];
  return (
    <View style={styles.carte}>
      <Text style={styles.carteLabel}>Règles de publication & Sécurité</Text>
      {regles.map((r) => (
        <View key={r} style={{ flexDirection: 'row', gap: 8, marginTop: 6 }}>
          <Ionicons name="checkmark-circle" size={16} color="#10B981" />
          <Text style={{ flex: 1, fontSize: 12.5, color: couleurs.texteSecondaire, lineHeight: 18 }}>{r}</Text>
        </View>
      ))}
    </View>
  );
}

const getStyles = (c: any) =>
  StyleSheet.create({
    container: { flex: 1, backgroundColor: c.fond },
    enteteSousPage: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 12, paddingTop: Platform.OS === 'android' ? 36 : 10, paddingBottom: 8, borderBottomWidth: 1, borderBottomColor: c.bordure, backgroundColor: c.fond },
    boutonRetour: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
    enteteSousPageTitre: { fontSize: 17, fontWeight: '800', color: c.texte },
    centre: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 28, gap: 10 },
    centreTitre: { fontSize: 18, fontWeight: '800', color: c.texte, textAlign: 'center' },
    centreTexte: { fontSize: 13, color: c.texteSecondaire, textAlign: 'center', lineHeight: 19 },
    activationCarte: { backgroundColor: c.fondCarte, borderRadius: 24, padding: 20, borderWidth: 1, borderColor: c.bordure, alignItems: 'center', gap: 12, marginBottom: 14 },
    avatarPickerWrap: { position: 'relative', marginVertical: 6 },
    cameraBadge: { position: 'absolute', right: 2, bottom: 2, width: 28, height: 28, borderRadius: 14, backgroundColor: c.primaire, alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: '#FFFFFF' },
    profilEntete: { alignItems: 'center', paddingTop: 20, paddingHorizontal: 20, paddingBottom: 14 },
    avatarGrand: { width: 92, height: 92, borderRadius: 46, borderWidth: 3, borderColor: c.primaire },
    avatarVide: { backgroundColor: c.fondCarte, alignItems: 'center', justifyContent: 'center' },
    profilNom: { fontSize: 20, fontWeight: '900', color: c.texte, marginTop: 10 },
    profilBio: { fontSize: 13, color: c.texteSecondaire, textAlign: 'center', marginTop: 4, lineHeight: 18 },
    statsLigne: { flexDirection: 'row', alignItems: 'center', marginTop: 16, gap: 14 },
    stat: { alignItems: 'center', minWidth: 82 },
    statValeur: { fontSize: 15, fontWeight: '900', color: c.texte },
    statLabel: { fontSize: 11, color: c.texteSecondaire, marginTop: 2 },
    statSep: { width: 1, height: 26, backgroundColor: c.bordure },
    input: { width: '100%', borderWidth: 1.5, borderColor: c.bordure, borderRadius: 14, paddingHorizontal: 14, paddingVertical: Platform.OS === 'ios' ? 12 : 8, fontSize: 14, color: c.texte, backgroundColor: c.fond },
    actionsProfilLigne: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, marginTop: 14, flexWrap: 'wrap' },
    boutonPrimaire: { flexDirection: 'row', width: '100%', backgroundColor: c.primaire, borderRadius: 16, paddingVertical: 14, alignItems: 'center', justifyContent: 'center', marginTop: 8 },
    boutonPrimaireTxt: { color: '#FFFFFF', fontWeight: '800', fontSize: 14 },
    boutonSecondaire: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 14, paddingVertical: 8, borderRadius: 12, borderWidth: 1.5, borderColor: c.bordure, backgroundColor: c.fond },
    boutonSecondaireTxt: { fontSize: 12.5, fontWeight: '700', color: c.texte },
    badgeStockageCompact: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 12, borderWidth: 1.5, borderColor: c.bordure, backgroundColor: c.fondCarte },
    badgeStockageCompactAlerte: { borderColor: '#EF4444', backgroundColor: 'rgba(239,68,68,0.08)' },
    badgeStockageCompactTxt: { fontSize: 12, fontWeight: '800', color: c.primaire },
    alerteStockageCarte: { flexDirection: 'row', gap: 12, marginHorizontal: 16, marginBottom: 14, padding: 14, borderRadius: 18, borderWidth: 1.5, borderColor: '#DC2626', backgroundColor: 'rgba(220,38,38,0.08)' },
    alerteStockageTitre: { fontSize: 13.5, fontWeight: '900', color: '#DC2626' },
    alerteStockageTxt: { fontSize: 12, color: c.texte, marginTop: 3, lineHeight: 17 },
    btnExtensionAlerte: { marginTop: 10, alignSelf: 'flex-start', backgroundColor: '#DC2626', paddingHorizontal: 12, paddingVertical: 7, borderRadius: 10 },
    btnExtensionAlerteTxt: { color: '#FFFFFF', fontSize: 12, fontWeight: '800' },
    soldeCarte: { borderRadius: 20, padding: 16, marginHorizontal: 16, marginBottom: 16, borderWidth: 1.8, gap: 10 },
    carteLigne: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
    carteLabel: { fontSize: 11, fontWeight: '800', color: c.texteSecondaire, letterSpacing: 0.4 },
    soldeValeur: { fontSize: 26, fontWeight: '900', marginTop: 2 },
    seuilBadge: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 12 },
    seuilBadgeTxt: { color: '#FFFFFF', fontSize: 11, fontWeight: '800' },
    soldeInfoTxt: { fontSize: 12, fontWeight: '700', lineHeight: 17 },
    boutonRetrait: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingVertical: 13, borderRadius: 14 },
    boutonRetraitTxt: { color: '#FFFFFF', fontSize: 13.5, fontWeight: '800' },
    historiqueToggle: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingTop: 10, borderTopWidth: 1, borderTopColor: c.bordure },
    historiqueToggleTxt: { fontSize: 12.5, fontWeight: '800', color: c.texte },
    historiqueListe: { gap: 8, marginTop: 4 },
    historiqueVide: { fontSize: 12, color: c.texteSecondaire, fontStyle: 'italic' },
    historiqueItem: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, padding: 10, borderRadius: 12, backgroundColor: c.fondCarte, borderWidth: 1, borderColor: c.bordure },
    historiqueTitre: { fontSize: 12.5, fontWeight: '800', color: c.texte },
    historiqueMeta: { fontSize: 11, color: c.texteSecondaire, marginTop: 2 },
    historiqueMotif: { fontSize: 11, color: '#D97706', marginTop: 2 },
    historiqueMontant: { fontSize: 13, fontWeight: '900' },
    barreFond: { height: 8, borderRadius: 4, backgroundColor: c.bordure, overflow: 'hidden' },
    barreRemplie: { height: 8, borderRadius: 4 },
    carte: { backgroundColor: c.fondCarte, borderRadius: 20, padding: 16, marginHorizontal: 16, marginBottom: 14, borderWidth: 1, borderColor: c.bordure },
    sectionTitreLigne: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginHorizontal: 16, marginTop: 4, marginBottom: 10 },
    sectionTitre: { fontSize: 16, fontWeight: '800', color: c.texte },
    boutonPublierEntete: { flexDirection: 'row', alignItems: 'center', backgroundColor: c.primaire, borderRadius: 14, paddingVertical: 7, paddingHorizontal: 12 },
    boutonPublierEnteteTxt: { color: '#FFFFFF', fontSize: 12, fontWeight: '800' },
    boutonPublierPremier: { flexDirection: 'row', alignItems: 'center', backgroundColor: c.primaire, borderRadius: 16, paddingVertical: 12, paddingHorizontal: 20, marginTop: 8 },
    boutonPublierPremierTxt: { color: '#FFFFFF', fontSize: 13.5, fontWeight: '800' },
    vide: { alignItems: 'center', gap: 8, paddingVertical: 28, marginHorizontal: 20 },
    grille: { flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: 12, gap: 10, marginBottom: 14 },
    carteDoc: { width: '47.5%', backgroundColor: c.fondCarte, borderRadius: 16, padding: 10, borderWidth: 1, borderColor: c.bordure },
    couverture: { position: 'relative', height: 110, borderRadius: 12, backgroundColor: c.fond, alignItems: 'center', justifyContent: 'center', overflow: 'hidden', marginBottom: 8 },
    badgeNature: { position: 'absolute', left: 6, bottom: 6, zIndex: 2, paddingHorizontal: 7, paddingVertical: 3, borderRadius: 8 },
    badgeNatureTxt: { color: '#FFFFFF', fontSize: 9.5, fontWeight: '800' },
    btnSupprDoc: { position: 'absolute', top: 6, right: 6, zIndex: 2, width: 26, height: 26, borderRadius: 13, backgroundColor: 'rgba(220,38,38,0.85)', alignItems: 'center', justifyContent: 'center' },
    docTitre: { fontSize: 13, fontWeight: '800', color: c.texte },
    docDlRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 4 },
    docDlTxt: { fontSize: 11.5, fontWeight: '800', color: c.primaire },
    hashtags: { flexDirection: 'row', flexWrap: 'wrap', gap: 4, marginTop: 4 },
    hashtag: { fontSize: 11, fontWeight: '700', color: c.texteSecondaire },
    docPiedRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6, marginTop: 6 },
    docMeta: { flex: 1, fontSize: 10.5, color: c.texteSecondaire },
    badgeLireAuteur: { flexDirection: 'row', alignItems: 'center', gap: 3, paddingHorizontal: 7, paddingVertical: 3, borderRadius: 8, backgroundColor: c.estSombre ? 'rgba(255,255,255,0.08)' : 'rgba(127,1,31,0.08)' },
    badgeLireAuteurTxt: { fontSize: 10, fontWeight: '800', color: c.primaire },
    carteResultatSuivi: { backgroundColor: c.fondCarte, borderRadius: 16, padding: 14, borderWidth: 1, borderColor: c.bordure, gap: 6 },
    badgeCleResultat: { backgroundColor: c.estSombre ? 'rgba(249,168,184,0.14)' : 'rgba(107,17,36,0.09)', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 8 },
    badgeCleResultatTxt: { fontSize: 10.5, fontWeight: '800', color: c.primaire },
    badgeAccesResultat: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 8 },
    badgeAccesResultatTxt: { fontSize: 10.5, fontWeight: '800' },
    btnSupprResultat: { width: 28, height: 28, borderRadius: 14, backgroundColor: 'rgba(220,38,38,0.85)', alignItems: 'center', justifyContent: 'center' },
  });

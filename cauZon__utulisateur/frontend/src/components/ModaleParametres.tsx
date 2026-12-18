import React, { useState, useEffect } from 'react';
import {
  StyleSheet,
  Text,
  View,
  Modal,
  TextInput,
  TouchableOpacity,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  ActivityIndicator,
  Image,
  Linking,
  Switch,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Ionicons } from './AppIcon';
import ConteneurClavierAdaptatif from './ConteneurClavierAdaptatif';
import { useNavigation } from '@react-navigation/native';
import * as ImagePicker from 'expo-image-picker';
import { useApp } from '../store/ContexteApp';
import ModaleVip from './ModaleVip';
import ModaleLegale from './ModaleLegale';
import { verifierEligibiliteAchat } from '../services/servicePaiement';
import ModaleDemandeNotification from './ModaleDemandeNotification';
import ModaleConfirmationCauzon from './ModaleConfirmationCauzon';
import AvatarDynamique from './AvatarDynamique';
import BoutonThemeAnime from './BoutonThemeAnime';
import ToastNotification from './ToastNotification';
import { supabase } from '../lib/supabase';
import { getDeviceId } from '../services/serviceDocument';
import { listerAppareilsUtilisateur } from '../services/serviceAuth';
import { obtenirModePaiementServeur, executerOutilTestVirtuel } from '../services/payment/feexpay';
import type { UserDevice } from '../types';
import {
  verifierStatutPermissionsNotifications,
  aDejaReponduInviteNotification,
  enregistrerPushToken,
  desactiverPushToken,
  getPushTokenLocal,
  STORAGE_KEY_NOTIF_ACTIVE,
} from '../services/serviceNotifications';




interface SettingsModalProps {
  visible: boolean;
  onClose: () => void;
}

export const LISTE_AVATARS = [
  { id: 'avatar-1', emoji: '👨‍🎓', nom: 'Étudiant' },
  { id: 'avatar-2', emoji: '👩‍🎓', nom: 'Étudiante' },
  { id: 'avatar-3', emoji: '🧑‍🔬', nom: 'Chercheur' },
  { id: 'avatar-4', emoji: '📚', nom: 'Bibliophile' },
  { id: 'avatar-5', emoji: '💡', nom: 'Créatif' },
  { id: 'avatar-6', emoji: '💼', nom: 'Droit/Pro' },
  { id: 'photo-perso', emoji: '📸', nom: 'Photo Perso' },
];

export const getEmojiAvatar = (id: string) => {
  const avatar = LISTE_AVATARS.find(item => item.id === id);
  return avatar ? avatar.emoji : '👨‍🎓';
};

export default function ModaleParametres({ visible, onClose }: SettingsModalProps) {
  const { 
    couleurs, 
    nomUtilisateur, 
    setNomUtilisateur,
    emailUtilisateur,
    photoProfil,
    estConnecteGoogle,
    connexionGoogle,
    deconnexion,
    desactiverCompte,
    mettreAJourProfil, 
    modeTheme, 
    preferenceTheme,
    definirPreferenceTheme,
    basculerTheme,
    afficherToast: afficherToastGlobal,
    estVip,
    estAbonneVIP,
    docsDebloquesIds,
    setDocsDebloquesIds,
    acquisitions,
    setAcquisitions,
    utilisateur,
    setUtilisateur,
    aReponseNonLue,
    marquerCommentairesCommeLus,
    dissocierAppareil,
    rafraichirDroitsUtilisateur,
  } = useApp();
  const styles = getStyles(couleurs);
  const navigation = useNavigation<any>();

  const [nomLocal, setNomLocal] = useState(nomUtilisateur);
  const [photoLocal, setPhotoLocal] = useState(photoProfil);
  const [vipVisible, setVipVisible] = useState(false);
  const [chargementGoogle, setChargementGoogle] = useState(false);
  const [consentementDeviceId, setConsentementDeviceId] = useState<boolean>(false);
  const [afficherChoixAvatar, setAfficherChoixAvatar] = useState(false);
  const [modaleLegaleVisible, setModaleLegaleVisible] = useState(false);
  const [ongletLegal, setOngletLegal] = useState<'cgu' | 'confidentialite'>('cgu');
  const [notificationsActives, setNotificationsActives] = useState<boolean>(false);
  const [tokenPushAffiche, setTokenPushAffiche] = useState<string | null>(null);
  const [modaleNotifVisible, setModaleNotifVisible] = useState<boolean>(false);

  const [chargementPhoto, setChargementPhoto] = useState(false);
  const [commentSectionOpen, setCommentSectionOpen] = useState(false);
  const [commentaireTexte, setCommentaireTexte] = useState('');
  const [fichierJoint, setFichierJoint] = useState('');
  const [chargementCommentaire, setChargementCommentaire] = useState(false);
  const [suppressionEnCours, setSuppressionEnCours] = useState(false);
  const [historiqueFeedbacks, setHistoriqueFeedbacks] = useState<any[]>([]);
  const [listeAppareils, setListeAppareils] = useState<UserDevice[]>([]);
  const [empreinteCourante, setEmpreinteCourante] = useState<string>('');
  const [dissociationEnCoursId, setDissociationEnCoursId] = useState<string | null>(null);
  const [cooldownAppareilMsg, setCooldownAppareilMsg] = useState<string | null>(null);
  const [canRevokeDeviceNow, setCanRevokeDeviceNow] = useState<boolean>(true);
  const [revocationsRemaining7d, setRevocationsRemaining7d] = useState<number>(2);
  const [revocationsLimit7d, setRevocationsLimit7d] = useState<number>(2);
  const [nextRevocationDateIso, setNextRevocationDateIso] = useState<string | null>(null);
  const [modeTestVirtuel, setModeTestVirtuel] = useState<boolean>(false);
  const [actionTestEnCours, setActionTestEnCours] = useState<boolean>(false);

  const afficherToast = (message: string, titre?: string, type: 'success' | 'info' | 'error' | 'succes' | 'erreur' = 'success') => {
    afficherToastGlobal({
      type: (type === 'success' || type === 'succes') ? 'succes' : (type === 'error' || type === 'erreur') ? 'erreur' : 'info',
      titre,
      message,
    });
  };

  const chargerAppareils = async () => {
    if (!estConnecteGoogle && !utilisateur?.id) {
      setListeAppareils([]);
      return;
    }
    try {
      const res = await listerAppareilsUtilisateur();
      setEmpreinteCourante(res.currentFingerprint || '');
      setListeAppareils(res.devices || []);
      setCanRevokeDeviceNow(res.canRevokeNow);
      setRevocationsLimit7d(res.revocationsLimit7d ?? 2);
      setRevocationsRemaining7d(res.revocationsRemaining7d ?? 2);
      setNextRevocationDateIso(res.nextRevocationAvailableAt ?? null);
      if (!res.canRevokeNow && res.nextRevocationAvailableAt) {
        const dateDispo = new Date(res.nextRevocationAvailableAt).toLocaleDateString('fr-FR', {
          day: '2-digit',
          month: 'long',
          year: 'numeric',
        });
        setCooldownAppareilMsg(
          `Quota atteint (2 dissociations effectuées sur 7 jours). Prochaine dissociation disponible le ${dateDispo}.`
        );
      } else {
        setCooldownAppareilMsg(null);
      }
    } catch (e) {
      console.warn('Info chargement appareils :', e);
    }
  };

  const chargerHistoriqueFeedbacks = async () => {
    try {
      const { data: { user } } = await supabase.auth.getUser();
      let query = supabase
        .from('feedbacks')
        .select('id, message, reponse, repondu_a, created_at, statut')
        .order('created_at', { ascending: false })
        .limit(5);

      if (user?.id) {
        query = query.eq('user_id', user.id);
      } else {
        const deviceId = await getDeviceId();
        query = query.eq('device_id', deviceId);
      }

      const { data, error } = await query;
      if (!error && data) {
        setHistoriqueFeedbacks(data);
      }
    } catch (errFeed) {
      console.log('Info chargement feedbacks utilisateur :', errFeed);
    }
  };

  // Synchroniser l'état local quand la modale s'ouvre
  useEffect(() => {
    if (visible) {
      setNomLocal(nomUtilisateur);
      setPhotoLocal(photoProfil);
      setAfficherChoixAvatar(false);
      setCooldownAppareilMsg(null);
      chargerHistoriqueFeedbacks();
      chargerAppareils();
      obtenirModePaiementServeur()
        .then((res) => setModeTestVirtuel(res.testToolsEnabled))
        .catch(() => setModeTestVirtuel(false));

      // Vérification discrète du statut des notifications
      verifierStatutPermissionsNotifications().then(async ({ granted }) => {
        const notifActiveLocale = await AsyncStorage.getItem(STORAGE_KEY_NOTIF_ACTIVE);
        const estActif = granted && notifActiveLocale !== 'false';
        setNotificationsActives(estActif);
        if (estActif) {
          const tok = await getPushTokenLocal();
          setTokenPushAffiche(tok);
        } else {
          setTokenPushAffiche(null);
        }
      });
    }
  }, [visible, nomUtilisateur, photoProfil, estConnecteGoogle]);


  const handleSave = () => {
    mettreAJourProfil(nomLocal.trim(), photoLocal);
    afficherToast('Vos préférences ont été enregistrées.', 'Profil Mis à Jour 💾', 'success');
    setTimeout(() => {
      onClose();
    }, 400);
  };

  const handleDemanderDissociation = (device: UserDevice) => {
    if (!canRevokeDeviceNow) {
      const dateStr = nextRevocationDateIso
        ? new Date(nextRevocationDateIso).toLocaleDateString('fr-FR', {
            day: '2-digit',
            month: 'long',
            year: 'numeric',
          })
        : 'quelques jours';
      afficherToast(
        `Vous avez utilisé vos ${revocationsLimit7d} dissociations immédiates sur les 7 derniers jours. Prochaine dissociation possible le ${dateStr}.`,
        'Délai temporaire actif',
        'info'
      );
      return;
    }

    const restantesApres = Math.max(0, revocationsRemaining7d - 1);
    const detailQuota =
      restantesApres > 0
        ? `Après cette action, il vous restera ${restantesApres} dissociation immédiate sur cette période de 7 jours.`
        : `Attention : il s'agit de votre dernière dissociation immédiate sur cette période de 7 jours. Au-delà de ${revocationsLimit7d} dissociations sur 7 jours, un blocage temporaire empêchera toute nouvelle dissociation pendant plusieurs jours pour protéger votre compte.`;

    setConfigConfirmation({
      titre: 'Confirmer la dissociation',
      message: `Souhaitez-vous dissocier « ${device.device_name || 'Appareil'} » de votre compte cauZon ?\n\n${detailQuota}`,
      onConfirmer: async () => {
        setDissociationEnCoursId(device.id);
        setCooldownAppareilMsg(null);
        try {
          const res = await dissocierAppareil(device.id);
          if (res.success) {
            afficherToast(res.message || 'Appareil dissocié avec succès.', 'Appareil dissocié', 'success');
            await chargerAppareils();
          } else {
            const msg = res.message || 'Impossible de dissocier cet appareil pour le moment.';
            setCooldownAppareilMsg(msg);
            afficherToast(msg, 'Protection du compte', 'info');
            await chargerAppareils();
          }
        } finally {
          setDissociationEnCoursId(null);
        }
      },
      texteConfirmer: 'Confirmer la dissociation',
      texteAnnuler: 'Annuler',
      type: 'warning',
      icone: 'shield-checkmark-outline',
    });
    setModaleConfirmationVisible(true);
  };

  // État pour la boîte de dialogue de confirmation CauZon
  const [modaleConfirmationVisible, setModaleConfirmationVisible] = useState(false);
  const [configConfirmation, setConfigConfirmation] = useState<{
    titre: string;
    message: string;
    onConfirmer: () => void | Promise<void>;
    texteConfirmer?: string;
    texteAnnuler?: string;
    type?: 'danger' | 'warning' | 'info' | 'succes';
    icone?: string;
  } | null>(null);

  /**
   * Boîte de dialogue de confirmation universelle CauZon :
   * Remplace Alert.alert et window.confirm par ModaleConfirmationCauzon
   */
  const confirmationUniverselle = (
    titre: string,
    message: string,
    onConfirmer: () => void | Promise<void>,
    texteConfirmer: string = 'Confirmer',
    texteAnnuler: string = 'Annuler',
    estDestructeur: boolean = false,
    icone?: string
  ) => {
    setConfigConfirmation({
      titre,
      message,
      onConfirmer,
      texteConfirmer,
      texteAnnuler,
      type: estDestructeur ? 'danger' : 'info',
      icone,
    });
    setModaleConfirmationVisible(true);
  };

  const handleGoogleAuth = async () => {
    if (estConnecteGoogle) {
      // Si déjà connecté, aucune action de déconnexion directe autorisée ici
      return;
    }

    setChargementGoogle(true);
    const redirectWeb = (Platform.OS === 'web' && typeof window !== 'undefined' && window?.location?.href)
      ? window.location.href
      : undefined;
    const res = await connexionGoogle(redirectWeb);
    setChargementGoogle(false);
    if (res.success) {
      afficherToast('Vos informations ont été synchronisées avec succès.', 'Connexion Réussie 🎉', 'success');
      // Invite contextuelle non-bloquante pour les notifications
      try {
        const dejaRepondu = await aDejaReponduInviteNotification();
        if (!dejaRepondu) {
          setTimeout(() => {
            setModaleNotifVisible(true);
          }, 800);
        }
      } catch (e) {
        // silencieux
      }
    } else if (res.error && res.error !== 'Connexion annulée') {
      afficherToast(res.error, 'Erreur de Connexion ⚠️', 'error');
    }
  };

  const [chargementNotifSwitch, setChargementNotifSwitch] = useState<boolean>(false);

  /**
   * Gestion de la bascule (Switch) des notifications d'examens et nouveaux cours
   */
  const handleToggleSwitch = async (nouveauStatut: boolean) => {
    setChargementNotifSwitch(true);
    try {
      if (nouveauStatut) {
        const res = await enregistrerPushToken();
        if (res.success) {
          setNotificationsActives(true);
          setTokenPushAffiche(res.token || null);
          afficherToast("Vous recevrez les alertes d'examens et nouveaux cours.", "Notifications Activées 🔔", "success");
        } else {
          setNotificationsActives(false);
          setTokenPushAffiche(null);
          if (Platform.OS !== 'web') {
            confirmationUniverselle(
              'Autorisation Requise 🔔',
              'Veuillez autoriser les notifications dans les réglages de votre appareil pour recevoir les alertes de cours.',
              () => { Linking.openSettings().catch(() => {}); },
              'Ouvrir les Réglages',
              'Annuler',
              false,
              'notifications-outline'
            );
          } else {
            afficherToast('Notifications non supportées ou refusées sur ce navigateur.', 'Information ℹ️', 'info');
          }
        }
      } else {
        await desactiverPushToken();
        setNotificationsActives(false);
        setTokenPushAffiche(null);
        afficherToast("Alertes de cours et d'examens désactivées.", "Notifications Désactivées 🔕", "info");
      }
    } catch (err) {
      console.warn('Erreur bascule notifications :', err);
    } finally {
      setChargementNotifSwitch(false);
    }
  };

  /**
   * Sélectionne une image depuis la galerie avec expo-image-picker (Android / iOS / Web)
   */
  const handleChoisirImageGalerie = async () => {
    try {
      setChargementPhoto(true);

      // Sur Mobile : demande de permission média (avec tolérance pour Android 13+ Photo Picker)
      if (Platform.OS !== 'web') {
        try {
          const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
          if (status === 'denied') {
            afficherToast(
              'L\'accès aux photos a été refusé. Vous pouvez l\'activer dans les Paramètres de votre téléphone.',
              'Accès Galerie ⚠️',
              'erreur'
            );
          }
        } catch (permErr) {
          console.warn('Note permission galerie :', permErr);
        }
      }

      // Lancement du sélecteur d'images avec validation sécurisée
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
        allowsEditing: true,
        aspect: [1, 1],
        quality: 0.8,
        base64: Platform.OS !== 'web',
      });

      if (!result.canceled && result.assets && result.assets.length > 0) {
        const asset = result.assets[0];
        const { televerserAvatarSecurise } = await import('../services/serviceAvatar');
        const upRes = await televerserAvatarSecurise({
          uri: asset.uri,
          base64: asset.base64,
          fileSize: asset.fileSize,
          webFile: (asset as any).file ?? null,
        });

        if (!upRes.success || !upRes.avatarUrl) {
          afficherToast(upRes.message, 'Image refusée ⚠️', 'erreur');
          return;
        }

        setPhotoLocal(upRes.avatarUrl);
        mettreAJourProfil(nomLocal, upRes.avatarUrl);
        afficherToast('Votre photo de profil a été enregistrée !', 'Photo Enregistrée 📸', 'success');
      }
    } catch (err: any) {
      console.error('Erreur galerie :', err);
      afficherToast("Impossible d'ouvrir le sélecteur d'images.", 'Erreur Galerie ⚠️', 'error');
    } finally {
      setChargementPhoto(false);
    }
  };

  /**
   * Prend une photo en direct avec la caméra (Android / iOS / Web)
   */
  const handlePrendrePhotoCamera = async () => {
    try {
      setChargementPhoto(true);

      if (Platform.OS !== 'web') {
        const { status } = await ImagePicker.requestCameraPermissionsAsync();
        if (status !== 'granted') {
          afficherToast("Veuillez autoriser l'accès à l'appareil photo dans les paramètres.", 'Permission Requise ⚠️', 'error');
          setChargementPhoto(false);
          return;
        }
      }

      const result = await ImagePicker.launchCameraAsync({
        allowsEditing: true,
        aspect: [1, 1],
        quality: 0.8,
        base64: Platform.OS !== 'web',
      });

      if (!result.canceled && result.assets && result.assets.length > 0) {
        const asset = result.assets[0];
        const { televerserAvatarSecurise } = await import('../services/serviceAvatar');
        const upRes = await televerserAvatarSecurise({
          uri: asset.uri,
          base64: asset.base64,
          fileSize: asset.fileSize,
          webFile: (asset as any).file ?? null,
        });

        if (!upRes.success || !upRes.avatarUrl) {
          afficherToast(upRes.message, 'Image refusée ⚠️', 'erreur');
          return;
        }

        setPhotoLocal(upRes.avatarUrl);
        mettreAJourProfil(nomLocal, upRes.avatarUrl);
        afficherToast('Votre photo a été prise et enregistrée.', 'Photo Enregistrée 📸', 'success');
      }
    } catch (err: any) {
      console.error('Erreur caméra :', err);
      afficherToast("Impossible d'accéder à la caméra.", 'Erreur Caméra ⚠️', 'error');
    } finally {
      setChargementPhoto(false);
    }
  };





  /**
   * Désactivation du compte (Soft Delete) universelle :
   * Valide via window.confirm sur Web ou Alert.alert sur Mobile
   */
  const handleSupprimerCompte = () => {
    confirmationUniverselle(
      '⚠️ Désactiver mon compte',
      'Votre compte sera désactivé et vos sessions fermées. Vous pourrez réactiver votre compte et retrouver tous vos cours et acquisitions à tout moment en vous reconnectant avec votre compte Google. Confirmez-vous la désactivation ?',
      () => {
        executerSuppressionCompte();
      },
      'Oui, désactiver',
      'Annuler',
      true
    );
  };

  /**
   * Exécution de la désactivation (Soft Delete) : mise à jour profil (est_actif: false), purge locale et déconnexion propre
   */
  const executerSuppressionCompte = async () => {
    // 1. Mets à jour IMMÉDIATEMENT les states React locaux
    setDocsDebloquesIds([]);
    setAcquisitions([]);
    setUtilisateur(null);
    setNomUtilisateur('Étudiant cauZon');
    setNomLocal('Étudiant cauZon');
    setPhotoLocal('avatar-1');

    // 4. Force la fermeture immédiate de la modale des paramètres
    onClose();

    // Redirection immédiate vers l'écran d'accueil
    try {
      if (navigation?.reset) {
        navigation.reset({
          index: 0,
          routes: [{ name: 'MainTabs', params: { screen: 'Accueil' } }],
        });
      } else if (navigation?.navigate) {
        navigation.navigate('MainTabs', { screen: 'Accueil' });
      }
    } catch (navErr) {
      console.warn('Redirection accueil post-désactivation :', navErr);
    }

    // Déclenche une notification propre
    afficherToast(
      'Votre compte a été désactivé. Reconnectez-vous avec Google à tout moment pour restaurer vos cours.',
      'Compte désactivé ✅',
      'info'
    );

    // 2. Exécute ensuite la purge du stockage local & 3. Exécute l'appel Supabase de soft delete et signOut
    try {
      await desactiverCompte();
    } catch (err: any) {
      console.error('Erreur désactivation compte en arrière-plan :', err?.message);
    }
  };


  const handleSendCommentaire = async () => {
    if (commentaireTexte.trim() === '') {
      afficherToast('Veuillez saisir votre message avant de l\'envoyer.', 'Message vide ⚠️', 'error');
      return;
    }

    setChargementCommentaire(true);
    try {
      const deviceId = await getDeviceId();
      const user = (await supabase.auth.getUser()).data.user;

      const payload = {
        device_id: deviceId,
        user_id: user?.id || null,
        username: nomLocal || nomUtilisateur || 'Étudiant cauZon',
        email: emailUtilisateur || user?.email || null,
        message: commentaireTexte.trim(),
        fichier_joint: fichierJoint.trim() || null,
        statut: 'nouveau'
      };

      const { error } = await supabase
        .from('feedbacks')
        .insert([payload]);

      if (error) throw error;

      setCommentaireTexte('');
      setFichierJoint('');
      await chargerHistoriqueFeedbacks();

      afficherToast('Votre message a été transmis à l\'équipe administrative.', 'Message Envoyé 📩', 'success');
    } catch (err: any) {
      console.error('Erreur transmission feedback :', err);
      afficherToast(err.message || 'Impossible d\'envoyer le message.', 'Erreur ⚠️', 'error');
    } finally {
      setChargementCommentaire(false);
    }
  };


  return (
    <Modal
      animationType="fade"
      transparent={true}
      visible={visible}
      onRequestClose={onClose}
    >
      <ConteneurClavierAdaptatif style={styles.overlay}>
        <View style={styles.keyboardContainer}>
          <View style={styles.modalContainer}>
            {/* Barre de drag sur mobile */}
            {Platform.OS !== 'web' && (
              <View style={{ alignItems: 'center', marginBottom: 10 }}>
                <View style={{ width: 40, height: 4, borderRadius: 2, backgroundColor: couleurs.estSombre ? 'rgba(255,255,255,0.2)' : 'rgba(0,0,0,0.15)' }} />
              </View>
            )}

            {/* Entête */}
            <View style={styles.header}>
              <View style={styles.titleRow}>
                <Ionicons name="settings-sharp" size={22} color={couleurs.primaire} />
                <Text style={styles.title}>Paramètres du Compte</Text>
              </View>
              <TouchableOpacity onPress={onClose} style={styles.closeBtn}>
                <Ionicons name="close" size={24} color={couleurs.texte} />
              </TouchableOpacity>
            </View>

            <ScrollView 
              showsVerticalScrollIndicator={true} 
              style={{ flex: 1, width: '100%' }}
              contentContainerStyle={[styles.scrollContent, { paddingBottom: Platform.OS === 'web' ? 24 : 45 }]}
              keyboardShouldPersistTaps="handled"
              keyboardDismissMode="on-drag"
              bounces={true}
            >
              {/* Photo de profil interactive */}
              <View style={styles.sectionPhoto}>
                <TouchableOpacity 
                  style={styles.conteneurPhotoPrincipale} 
                  onPress={() => setAfficherChoixAvatar(!afficherChoixAvatar)}
                  activeOpacity={0.8}
                >
                  <View style={styles.cerclePhoto}>
                    {chargementPhoto ? (
                      <ActivityIndicator size="small" color={couleurs.primaire} />
                    ) : (
                      <AvatarDynamique
                        taille={90}
                        photoUrl={photoLocal}
                        nom={nomLocal}
                        estVip={estVip}
                      />
                    )}
                    <View style={styles.badgeEditerPhoto}>
                      <Ionicons name="camera" size={12} color="#FFFFFF" />
                    </View>
                  </View>
                  <Text style={styles.texteChangerPhoto}>Modifier la photo de profil</Text>
                </TouchableOpacity>

                {afficherChoixAvatar && (
                  <View style={styles.conteneurChoixAvatar}>
                    <Text style={styles.titreChoixAvatar}>Choisissez votre avatar ou photo :</Text>
                    <View style={styles.grilleAvatars}>
                      {LISTE_AVATARS.map((item) => (
                        <TouchableOpacity
                          key={item.id}
                          style={[
                            styles.avatarItem,
                            photoLocal === item.id && styles.avatarItemSelectionne
                          ]}
                          onPress={async () => {
                            setPhotoLocal(item.id);
                            mettreAJourProfil(nomLocal, item.id);
                            if (estConnecteGoogle) {
                              const { enregistrerAvatarPredefini } = await import('../services/serviceAvatar');
                              const res = await enregistrerAvatarPredefini(item.id);
                              if (res.success) {
                                afficherToast('Avatar mis à jour.', 'Profil ✨', 'success');
                              }
                            }
                          }}
                        >
                          <Text style={styles.emojiAvatarMini}>{item.emoji}</Text>
                        </TouchableOpacity>
                      ))}
                    </View>
                    
                    <View style={{ flexDirection: 'row', gap: 10, marginTop: 12 }}>
                      <TouchableOpacity 
                        style={[styles.boutonPhotoPerso, { flex: 1, marginTop: 0 }]} 
                        onPress={handleChoisirImageGalerie}
                        activeOpacity={0.8}
                      >
                        <Ionicons name="images-outline" size={16} color={couleurs.primaire} />
                        <Text style={styles.texteBoutonPhotoPerso}>Galerie</Text>
                      </TouchableOpacity>

                      <TouchableOpacity 
                        style={[styles.boutonPhotoPerso, { flex: 1, marginTop: 0 }]} 
                        onPress={handlePrendrePhotoCamera}
                        activeOpacity={0.8}
                      >
                        <Ionicons name="camera-outline" size={16} color={couleurs.primaire} />
                        <Text style={styles.texteBoutonPhotoPerso}>Caméra</Text>
                      </TouchableOpacity>
                    </View>
                  </View>
                )}
              </View>


              {/* Formulaire */}
              <View style={styles.form}>
                {/* Champ Nom complet (Compte Google - STRICTEMENT NON MODIFIABLE) */}
                <View style={styles.inputGroup}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                    <Text style={styles.label}>Nom complet (Compte Google)</Text>
                    <View style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 4,
                      backgroundColor: couleurs.estSombre ? 'rgba(255,255,255,0.08)' : '#F1F5F9',
                      paddingHorizontal: 7,
                      paddingVertical: 2,
                      borderRadius: 6,
                    }}>
                      <Ionicons name="lock-closed" size={11} color={couleurs.texteSecondaire} />
                      <Text style={{ fontSize: 10, color: couleurs.texteSecondaire, fontWeight: '700' }}>Non modifiable</Text>
                    </View>
                  </View>

                  <View style={[
                    styles.inputContainer,
                    { 
                      backgroundColor: couleurs.estSombre ? 'rgba(255,255,255,0.04)' : '#F1F5F9', 
                      borderColor: couleurs.estSombre ? 'rgba(255,255,255,0.1)' : '#E2E8F0',
                      opacity: 0.85 
                    }
                  ]}>
                    <Ionicons name="person" size={18} color={couleurs.texteSecondaire} style={styles.inputIcon} />
                    <TextInput
                      style={[styles.input, { color: couleurs.texteSecondaire }]}
                      value={nomLocal}
                      editable={false}
                      selectTextOnFocus={false}
                      placeholder="Issu du compte Google"
                      placeholderTextColor={couleurs.texteSecondaire}
                    />
                  </View>
                  <Text style={[styles.helpText, { fontStyle: 'italic', marginTop: 4 }]}>
                    Votre nom et prénom proviennent de votre compte Google et ne peuvent pas être modifiés.
                  </Text>
                </View>

                {/* Mention confidentialité Mobile Money (aucun stockage en base) */}
                <View style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 8,
                  padding: 11,
                  borderRadius: 12,
                  backgroundColor: couleurs.estSombre ? 'rgba(16, 185, 129, 0.08)' : '#ECFDF5',
                  borderWidth: 1,
                  borderColor: 'rgba(16, 185, 129, 0.25)',
                }}>
                  <Ionicons name="shield-checkmark" size={18} color="#059669" />
                  <Text style={{ flex: 1, fontSize: 11.5, color: couleurs.texte, lineHeight: 16 }}>
                    Par sécurité, vos numéros Mobile Money ne sont jamais stockés dans votre profil : ils sont saisis ponctuellement lors de chaque paiement ou retrait Mobile Money.
                  </Text>
                </View>

                {/* 🚀 Connexion Rapide Google OAuth */}
                <View style={{
                  marginTop: 12,
                  padding: 14,
                  borderRadius: 14,
                  backgroundColor: couleurs.estSombre ? 'rgba(255,255,255,0.05)' : '#F8FAFC',
                  borderWidth: 1,
                  borderColor: couleurs.estSombre ? 'rgba(255,255,255,0.1)' : '#E2E8F0',
                }}>
                  <Text style={{ fontSize: 13, fontWeight: '700', color: couleurs.texte, marginBottom: 4 }}>
                    Compte & Authentification Google
                  </Text>
                  <Text style={{ fontSize: 11.5, color: couleurs.texteSecondaire, marginBottom: 12 }}>
                    Synchronise votre bibliothèque et vos droits sur jusqu'à 2 appareils maximum.
                  </Text>

                  {estConnecteGoogle ? (
                    <View style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      backgroundColor: couleurs.estSombre ? '#18181B' : '#FFFFFF',
                      paddingVertical: 12,
                      paddingHorizontal: 14,
                      borderRadius: 12,
                      borderWidth: 1,
                      borderColor: '#10B981',
                      shadowColor: '#10B981',
                      shadowOffset: { width: 0, height: 2 },
                      shadowOpacity: 0.08,
                      shadowRadius: 4,
                      elevation: 1,
                    }}>
                      <View style={{ flex: 1, marginRight: 10 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
                          <Ionicons name="checkmark-circle" size={18} color="#10B981" />
                          <Text style={{ fontSize: 13, fontWeight: '800', color: couleurs.texte }}>
                            {nomLocal || nomUtilisateur || 'Compte Google'}
                          </Text>
                        </View>
                        <Text style={{ fontSize: 12, color: couleurs.texteSecondaire, marginTop: 3, marginLeft: 25 }} numberOfLines={1}>
                          {emailUtilisateur || 'Compte Google actif'}
                        </Text>
                      </View>
                      <View style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 5,
                        backgroundColor: 'rgba(16, 185, 129, 0.12)',
                        paddingVertical: 4,
                        paddingHorizontal: 10,
                        borderRadius: 20,
                        borderWidth: 1,
                        borderColor: 'rgba(16, 185, 129, 0.3)',
                      }}>
                        <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: '#10B981' }} />
                        <Text style={{ color: '#047857', fontSize: 11, fontWeight: '800', letterSpacing: 0.3 }}>
                          Actif / Connecté
                        </Text>
                      </View>
                    </View>
                  ) : (
                    <View style={{ gap: 12 }}>
                      {/* 🛡️ Case à cocher de consentement légal obligatoire (Device ID, CGU, Confidentialité) */}
                      <TouchableOpacity
                        onPress={() => setConsentementDeviceId(!consentementDeviceId)}
                        activeOpacity={0.8}
                        style={{
                          flexDirection: 'row',
                          alignItems: 'flex-start',
                          gap: 10,
                          backgroundColor: couleurs.estSombre ? 'rgba(0,0,0,0.2)' : '#FFFFFF',
                          padding: 10,
                          borderRadius: 8,
                          borderWidth: 1,
                          borderColor: consentementDeviceId ? '#10B981' : (couleurs.estSombre ? '#3F3F46' : '#E2E8F0'),
                        }}
                      >
                        <View style={{
                          width: 20,
                          height: 20,
                          borderRadius: 5,
                          borderWidth: 2,
                          borderColor: consentementDeviceId ? '#10B981' : couleurs.texteSecondaire,
                          backgroundColor: consentementDeviceId ? '#10B981' : 'transparent',
                          alignItems: 'center',
                          justifyContent: 'center',
                          marginTop: 1,
                        }}>
                          {consentementDeviceId && <Ionicons name="checkmark" size={14} color="#FFFFFF" />}
                        </View>
                        <Text style={{
                          flex: 1,
                          fontSize: 11,
                          lineHeight: 16,
                          color: couleurs.texte,
                        }}>
                          J'accepte les{' '}
                          <Text
                            onPress={() => {
                              setOngletLegal('cgu');
                              setModaleLegaleVisible(true);
                            }}
                            style={{ fontWeight: 'bold', color: couleurs.primaire, textDecorationLine: 'underline' }}
                          >
                            CGU
                          </Text>
                          {' '}& la{' '}
                          <Text
                            onPress={() => {
                              setOngletLegal('confidentialite');
                              setModaleLegaleVisible(true);
                            }}
                            style={{ fontWeight: 'bold', color: couleurs.primaire, textDecorationLine: 'underline' }}
                          >
                            Politique de Confidentialité
                          </Text>
                          . Je consens expressément à la collecte et à l'association de l'<Text style={{ fontWeight: 'bold' }}>identifiant unique de mon appareil (Device ID)</Text> pour la gestion sécurisée de mes documents, le respect des quotas de stockage et l'accès hors-ligne.
                        </Text>
                      </TouchableOpacity>


                      {/* Bouton Google désactivé tant que la case n'est pas cochée */}
                      <TouchableOpacity
                        onPress={handleGoogleAuth}
                        disabled={chargementGoogle || !consentementDeviceId}
                        style={{
                          flexDirection: 'row',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: 10,
                          backgroundColor: '#FFFFFF',
                          paddingVertical: 12,
                          paddingHorizontal: 16,
                          borderRadius: 10,
                          borderWidth: 1,
                          borderColor: consentementDeviceId ? '#CBD5E1' : '#E2E8F0',
                          opacity: consentementDeviceId ? 1 : 0.45,
                          shadowColor: '#000',
                          shadowOffset: { width: 0, height: 1 },
                          shadowOpacity: consentementDeviceId ? 0.1 : 0,
                          shadowRadius: 2,
                          elevation: consentementDeviceId ? 2 : 0,
                        }}
                      >
                        {chargementGoogle ? (
                          <ActivityIndicator size="small" color="#6B1124" />
                        ) : (
                          <>
                            <Ionicons name="logo-google" size={18} color="#EA4335" />
                            <Text style={{ fontSize: 13, fontWeight: 'bold', color: '#1E293B' }}>
                              Se connecter avec Google
                            </Text>
                          </>
                        )}
                      </TouchableOpacity>
                    </View>
                  )}
                </View>

                {/* 📱 Gestion des appareils synchronisés (limite 2 actifs + quota souple 2 dissociations / 7 jours) */}
                {estConnecteGoogle && (
                  <View style={{
                    marginTop: 12,
                    padding: 14,
                    borderRadius: 14,
                    backgroundColor: couleurs.estSombre ? 'rgba(255,255,255,0.05)' : '#F8FAFC',
                    borderWidth: 1,
                    borderColor: couleurs.estSombre ? 'rgba(255,255,255,0.1)' : '#E2E8F0',
                    gap: 10,
                  }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                        <Ionicons name="phone-portrait-outline" size={17} color={couleurs.primaire} />
                        <Text style={{ fontSize: 13, fontWeight: '700', color: couleurs.texte }}>
                          Mes appareils synchronisés
                        </Text>
                      </View>
                      <View style={{
                        paddingHorizontal: 8,
                        paddingVertical: 3,
                        borderRadius: 12,
                        backgroundColor: listeAppareils.length >= 2 ? 'rgba(217, 119, 6, 0.14)' : 'rgba(16, 185, 129, 0.12)',
                      }}>
                        <Text style={{
                          fontSize: 11,
                          fontWeight: '800',
                          color: listeAppareils.length >= 2 ? '#B45309' : '#047857',
                        }}>
                          {listeAppareils.length} / 2 max
                        </Text>
                      </View>
                    </View>

                    {/* 🛡️ Bannière préventive bordeaux / crème / ambre doux (sans rouge agressif) */}
                    <View style={{
                      padding: 12,
                      borderRadius: 12,
                      backgroundColor: couleurs.estSombre
                        ? (canRevokeDeviceNow ? 'rgba(107, 17, 36, 0.24)' : 'rgba(217, 119, 6, 0.16)')
                        : (canRevokeDeviceNow ? '#FAF6EB' : '#FEF7E6'),
                      borderWidth: 1,
                      borderColor: couleurs.estSombre
                        ? (canRevokeDeviceNow ? 'rgba(250, 246, 235, 0.18)' : 'rgba(245, 158, 11, 0.35)')
                        : (canRevokeDeviceNow ? 'rgba(107, 17, 36, 0.22)' : 'rgba(217, 119, 6, 0.38)'),
                      gap: 6,
                    }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
                        <Ionicons
                          name={canRevokeDeviceNow ? 'shield-checkmark-outline' : 'time-outline'}
                          size={16}
                          color={canRevokeDeviceNow ? (couleurs.estSombre ? '#FAF6EB' : '#6B1124') : '#B45309'}
                        />
                        <Text style={{
                          flex: 1,
                          fontSize: 12,
                          fontWeight: '800',
                          color: canRevokeDeviceNow ? (couleurs.estSombre ? '#FAF6EB' : '#6B1124') : (couleurs.estSombre ? '#FCD34D' : '#92400E'),
                        }}>
                          {canRevokeDeviceNow
                            ? `Il vous reste ${revocationsRemaining7d} dissociation${revocationsRemaining7d > 1 ? 's' : ''} immédiate${revocationsRemaining7d > 1 ? 's' : ''} sur cette période de 7 jours`
                            : 'Quota de dissociations atteint sur 7 jours'}
                        </Text>
                      </View>
                      <Text style={{
                        fontSize: 11.5,
                        lineHeight: 16.5,
                        color: couleurs.estSombre ? 'rgba(250, 246, 235, 0.85)' : '#4B3A3E',
                      }}>
                        {canRevokeDeviceNow
                          ? `Votre compte autorise 2 appareils actifs simultanément et jusqu'à ${revocationsLimit7d} dissociations libres sur 7 jours glissants. Au-delà de ${revocationsLimit7d} dissociations sur 7 jours, un blocage temporaire empêche toute nouvelle dissociation pendant plusieurs jours afin de protéger votre compte contre le partage abusif et les accès non autorisés.`
                          : cooldownAppareilMsg || `Vous avez déjà effectué ${revocationsLimit7d} dissociations sur les 7 derniers jours. Ce délai temporaire protège votre compte contre le partage abusif et les accès non autorisés.`}
                      </Text>
                    </View>

                    {listeAppareils.length === 0 ? (
                      <Text style={{ fontSize: 12, color: couleurs.texteSecondaire, fontStyle: 'italic' }}>
                        Aucun autre appareil enregistré.
                      </Text>
                    ) : (
                      listeAppareils.map((dev) => {
                        const estCourant = Boolean(empreinteCourante && dev.device_fingerprint === empreinteCourante);
                        const enCours = dissociationEnCoursId === dev.id;
                        return (
                          <View
                            key={dev.id}
                            style={{
                              flexDirection: 'row',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              padding: 10,
                              borderRadius: 10,
                              backgroundColor: couleurs.estSombre ? '#18181B' : '#FFFFFF',
                              borderWidth: 1,
                              borderColor: estCourant ? couleurs.primaire : couleurs.bordure,
                              gap: 8,
                            }}
                          >
                            <View style={{ flex: 1 }}>
                              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                                <Text style={{ fontSize: 12.5, fontWeight: '700', color: couleurs.texte }} numberOfLines={1}>
                                  {dev.device_name || 'Appareil'}
                                </Text>
                                {estCourant && (
                                  <View style={{ backgroundColor: 'rgba(107, 17, 36, 0.12)', paddingHorizontal: 6, paddingVertical: 1, borderRadius: 6 }}>
                                    <Text style={{ fontSize: 10, fontWeight: '800', color: couleurs.primaire }}>Actuel</Text>
                                  </View>
                                )}
                              </View>
                              <Text style={{ fontSize: 11, color: couleurs.texteSecondaire, marginTop: 2 }}>
                                {dev.platform || 'Appareil'} • Vu le {dev.last_seen_at ? new Date(dev.last_seen_at).toLocaleDateString('fr-FR') : 'récemment'}
                              </Text>
                            </View>

                            {estCourant ? (
                              <View
                                style={{
                                  paddingHorizontal: 10,
                                  paddingVertical: 6,
                                  borderRadius: 8,
                                  backgroundColor: 'rgba(16, 185, 129, 0.12)',
                                  borderWidth: 1,
                                  borderColor: 'rgba(16, 185, 129, 0.3)',
                                }}
                              >
                                <Text style={{ fontSize: 11, fontWeight: '700', color: '#047857' }}>Cet appareil</Text>
                              </View>
                            ) : (
                              <TouchableOpacity
                                onPress={() => handleDemanderDissociation(dev)}
                                disabled={enCours || !canRevokeDeviceNow}
                                style={{
                                  paddingHorizontal: 10,
                                  paddingVertical: 6,
                                  borderRadius: 8,
                                  backgroundColor: couleurs.estSombre ? 'rgba(107, 17, 36, 0.35)' : '#FAF6EB',
                                  borderWidth: 1,
                                  borderColor: couleurs.estSombre ? 'rgba(250, 246, 235, 0.25)' : 'rgba(107, 17, 36, 0.35)',
                                  opacity: canRevokeDeviceNow ? 1 : 0.45,
                                }}
                              >
                                {enCours ? (
                                  <ActivityIndicator size="small" color={couleurs.estSombre ? '#FAF6EB' : '#6B1124'} />
                                ) : (
                                  <Text style={{ fontSize: 11, fontWeight: '700', color: couleurs.estSombre ? '#FAF6EB' : '#6B1124' }}>
                                    Dissocier
                                  </Text>
                                )}
                              </TouchableOpacity>
                            )}
                          </View>
                        );
                      })
                    )}
                  </View>
                )}

                {/* 🧪 Outils de test (visibles UNIQUEMENT lorsque le serveur est en mode virtual_test) */}
                {estConnecteGoogle && modeTestVirtuel && (
                  <View
                    style={{
                      marginTop: 12,
                      padding: 14,
                      borderRadius: 14,
                      backgroundColor: 'rgba(245, 158, 11, 0.1)',
                      borderWidth: 1.2,
                      borderColor: 'rgba(217, 119, 6, 0.45)',
                      gap: 10,
                    }}
                  >
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                      <Ionicons name="flask-outline" size={17} color="#B45309" />
                      <Text style={{ fontSize: 13, fontWeight: '800', color: '#B45309' }}>
                        Outils de test (Mode Virtuel)
                      </Text>
                    </View>
                    <Text style={{ fontSize: 11.5, color: couleurs.texteSecondaire, lineHeight: 16 }}>
                      Actif uniquement en environnement de test virtuel. Permet de vérifier le verrouillage des documents VIP à l'expiration sans attendre 30 jours.
                    </Text>
                    <TouchableOpacity
                      disabled={actionTestEnCours}
                      onPress={async () => {
                        if (actionTestEnCours) return;
                        setActionTestEnCours(true);
                        const res = await executerOutilTestVirtuel('test_expire_vip');
                        if (res.success) {
                          await rafraichirDroitsUtilisateur();
                        }
                        setActionTestEnCours(false);
                        afficherToast(
                          res.message,
                          res.success ? 'Simulation VIP expiré 🧪' : 'Erreur',
                          res.success ? 'succes' : 'erreur'
                        );
                      }}
                      style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 8,
                        paddingVertical: 10,
                        paddingHorizontal: 14,
                        borderRadius: 10,
                        backgroundColor: '#D97706',
                      }}
                    >
                      {actionTestEnCours ? (
                        <ActivityIndicator size="small" color="#FFFFFF" />
                      ) : (
                        <>
                          <Ionicons name="time-outline" size={16} color="#FFFFFF" />
                          <Text style={{ color: '#FFFFFF', fontSize: 12.5, fontWeight: '800' }}>
                            Simuler l'expiration de mon Pass VIP
                          </Text>
                        </>
                      )}
                    </TouchableOpacity>
                  </View>
                )}
              </View>



              {/* Préférences (Thème & VIP) */}
              <View style={styles.preferencesSection}>
                <Text style={styles.prefTitle}>Préférences & Offres</Text>

                {/* Mode d'affichage (Clair / Sombre / Système) */}
                <View style={[styles.settingRow, { flexDirection: 'column', alignItems: 'flex-start', gap: 10 }]}>
                  <View style={styles.settingLabelRow}>
                    <Ionicons 
                      name={preferenceTheme === 'sombre' ? "moon" : preferenceTheme === 'clair' ? "sunny" : "phone-portrait-outline"} 
                      size={20} 
                      color={couleurs.primaire} 
                    />
                    <Text style={styles.settingLabel}>Thème d'affichage</Text>
                  </View>

                  {/* Sélecteur 3 choix : Clair | Sombre | Système */}
                  <View style={{
                    flexDirection: 'row',
                    width: '100%',
                    backgroundColor: couleurs.estSombre ? 'rgba(255,255,255,0.06)' : 'rgba(107, 17, 36, 0.06)',
                    borderRadius: 12,
                    padding: 4,
                    gap: 6,
                  }}>
                    {(['clair', 'sombre', 'systeme'] as const).map((choix) => {
                      const estActif = preferenceTheme === choix;
                      const libelle = choix === 'clair' ? 'Clair' : choix === 'sombre' ? 'Sombre' : 'Système';
                      const icone = choix === 'clair' ? 'sunny-outline' : choix === 'sombre' ? 'moon-outline' : 'phone-portrait-outline';

                      return (
                        <TouchableOpacity
                          key={choix}
                          onPress={() => definirPreferenceTheme(choix)}
                          activeOpacity={0.8}
                          style={{
                            flex: 1,
                            flexDirection: 'row',
                            alignItems: 'center',
                            justifyContent: 'center',
                            paddingVertical: 9,
                            borderRadius: 9,
                            backgroundColor: estActif
                              ? (couleurs.estSombre ? '#3F3F46' : '#6B1124')
                              : 'transparent',
                            gap: 6,
                          }}
                        >
                          <Ionicons
                            name={icone as any}
                            size={16}
                            color={estActif ? '#FFFFFF' : (couleurs.estSombre ? '#9CA3AF' : '#6B7280')}
                          />
                          <Text
                            style={{
                              fontSize: 12.5,
                              fontWeight: estActif ? '700' : '500',
                              color: estActif ? '#FFFFFF' : (couleurs.estSombre ? '#E5E7EB' : '#4B5563'),
                            }}
                          >
                            {libelle}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                </View>

                {/* Option Pass VIP */}
                <View style={styles.settingRow}>
                  <View style={styles.settingLabelRow}>
                    <Ionicons name="ribbon" size={20} color={couleurs.primaire} />
                    <Text style={styles.settingLabel}>Pass VIP (1 000 F / 30 j · 10 docs)</Text>
                  </View>
                  {estVip ? (
                    <View style={styles.activeBadge}>
                      <Text style={styles.activeBadgeText}>Actif ✓</Text>
                    </View>
                  ) : (
                    <TouchableOpacity 
                      style={styles.actionBtnMini} 
                      onPress={async () => {
                        const eligible = await verifierEligibiliteAchat({
                          utilisateur,
                          estConnecteGoogle,
                          afficherToast: (msg, titre, type) => afficherToast(msg, titre, type),
                          onDeclencherAuth: () => {
                            afficherToast('Connectez-vous avec votre compte Google pour activer le Pass VIP.', 'Connexion Requise', 'info');
                          },
                          motif: 'vip',
                        });
                        if (eligible) {
                          setVipVisible(true);
                        }
                      }}
                      activeOpacity={0.7}
                    >
                      <Text style={styles.actionBtnMiniText}>Pass VIP</Text>
                    </TouchableOpacity>
                  )}
                </View>

                {/* Notifications d'examens et nouveaux cours (Bascule Switch) */}
                <View style={[styles.settingRow, { alignItems: 'center', gap: 8, paddingVertical: 4 }]}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1, flexShrink: 1, marginRight: 8 }}>
                    <View style={{ width: 34, height: 34, borderRadius: 10, backgroundColor: couleurs.estSombre ? 'rgba(255,255,255,0.08)' : 'rgba(107, 17, 36, 0.08)', justifyContent: 'center', alignItems: 'center', flexShrink: 0 }}>
                      <Ionicons
                        name={notificationsActives ? "notifications" : "notifications-outline"}
                        size={19}
                        color={notificationsActives ? '#10B981' : couleurs.primaire}
                      />
                    </View>
                    <View style={{ flex: 1, flexShrink: 1 }}>
                      <Text style={styles.settingLabel} numberOfLines={1} ellipsizeMode="tail">
                        Notifications d'examens et nouveaux cours
                      </Text>
                      <Text style={{ fontSize: 11, color: couleurs.texteSecondaire, marginTop: 1 }} numberOfLines={1} ellipsizeMode="tail">
                        {notificationsActives ? 'Alertes instantanées activées' : 'Recevez les nouveaux cours et annales'}
                      </Text>
                    </View>
                  </View>
                  <View style={{ flexShrink: 0, justifyContent: 'center', alignItems: 'center' }}>
                    {chargementNotifSwitch ? (
                      <ActivityIndicator size="small" color={couleurs.primaire} />
                    ) : (
                      <Switch
                        value={notificationsActives}
                        onValueChange={handleToggleSwitch}
                        trackColor={{
                          false: couleurs.estSombre ? '#374151' : '#E5E7EB',
                          true: '#10B981',
                        }}
                        thumbColor={notificationsActives ? '#FFFFFF' : '#9CA3AF'}
                        ios_backgroundColor={couleurs.estSombre ? '#374151' : '#E5E7EB'}
                      />
                    )}
                  </View>
                </View>

                {/* Espace Commentaires / Feedback */}
                <View style={{ marginTop: 12, borderTopWidth: 1, borderTopColor: couleurs.bordure, paddingTop: 12 }}>
                  <TouchableOpacity
                    style={styles.settingRow}
                    activeOpacity={0.7}
                    onPress={() => {
                      setCommentSectionOpen(!commentSectionOpen);
                      if (aReponseNonLue) {
                        marquerCommentairesCommeLus();
                      }
                    }}
                  >
                    <View style={styles.settingLabelRow}>
                      <Ionicons name="chatbubble-ellipses" size={20} color={couleurs.primaire} />
                      <Text style={styles.settingLabel}>Écrire à l'Équipe / Retours</Text>
                      {aReponseNonLue && (
                        <View style={{
                          width: 8,
                          height: 8,
                          borderRadius: 4,
                          backgroundColor: '#E74C3C',
                          marginLeft: 4
                        }} />
                      )}
                    </View>
                    <Ionicons name={commentSectionOpen ? "chevron-up" : "chevron-down"} size={18} color={couleurs.texteSecondaire} />
                  </TouchableOpacity>

                  {commentSectionOpen && (
                    <View style={{ paddingVertical: 12, gap: 12 }}>
                      {/* Messages et Réponses Administratives Réelles */}
                      {historiqueFeedbacks.length > 0 ? (
                        <View style={{ gap: 8 }}>
                          {historiqueFeedbacks.map((item) => (
                            <View 
                              key={item.id} 
                              style={{ 
                                padding: 12, 
                                backgroundColor: couleurs.fond, 
                                borderRadius: 8, 
                                borderLeftWidth: 3, 
                                borderLeftColor: item.reponse ? '#2ECC71' : couleurs.primaire,
                                gap: 4
                              }}
                            >
                              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                                <Text style={{ fontSize: 11, fontWeight: 'bold', color: couleurs.primaire }}>
                                  Votre message ({item.created_at ? new Date(item.created_at).toLocaleDateString('fr-FR') : 'Récent'}) :
                                </Text>
                                <Text style={{ fontSize: 10, color: item.reponse ? '#2ECC71' : couleurs.texteSecondaire, fontWeight: '600' }}>
                                  {item.reponse ? '✅ Répondu' : '⏳ En attente'}
                                </Text>
                              </View>
                              <Text style={{ fontSize: 12, color: couleurs.texte }}>
                                {item.message}
                              </Text>

                              {item.reponse && (
                                <View style={{ marginTop: 6, paddingTop: 6, borderTopWidth: 1, borderTopColor: couleurs.bordure }}>
                                  <Text style={{ fontSize: 11, fontWeight: 'bold', color: '#2ECC71' }}>
                                    Réponse de l'Équipe cauZon :
                                  </Text>
                                  <Text style={{ fontSize: 12, color: couleurs.texte, marginTop: 2, fontStyle: 'italic' }}>
                                    "{item.reponse}"
                                  </Text>
                                </View>
                              )}
                            </View>
                          ))}
                        </View>
                      ) : (
                        <View style={{ padding: 12, backgroundColor: couleurs.fond, borderRadius: 8, borderLeftWidth: 3, borderLeftColor: couleurs.primaire }}>
                          <Text style={{ fontSize: 11, fontWeight: 'bold', color: couleurs.primaire }}>Messagerie d'assistance directe :</Text>
                          <Text style={{ fontSize: 12, color: couleurs.texte, marginTop: 4 }}>
                            Posez vos questions ou signalez un problème. L'équipe administrative vous répondra directement ici.
                          </Text>
                        </View>
                      )}


                      {/* Text Input */}
                      <View style={{ gap: 6 }}>
                        <Text style={{ fontSize: 11, fontWeight: 'bold', color: couleurs.texteSecondaire }}>Votre Message</Text>
                        <TextInput
                          style={{
                            borderWidth: 1,
                            borderColor: couleurs.bordure,
                            borderRadius: 8,
                            padding: 10,
                            fontSize: 13,
                            color: couleurs.texte,
                            backgroundColor: couleurs.fondCarte,
                            minHeight: 60,
                            textAlignVertical: 'top'
                          }}
                          multiline
                          numberOfLines={3}
                          placeholder="Saisissez votre remarque, signalement ou question..."
                          placeholderTextColor={couleurs.texteSecondaire}
                          value={commentaireTexte}
                          onChangeText={setCommentaireTexte}
                        />
                      </View>

                      {/* PDF Attachment Select Simulation */}
                      <View style={{ gap: 6 }}>
                        <Text style={{ fontSize: 11, fontWeight: 'bold', color: couleurs.texteSecondaire }}>Joindre un document PDF (Optionnel)</Text>
                        <TextInput
                          style={{
                            borderWidth: 1,
                            borderColor: couleurs.bordure,
                            borderRadius: 8,
                            padding: 10,
                            fontSize: 12,
                            color: couleurs.texte,
                            backgroundColor: couleurs.fondCarte,
                          }}
                          placeholder="Nom du fichier joint (ex: recu_paiement.pdf)"
                          placeholderTextColor={couleurs.texteSecondaire}
                          value={fichierJoint}
                          onChangeText={setFichierJoint}
                        />
                      </View>

                      {chargementCommentaire ? (
                        <ActivityIndicator size="small" color={couleurs.primaire} style={{ marginVertical: 8 }} />
                      ) : (
                        <TouchableOpacity
                          style={{
                            backgroundColor: couleurs.primaire,
                            borderRadius: 8,
                            padding: 12,
                            alignItems: 'center',
                            justifyContent: 'center',
                            marginTop: 4
                          }}
                          onPress={handleSendCommentaire}
                        >
                          <Text style={{ color: couleurs.blanc, fontWeight: 'bold', fontSize: 13 }}>
                            Envoyer le message
                          </Text>
                        </TouchableOpacity>
                      )}
                    </View>
                  )}
                </View>
              </View>

              {/* Actions de sauvegarde */}
              <View style={styles.actions}>
                <TouchableOpacity style={[styles.btn, styles.saveBtn]} onPress={handleSave}>
                  <Text style={styles.saveBtnText}>Enregistrer</Text>
                </TouchableOpacity>

                <TouchableOpacity style={[styles.btn, styles.cancelBtn]} onPress={onClose}>
                  <Text style={styles.cancelBtnText}>Fermer</Text>
                </TouchableOpacity>
              </View>


              {/* Zone sensible — Désactivation de compte */}
              <View style={styles.dangerSection}>
                <View style={styles.dangerHeader}>
                  <Ionicons name="warning-outline" size={14} color="#B91C1C" />
                  <Text style={styles.dangerTitle}>Zone sensible</Text>
                </View>
                <Text style={styles.dangerDesc}>
                  La désactivation déconnecte votre compte et ferme vos accès locaux. Vous pourrez réactiver votre compte et récupérer tous vos cours débloqués en vous reconnectant avec Google.
                </Text>
                {suppressionEnCours ? (
                  <View style={styles.dangerLoadingBox}>
                    <ActivityIndicator size="small" color="#B91C1C" />
                    <Text style={styles.dangerLoadingText}>Désactivation en cours…</Text>
                  </View>
                ) : (
                  <TouchableOpacity style={styles.deleteAccountBtn} onPress={handleSupprimerCompte}>
                    <Ionicons name="power-outline" size={16} color="#FFFFFF" />
                    <Text style={styles.deleteAccountText}>Désactiver mon compte</Text>
                  </TouchableOpacity>
                )}
              </View>
            </ScrollView>
          </View>
        </View>
      </ConteneurClavierAdaptatif>

      {/* Modale VIP intégrée */}
      <ModaleVip
        visible={vipVisible}
        onClose={() => setVipVisible(false)}
        onSuccess={() => {
          rafraichirDroitsUtilisateur();
        }}
      />

      {/* Modale Juridique (CGU & Politique de Confidentialité) */}
      <ModaleLegale
        visible={modaleLegaleVisible}
        onClose={() => setModaleLegaleVisible(false)}
        ongletInitial={ongletLegal}
      />

      {/* Modale d'invite contextuelle pour les notifications */}
      <ModaleDemandeNotification
        visible={modaleNotifVisible}
        onClose={(active) => {
          setModaleNotifVisible(false);
          if (active) {
            setNotificationsActives(true);
            afficherToast('Notifications administratives activées !', 'Alertes Activées 🔔', 'success');
          }
        }}
      />

      {/* Modale de Confirmation Universelle CauZon */}
      {configConfirmation && (
        <ModaleConfirmationCauzon
          visible={modaleConfirmationVisible}
          titre={configConfirmation.titre}
          message={configConfirmation.message}
          texteConfirmer={configConfirmation.texteConfirmer || 'Confirmer'}
          texteAnnuler={configConfirmation.texteAnnuler || 'Annuler'}
          type={configConfirmation.type || 'danger'}
          icone={configConfirmation.icone}
          onConfirmer={async () => {
            setModaleConfirmationVisible(false);
            if (configConfirmation.onConfirmer) {
              await configConfirmation.onConfirmer();
            }
          }}
          onAnnuler={() => {
            setModaleConfirmationVisible(false);
          }}
        />
      )}
    </Modal>
  );
}


const getStyles = (couleurs: any) => StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: couleurs.estSombre ? 'rgba(0, 0, 0, 0.85)' : 'rgba(12, 30, 27, 0.6)',
    justifyContent: Platform.OS === 'web' ? 'center' : 'flex-end',
    alignItems: 'center',
    padding: Platform.OS === 'web' ? 16 : 0,
  },
  keyboardContainer: {
    width: '100%',
    maxWidth: Platform.OS === 'web' ? 560 : '100%',
    height: Platform.OS === 'web' ? undefined : '92%',
    maxHeight: Platform.OS === 'web' ? '90%' : '94%',
    alignItems: 'center',
    justifyContent: Platform.OS === 'web' ? 'center' : 'flex-end',
  },
  modalContainer: {
    width: '100%',
    maxWidth: Platform.OS === 'web' ? 560 : '100%',
    height: Platform.OS === 'web' ? undefined : '100%',
    maxHeight: Platform.OS === 'web' ? '88%' : '100%',
    backgroundColor: couleurs.blanc,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderBottomLeftRadius: Platform.OS === 'web' ? 24 : 0,
    borderBottomRightRadius: Platform.OS === 'web' ? 24 : 0,
    padding: Platform.OS === 'web' ? 20 : 18,
    display: 'flex',
    flexDirection: 'column',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.25,
    shadowRadius: 15,
    elevation: 10,
    borderWidth: couleurs.estSombre ? 1.5 : 0,
    borderColor: couleurs.bordure,
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    borderBottomWidth: 1,
    borderBottomColor: couleurs.bordure,
    paddingBottom: 12,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  title: {
    fontSize: 18,
    fontWeight: 'bold',
    color: couleurs.primaire,
  },
  closeBtn: {
    padding: 4,
  },
  scrollContent: {
    paddingTop: 12,
    gap: 16,
  },
  sectionPhoto: {
    alignItems: 'center',
    paddingBottom: 8,
  },
  conteneurPhotoPrincipale: {
    alignItems: 'center',
    gap: 6,
  },
  cerclePhoto: {
    width: 80,
    height: 80,
    borderRadius: 40,
    backgroundColor: couleurs.fond,
    justifyContent: 'center',
    alignItems: 'center',
    position: 'relative',
    borderWidth: 2,
    borderColor: couleurs.accent,
  },
  emojiAvatar: {
    fontSize: 38,
  },
  badgeEditerPhoto: {
    position: 'absolute',
    bottom: 0,
    right: 0,
    backgroundColor: couleurs.primaire,
    width: 24,
    height: 24,
    borderRadius: 12,
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 1.5,
    borderColor: couleurs.blanc,
  },
  texteChangerPhoto: {
    fontSize: 11,
    fontWeight: 'bold',
    color: couleurs.primaire,
  },
  conteneurChoixAvatar: {
    backgroundColor: couleurs.fond,
    borderRadius: 16,
    padding: 12,
    marginTop: 10,
    width: '100%',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: couleurs.bordure,
    gap: 10,
  },
  titreChoixAvatar: {
    fontSize: 11,
    fontWeight: 'bold',
    color: couleurs.texte,
    textAlign: 'center',
  },
  grilleAvatars: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 8,
  },
  avatarItem: {
    width: 40,
    height: 40,
    borderRadius: 20,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: couleurs.blanc,
    borderWidth: 1.5,
    borderColor: couleurs.bordure,
  },
  avatarItemSelectionne: {
    borderColor: couleurs.primaire,
    backgroundColor: couleurs.accent,
  },
  emojiAvatarMini: {
    fontSize: 20,
  },
  boutonPhotoPerso: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: couleurs.blanc,
    borderWidth: 1,
    borderColor: couleurs.bordure,
    borderRadius: 10,
    paddingVertical: 8,
    paddingHorizontal: 12,
    gap: 6,
    width: '90%',
  },
  texteBoutonPhotoPerso: {
    fontSize: 10,
    fontWeight: 'bold',
    color: couleurs.texte,
  },
  form: {
    gap: 12,
  },
  inputGroup: {
    gap: 6,
  },
  label: {
    fontSize: 12,
    fontWeight: 'bold',
    color: couleurs.primaire,
    marginLeft: 4,
  },
  inputContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: couleurs.fond,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: couleurs.bordure,
    paddingHorizontal: 12,
    height: 48,
  },
  inputIcon: {
    marginRight: 8,
  },
  input: {
    flex: 1,
    color: couleurs.texte,
    fontSize: 14,
    fontWeight: '600',
  },
  helpText: {
    fontSize: 10,
    color: couleurs.texteSecondaire,
    lineHeight: 14,
    marginLeft: 4,
    marginTop: 2,
  },
  preferencesSection: {
    borderTopWidth: 1,
    borderTopColor: couleurs.bordure,
    paddingTop: 12,
    gap: 12,
  },
  prefTitle: {
    fontSize: 12,
    fontWeight: 'bold',
    color: couleurs.texteSecondaire,
    marginLeft: 4,
    marginBottom: 4,
  },
  settingRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 4,
  },
  settingLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  settingLabel: {
    fontSize: 14,
    fontWeight: '600',
    color: couleurs.texte,
  },
  switchContainer: {
    width: 50,
    height: 28,
    borderRadius: 14,
    backgroundColor: couleurs.estSombre ? '#3A3A3C' : '#E2E8F0',
    padding: 2,
    justifyContent: 'center',
  },
  switchContainerActive: {
    backgroundColor: couleurs.estSombre ? '#FFFFFF' : couleurs.primaire,
  },
  switchCircle: {
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: '#FFFFFF',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.2,
    shadowRadius: 2,
    elevation: 2,
  },
  switchCircleActive: {
    alignSelf: 'flex-end',
    backgroundColor: couleurs.estSombre ? '#1C1C1E' : '#FFFFFF',
  },
  activeBadge: {
    backgroundColor: 'rgba(56, 161, 105, 0.15)',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 12,
  },
  activeBadgeText: {
    color: '#38A169',
    fontSize: 12,
    fontWeight: 'bold',
  },
  actionBtnMini: {
    backgroundColor: couleurs.primaire,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 12,
  },
  actionBtnMiniText: {
    color: couleurs.estSombre ? couleurs.fond : couleurs.accent,
    fontSize: 12,
    fontWeight: 'bold',
  },
  actions: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 8,
  },
  btn: {
    flex: 1,
    height: 46,
    borderRadius: 12,
    justifyContent: 'center',
    alignItems: 'center',
  },
  saveBtn: {
    backgroundColor: couleurs.primaire,
  },
  saveBtnText: {
    color: couleurs.estSombre ? couleurs.fond : couleurs.accent,
    fontWeight: 'bold',
    fontSize: 14,
  },
  cancelBtn: {
    borderWidth: 1.5,
    borderColor: couleurs.primaire,
    backgroundColor: 'transparent',
  },
  cancelBtnText: {
    color: couleurs.primaire,
    fontWeight: 'bold',
    fontSize: 14,
  },
  dangerSection: {
    borderTopWidth: 1,
    borderTopColor: '#FEE2E2',
    paddingTop: 16,
    marginTop: 4,
    gap: 10,
    backgroundColor: 'rgba(185, 28, 28, 0.02)',
    borderRadius: 10,
    padding: 14,
    borderWidth: 1,
    borderColor: '#FEE2E2',
  },
  dangerHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  dangerTitle: {
    fontSize: 11,
    fontWeight: '800',
    color: '#B91C1C',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  dangerDesc: {
    fontSize: 11,
    color: '#6B7280',
    lineHeight: 16,
  },
  deleteAccountBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 12,
    borderRadius: 8,
    backgroundColor: '#B91C1C',
    gap: 8,
  },
  deleteAccountText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '700',
  },
  dangerLoadingBox: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 12,
    gap: 8,
  },
  dangerLoadingText: {
    fontSize: 12,
    color: '#B91C1C',
    fontWeight: '600',
  },
});

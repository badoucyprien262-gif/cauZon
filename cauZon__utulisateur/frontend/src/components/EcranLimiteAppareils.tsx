import React, { useState } from 'react';
import {
  StyleSheet,
  Text,
  View,
  Modal,
  TouchableOpacity,
  ActivityIndicator,
  ScrollView,
} from 'react-native';
import { Ionicons } from './AppIcon';
import { useApp } from '../store/ContexteApp';
import ModaleConfirmationCauzon from './ModaleConfirmationCauzon';
import type { UserDevice } from '../types';

function iconForPlatform(platform: string): string {
  if (platform === 'android') return 'logo-android';
  if (platform === 'ios') return 'logo-apple';
  if (platform === 'web_desktop') return 'laptop-outline';
  return 'phone-portrait-outline';
}

function formatDateFR(iso?: string | null): string {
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
}

/**
 * Écran bloquant global affiché automatiquement lorsqu'un 3e appareil différent
 * tente d'utiliser le même compte cauZon (limite stricte 2 appareils max).
 * Permet de dissocier l'un des 2 appareils actifs directement (sous réserve du cooldown 7j).
 */
export default function EcranLimiteAppareils() {
  const {
    couleurs,
    appareilBloque,
    infoBlocageAppareil,
    dissocierAppareil,
    verifierAppareil,
    deconnexion,
    afficherToast,
  } = useApp();

  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [rechecking, setRechecking] = useState(false);
  const [deviceAConfirmer, setDeviceAConfirmer] = useState<UserDevice | null>(null);

  if (!appareilBloque || !infoBlocageAppareil) return null;

  const styles = getStyles(couleurs);
  const devices: UserDevice[] = infoBlocageAppareil.active_devices || [];
  const limit7d = infoBlocageAppareil.revocations_limit_7d ?? 2;
  const used7d = infoBlocageAppareil.revocations_used_7d ?? (infoBlocageAppareil.can_revoke_now === false ? limit7d : 0);
  const remaining7d = infoBlocageAppareil.revocations_remaining_7d ?? Math.max(0, limit7d - used7d);
  const canRevoke = infoBlocageAppareil.can_revoke_now !== false && remaining7d > 0;
  const nextAvailable = infoBlocageAppareil.next_revocation_available_at;

  const executerDissociation = async (device: UserDevice) => {
    if (!canRevoke || revokingId) return;
    setDeviceAConfirmer(null);
    setRevokingId(device.id);
    const res = await dissocierAppareil(device.id);
    setRevokingId(null);

    if (res.success) {
      afficherToast(
        `"${device.device_name}" a été dissocié. Votre appareil actuel est maintenant connecté !`,
        'Appareil remplacé',
        'succes'
      );
    } else {
      afficherToast(res.message, 'Protection du compte', 'info');
      await verifierAppareil();
    }
  };

  const handleReessayer = async () => {
    setRechecking(true);
    const res = await verifierAppareil();
    setRechecking(false);
    if (res.allowed) {
      afficherToast('Cet appareil est autorisé sur votre compte cauZon.', 'Accès rétabli', 'succes');
    }
  };

  const restantesApresAction = Math.max(0, remaining7d - 1);

  return (
    <Modal visible={appareilBloque} transparent={false} animationType="fade" onRequestClose={() => {}}>
      <View style={styles.screen}>
        <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
          <View style={styles.iconCircle}>
            <Ionicons name="shield-checkmark-outline" size={42} color={couleurs.estSombre ? '#FAF6EB' : '#6B1124'} />
          </View>

          <Text style={styles.title}>Limite de 2 appareils atteinte</Text>
          <Text style={styles.desc}>
            {infoBlocageAppareil.message ||
              'Pour protéger votre compte cauZon contre le partage abusif, seuls 2 appareils différents peuvent être synchronisés en même temps.'}
          </Text>

          {/* Bannière préventive bordeaux / crème / ambre doux */}
          <View style={canRevoke ? styles.preventiveBox : styles.cooldownBox}>
            <Ionicons
              name={canRevoke ? 'shield-checkmark-outline' : 'time-outline'}
              size={20}
              color={canRevoke ? (couleurs.estSombre ? '#FAF6EB' : '#6B1124') : '#B45309'}
            />
            <View style={{ flex: 1 }}>
              <Text style={canRevoke ? styles.preventiveTitle : styles.cooldownTitle}>
                {canRevoke
                  ? `Il vous reste ${remaining7d} dissociation${remaining7d > 1 ? 's' : ''} immédiate${remaining7d > 1 ? 's' : ''} sur cette période de 7 jours`
                  : 'Délai temporaire de sécurité actif'}
              </Text>
              <Text style={canRevoke ? styles.preventiveText : styles.cooldownText}>
                {canRevoke
                  ? `Au-delà de ${limit7d} dissociations sur 7 jours glissants, un blocage temporaire empêche toute nouvelle dissociation pendant plusieurs jours afin de protéger votre compte contre le partage abusif et les accès non autorisés.`
                  : nextAvailable
                    ? `Vous avez déjà utilisé vos ${limit7d} dissociations immédiates sur les 7 derniers jours. Prochaine dissociation possible le ${formatDateFR(nextAvailable)}.`
                    : `Vous avez déjà utilisé vos ${limit7d} dissociations immédiates sur les 7 derniers jours. Réessayez ultérieurement.`}
              </Text>
            </View>
          </View>

          <Text style={styles.sectionTitle}>Appareils actuellement actifs ({devices.length} / 2)</Text>

          <View style={{ width: '100%', gap: 10 }}>
            {devices.map((dev) => (
              <View key={dev.id} style={styles.deviceCard}>
                <View style={styles.deviceIcon}>
                  <Ionicons name={iconForPlatform(dev.platform) as any} size={22} color={couleurs.primaire} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.deviceName}>{dev.device_name || 'Appareil cauZon'}</Text>
                  <Text style={styles.deviceMeta}>Dernière activité : {formatDateFR(dev.last_seen_at)}</Text>
                </View>
                <TouchableOpacity
                  style={[styles.revokeBtn, (!canRevoke || revokingId !== null) && styles.revokeBtnDisabled]}
                  disabled={!canRevoke || revokingId !== null}
                  onPress={() => setDeviceAConfirmer(dev)}
                >
                  {revokingId === dev.id ? (
                    <ActivityIndicator size="small" color="#FAF6EB" />
                  ) : (
                    <Text style={styles.revokeBtnTxt}>Dissocier</Text>
                  )}
                </TouchableOpacity>
              </View>
            ))}
          </View>

          <View style={styles.actions}>
            <TouchableOpacity style={styles.primaryBtn} onPress={handleReessayer} disabled={rechecking}>
              {rechecking ? (
                <ActivityIndicator color="#FFFFFF" size="small" />
              ) : (
                <>
                  <Ionicons name="refresh" size={18} color="#FFFFFF" />
                  <Text style={styles.primaryBtnTxt}>Vérifier à nouveau</Text>
                </>
              )}
            </TouchableOpacity>

            <TouchableOpacity style={styles.logoutBtn} onPress={deconnexion}>
              <Ionicons name="log-out-outline" size={18} color={couleurs.primaire} />
              <Text style={styles.logoutBtnTxt}>Se déconnecter de ce compte</Text>
            </TouchableOpacity>
          </View>
        </ScrollView>

        <ModaleConfirmationCauzon
          visible={Boolean(deviceAConfirmer)}
          titre="Confirmer la dissociation"
          message={
            deviceAConfirmer
              ? `Souhaitez-vous dissocier « ${deviceAConfirmer.device_name || 'Appareil cauZon'} » afin de connecter cet appareil ?\n\n${
                  restantesApresAction > 0
                    ? `Il vous restera ${restantesApresAction} dissociation immédiate sur cette période de 7 jours.`
                    : `Attention : il s'agit de votre dernière dissociation immédiate sur 7 jours. Au-delà, un blocage temporaire empêchera toute nouvelle dissociation pendant plusieurs jours.`
                }`
              : ''
          }
          texteConfirmer="Confirmer la dissociation"
          texteAnnuler="Annuler"
          type="warning"
          icone="shield-checkmark-outline"
          chargement={revokingId !== null}
          onConfirmer={() => {
            if (deviceAConfirmer) executerDissociation(deviceAConfirmer);
          }}
          onAnnuler={() => setDeviceAConfirmer(null)}
        />
      </View>
    </Modal>
  );
}

const getStyles = (c: any) =>
  StyleSheet.create({
    screen: { flex: 1, backgroundColor: c.fond },
    content: { flexGrow: 1, justifyContent: 'center', alignItems: 'center', padding: 24, maxWidth: 480, width: '100%', alignSelf: 'center', gap: 14 },
    iconCircle: { width: 84, height: 84, borderRadius: 42, backgroundColor: c.estSombre ? 'rgba(107,17,36,0.35)' : '#FAF6EB', borderWidth: 1.5, borderColor: c.estSombre ? 'rgba(250,246,235,0.2)' : 'rgba(107,17,36,0.2)', alignItems: 'center', justifyContent: 'center', marginBottom: 4 },
    title: { fontSize: 22, fontWeight: '900', color: c.texte, textAlign: 'center' },
    desc: { fontSize: 13.5, color: c.texteSecondaire, textAlign: 'center', lineHeight: 20 },
    preventiveBox: { width: '100%', flexDirection: 'row', gap: 10, padding: 14, borderRadius: 14, backgroundColor: c.estSombre ? 'rgba(107,17,36,0.24)' : '#FAF6EB', borderWidth: 1, borderColor: c.estSombre ? 'rgba(250,246,235,0.18)' : 'rgba(107,17,36,0.24)' },
    preventiveTitle: { fontSize: 13, fontWeight: '800', color: c.estSombre ? '#FAF6EB' : '#6B1124' },
    preventiveText: { fontSize: 12, color: c.estSombre ? 'rgba(250,246,235,0.84)' : '#4B3A3E', marginTop: 3, lineHeight: 17.5 },
    cooldownBox: { width: '100%', flexDirection: 'row', gap: 10, padding: 14, borderRadius: 14, backgroundColor: c.estSombre ? 'rgba(217,119,6,0.16)' : '#FEF7E6', borderWidth: 1, borderColor: 'rgba(217,119,6,0.38)' },
    cooldownTitle: { fontSize: 13, fontWeight: '800', color: c.estSombre ? '#FCD34D' : '#92400E' },
    cooldownText: { fontSize: 12, color: c.texte, marginTop: 3, lineHeight: 17.5 },
    sectionTitle: { alignSelf: 'flex-start', fontSize: 13, fontWeight: '800', color: c.texte, marginTop: 6 },
    deviceCard: { width: '100%', flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, borderRadius: 16, backgroundColor: c.fondCarte, borderWidth: 1, borderColor: c.bordure },
    deviceIcon: { width: 42, height: 42, borderRadius: 12, backgroundColor: 'rgba(107,17,36,0.08)', alignItems: 'center', justifyContent: 'center' },
    deviceName: { fontSize: 14, fontWeight: '800', color: c.texte },
    deviceMeta: { fontSize: 11.5, color: c.texteSecondaire, marginTop: 2 },
    revokeBtn: { backgroundColor: '#6B1124', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10 },
    revokeBtnDisabled: { opacity: 0.4 },
    revokeBtnTxt: { color: '#FAF6EB', fontSize: 12, fontWeight: '800' },
    actions: { width: '100%', gap: 10, marginTop: 10 },
    primaryBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, backgroundColor: c.primaire, paddingVertical: 14, borderRadius: 14 },
    primaryBtnTxt: { color: '#FFFFFF', fontSize: 14, fontWeight: '800' },
    logoutBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingVertical: 12, borderRadius: 14, borderWidth: 1.5, borderColor: 'rgba(107,17,36,0.32)' },
    logoutBtnTxt: { color: c.primaire, fontSize: 13.5, fontWeight: '700' },
  });

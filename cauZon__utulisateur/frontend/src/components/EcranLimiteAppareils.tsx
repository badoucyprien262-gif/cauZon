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

  if (!appareilBloque || !infoBlocageAppareil) return null;

  const styles = getStyles(couleurs);
  const devices: UserDevice[] = infoBlocageAppareil.active_devices || [];
  const canRevoke = infoBlocageAppareil.can_revoke_now !== false;
  const nextAvailable = infoBlocageAppareil.next_revocation_available_at;

  const handleDissocier = async (device: UserDevice) => {
    if (!canRevoke || revokingId) return;
    setRevokingId(device.id);
    const res = await dissocierAppareil(device.id);
    setRevokingId(null);

    if (res.success) {
      afficherToast(
        `"${device.device_name}" a été dissocié. Votre appareil actuel est maintenant connecté !`,
        'Appareil remplacé ✅',
        'succes'
      );
    } else {
      afficherToast(res.message, 'Dissociation refusée', 'erreur');
      await verifierAppareil();
    }
  };

  const handleReessayer = async () => {
    setRechecking(true);
    const res = await verifierAppareil();
    setRechecking(false);
    if (res.allowed) {
      afficherToast('Cet appareil est autorisé sur votre compte cauZon.', 'Accès rétabli ✅', 'succes');
    }
  };

  return (
    <Modal visible={appareilBloque} transparent={false} animationType="fade" onRequestClose={() => {}}>
      <View style={styles.screen}>
        <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
          <View style={styles.iconCircle}>
            <Ionicons name="shield-outline" size={44} color="#DC2626" />
          </View>

          <Text style={styles.title}>Limite de 2 appareils atteinte</Text>
          <Text style={styles.desc}>
            {infoBlocageAppareil.message ||
              'Pour protéger votre compte cauZon contre le partage abusif, seuls 2 appareils différents peuvent être synchronisés en même temps.'}
          </Text>

          {!canRevoke && nextAvailable && (
            <View style={styles.cooldownBox}>
              <Ionicons name="time-outline" size={20} color="#D97706" />
              <View style={{ flex: 1 }}>
                <Text style={styles.cooldownTitle}>Délai anti-abus actif (7 jours)</Text>
                <Text style={styles.cooldownText}>
                  Vous avez déjà dissocié un appareil récemment. Prochaine dissociation possible le{' '}
                  <Text style={{ fontWeight: '800' }}>{formatDateFR(nextAvailable)}</Text>.
                </Text>
              </View>
            </View>
          )}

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
                  onPress={() => handleDissocier(dev)}
                >
                  {revokingId === dev.id ? (
                    <ActivityIndicator size="small" color="#FFFFFF" />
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
              <Ionicons name="log-out-outline" size={18} color="#DC2626" />
              <Text style={styles.logoutBtnTxt}>Se déconnecter de ce compte</Text>
            </TouchableOpacity>
          </View>
        </ScrollView>
      </View>
    </Modal>
  );
}

const getStyles = (c: any) =>
  StyleSheet.create({
    screen: { flex: 1, backgroundColor: c.fond },
    content: { flexGrow: 1, justifyContent: 'center', alignItems: 'center', padding: 24, maxWidth: 480, width: '100%', alignSelf: 'center', gap: 14 },
    iconCircle: { width: 84, height: 84, borderRadius: 42, backgroundColor: 'rgba(220,38,38,0.12)', alignItems: 'center', justifyContent: 'center', marginBottom: 4 },
    title: { fontSize: 22, fontWeight: '900', color: c.texte, textAlign: 'center' },
    desc: { fontSize: 13.5, color: c.texteSecondaire, textAlign: 'center', lineHeight: 20 },
    cooldownBox: { width: '100%', flexDirection: 'row', gap: 10, padding: 14, borderRadius: 14, backgroundColor: 'rgba(217,119,6,0.12)', borderWidth: 1, borderColor: 'rgba(217,119,6,0.35)' },
    cooldownTitle: { fontSize: 13, fontWeight: '800', color: '#D97706' },
    cooldownText: { fontSize: 12, color: c.texte, marginTop: 2, lineHeight: 17 },
    sectionTitle: { alignSelf: 'flex-start', fontSize: 13, fontWeight: '800', color: c.texte, marginTop: 6 },
    deviceCard: { width: '100%', flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, borderRadius: 16, backgroundColor: c.fondCarte, borderWidth: 1, borderColor: c.bordure },
    deviceIcon: { width: 42, height: 42, borderRadius: 12, backgroundColor: 'rgba(127,1,31,0.08)', alignItems: 'center', justifyContent: 'center' },
    deviceName: { fontSize: 14, fontWeight: '800', color: c.texte },
    deviceMeta: { fontSize: 11.5, color: c.texteSecondaire, marginTop: 2 },
    revokeBtn: { backgroundColor: '#DC2626', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10 },
    revokeBtnDisabled: { opacity: 0.4 },
    revokeBtnTxt: { color: '#FFFFFF', fontSize: 12, fontWeight: '800' },
    actions: { width: '100%', gap: 10, marginTop: 10 },
    primaryBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, backgroundColor: c.primaire, paddingVertical: 14, borderRadius: 14 },
    primaryBtnTxt: { color: '#FFFFFF', fontSize: 14, fontWeight: '800' },
    logoutBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingVertical: 12, borderRadius: 14, borderWidth: 1.5, borderColor: 'rgba(220,38,38,0.35)' },
    logoutBtnTxt: { color: '#DC2626', fontSize: 13.5, fontWeight: '700' },
  });

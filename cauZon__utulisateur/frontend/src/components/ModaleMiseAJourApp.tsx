import React, { useState } from 'react';
import {
  StyleSheet,
  Text,
  View,
  Modal,
  TouchableOpacity,
  ActivityIndicator,
} from 'react-native';
import { Ionicons } from './AppIcon';
import {
  appliquerMiseAJourOtaMaintenant,
  telechargerEtInstallerApk,
  type InfoMiseAJourApk,
} from '../services/serviceMiseAJour';

interface ModaleMiseAJourAppProps {
  otaPrete: boolean;
  apkInfo: InfoMiseAJourApk | null;
  onIgnorer: () => void;
}

/**
 * Modale sobre et bicolore (crème #FAF6EB / bordeaux #6B1124) :
 * - Propose le redémarrage instantané lorsqu'une mise à jour OTA (EAS Update) est prête,
 * - Ou le téléchargement + installation guidée lorsqu'une mise à jour APK native est publiée sur `cauzon.ci/version.json`.
 */
export default function ModaleMiseAJourApp({
  otaPrete,
  apkInfo,
  onIgnorer,
}: ModaleMiseAJourAppProps) {
  const [enCours, setEnCours] = useState(false);
  const [progression, setProgression] = useState(0);
  const [statutTexte, setStatutTexte] = useState<string | null>(null);

  const visible = Boolean(apkInfo?.updateAvailable || otaPrete);
  if (!visible) return null;

  const estApk = Boolean(apkInfo?.updateAvailable);
  const obligatoire = Boolean(apkInfo?.mandatory);

  const lancerMiseAJour = async () => {
    if (enCours) return;
    setEnCours(true);
    setStatutTexte(null);

    if (estApk && apkInfo) {
      setProgression(2);
      const res = await telechargerEtInstallerApk(apkInfo.apkUrl, (pct) => setProgression(pct));
      setEnCours(false);
      setStatutTexte(res.message);
      if (res.success && !obligatoire) {
        setTimeout(onIgnorer, 1800);
      }
      return;
    }

    await appliquerMiseAJourOtaMaintenant();
    setEnCours(false);
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={() => {
        if (!obligatoire && !enCours) onIgnorer();
      }}
    >
      <View style={styles.backdrop}>
        <View style={styles.card}>
          <View style={styles.iconCircle}>
            <Ionicons
              name={estApk ? 'cloud-download-outline' : 'sparkles-outline'}
              size={28}
              color="#6B1124"
            />
          </View>

          <Text style={styles.title}>
            {estApk
              ? `Mise à jour cauZon v${apkInfo!.latestVersion}`
              : 'Nouvelle version cauZon prête'}
          </Text>

          <Text style={styles.desc}>
            {estApk
              ? apkInfo!.releaseNotes
              : "Les dernières améliorations de cauZon ont été téléchargées automatiquement. Redémarrez l'application pour en profiter immédiatement."}
          </Text>

          {enCours && estApk && (
            <View style={styles.progressWrap}>
              <View style={styles.progressTrack}>
                <View style={[styles.progressBar, { width: `${progression}%` }]} />
              </View>
              <Text style={styles.progressTxt}>Téléchargement en cours… {progression}%</Text>
            </View>
          )}

          {statutTexte ? <Text style={styles.statusTxt}>{statutTexte}</Text> : null}

          <TouchableOpacity
            style={[styles.btnPrimary, enCours && { opacity: 0.65 }]}
            onPress={lancerMiseAJour}
            disabled={enCours}
            activeOpacity={0.85}
          >
            {enCours ? (
              <ActivityIndicator size="small" color="#FAF6EB" />
            ) : (
              <>
                <Ionicons
                  name={estApk ? 'download-outline' : 'refresh-outline'}
                  size={17}
                  color="#FAF6EB"
                />
                <Text style={styles.btnPrimaryTxt}>
                  {estApk ? 'Télécharger et installer' : 'Redémarrer maintenant'}
                </Text>
              </>
            )}
          </TouchableOpacity>

          {!obligatoire && !enCours && (
            <TouchableOpacity style={styles.btnGhost} onPress={onIgnorer}>
              <Text style={styles.btnGhostTxt}>Plus tard</Text>
            </TouchableOpacity>
          )}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(45, 10, 18, 0.62)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 22,
  },
  card: {
    width: '100%',
    maxWidth: 380,
    backgroundColor: '#FAF6EB',
    borderRadius: 22,
    padding: 22,
    borderWidth: 1.5,
    borderColor: '#E8DEC8',
    alignItems: 'center',
    gap: 12,
  },
  iconCircle: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: 'rgba(107, 17, 36, 0.09)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    fontSize: 18,
    fontWeight: '900',
    color: '#2D0A12',
    textAlign: 'center',
  },
  desc: {
    fontSize: 13.5,
    color: '#5C494D',
    textAlign: 'center',
    lineHeight: 20,
  },
  progressWrap: {
    width: '100%',
    gap: 6,
    marginTop: 4,
  },
  progressTrack: {
    height: 8,
    borderRadius: 4,
    backgroundColor: '#E8DEC8',
    overflow: 'hidden',
  },
  progressBar: {
    height: 8,
    backgroundColor: '#6B1124',
  },
  progressTxt: {
    fontSize: 12,
    fontWeight: '700',
    color: '#6B1124',
    textAlign: 'center',
  },
  statusTxt: {
    fontSize: 12,
    fontWeight: '700',
    color: '#6B1124',
    textAlign: 'center',
    lineHeight: 17,
  },
  btnPrimary: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: '#6B1124',
    paddingVertical: 14,
    borderRadius: 14,
    marginTop: 4,
  },
  btnPrimaryTxt: {
    color: '#FAF6EB',
    fontSize: 14,
    fontWeight: '800',
  },
  btnGhost: {
    paddingVertical: 8,
    paddingHorizontal: 14,
  },
  btnGhostTxt: {
    fontSize: 13,
    fontWeight: '700',
    color: '#5C494D',
  },
});

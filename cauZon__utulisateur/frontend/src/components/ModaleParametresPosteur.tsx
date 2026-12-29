import React from 'react';
import {
  StyleSheet,
  Text,
  View,
  Modal,
  TouchableOpacity,
  Switch,
  ActivityIndicator,
} from 'react-native';
import { Ionicons } from './AppIcon';
import { useApp } from '../store/ContexteApp';

interface ModaleParametresPosteurProps {
  visible: boolean;
  autoDetectEnabled: boolean;
  saving?: boolean;
  onToggleAutoDetect: (nextValue: boolean) => void;
  onClose: () => void;
}

/**
 * Tiroir minimaliste des paramètres de l'Espace Posteur (icône ⚙️ en haut à droite).
 */
export default function ModaleParametresPosteur({
  visible,
  autoDetectEnabled,
  saving = false,
  onToggleAutoDetect,
  onClose,
}: ModaleParametresPosteurProps) {
  const { couleurs } = useApp();
  const styles = getStyles(couleurs);

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={saving ? undefined : onClose}>
      <View style={styles.backdrop}>
        <TouchableOpacity style={StyleSheet.absoluteFill} activeOpacity={1} onPress={saving ? undefined : onClose} />
        <View style={styles.sheet}>
          <View style={styles.header}>
            <View style={styles.headerTitleRow}>
              <Ionicons name="settings-outline" size={20} color={couleurs.primaire} />
              <Text style={styles.title}>Paramètres Espace Posteur</Text>
            </View>
            <TouchableOpacity
              onPress={onClose}
              disabled={saving}
              style={styles.closeBtn}
              accessibilityLabel="Fermer les paramètres"
            >
              <Ionicons name="close" size={20} color={couleurs.texte} />
            </TouchableOpacity>
          </View>

          <View style={styles.card}>
            <View style={styles.row}>
              <View style={{ flex: 1, paddingRight: 12 }}>
                <View style={styles.labelRow}>
                  <Text style={styles.label}>Détection automatique des résultats</Text>
                  <View
                    style={[
                      styles.badge,
                      {
                        backgroundColor: autoDetectEnabled
                          ? 'rgba(16,185,129,0.14)'
                          : 'rgba(107,114,128,0.16)',
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.badgeTxt,
                        { color: autoDetectEnabled ? '#059669' : couleurs.texteSecondaire },
                      ]}
                    >
                      {autoDetectEnabled ? 'Activée' : 'Mode simple'}
                    </Text>
                  </View>
                </View>

                <Text style={styles.desc}>
                  {autoDetectEnabled
                    ? 'Analyse automatiquement vos fichiers Excel (.xlsx, .csv) et images (.jpg, .png) lors d’un post de résultats pour suggérer le format (matière unique, examen interne, officiel ou bilan périodique) et la périodicité.'
                    : 'Désactivée : retour immédiat au mode simple historique (upload direct avec uniquement les matières classiques, sans détection auto de format ni de période).'}
                </Text>
              </View>

              {saving ? (
                <ActivityIndicator size="small" color={couleurs.primaire} />
              ) : (
                <Switch
                  value={autoDetectEnabled}
                  onValueChange={onToggleAutoDetect}
                  trackColor={{ false: couleurs.bordure, true: '#6B1124' }}
                  thumbColor="#FFFFFF"
                />
              )}
            </View>
          </View>

          <TouchableOpacity style={styles.doneBtn} onPress={onClose} disabled={saving} activeOpacity={0.85}>
            <Text style={styles.doneBtnTxt}>Terminé</Text>
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  );
}

const getStyles = (c: any) =>
  StyleSheet.create({
    backdrop: {
      flex: 1,
      backgroundColor: 'rgba(0,0,0,0.55)',
      justifyContent: 'flex-end',
    },
    sheet: {
      backgroundColor: c.fond,
      borderTopLeftRadius: 24,
      borderTopRightRadius: 24,
      paddingHorizontal: 20,
      paddingTop: 18,
      paddingBottom: 28,
      borderTopWidth: 1,
      borderColor: c.bordure,
      gap: 14,
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    headerTitleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
    },
    title: {
      fontSize: 16.5,
      fontWeight: '800',
      color: c.texte,
    },
    closeBtn: {
      width: 34,
      height: 34,
      borderRadius: 17,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: c.fondCarte,
    },
    card: {
      backgroundColor: c.fondCarte,
      borderRadius: 18,
      padding: 14,
      borderWidth: 1,
      borderColor: c.bordure,
    },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    labelRow: {
      flexDirection: 'row',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: 6,
      marginBottom: 5,
    },
    label: {
      fontSize: 14,
      fontWeight: '800',
      color: c.texte,
    },
    badge: {
      paddingHorizontal: 8,
      paddingVertical: 2,
      borderRadius: 8,
    },
    badgeTxt: {
      fontSize: 10.5,
      fontWeight: '800',
    },
    desc: {
      fontSize: 12.2,
      color: c.texteSecondaire,
      lineHeight: 17.5,
    },
    doneBtn: {
      backgroundColor: c.primaire,
      borderRadius: 14,
      paddingVertical: 13,
      alignItems: 'center',
      justifyContent: 'center',
    },
    doneBtnTxt: {
      color: '#FFFFFF',
      fontSize: 14,
      fontWeight: '800',
    },
  });

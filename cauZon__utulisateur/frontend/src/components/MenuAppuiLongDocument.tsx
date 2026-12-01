import React from 'react';
import {
  Modal,
  View,
  Text,
  TouchableOpacity,
  Pressable,
  StyleSheet,
  Platform,
} from 'react-native';
import { Ionicons } from './AppIcon';
import { useApp } from '../store/ContexteApp';

interface MenuAppuiLongDocumentProps {
  visible: boolean;
  titreDocument: string;
  peutPartager?: boolean;
  onPartager: () => void;
  onSelectionner: () => void;
  onClose: () => void;
}

/**
 * Menu contextuel d'appui long (2,2 s) sur n'importe quel document.
 * Ordre strict imposé : 1) Partager  2) Sélectionner
 */
export default function MenuAppuiLongDocument({
  visible,
  titreDocument,
  peutPartager = true,
  onPartager,
  onSelectionner,
  onClose,
}: MenuAppuiLongDocumentProps) {
  const { couleurs } = useApp();
  const styles = getStyles(couleurs);

  return (
    <Modal
      visible={visible}
      transparent
      statusBarTranslucent={Platform.OS === 'android'}
      animationType="fade"
      onRequestClose={onClose}
    >
      <Pressable style={styles.overlay} onPress={onClose}>
        <Pressable style={styles.sheet} onPress={(e) => e.stopPropagation?.()}>
          <View style={styles.header}>
            <Text style={styles.title} numberOfLines={2}>
              {titreDocument}
            </Text>
            <TouchableOpacity onPress={onClose} style={styles.closeBtn} accessibilityLabel="Fermer">
              <Ionicons name="close" size={20} color={couleurs.texteSecondaire} />
            </TouchableOpacity>
          </View>

          {/* 1) PARTAGER */}
          <TouchableOpacity
            style={[styles.actionItem, !peutPartager && styles.actionDisabled]}
            onPress={() => {
              if (!peutPartager) return;
              onClose();
              onPartager();
            }}
            disabled={!peutPartager}
            activeOpacity={0.8}
          >
            <View style={[styles.iconWrap, { backgroundColor: 'rgba(107, 17, 36, 0.14)' }]}>
              <Ionicons name="share-social-outline" size={20} color="#6B1124" />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.actionTitle}>Partager</Text>
              <Text style={styles.actionSub}>
                {peutPartager
                  ? 'Créer et partager le lien court cauZon du document'
                  : 'Les documents personnels restent strictement privés'}
              </Text>
            </View>
            {peutPartager && <Ionicons name="chevron-forward" size={18} color={couleurs.texteSecondaire} />}
          </TouchableOpacity>

          {/* 2) SÉLECTIONNER */}
          <TouchableOpacity
            style={styles.actionItem}
            onPress={() => {
              onClose();
              onSelectionner();
            }}
            activeOpacity={0.8}
          >
            <View style={[styles.iconWrap, { backgroundColor: 'rgba(16, 185, 129, 0.14)' }]}>
              <Ionicons name="checkbox-outline" size={20} color="#10B981" />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.actionTitle}>Sélectionner</Text>
              <Text style={styles.actionSub}>
                Activer la sélection multiple (achat groupé ou actions par lot)
              </Text>
            </View>
            <Ionicons name="chevron-forward" size={18} color={couleurs.texteSecondaire} />
          </TouchableOpacity>

          <TouchableOpacity style={styles.cancelBtn} onPress={onClose} activeOpacity={0.8}>
            <Text style={styles.cancelTxt}>Annuler</Text>
          </TouchableOpacity>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const getStyles = (c: any) =>
  StyleSheet.create({
    overlay: {
      flex: 1,
      backgroundColor: 'rgba(0,0,0,0.58)',
      justifyContent: 'flex-end',
      alignItems: 'center',
      padding: Platform.OS === 'web' ? 20 : 12,
    },
    sheet: {
      width: '100%',
      maxWidth: 440,
      backgroundColor: c.fondCarte,
      borderRadius: 24,
      padding: 18,
      borderWidth: 1,
      borderColor: c.bordure,
      gap: 10,
      marginBottom: Platform.OS === 'ios' ? 16 : 6,
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingBottom: 8,
      borderBottomWidth: 1,
      borderColor: c.bordure,
      gap: 10,
    },
    title: {
      flex: 1,
      fontSize: 14.5,
      fontWeight: '800',
      color: c.texte,
    },
    closeBtn: {
      padding: 6,
    },
    actionItem: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      padding: 12,
      borderRadius: 16,
      backgroundColor: c.fond,
      borderWidth: 1,
      borderColor: c.bordure,
    },
    actionDisabled: {
      opacity: 0.5,
    },
    iconWrap: {
      width: 40,
      height: 40,
      borderRadius: 12,
      justifyContent: 'center',
      alignItems: 'center',
    },
    actionTitle: {
      fontSize: 14.5,
      fontWeight: '800',
      color: c.texte,
    },
    actionSub: {
      fontSize: 11.5,
      color: c.texteSecondaire,
      marginTop: 2,
    },
    cancelBtn: {
      marginTop: 4,
      paddingVertical: 12,
      borderRadius: 14,
      alignItems: 'center',
      backgroundColor: c.estSombre ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.05)',
    },
    cancelTxt: {
      fontSize: 13.5,
      fontWeight: '700',
      color: c.texte,
    },
  });

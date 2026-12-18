import React, { useState, useEffect, useRef } from 'react';
import {
  StyleSheet,
  Text,
  View,
  Modal,
  TouchableOpacity,
  Platform,
  TextInput,
  ActivityIndicator,
} from 'react-native';
import { Ionicons } from './AppIcon';
import ConteneurClavierAdaptatif from './ConteneurClavierAdaptatif';
import { useApp } from '../store/ContexteApp';
import {
  SEUIL_RETRAIT_FCFA,
  demanderRetraitPosteur,
  genererCleIdempotenceRetrait,
} from '../services/serviceEspacePosteur';
import { obtenirModePaiementServeur } from '../services/payment/feexpay';

interface Props {
  visible: boolean;
  soldeRetirable: number;
  onClose: () => void;
  onRetraitTermine: () => void;
}

const OPERATEURS = [
  { id: 'WAVE_CI', label: 'Wave CI', emoji: '🌊', couleur: '#1DC3EB' },
  { id: 'MTN_CI', label: 'MTN CI', emoji: '💛', couleur: '#D97706' },
  { id: 'ORANGE_CI', label: 'Orange CI', emoji: '🟠', couleur: '#EA580C' },
  { id: 'MOOV_CI', label: 'Moov CI', emoji: '🔵', couleur: '#0284C7' },
];

/**
 * Retrait Mobile Money : montant libre m tel que 5 000 FCFA <= m <= solde_retirable,
 * avec raccourci « Tout retirer ». Le numéro n'est jamais persisté.
 */
export default function ModaleRetraitPosteur({ visible, soldeRetirable, onClose, onRetraitTermine }: Props) {
  const { couleurs, afficherToast } = useApp();
  const styles = getStyles(couleurs);

  const soldeMax = Math.floor(Math.max(0, soldeRetirable));
  const [montantTexte, setMontantTexte] = useState<string>(String(soldeMax));
  const [operateur, setOperateur] = useState<string>('WAVE_CI');
  const [telephone, setTelephone] = useState('');
  const [enCours, setEnCours] = useState(false);
  const [modeVirtuelActif, setModeVirtuelActif] = useState(false);
  const cleRef = useRef<string>(genererCleIdempotenceRetrait());

  useEffect(() => {
    if (visible) {
      cleRef.current = genererCleIdempotenceRetrait();
      setMontantTexte(String(Math.floor(Math.max(0, soldeRetirable))));
      obtenirModePaiementServeur()
        .then((res) => setModeVirtuelActif(res.testToolsEnabled))
        .catch(() => setModeVirtuelActif(false));
    } else {
      setTelephone('');
      setEnCours(false);
    }
  }, [visible, soldeRetirable]);

  const montantNumerique = Math.floor(Number(montantTexte.replace(/[^\d]/g, '')) || 0);
  const montantValide = montantNumerique >= SEUIL_RETRAIT_FCFA && montantNumerique <= soldeMax;

  const confirmer = async () => {
    if (enCours) return;
    if (montantNumerique < SEUIL_RETRAIT_FCFA) {
      afficherToast(`Le montant minimum de retrait est de ${SEUIL_RETRAIT_FCFA.toLocaleString('fr-FR')} FCFA.`, 'Seuil minimum', 'erreur');
      return;
    }
    if (montantNumerique > soldeMax) {
      afficherToast(`Le montant demandé dépasse votre solde disponible (${soldeMax.toLocaleString('fr-FR')} FCFA).`, 'Solde insuffisant', 'erreur');
      return;
    }
    if (telephone.replace(/\D/g, '').length < 8) {
      afficherToast('Saisissez le numéro Mobile Money de réception.', 'Numéro requis', 'erreur');
      return;
    }

    setEnCours(true);
    const res = await demanderRetraitPosteur({
      montant: montantNumerique,
      operateur,
      telephone,
      idempotencyKey: cleRef.current,
    });
    setTelephone('');
    setEnCours(false);

    if (res.success) {
      afficherToast(
        res.message || `${montantNumerique.toLocaleString('fr-FR')} FCFA envoyés sur votre compte Mobile Money.`,
        res.statut === 'en_traitement' ? 'Virement en cours ⏳' : 'Retrait effectué 💸',
        'succes'
      );
      onRetraitTermine();
      onClose();
    } else {
      cleRef.current = genererCleIdempotenceRetrait();
      afficherToast(res.message, 'Retrait impossible', 'erreur');
      onRetraitTermine();
    }
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={enCours ? undefined : onClose}>
      <ConteneurClavierAdaptatif style={styles.overlay}>
        <View style={styles.container}>
          <View style={styles.header}>
            <Text style={styles.title}>Retirer mes gains</Text>
            <TouchableOpacity onPress={onClose} disabled={enCours} style={{ padding: 6 }}>
              <Ionicons name="close" size={22} color={couleurs.texte} />
            </TouchableOpacity>
          </View>

          <View style={styles.soldeBox}>
            <Text style={styles.soldeLabel}>Solde disponible</Text>
            <Text style={styles.soldeVal}>{soldeMax.toLocaleString('fr-FR')} FCFA</Text>
          </View>

          <View style={styles.labelRow}>
            <Text style={styles.label}>Montant à retirer (min. 5 000 FCFA)</Text>
            <TouchableOpacity
              onPress={() => setMontantTexte(String(soldeMax))}
              disabled={enCours}
              style={styles.toutBtn}
            >
              <Text style={styles.toutBtnTxt}>Tout retirer</Text>
            </TouchableOpacity>
          </View>

          <View style={[styles.inputRow, !montantValide && montantTexte.length > 0 && { borderColor: '#EF4444' }]}>
            <Ionicons name="cash-outline" size={18} color="#10B981" />
            <TextInput
              style={styles.input}
              value={montantTexte}
              onChangeText={(txt) => setMontantTexte(txt.replace(/[^\d]/g, ''))}
              placeholder="Ex: 5000"
              placeholderTextColor={couleurs.texteSecondaire}
              keyboardType="numeric"
              editable={!enCours}
            />
            <Text style={styles.deviseTxt}>FCFA</Text>
          </View>

          {!montantValide && montantTexte.length > 0 && (
            <Text style={styles.errTxt}>
              Choisissez un montant entre {SEUIL_RETRAIT_FCFA.toLocaleString('fr-FR')} et {soldeMax.toLocaleString('fr-FR')} FCFA.
            </Text>
          )}

          <Text style={styles.label}>Opérateur de réception</Text>
          <View style={styles.grid}>
            {OPERATEURS.map((op) => (
              <TouchableOpacity
                key={op.id}
                style={[
                  styles.opBtn,
                  { borderColor: op.couleur },
                  operateur === op.id && { backgroundColor: op.couleur + '22' },
                ]}
                onPress={() => setOperateur(op.id)}
                disabled={enCours}
              >
                <Text style={{ fontSize: 18 }}>{op.emoji}</Text>
                <Text style={[styles.opLabel, { color: op.couleur }]}>{op.label}</Text>
              </TouchableOpacity>
            ))}
          </View>

          <Text style={styles.label}>Numéro Mobile Money de réception</Text>
          <View style={styles.inputRow}>
            <Ionicons name="phone-portrait-outline" size={18} color={couleurs.primaire} />
            <TextInput
              style={styles.input}
              value={telephone}
              onChangeText={setTelephone}
              placeholder="Ex: 0701020304"
              placeholderTextColor={couleurs.texteSecondaire}
              keyboardType="phone-pad"
              autoComplete="off"
              editable={!enCours}
            />
          </View>

          {modeVirtuelActif && (
            <View style={styles.virtualHint}>
              <Ionicons name="flask-outline" size={14} color="#B45309" />
              <Text style={styles.virtualHintTxt}>
                Mode test virtuel : saisissez un numéro (ex: 0701020304) pour valider, ou 00000000 pour simuler un refus avec re-crédit automatique.
              </Text>
            </View>
          )}

          <Text style={styles.note}>
            🔒 Déduction immédiate et sécurisée. Votre numéro n'est jamais enregistré.
          </Text>

          {enCours ? (
            <View style={styles.loading}>
              <ActivityIndicator color={couleurs.primaire} />
              <Text style={styles.loadingTxt}>Virement Mobile Money en cours, ne fermez pas cette fenêtre…</Text>
            </View>
          ) : (
            <TouchableOpacity
              style={[styles.btn, !montantValide && { opacity: 0.45 }]}
              onPress={confirmer}
              disabled={!montantValide}
              activeOpacity={0.85}
            >
              <Ionicons name="cash-outline" size={18} color="#FFFFFF" style={{ marginRight: 8 }} />
              <Text style={styles.btnTxt}>
                Retirer {montantNumerique > 0 ? `${montantNumerique.toLocaleString('fr-FR')} FCFA` : ''}
              </Text>
            </TouchableOpacity>
          )}
        </View>
      </ConteneurClavierAdaptatif>
    </Modal>
  );
}

const getStyles = (c: any) =>
  StyleSheet.create({
    overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'center', alignItems: 'center', padding: 16 },
    container: { width: '100%', maxWidth: 440, backgroundColor: c.fondCarte, borderRadius: 24, padding: 18, borderWidth: 1, borderColor: c.bordure, gap: 10 },
    header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
    title: { fontSize: 17, fontWeight: '800', color: c.texte },
    soldeBox: { alignItems: 'center', paddingVertical: 12, borderRadius: 16, backgroundColor: 'rgba(16,185,129,0.1)', borderWidth: 1.5, borderColor: '#10B981' },
    soldeLabel: { fontSize: 11.5, fontWeight: '700', color: c.texteSecondaire },
    soldeVal: { fontSize: 24, fontWeight: '900', color: '#10B981', marginTop: 2 },
    labelRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 2 },
    label: { fontSize: 12, fontWeight: '700', color: c.texteSecondaire },
    toutBtn: { backgroundColor: 'rgba(16,185,129,0.14)', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 10 },
    toutBtnTxt: { fontSize: 11.5, fontWeight: '800', color: '#10B981' },
    deviseTxt: { fontSize: 12, fontWeight: '800', color: c.texteSecondaire },
    errTxt: { fontSize: 11.5, color: '#EF4444', fontWeight: '700', marginTop: -4 },
    grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, justifyContent: 'space-between' },
    opBtn: { width: '48%', borderWidth: 1.8, borderRadius: 14, paddingVertical: 10, alignItems: 'center', gap: 2 },
    opLabel: { fontSize: 12, fontWeight: '800' },
    inputRow: { flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1.5, borderColor: c.bordure, borderRadius: 14, paddingHorizontal: 12, paddingVertical: Platform.OS === 'ios' ? 12 : 7, backgroundColor: c.fond },
    input: { flex: 1, fontSize: 14.5, fontWeight: '800', color: c.texte, padding: 0 },
    virtualHint: { flexDirection: 'row', alignItems: 'flex-start', gap: 7, padding: 9, borderRadius: 10, backgroundColor: 'rgba(245,158,11,0.14)', borderWidth: 1, borderColor: 'rgba(245,158,11,0.4)' },
    virtualHintTxt: { flex: 1, fontSize: 11, fontWeight: '700', color: '#B45309', lineHeight: 15 },
    note: { fontSize: 11, color: c.texteSecondaire },
    btn: { flexDirection: 'row', backgroundColor: '#10B981', borderRadius: 16, paddingVertical: 14, alignItems: 'center', justifyContent: 'center', marginTop: 4 },
    btnTxt: { color: '#FFFFFF', fontWeight: '800', fontSize: 14 },
    loading: { alignItems: 'center', gap: 8, paddingVertical: 12 },
    loadingTxt: { fontSize: 12, color: c.texteSecondaire, textAlign: 'center' },
  });

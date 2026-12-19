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
  SEUIL_SOLDE_RETRAIT_MIN_FCFA,
  TAUX_FRAIS_RETRAIT_DEFAUT,
  calculerFraisRetraitEstimes,
  calculerTotalDebiteRetrait,
  calculerMontantNetMaxRetirable,
  demanderRetraitPosteur,
  genererCleIdempotenceRetrait,
} from '../services/serviceEspacePosteur';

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
 * Retrait Mobile Money : montant net >= 5 000 FCFA avec frais estimés (1,5 %) à la charge
 * du posteur (solde >= montant_net + frais_estimes). Le numéro n'est jamais persisté.
 */
export default function ModaleRetraitPosteur({ visible, soldeRetirable, onClose, onRetraitTermine }: Props) {
  const { couleurs, afficherToast } = useApp();
  const styles = getStyles(couleurs);

  const soldeMax = Math.floor(Math.max(0, soldeRetirable));
  const montantNetMax = calculerMontantNetMaxRetirable(soldeMax, TAUX_FRAIS_RETRAIT_DEFAUT);
  const soldeCouvreSeuilMin = soldeMax >= SEUIL_SOLDE_RETRAIT_MIN_FCFA;
  const [montantTexte, setMontantTexte] = useState<string>(
    String(montantNetMax >= SEUIL_RETRAIT_FCFA ? montantNetMax : SEUIL_RETRAIT_FCFA)
  );
  const [operateur, setOperateur] = useState<string>('WAVE_CI');
  const [telephone, setTelephone] = useState('');
  const [enCours, setEnCours] = useState(false);
  const enCoursRef = useRef<boolean>(false);
  const cleRef = useRef<string>(genererCleIdempotenceRetrait());

  useEffect(() => {
    if (visible) {
      cleRef.current = genererCleIdempotenceRetrait();
      enCoursRef.current = false;
      const netInitial = calculerMontantNetMaxRetirable(
        Math.floor(Math.max(0, soldeRetirable)),
        TAUX_FRAIS_RETRAIT_DEFAUT
      );
      setMontantTexte(String(netInitial >= SEUIL_RETRAIT_FCFA ? netInitial : SEUIL_RETRAIT_FCFA));
    } else {
      setTelephone('');
      setEnCours(false);
      enCoursRef.current = false;
    }
  }, [visible, soldeRetirable]);

  const montantNumerique = Math.floor(Number(montantTexte.replace(/[^\d]/g, '')) || 0);
  const fraisEstimes = calculerFraisRetraitEstimes(montantNumerique, TAUX_FRAIS_RETRAIT_DEFAUT);
  const totalDebite = calculerTotalDebiteRetrait(montantNumerique, TAUX_FRAIS_RETRAIT_DEFAUT);
  const montantValide =
    montantNumerique >= SEUIL_RETRAIT_FCFA && totalDebite > 0 && totalDebite <= soldeMax;

  const messageErreurMontant = (() => {
    if (!soldeCouvreSeuilMin) {
      const fraisMin = calculerFraisRetraitEstimes(SEUIL_RETRAIT_FCFA, TAUX_FRAIS_RETRAIT_DEFAUT);
      return `Solde insuffisant : au moins ${SEUIL_SOLDE_RETRAIT_MIN_FCFA.toLocaleString('fr-FR')} FCFA requis (${SEUIL_RETRAIT_FCFA.toLocaleString('fr-FR')} FCFA net + ${fraisMin.toLocaleString('fr-FR')} FCFA de frais estimés).`;
    }
    if (montantTexte.length === 0) return null;
    if (montantNumerique < SEUIL_RETRAIT_FCFA) {
      return `Le montant net minimum est de ${SEUIL_RETRAIT_FCFA.toLocaleString('fr-FR')} FCFA (+ frais estimés à votre charge).`;
    }
    if (totalDebite > soldeMax) {
      return `Solde insuffisant : ${totalDebite.toLocaleString('fr-FR')} FCFA requis (${montantNumerique.toLocaleString('fr-FR')} FCFA net + ${fraisEstimes.toLocaleString('fr-FR')} FCFA de frais). Max net retirable : ${montantNetMax.toLocaleString('fr-FR')} FCFA.`;
    }
    return null;
  })();

  const confirmer = async () => {
    // Verrou synchrone anti-double-clic (immédiat, avant tout re-render React)
    if (enCoursRef.current || enCours) return;
    if (!soldeCouvreSeuilMin) {
      afficherToast(
        `Un solde minimum de ${SEUIL_SOLDE_RETRAIT_MIN_FCFA.toLocaleString('fr-FR')} FCFA est requis (${SEUIL_RETRAIT_FCFA.toLocaleString('fr-FR')} FCFA net + frais estimés).`,
        'Solde insuffisant',
        'erreur'
      );
      return;
    }
    if (montantNumerique < SEUIL_RETRAIT_FCFA) {
      afficherToast(
        `Le montant net minimum de retrait est de ${SEUIL_RETRAIT_FCFA.toLocaleString('fr-FR')} FCFA (+ frais estimés).`,
        'Seuil minimum',
        'erreur'
      );
      return;
    }
    if (totalDebite > soldeMax) {
      afficherToast(
        `Votre solde (${soldeMax.toLocaleString('fr-FR')} FCFA) doit couvrir ${montantNumerique.toLocaleString('fr-FR')} FCFA net + ${fraisEstimes.toLocaleString('fr-FR')} FCFA de frais estimés (${totalDebite.toLocaleString('fr-FR')} FCFA).`,
        'Solde insuffisant',
        'erreur'
      );
      return;
    }
    if (telephone.replace(/\D/g, '').length < 8) {
      afficherToast('Saisissez le numéro Mobile Money de réception.', 'Numéro requis', 'erreur');
      return;
    }

    enCoursRef.current = true;
    setEnCours(true);
    try {
      const res = await demanderRetraitPosteur({
        montant: montantNumerique,
        operateur,
        telephone,
        idempotencyKey: cleRef.current,
      });
      setTelephone('');

      if (res.success) {
        afficherToast(
          res.message || `${montantNumerique.toLocaleString('fr-FR')} FCFA net envoyés sur votre compte Mobile Money.`,
          res.statut === 'en_traitement' ? 'Virement en cours ⏳' : 'Retrait effectué 💸',
          'succes'
        );
        onRetraitTermine();
        onClose();
      } else {
        // Ne régénérer la clé d'idempotence QUE sur rejet métier définitif confirmé
        // (jamais sur timeout ou erreur réseau afin d'empêcher tout double débit au retry).
        if (res.rejetDefinitif) {
          cleRef.current = genererCleIdempotenceRetrait();
        }
        afficherToast(res.message, 'Retrait impossible', 'erreur');
        onRetraitTermine();
      }
    } finally {
      enCoursRef.current = false;
      setEnCours(false);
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
            <Text style={styles.label}>Montant net souhaité (min. 5 000 FCFA)</Text>
            <TouchableOpacity
              onPress={() => {
                if (montantNetMax >= SEUIL_RETRAIT_FCFA) {
                  setMontantTexte(String(montantNetMax));
                }
              }}
              disabled={enCours || !soldeCouvreSeuilMin}
              style={[styles.toutBtn, !soldeCouvreSeuilMin && { opacity: 0.45 }]}
            >
              <Text style={styles.toutBtnTxt}>Tout retirer</Text>
            </TouchableOpacity>
          </View>

          <View style={[styles.inputRow, Boolean(messageErreurMontant) && { borderColor: '#EF4444' }]}>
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
            <Text style={styles.deviseTxt}>FCFA net</Text>
          </View>

          <View style={styles.recapBox}>
            <View style={styles.recapLigne}>
              <Text style={styles.recapLabel}>Montant net reçu</Text>
              <Text style={styles.recapVal}>{montantNumerique.toLocaleString('fr-FR')} FCFA</Text>
            </View>
            <View style={styles.recapLigne}>
              <Text style={styles.recapLabel}>Frais estimés (à votre charge · 1,5 %)</Text>
              <Text style={styles.recapVal}>{fraisEstimes.toLocaleString('fr-FR')} FCFA</Text>
            </View>
            <View style={[styles.recapLigne, styles.recapTotalLigne]}>
              <Text style={styles.recapTotalLabel}>Total débité du solde</Text>
              <Text style={[styles.recapTotalVal, totalDebite > soldeMax && { color: '#EF4444' }]}>
                {totalDebite.toLocaleString('fr-FR')} FCFA
              </Text>
            </View>
          </View>

          {messageErreurMontant && (
            <Text style={styles.errTxt}>{messageErreurMontant}</Text>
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

          <Text style={styles.note}>
            🔒 Seuil : 5 000 FCFA net + frais estimés à la charge du posteur. Votre numéro n'est jamais enregistré.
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
              disabled={!montantValide || enCours}
              activeOpacity={0.85}
            >
              <Ionicons name="cash-outline" size={18} color="#FFFFFF" style={{ marginRight: 8 }} />
              <Text style={styles.btnTxt}>
                {montantValide
                  ? `Retirer ${montantNumerique.toLocaleString('fr-FR')} FCFA net (débit ${totalDebite.toLocaleString('fr-FR')} F)`
                  : 'Retirer mes gains'}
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
    recapBox: { borderRadius: 12, backgroundColor: c.fond, borderWidth: 1, borderColor: c.bordure, paddingHorizontal: 12, paddingVertical: 8, gap: 4 },
    recapLigne: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
    recapLabel: { fontSize: 11.5, color: c.texteSecondaire, fontWeight: '600' },
    recapVal: { fontSize: 12, color: c.texte, fontWeight: '700' },
    recapTotalLigne: { borderTopWidth: 1, borderTopColor: c.bordure, paddingTop: 5, marginTop: 2 },
    recapTotalLabel: { fontSize: 12, color: c.texte, fontWeight: '800' },
    recapTotalVal: { fontSize: 13, color: '#10B981', fontWeight: '900' },
    errTxt: { fontSize: 11.5, color: '#EF4444', fontWeight: '700', marginTop: -2 },
    grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, justifyContent: 'space-between' },
    opBtn: { width: '48%', borderWidth: 1.8, borderRadius: 14, paddingVertical: 10, alignItems: 'center', gap: 2 },
    opLabel: { fontSize: 12, fontWeight: '800' },
    inputRow: { flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1.5, borderColor: c.bordure, borderRadius: 14, paddingHorizontal: 12, paddingVertical: Platform.OS === 'ios' ? 12 : 7, backgroundColor: c.fond },
    input: { flex: 1, fontSize: 14.5, fontWeight: '800', color: c.texte, padding: 0 },
    note: { fontSize: 11, color: c.texteSecondaire },
    btn: { flexDirection: 'row', backgroundColor: '#10B981', borderRadius: 16, paddingVertical: 14, alignItems: 'center', justifyContent: 'center', marginTop: 4 },
    btnTxt: { color: '#FFFFFF', fontWeight: '800', fontSize: 14 },
    loading: { alignItems: 'center', gap: 8, paddingVertical: 12 },
    loadingTxt: { fontSize: 12, color: c.texteSecondaire, textAlign: 'center' },
  });

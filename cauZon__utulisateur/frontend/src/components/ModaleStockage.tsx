import React, { useState, useEffect, useRef } from 'react';
import {
  StyleSheet,
  Text,
  View,
  Modal,
  TouchableOpacity,
  ActivityIndicator,
  Platform,
  TextInput,
  Linking,
} from 'react-native';
import { Ionicons } from './AppIcon';
import ConteneurClavierAdaptatif from './ConteneurClavierAdaptatif';
import { WebView } from 'react-native-webview';
import { useApp } from '../store/ContexteApp';
import ModaleConnexionRequise from './ModaleConnexionRequise';
import {
  initierPaiementFeexPay,
  attendreConfirmationPaiement,
  verifierStatutPaiementIntent,
  confirmerPaiementVirtuel,
  refuserPaiementVirtuel,
  TARIFS_OFFICIELS_FCFA,
  FeexPayOperateur,
} from '../services/payment/feexpay';
import { verifierEligibiliteAchat } from '../services/servicePaiement';

interface StorageModalProps {
  visible: boolean;
  onClose: () => void;
  onSuccess: () => void;
}

const OPERATEURS: { id: FeexPayOperateur; label: string; emoji: string; couleur: string }[] = [
  { id: 'WAVE_CI', label: 'Wave CI', emoji: '🌊', couleur: '#1DC3EB' },
  { id: 'MTN_CI', label: 'MTN CI', emoji: '💛', couleur: '#D97706' },
  { id: 'ORANGE_CI', label: 'Orange CI', emoji: '🟠', couleur: '#EA580C' },
  { id: 'MOOV_CI', label: 'Moov CI', emoji: '🔵', couleur: '#0284C7' },
];

export default function ModaleStockage({ visible, onClose, onSuccess }: StorageModalProps) {
  const {
    couleurs,
    utilisateur,
    estConnecteGoogle,
    limiteStockage,
    afficherToast,
    rafraichirDroitsUtilisateur,
  } = useApp();
  const styles = getStyles(couleurs);

  const limiteActuelle = limiteStockage || 21;
  const nouvelleLimite = limiteActuelle + 21;

  const [etape, setEtape] = useState<'offre' | 'operateur' | 'checkout' | 'virtual_checkout' | 'erreur_reseau'>('offre');
  const [messageErreurReseau, setMessageErreurReseau] = useState('');
  const [dernierOperateur, setDernierOperateur] = useState<FeexPayOperateur>('WEB');
  const [telephone, setTelephone] = useState('');
  const [chargement, setChargement] = useState(false);
  const [checkoutUrl, setCheckoutUrl] = useState<string | null>(null);
  const [intentId, setIntentId] = useState<string | null>(null);
  const [modaleGatingVisible, setModaleGatingVisible] = useState(false);
  const cancelWaitRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!visible) {
      cancelWaitRef.current?.();
      cancelWaitRef.current = null;
      setEtape('offre');
      setTelephone('');
      setCheckoutUrl(null);
      setIntentId(null);
      setChargement(false);
      setMessageErreurReseau('');
    }
  }, [visible]);

  const fermer = () => {
    cancelWaitRef.current?.();
    cancelWaitRef.current = null;
    setTelephone('');
    onClose();
  };

  const ouvrirOperateurs = async () => {
    const eligible = await verifierEligibiliteAchat({
      utilisateur,
      estConnecteGoogle,
      afficherToast,
      onDeclencherAuth: () => setModaleGatingVisible(true),
      motif: 'extension',
    });
    if (eligible) setEtape('operateur');
  };

  const lancerCheckout = async (operateur: FeexPayOperateur) => {
    if (chargement) return;
    setDernierOperateur(operateur);
    setChargement(true);
    const res = await initierPaiementFeexPay({
      type_operation: 'extension_lambda',
      operateur,
      phone: telephone,
    });
    setTelephone('');

    const estModeVirtuel = res.mode === 'virtual_test';

    if (!res.success || !res.intent_id || (!estModeVirtuel && !res.checkout_url)) {
      setChargement(false);
      if (res.code === 'NETWORK_OFFLINE') {
        setMessageErreurReseau(res.message || 'Connexion insuffisante pour finaliser le paiement.');
        setEtape('erreur_reseau');
        return;
      }
      afficherToast(res.message || "Impossible de lancer l'extension de bibliothèque.", 'Erreur', 'erreur');
      return;
    }

    setIntentId(res.intent_id);

    if (estModeVirtuel) {
      setCheckoutUrl(null);
      setEtape('virtual_checkout');
      setChargement(false);
      return;
    }

    setCheckoutUrl(res.checkout_url || null);
    setEtape('checkout');
    setChargement(false);

    if (Platform.OS === 'web' && res.checkout_url) {
      Linking.openURL(res.checkout_url).catch(() => {});
    }

    cancelWaitRef.current?.();
    const { promise, cancel } = attendreConfirmationPaiement(res.intent_id);
    cancelWaitRef.current = cancel;

    const statut = await promise;
    if (statut.confirmed) {
      await rafraichirDroitsUtilisateur();
      afficherToast(
        `Capacité étendue ! Votre bibliothèque passe désormais à ${nouvelleLimite} documents.`,
        'Extension activée 📁',
        'succes'
      );
      onSuccess();
      fermer();
    } else if (statut.statut === 'network_error') {
      setMessageErreurReseau(statut.message);
      setEtape('erreur_reseau');
    } else if (statut.statut === 'failed') {
      afficherToast(statut.message, 'Paiement non validé', 'erreur');
      setEtape('operateur');
    }
  };

  const validerVirtuel = async () => {
    if (!intentId || chargement) return;
    setChargement(true);
    const res = await confirmerPaiementVirtuel(intentId);
    setChargement(false);

    if (res.success && res.confirmed) {
      await rafraichirDroitsUtilisateur();
      afficherToast(
        `Capacité étendue ! Votre bibliothèque passe désormais à ${nouvelleLimite} documents.`,
        'Extension activée 📁',
        'succes'
      );
      onSuccess();
      fermer();
    } else if (res.statut === 'network_error') {
      setMessageErreurReseau(res.message);
      setEtape('erreur_reseau');
    } else {
      afficherToast(res.message, 'Paiement non validé', 'erreur');
    }
  };

  const simulerRefus = async () => {
    if (!intentId || chargement) return;
    setChargement(true);
    const res = await refuserPaiementVirtuel(intentId);
    setChargement(false);
    setIntentId(null);
    afficherToast(res.message, 'Paiement refusé', 'erreur');
    setEtape('operateur');
  };

  const verifierManuellement = async () => {
    if (!intentId) return;
    setChargement(true);
    const res = await verifierStatutPaiementIntent(intentId);
    setChargement(false);
    if (res.confirmed) {
      cancelWaitRef.current?.();
      await rafraichirDroitsUtilisateur();
      afficherToast(`Votre capacité passe à ${nouvelleLimite} documents !`, 'Extension activée 📁', 'succes');
      onSuccess();
      fermer();
    } else if (res.statut === 'network_error') {
      setMessageErreurReseau(res.message);
      setEtape('erreur_reseau');
    } else {
      afficherToast(res.message, 'Statut du paiement', res.statut === 'failed' ? 'erreur' : 'info');
    }
  };

  return (
    <>
      <Modal visible={visible} transparent animationType="fade" onRequestClose={fermer}>
        <ConteneurClavierAdaptatif style={styles.overlay}>
          <View style={styles.card}>
            <View style={styles.header}>
              <Text style={styles.title}>
                {etape === 'erreur_reseau'
                  ? 'Connexion insuffisante'
                  : etape === 'virtual_checkout'
                  ? 'Validation virtuelle (Test)'
                  : etape === 'checkout'
                  ? 'Validation du paiement'
                  : etape === 'operateur'
                  ? 'Mode de paiement'
                  : 'Agrandir ma bibliothèque'}
              </Text>
              <TouchableOpacity onPress={etape === 'operateur' ? () => setEtape('offre') : fermer} style={{ padding: 6 }}>
                <Ionicons name={etape === 'operateur' ? 'arrow-back' : 'close'} size={22} color={couleurs.texte} />
              </TouchableOpacity>
            </View>

            {etape === 'erreur_reseau' ? (
              <View style={styles.waitBox}>
                <Ionicons name="cloud-offline-outline" size={38} color="#EF4444" />
                <Text style={styles.waitTitle}>Connexion interrompue</Text>
                <Text style={styles.waitDesc}>
                  {messageErreurReseau ||
                    "Connexion insuffisante pour finaliser le paiement. Aucune extension n'a été activée sans confirmation réelle."}
                </Text>
                <TouchableOpacity
                  style={[styles.btn, { width: '100%' }]}
                  onPress={intentId ? verifierManuellement : () => lancerCheckout(dernierOperateur)}
                  disabled={chargement}
                >
                  {chargement ? <ActivityIndicator color="#FFFFFF" /> : <Text style={styles.btnTxt}>Réessayer</Text>}
                </TouchableOpacity>
              </View>
            ) : etape === 'virtual_checkout' ? (
              <View style={styles.waitBox}>
                <View style={styles.virtualBadge}>
                  <Ionicons name="flask-outline" size={14} color="#B45309" />
                  <Text style={styles.virtualBadgeTxt}>MODE TEST VIRTUEL · AUCUN DÉBIT RÉEL</Text>
                </View>
                <Text style={styles.virtualAmount}>1 500 FCFA</Text>
                <Text style={styles.waitDesc}>
                  Extension Bibliothèque (+21 documents, total {nouvelleLimite}) · Opérateur : {dernierOperateur}
                </Text>
                <TouchableOpacity
                  style={[styles.btn, { width: '100%', backgroundColor: '#10B981' }]}
                  onPress={validerVirtuel}
                  disabled={chargement}
                >
                  {chargement ? (
                    <ActivityIndicator color="#FFFFFF" />
                  ) : (
                    <>
                      <Ionicons name="checkmark-circle" size={18} color="#FFFFFF" />
                      <Text style={styles.btnTxt}>Confirmer le paiement virtuel</Text>
                    </>
                  )}
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.dangerBtn, { width: '100%' }]}
                  onPress={simulerRefus}
                  disabled={chargement}
                >
                  <Ionicons name="close-circle-outline" size={18} color="#DC2626" />
                  <Text style={styles.dangerBtnTxt}>Simuler un refus / échec</Text>
                </TouchableOpacity>
              </View>
            ) : etape === 'checkout' && checkoutUrl ? (
              Platform.OS === 'web' ? (
                <View style={styles.waitBox}>
                  <ActivityIndicator size="large" color={couleurs.primaire} />
                  <Text style={styles.waitTitle}>Validation du paiement en cours…</Text>
                  <Text style={styles.waitDesc}>
                    Votre capacité de bibliothèque passera automatiquement à {nouvelleLimite} documents dès confirmation.
                  </Text>
                  <TouchableOpacity style={styles.secBtn} onPress={() => Linking.openURL(checkoutUrl)}>
                    <Text style={styles.secBtnTxt}>Rouvrir la fenêtre de paiement</Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={styles.btn} onPress={verifierManuellement} disabled={chargement}>
                    {chargement ? <ActivityIndicator color="#FFFFFF" /> : <Text style={styles.btnTxt}>Vérifier mon paiement</Text>}
                  </TouchableOpacity>
                </View>
              ) : (
                <View style={{ height: 460, borderRadius: 14, overflow: 'hidden' }}>
                  <WebView source={{ uri: checkoutUrl }} javaScriptEnabled domStorageEnabled startInLoadingState />
                  <TouchableOpacity style={[styles.btn, { marginTop: 10 }]} onPress={verifierManuellement}>
                    <Text style={styles.btnTxt}>Vérifier mon paiement</Text>
                  </TouchableOpacity>
                </View>
              )
            ) : etape === 'operateur' ? (
              <View style={{ gap: 12 }}>
                <Text style={styles.smallLabel}>Numéro Mobile Money (utilisé uniquement pour cette transaction)</Text>
                <View style={styles.inputRow}>
                  <Ionicons name="phone-portrait-outline" size={18} color={couleurs.primaire} />
                  <TextInput
                    style={styles.input}
                    value={telephone}
                    onChangeText={setTelephone}
                    placeholder="Ex: 0701020304 (optionnel)"
                    placeholderTextColor={couleurs.texteSecondaire}
                    keyboardType="phone-pad"
                    autoComplete="off"
                  />
                </View>
                <View style={styles.grid}>
                  {OPERATEURS.map((op) => (
                    <TouchableOpacity
                      key={op.id}
                      style={[styles.opBtn, { borderColor: op.couleur }]}
                      onPress={() => lancerCheckout(op.id)}
                      disabled={chargement}
                    >
                      <Text style={{ fontSize: 20 }}>{op.emoji}</Text>
                      <Text style={[styles.opTxt, { color: op.couleur }]}>{op.label}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
                <TouchableOpacity style={styles.secBtn} onPress={() => lancerCheckout('WEB')} disabled={chargement}>
                  {chargement ? <ActivityIndicator color={couleurs.primaire} /> : <Text style={styles.secBtnTxt}>🌐 Paiement Web & Carte Bancaire</Text>}
                </TouchableOpacity>
              </View>
            ) : (
              <View style={{ gap: 14 }}>
                <View style={styles.offreBox}>
                  <Ionicons name="folder-open" size={28} color="#10B981" />
                  <View style={{ flex: 1 }}>
                    <Text style={styles.offreTitle}>+21 documents en bibliothèque</Text>
                    <Text style={styles.offreDesc}>
                      Votre capacité passe de {limiteActuelle} à {nouvelleLimite} documents (achats permanents, VIP et imports personnels). Cumulable à vie.
                    </Text>
                  </View>
                  <Text style={styles.offrePrice}>{TARIFS_OFFICIELS_FCFA.extension_lambda.toLocaleString('fr-FR')} F</Text>
                </View>

                <TouchableOpacity style={styles.btn} onPress={ouvrirOperateurs}>
                  <Ionicons name="card-outline" size={18} color="#FFFFFF" />
                  <Text style={styles.btnTxt}>Payer 1 500 FCFA</Text>
                </TouchableOpacity>

                <Text style={styles.note}>🔒 Paiement unique, cumulable et sécurisé via Mobile Money.</Text>
              </View>
            )}
          </View>
        </ConteneurClavierAdaptatif>
      </Modal>

      <ModaleConnexionRequise
        visible={modaleGatingVisible}
        motif="extension"
        onClose={() => setModaleGatingVisible(false)}
        onAuthSuccess={() => setModaleGatingVisible(false)}
      />
    </>
  );
}

const getStyles = (c: any) =>
  StyleSheet.create({
    overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.65)', justifyContent: 'center', alignItems: 'center', padding: 16 },
    card: { width: '100%', maxWidth: 440, backgroundColor: c.fondCarte, borderRadius: 24, padding: 18, borderWidth: 1, borderColor: c.bordure },
    header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 },
    title: { fontSize: 17, fontWeight: '900', color: c.texte },
    offreBox: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, borderRadius: 16, borderWidth: 1.5, borderColor: '#10B981', backgroundColor: 'rgba(16,185,129,0.08)' },
    offreTitle: { fontSize: 14, fontWeight: '800', color: c.texte },
    offreDesc: { fontSize: 12, color: c.texteSecondaire, marginTop: 3, lineHeight: 17 },
    offrePrice: { fontSize: 16, fontWeight: '900', color: '#10B981' },
    smallLabel: { fontSize: 11.5, color: c.texteSecondaire },
    inputRow: { flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1.5, borderColor: c.bordure, borderRadius: 14, paddingHorizontal: 12, paddingVertical: Platform.OS === 'ios' ? 12 : 8, backgroundColor: c.fond },
    input: { flex: 1, fontSize: 14, fontWeight: '700', color: c.texte, padding: 0 },
    grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, justifyContent: 'space-between' },
    opBtn: { width: '48%', borderWidth: 1.8, borderRadius: 14, paddingVertical: 12, alignItems: 'center', gap: 4 },
    opTxt: { fontSize: 13, fontWeight: '800' },
    btn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, backgroundColor: c.primaire, paddingVertical: 14, borderRadius: 14 },
    btnTxt: { color: '#FFFFFF', fontSize: 14, fontWeight: '800' },
    secBtn: { alignItems: 'center', justifyContent: 'center', paddingVertical: 12, borderRadius: 14, borderWidth: 1.5, borderColor: c.bordure },
    secBtnTxt: { color: c.texte, fontSize: 13, fontWeight: '700' },
    dangerBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingVertical: 12, borderRadius: 14, borderWidth: 1.5, borderColor: 'rgba(220,38,38,0.45)', backgroundColor: 'rgba(220,38,38,0.08)' },
    dangerBtnTxt: { color: '#DC2626', fontSize: 13.5, fontWeight: '800' },
    virtualBadge: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 5, borderRadius: 20, backgroundColor: 'rgba(245,158,11,0.16)', borderWidth: 1, borderColor: 'rgba(245,158,11,0.45)' },
    virtualBadgeTxt: { fontSize: 11, fontWeight: '800', color: '#B45309', letterSpacing: 0.3 },
    virtualAmount: { fontSize: 28, fontWeight: '900', color: c.texte },
    note: { fontSize: 11, color: c.texteSecondaire, textAlign: 'center' },
    waitBox: { alignItems: 'center', paddingVertical: 18, gap: 12 },
    waitTitle: { fontSize: 15, fontWeight: '800', color: c.texte },
    waitDesc: { fontSize: 12.5, color: c.texteSecondaire, textAlign: 'center', lineHeight: 18 },
  });

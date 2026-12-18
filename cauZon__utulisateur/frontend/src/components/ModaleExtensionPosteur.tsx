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
  Linking,
} from 'react-native';
import { WebView } from 'react-native-webview';
import { Ionicons } from './AppIcon';
import ConteneurClavierAdaptatif from './ConteneurClavierAdaptatif';
import { useApp } from '../store/ContexteApp';
import ModaleConnexionRequise from './ModaleConnexionRequise';
import {
  initierPaiementFeexPay,
  attendreConfirmationPaiement,
  verifierStatutPaiementIntent,
  confirmerPaiementVirtuel,
  refuserPaiementVirtuel,
  FeexPayOperateur,
} from '../services/payment/feexpay';
import { verifierEligibiliteAchat } from '../services/servicePaiement';
import {
  EXTENSION_POSTEUR_MO,
  PRIX_EXTENSION_POSTEUR_FCFA,
} from '../services/serviceEspacePosteur';

interface Props {
  visible: boolean;
  quotaActuelMo: number;
  onClose: () => void;
  onPaiementTermine: () => void;
}

const OPERATEURS: { id: FeexPayOperateur; label: string; emoji: string; couleur: string }[] = [
  { id: 'WAVE_CI', label: 'Wave CI', emoji: '🌊', couleur: '#1DC3EB' },
  { id: 'MTN_CI', label: 'MTN CI', emoji: '💛', couleur: '#D97706' },
  { id: 'ORANGE_CI', label: 'Orange CI', emoji: '🟠', couleur: '#EA580C' },
  { id: 'MOOV_CI', label: 'Moov CI', emoji: '🔵', couleur: '#0284C7' },
];

export default function ModaleExtensionPosteur({ visible, quotaActuelMo, onClose, onPaiementTermine }: Props) {
  const { couleurs, utilisateur, estConnecteGoogle, afficherToast } = useApp();
  const styles = getStyles(couleurs);

  const [etape, setEtape] = useState<'offre' | 'operateur' | 'checkout' | 'virtual_checkout' | 'erreur_reseau'>('offre');
  const [messageErreurReseau, setMessageErreurReseau] = useState('');
  const [dernierOperateur, setDernierOperateur] = useState<FeexPayOperateur>('WEB');
  const [modaleConnexionVisible, setModaleConnexionVisible] = useState(false);
  const [telephone, setTelephone] = useState('');
  const [chargement, setChargement] = useState(false);
  const [checkoutUrl, setCheckoutUrl] = useState<string | null>(null);
  const [intentId, setIntentId] = useState<string | null>(null);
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

  const lancer = async () => {
    const ok = await verifierEligibiliteAchat({
      utilisateur,
      estConnecteGoogle,
      afficherToast,
      onDeclencherAuth: () => setModaleConnexionVisible(true),
      motif: 'extension',
    });
    if (ok) setEtape('operateur');
  };

  const choisir = async (op: FeexPayOperateur) => {
    if (chargement) return;
    setDernierOperateur(op);
    setChargement(true);
    const res = await initierPaiementFeexPay({
      type_operation: 'extension_posteur',
      operateur: op,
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
      afficherToast(res.message || "Impossible de lancer l'extension posteur.", 'Erreur', 'erreur');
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
      afficherToast(
        `Votre espace posteur passe à ${quotaActuelMo + EXTENSION_POSTEUR_MO} Mo !`,
        'Extension validée 🚀',
        'succes'
      );
      onPaiementTermine();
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
      afficherToast(
        `Votre espace posteur passe à ${quotaActuelMo + EXTENSION_POSTEUR_MO} Mo !`,
        'Extension validée 🚀',
        'succes'
      );
      onPaiementTermine();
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
      afficherToast(
        `Votre espace posteur passe à ${quotaActuelMo + EXTENSION_POSTEUR_MO} Mo !`,
        'Extension validée 🚀',
        'succes'
      );
      onPaiementTermine();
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
          <View style={styles.container}>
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
                  : 'Étendre mon espace posteur'}
              </Text>
              <TouchableOpacity onPress={etape === 'operateur' ? () => setEtape('offre') : fermer} style={styles.closeBtn}>
                <Ionicons name={etape === 'operateur' ? 'arrow-back' : 'close'} size={22} color={couleurs.texte} />
              </TouchableOpacity>
            </View>

            {etape === 'erreur_reseau' ? (
              <View style={styles.waitBox}>
                <Ionicons name="cloud-offline-outline" size={38} color="#EF4444" />
                <Text style={styles.waitTitle}>Connexion interrompue</Text>
                <Text style={styles.waitDesc}>
                  {messageErreurReseau ||
                    "Connexion insuffisante pour finaliser le paiement. Aucun espace n'a été activé sans confirmation réelle."}
                </Text>
                <TouchableOpacity
                  style={styles.payBtn}
                  onPress={intentId ? verifierManuellement : () => choisir(dernierOperateur)}
                  disabled={chargement}
                >
                  {chargement ? <ActivityIndicator color="#FFFFFF" /> : <Text style={styles.payTxt}>Réessayer</Text>}
                </TouchableOpacity>
              </View>
            ) : etape === 'virtual_checkout' ? (
              <View style={styles.waitBox}>
                <View style={styles.virtualBadge}>
                  <Ionicons name="flask-outline" size={14} color="#B45309" />
                  <Text style={styles.virtualBadgeTxt}>MODE TEST VIRTUEL · AUCUN DÉBIT RÉEL</Text>
                </View>
                <Text style={styles.virtualAmount}>
                  {PRIX_EXTENSION_POSTEUR_FCFA.toLocaleString('fr-FR')} FCFA
                </Text>
                <Text style={styles.waitDesc}>
                  Extension Espace Posteur (+{EXTENSION_POSTEUR_MO} Mo, total {quotaActuelMo + EXTENSION_POSTEUR_MO} Mo) · Opérateur : {dernierOperateur}
                </Text>
                <TouchableOpacity
                  style={[styles.payBtn, { width: '100%', backgroundColor: '#10B981', gap: 8 }]}
                  onPress={validerVirtuel}
                  disabled={chargement}
                >
                  {chargement ? (
                    <ActivityIndicator color="#FFFFFF" />
                  ) : (
                    <>
                      <Ionicons name="checkmark-circle" size={18} color="#FFFFFF" />
                      <Text style={styles.payTxt}>Confirmer le paiement virtuel</Text>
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
                    Votre capacité de publication passera automatiquement à {quotaActuelMo + EXTENSION_POSTEUR_MO} Mo dès confirmation.
                  </Text>
                  <TouchableOpacity style={styles.universelBtn} onPress={() => Linking.openURL(checkoutUrl)}>
                    <Text style={styles.universelTxt}>Rouvrir la fenêtre de paiement</Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={styles.payBtn} onPress={verifierManuellement} disabled={chargement}>
                    {chargement ? <ActivityIndicator color="#FFFFFF" /> : <Text style={styles.payTxt}>Vérifier mon paiement</Text>}
                  </TouchableOpacity>
                </View>
              ) : (
                <View style={styles.webviewBox}>
                  <WebView source={{ uri: checkoutUrl }} javaScriptEnabled domStorageEnabled startInLoadingState />
                  <TouchableOpacity style={[styles.payBtn, { marginTop: 10 }]} onPress={verifierManuellement}>
                    <Text style={styles.payTxt}>Vérifier mon paiement</Text>
                  </TouchableOpacity>
                </View>
              )
            ) : etape === 'operateur' ? (
              <View style={styles.body}>
                <Text style={styles.label}>Numéro Mobile Money (utilisé uniquement pour cette transaction)</Text>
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
                      onPress={() => choisir(op.id)}
                      disabled={chargement}
                    >
                      <Text style={{ fontSize: 22 }}>{op.emoji}</Text>
                      <Text style={[styles.opLabel, { color: op.couleur }]}>{op.label}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
                <TouchableOpacity style={styles.universelBtn} onPress={() => choisir('WEB')} disabled={chargement}>
                  {chargement ? (
                    <ActivityIndicator color={couleurs.primaire} />
                  ) : (
                    <Text style={styles.universelTxt}>🌐 Paiement Web & Carte Bancaire</Text>
                  )}
                </TouchableOpacity>
              </View>
            ) : (
              <View style={styles.body}>
                <View style={styles.offre}>
                  <Ionicons name="server" size={28} color="#10B981" />
                  <View style={{ flex: 1 }}>
                    <Text style={styles.offreTitre}>+{EXTENSION_POSTEUR_MO} Mo d'espace de publication</Text>
                    <Text style={styles.offreDesc}>
                      Votre capacité passe de {quotaActuelMo} Mo à {quotaActuelMo + EXTENSION_POSTEUR_MO} Mo (alerte préventive à {quotaActuelMo + EXTENSION_POSTEUR_MO - 20} Mo). Extension cumulable.
                    </Text>
                  </View>
                  <Text style={styles.prix}>{PRIX_EXTENSION_POSTEUR_FCFA.toLocaleString('fr-FR')} F</Text>
                </View>
                <TouchableOpacity style={styles.payBtn} onPress={lancer} activeOpacity={0.85}>
                  <Ionicons name="card" size={18} color="#FFFFFF" style={{ marginRight: 8 }} />
                  <Text style={styles.payTxt}>Payer {PRIX_EXTENSION_POSTEUR_FCFA.toLocaleString('fr-FR')} FCFA</Text>
                </TouchableOpacity>
              </View>
            )}

            <Text style={styles.secure}>🔒 Paiement Mobile Money sécurisé. Aucun numéro n'est conservé.</Text>
          </View>
        </ConteneurClavierAdaptatif>
      </Modal>

      <ModaleConnexionRequise
        visible={modaleConnexionVisible}
        motif="extension"
        onClose={() => setModaleConnexionVisible(false)}
        onAuthSuccess={() => {
          setModaleConnexionVisible(false);
          setEtape('operateur');
        }}
      />
    </>
  );
}

const getStyles = (c: any) =>
  StyleSheet.create({
    overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'center', alignItems: 'center', padding: 16 },
    container: { width: '100%', maxWidth: 440, maxHeight: '90%', backgroundColor: c.fondCarte, borderRadius: 24, padding: 18, borderWidth: 1, borderColor: c.bordure },
    header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 },
    title: { fontSize: 17, fontWeight: '800', color: c.texte },
    closeBtn: { padding: 6 },
    body: { gap: 12 },
    webviewBox: { height: 460, borderRadius: 16, overflow: 'hidden' },
    label: { fontSize: 12, fontWeight: '700', color: c.texteSecondaire },
    inputRow: { flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1.5, borderColor: c.bordure, borderRadius: 14, paddingHorizontal: 12, paddingVertical: Platform.OS === 'ios' ? 12 : 6 },
    input: { flex: 1, fontSize: 14, fontWeight: '700', color: c.texte, padding: 0 },
    grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, justifyContent: 'space-between' },
    opBtn: { width: '48%', borderWidth: 2, borderRadius: 14, paddingVertical: 12, alignItems: 'center', gap: 4 },
    opLabel: { fontSize: 13, fontWeight: '800' },
    universelBtn: { paddingVertical: 12, alignItems: 'center', borderRadius: 14, borderWidth: 1, borderColor: c.bordure, paddingHorizontal: 14 },
    universelTxt: { fontSize: 13, fontWeight: '700', color: c.texte },
    offre: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, borderRadius: 16, borderWidth: 1.5, borderColor: '#10B981', backgroundColor: 'rgba(16,185,129,0.08)' },
    offreTitre: { fontSize: 14, fontWeight: '800', color: c.texte },
    offreDesc: { fontSize: 12, color: c.texteSecondaire, marginTop: 2 },
    prix: { fontSize: 16, fontWeight: '900', color: '#10B981' },
    payBtn: { flexDirection: 'row', backgroundColor: c.primaire, borderRadius: 16, paddingVertical: 14, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16 },
    payTxt: { color: '#FFFFFF', fontWeight: '800', fontSize: 14 },
    dangerBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingVertical: 12, borderRadius: 14, borderWidth: 1.5, borderColor: 'rgba(220,38,38,0.45)', backgroundColor: 'rgba(220,38,38,0.08)' },
    dangerBtnTxt: { color: '#DC2626', fontSize: 13.5, fontWeight: '800' },
    virtualBadge: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 5, borderRadius: 20, backgroundColor: 'rgba(245,158,11,0.16)', borderWidth: 1, borderColor: 'rgba(245,158,11,0.45)' },
    virtualBadgeTxt: { fontSize: 11, fontWeight: '800', color: '#B45309', letterSpacing: 0.3 },
    virtualAmount: { fontSize: 28, fontWeight: '900', color: c.texte },
    secure: { marginTop: 14, fontSize: 11, textAlign: 'center', color: c.texteSecondaire },
    waitBox: { alignItems: 'center', paddingVertical: 16, gap: 12 },
    waitTitle: { fontSize: 15, fontWeight: '800', color: c.texte },
    waitDesc: { fontSize: 12.5, color: c.texteSecondaire, textAlign: 'center', lineHeight: 18 },
  });

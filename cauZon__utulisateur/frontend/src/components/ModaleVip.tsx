import React, { useState, useEffect, useRef } from 'react';
import {
  StyleSheet,
  Text,
  View,
  Modal,
  TouchableOpacity,
  ActivityIndicator,
  ScrollView,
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

interface VipModalProps {
  visible: boolean;
  onClose: () => void;
  onSuccess: () => void;
  motifOuverture?: 'general' | 'import';
}

const OPERATEURS: { id: FeexPayOperateur; label: string; emoji: string; couleur: string }[] = [
  { id: 'WAVE_CI', label: 'Wave CI', emoji: '🌊', couleur: '#1DC3EB' },
  { id: 'MTN_CI', label: 'MTN CI', emoji: '💛', couleur: '#D97706' },
  { id: 'ORANGE_CI', label: 'Orange CI', emoji: '🟠', couleur: '#EA580C' },
  { id: 'MOOV_CI', label: 'Moov CI', emoji: '🔵', couleur: '#0284C7' },
];

export default function ModaleVip({ visible, onClose, onSuccess, motifOuverture = 'general' }: VipModalProps) {
  const {
    couleurs,
    estAbonneVIP,
    dateExpirationAbonnement,
    creditsAbonnementRestants,
    rafraichirDroitsUtilisateur,
    utilisateur,
    estConnecteGoogle,
    afficherToast,
  } = useApp();
  const styles = getStyles(couleurs);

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
      motif: 'vip',
    });
    if (eligible) setEtape('operateur');
  };

  const lancerCheckoutVip = async (operateur: FeexPayOperateur) => {
    if (chargement) return;
    setDernierOperateur(operateur);
    setChargement(true);
    const res = await initierPaiementFeexPay({
      type_operation: 'abonnement_vip',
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
      afficherToast(res.message || "Impossible de lancer l'abonnement VIP.", 'Erreur', 'erreur');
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
        'Votre Pass VIP (30 jours · 10 acquisitions + consultation libre) est actif !',
        'Bienvenue en VIP 👑',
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
        'Votre Pass VIP (30 jours · 10 acquisitions + consultation libre) est actif !',
        'Bienvenue en VIP 👑',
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
      afficherToast('Pass VIP activé avec succès !', 'Succès 👑', 'succes');
      onSuccess();
      fermer();
    } else if (res.statut === 'network_error') {
      setMessageErreurReseau(res.message);
      setEtape('erreur_reseau');
    } else {
      afficherToast(res.message, 'Statut du paiement', res.statut === 'failed' ? 'erreur' : 'info');
    }
  };

  const avantages = [
    {
      icon: 'library-outline',
      title: 'Consultation libre pendant 30 jours',
      desc: 'Parcourez et feuilletez les documents du catalogue sans interruption avant de choisir ceux à acquérir.',
    },
    {
      icon: 'bookmark-outline',
      title: '10 acquisitions incluses par cycle',
      desc: 'Ajoutez jusqu’à 10 documents à votre bibliothèque VIP sans payer 200 FCFA, lisibles avec ou sans connexion.',
    },
    {
      icon: 'cloud-upload-outline',
      title: 'Import de vos PDF personnels',
      desc: 'Importez vos propres PDF dans votre bibliothèque permanente sécurisée (dans la limite de votre capacité).',
    },
  ];

  return (
    <>
      <Modal visible={visible} transparent animationType="slide" onRequestClose={fermer}>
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
                  ? 'Paiement VIP (1 000 F)'
                  : 'Pass VIP cauZon'}
              </Text>
              <TouchableOpacity onPress={etape === 'operateur' ? () => setEtape('offre') : fermer} style={{ padding: 6 }}>
                <Ionicons name={etape === 'operateur' ? 'arrow-back' : 'close'} size={22} color={couleurs.texte} />
              </TouchableOpacity>
            </View>

            <ScrollView contentContainerStyle={{ gap: 12, paddingBottom: 10 }} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
              {etape === 'erreur_reseau' ? (
                <View style={styles.waitBox}>
                  <Ionicons name="cloud-offline-outline" size={38} color="#EF4444" />
                  <Text style={styles.waitTitle}>Connexion interrompue</Text>
                  <Text style={styles.waitDesc}>
                    {messageErreurReseau ||
                      "Connexion insuffisante pour finaliser le paiement. Aucun abonnement n'a été activé sans confirmation réelle."}
                  </Text>
                  <TouchableOpacity
                    style={[styles.btn, { width: '100%' }]}
                    onPress={intentId ? verifierManuellement : () => lancerCheckoutVip(dernierOperateur)}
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
                  <Text style={styles.virtualAmount}>1 000 FCFA</Text>
                  <Text style={styles.waitDesc}>
                    Pass VIP cauZon (30 jours · 10 acquisitions) · Opérateur : {dernierOperateur}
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
                      Finalisez votre paiement de 1 000 FCFA. Votre Pass VIP s'activera automatiquement dès confirmation.
                    </Text>
                    <TouchableOpacity style={styles.secBtn} onPress={() => Linking.openURL(checkoutUrl)}>
                      <Text style={styles.secBtnTxt}>Rouvrir la fenêtre de paiement</Text>
                    </TouchableOpacity>
                    <TouchableOpacity style={styles.btn} onPress={verifierManuellement} disabled={chargement}>
                      {chargement ? <ActivityIndicator color="#FFFFFF" /> : <Text style={styles.btnTxt}>Vérifier mon paiement</Text>}
                    </TouchableOpacity>
                  </View>
                ) : (
                  <View style={{ height: 470, borderRadius: 14, overflow: 'hidden' }}>
                    <WebView source={{ uri: checkoutUrl }} javaScriptEnabled domStorageEnabled startInLoadingState />
                    <TouchableOpacity style={[styles.btn, { marginTop: 10 }]} onPress={verifierManuellement}>
                      <Text style={styles.btnTxt}>Vérifier mon paiement</Text>
                    </TouchableOpacity>
                  </View>
                )
              ) : etape === 'operateur' ? (
                <>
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
                        onPress={() => lancerCheckoutVip(op.id)}
                        disabled={chargement}
                      >
                        <Text style={{ fontSize: 20 }}>{op.emoji}</Text>
                        <Text style={[styles.opTxt, { color: op.couleur }]}>{op.label}</Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                  <TouchableOpacity style={styles.secBtn} onPress={() => lancerCheckoutVip('WEB')} disabled={chargement}>
                    {chargement ? <ActivityIndicator color={couleurs.primaire} /> : <Text style={styles.secBtnTxt}>🌐 Paiement Web & Carte Bancaire</Text>}
                  </TouchableOpacity>
                </>
              ) : (
                <>
                  {motifOuverture === 'import' && !estAbonneVIP && (
                    <View
                      style={{
                        flexDirection: 'row',
                        alignItems: 'flex-start',
                        gap: 8,
                        padding: 12,
                        borderRadius: 12,
                        backgroundColor: 'rgba(217, 119, 6, 0.12)',
                        borderWidth: 1,
                        borderColor: 'rgba(217, 119, 6, 0.35)',
                      }}
                    >
                      <Ionicons name="lock-closed" size={16} color="#D97706" style={{ marginTop: 1 }} />
                      <Text style={{ flex: 1, fontSize: 12, fontWeight: '700', color: couleurs.texte, lineHeight: 17 }}>
                        L'import de PDF personnels est réservé aux abonnés VIP actifs (1 000 FCFA / mois). Activez votre Pass VIP ci-dessous pour débloquer cette fonctionnalité.
                      </Text>
                    </View>
                  )}

                  <View style={styles.heroBox}>
                    <Text style={styles.heroPrice}>{TARIFS_OFFICIELS_FCFA.abonnement_vip.toLocaleString('fr-FR')} FCFA</Text>
                    <Text style={styles.heroPeriod}>pour 30 jours · sans prélèvement automatique</Text>
                    {estAbonneVIP && (
                      <View style={styles.activePill}>
                        <Text style={styles.activePillTxt}>
                          ✓ VIP actif jusqu'au {dateExpirationAbonnement || '—'} · {creditsAbonnementRestants}/10 acquisitions restantes
                        </Text>
                      </View>
                    )}
                  </View>

                  {avantages.map((av) => (
                    <View key={av.title} style={styles.perkRow}>
                      <View style={styles.perkIcon}>
                        <Ionicons name={av.icon as any} size={20} color={couleurs.primaire} />
                      </View>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.perkTitle}>{av.title}</Text>
                        <Text style={styles.perkDesc}>{av.desc}</Text>
                      </View>
                    </View>
                  ))}

                  <TouchableOpacity style={styles.btn} onPress={ouvrirOperateurs}>
                    <Ionicons name="sparkles" size={18} color="#FFFFFF" />
                    <Text style={styles.btnTxt}>
                      {estAbonneVIP ? 'Prolonger (+30 jours cumulés · 1 000 F)' : 'Souscrire au Pass VIP (1 000 FCFA)'}
                    </Text>
                  </TouchableOpacity>
                  <Text style={styles.note}>
                    🔒 Paiement Mobile Money sécurisé. En cas de renouvellement anticipé, vos jours restants et vos documents VIP sont prolongés.
                  </Text>
                </>
              )}
            </ScrollView>
          </View>
        </ConteneurClavierAdaptatif>
      </Modal>

      <ModaleConnexionRequise
        visible={modaleGatingVisible}
        motif="vip"
        onClose={() => setModaleGatingVisible(false)}
        onAuthSuccess={() => setModaleGatingVisible(false)}
      />
    </>
  );
}

const getStyles = (c: any) =>
  StyleSheet.create({
    overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.65)', justifyContent: 'flex-end' },
    card: { backgroundColor: c.fondCarte, borderTopLeftRadius: 26, borderTopRightRadius: 26, padding: 20, maxHeight: '92%', borderWidth: 1, borderColor: c.bordure },
    header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 },
    title: { fontSize: 18, fontWeight: '900', color: c.texte },
    heroBox: { backgroundColor: '#6B1124', borderRadius: 18, padding: 18, alignItems: 'center', gap: 4 },
    heroPrice: { fontSize: 28, fontWeight: '900', color: '#FAF6EB' },
    heroPeriod: { fontSize: 12, color: 'rgba(250,246,235,0.85)', fontWeight: '600' },
    activePill: { marginTop: 8, backgroundColor: 'rgba(16,185,129,0.22)', paddingHorizontal: 10, paddingVertical: 5, borderRadius: 12 },
    activePillTxt: { fontSize: 11.5, color: '#D1FAE5', fontWeight: '700', textAlign: 'center' },
    perkRow: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12, borderRadius: 14, backgroundColor: c.fond, borderWidth: 1, borderColor: c.bordure },
    perkIcon: { width: 38, height: 38, borderRadius: 12, backgroundColor: 'rgba(127,1,31,0.1)', alignItems: 'center', justifyContent: 'center' },
    perkTitle: { fontSize: 13.5, fontWeight: '800', color: c.texte },
    perkDesc: { fontSize: 12, color: c.texteSecondaire, marginTop: 2, lineHeight: 16 },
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
    note: { fontSize: 11, color: c.texteSecondaire, textAlign: 'center', lineHeight: 16 },
    waitBox: { alignItems: 'center', paddingVertical: 20, gap: 12 },
    waitTitle: { fontSize: 15, fontWeight: '800', color: c.texte },
    waitDesc: { fontSize: 12.5, color: c.texteSecondaire, textAlign: 'center', lineHeight: 18 },
  });

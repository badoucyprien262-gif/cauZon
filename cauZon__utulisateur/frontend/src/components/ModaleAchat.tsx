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
  ScrollView,
} from 'react-native';
import { Ionicons } from './AppIcon';
import ConteneurClavierAdaptatif from './ConteneurClavierAdaptatif';
import { WebView } from 'react-native-webview';
import { useApp } from '../store/ContexteApp';
import ModaleConnexionRequise, { MotifGating } from './ModaleConnexionRequise';
import { acquerirDocumentVIP, retirerDocumentDuCacheAccueil } from '../services/serviceDocument';
import { supabase } from '../lib/supabase';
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

export interface LotDocumentAchat {
  id: string;
  titre: string;
  prix?: number;
}

interface PurchaseModalProps {
  visible: boolean;
  onClose: () => void;
  onSuccess: (mode?: 'permanent' | 'vip') => void;
  documentTitle: string;
  documentId: string;
  documentPrix?: number;
  documentAuthorId?: string | null;
  forcerAchatPermanent?: boolean;
  onOuvrirExtensionStockage?: () => void;
  /** Optionnel : mode achat groupé (N x 200 FCFA) */
  documentsLot?: LotDocumentAchat[];
  /** Optionnel : mode achat d'un résultat d'examen temporaire (200 FCFA, hors bibliothèque) */
  resultatExamen?: {
    entryId: string;
    titre: string;
    prix: number;
    authorId?: string | null;
  };
}

const OPERATEURS: { id: FeexPayOperateur; label: string; emoji: string; couleur: string }[] = [
  { id: 'WAVE_CI', label: 'Wave CI', emoji: '🌊', couleur: '#1DC3EB' },
  { id: 'MTN_CI', label: 'MTN CI', emoji: '💛', couleur: '#D97706' },
  { id: 'ORANGE_CI', label: 'Orange CI', emoji: '🟠', couleur: '#EA580C' },
  { id: 'MOOV_CI', label: 'Moov CI', emoji: '🔵', couleur: '#0284C7' },
];

export default function ModaleAchat({
  visible,
  onClose,
  onSuccess,
  documentTitle,
  documentId,
  documentPrix,
  documentAuthorId,
  forcerAchatPermanent = false,
  onOuvrirExtensionStockage,
  documentsLot,
  resultatExamen,
}: PurchaseModalProps) {
  const {
    couleurs,
    estVip,
    estAbonneVIP,
    utilisateur,
    estConnecteGoogle,
    afficherToast,
    rafraichirDroitsUtilisateur,
    creditsAbonnementRestants,
    chargementVip,
  } = useApp();
  const styles = getStyles(couleurs);

  const [modaleGatingVisible, setModaleGatingVisible] = useState(false);
  const [motifGating, setMotifGating] = useState<MotifGating>('achat');

  const isLotMode = Boolean(documentsLot && documentsLot.length > 1);
  const lotCount = isLotMode ? documentsLot!.length : 1;
  const estVipActif = estVip || estAbonneVIP;
  const isVipMode = !isLotMode && estVipActif && creditsAbonnementRestants > 0 && !forcerAchatPermanent;
  const estVipSansCredits = !isLotMode && estVipActif && !chargementVip && creditsAbonnementRestants <= 0;

  const prixUnitaire =
    typeof documentPrix === 'number' && documentPrix > 0
      ? documentPrix
      : TARIFS_OFFICIELS_FCFA.achat_acte;
  const prixTotalActe = isLotMode ? lotCount * 200 : prixUnitaire;
  const estAuteurDuDocument = Boolean(
    !isLotMode && utilisateur?.id && documentAuthorId && utilisateur.id === documentAuthorId
  );

  const [selectedOption, setSelectedOption] = useState<'single' | 'vip'>('single');
  const [etape, setEtape] = useState<'choix' | 'operateur' | 'checkout' | 'virtual_checkout' | 'erreur_reseau'>('choix');
  const [messageErreurReseau, setMessageErreurReseau] = useState<string>('');
  const [dernierOperateur, setDernierOperateur] = useState<FeexPayOperateur>('WEB');
  const [telephone, setTelephone] = useState('');
  const [chargement, setChargement] = useState(false);
  const [checkoutUrl, setCheckoutUrl] = useState<string | null>(null);
  const [intentId, setIntentId] = useState<string | null>(null);
  const [montantServeur, setMontantServeur] = useState<number | null>(null);
  const [descriptionVirtuelle, setDescriptionVirtuelle] = useState<string>('');
  const cancelWaitRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!visible) {
      cancelWaitRef.current?.();
      cancelWaitRef.current = null;
      setEtape('choix');
      setSelectedOption('single');
      setTelephone('');
      setCheckoutUrl(null);
      setIntentId(null);
      setMontantServeur(null);
      setDescriptionVirtuelle('');
      setChargement(false);
      setMessageErreurReseau('');
    }
  }, [visible]);

  const fermerProprement = () => {
    cancelWaitRef.current?.();
    cancelWaitRef.current = null;
    setTelephone('');
    onClose();
  };

  const purgerDocsIndisponiblesEtFermer = (ids: string[], msg?: string) => {
    ids.forEach((id) => {
      if (id) retirerDocumentDuCacheAccueil(id);
    });
    afficherToast(
      msg || "Ce document vient d'être retiré du catalogue et ne peut plus être acheté.",
      'Document indisponible',
      'erreur'
    );
    fermerProprement();
  };

  const executerAcquisitionVip = async () => {
    const eligible = await verifierEligibiliteAchat({
      utilisateur,
      estConnecteGoogle,
      afficherToast,
      onDeclencherAuth: () => {
        setMotifGating('vip');
        setModaleGatingVisible(true);
      },
      motif: 'vip',
    });
    if (!eligible) return;

    setChargement(true);
    const res = await acquerirDocumentVIP(documentId);
    setChargement(false);

    if (res.success) {
      await rafraichirDroitsUtilisateur();
      onSuccess('vip');
      fermerProprement();
    } else {
      if (res.code === 'DOCUMENT_NOT_FOUND' || res.code === 'DOCUMENT_UNAVAILABLE') {
        purgerDocsIndisponiblesEtFermer([documentId], res.message);
        return;
      }
      afficherToast(res.message, 'Information', 'erreur');
      if (res.proposeExtension && onOuvrirExtensionStockage) {
        fermerProprement();
        setTimeout(onOuvrirExtensionStockage, 250);
      }
    }
  };

  const ouvrirSelectionOperateur = async () => {
    const eligible = await verifierEligibiliteAchat({
      utilisateur,
      estConnecteGoogle,
      afficherToast,
      onDeclencherAuth: () => {
        setMotifGating(selectedOption === 'vip' ? 'vip' : 'achat');
        setModaleGatingVisible(true);
      },
      motif: selectedOption === 'vip' ? 'vip' : 'achat',
    });
    if (!eligible) return;

    // Pré-vérification rapide anti-achat sur document supprimé (hors résultat examen & conversion VIP→Permanent)
    if (selectedOption === 'single' && !forcerAchatPermanent && !resultatExamen) {
      try {
        if (!isLotMode && documentId) {
          const { data: docCheck, error: checkErr } = await supabase
            .from('documents')
            .select('id, status, deleted_at')
            .eq('id', documentId)
            .maybeSingle();
          if (!checkErr && (!docCheck || docCheck.status !== 'published' || docCheck.deleted_at)) {
            purgerDocsIndisponiblesEtFermer([documentId]);
            return;
          }
        } else if (isLotMode && documentsLot && documentsLot.length > 0) {
          const ids = documentsLot.map((d) => d.id);
          const { data: docsCheck, error: checkErr } = await supabase
            .from('documents')
            .select('id, status, deleted_at')
            .in('id', ids);
          if (!checkErr) {
            const actifs = new Set(
              (docsCheck || [])
                .filter((d: any) => d.status === 'published' && !d.deleted_at)
                .map((d: any) => d.id)
            );
            const retires = ids.filter((id) => !actifs.has(id));
            if (retires.length > 0) {
              purgerDocsIndisponiblesEtFermer(
                retires,
                retires.length === ids.length
                  ? 'Les documents sélectionnés ont été retirés du catalogue et ne peuvent plus être achetés.'
                  : `${retires.length} document${retires.length > 1 ? 's' : ''} de votre sélection vient d'être retiré du catalogue. Veuillez renouveler votre sélection.`
              );
              return;
            }
          }
        }
      } catch (_) {
        // En cas de micro-latence réseau, le contrôle strict serveur dans feexpay-init-payment & SQL prendra le relais
      }
    }

    setEtape('operateur');
  };

  const lancerCheckoutServeur = async (operateur: FeexPayOperateur) => {
    if (chargement) return;
    setDernierOperateur(operateur);
    setChargement(true);

    const typeOp =
      selectedOption === 'vip'
        ? 'abonnement_vip'
        : resultatExamen
        ? 'achat_resultat_examen'
        : isLotMode
        ? 'achat_lot'
        : 'achat_acte';

    const initRes = await initierPaiementFeexPay({
      type_operation: typeOp,
      document_id: typeOp === 'achat_acte' ? documentId : null,
      document_ids: typeOp === 'achat_lot' ? documentsLot!.map((d) => d.id) : null,
      result_entry_id: typeOp === 'achat_resultat_examen' ? resultatExamen?.entryId ?? null : null,
      operateur,
      phone: telephone,
    });
    setTelephone('');

    const estModeVirtuel = initRes.mode === 'virtual_test';

    if (!initRes.success || !initRes.intent_id || (!estModeVirtuel && !initRes.checkout_url)) {
      setChargement(false);
      if (initRes.code === 'NETWORK_OFFLINE') {
        setMessageErreurReseau(
          initRes.message ||
            'Connexion insuffisante pour finaliser le paiement. Vérifiez votre réseau et réessayez.'
        );
        setEtape('erreur_reseau');
        return;
      }
      if (initRes.code === 'RESULT_EXPIRED') {
        afficherToast(initRes.message || "Ce résultat temporaire a expiré et n'est plus disponible.", 'Expiré', 'erreur');
        fermerProprement();
        return;
      }
      if (initRes.code === 'DOCUMENT_UNAVAILABLE' || initRes.code === 'DOCUMENT_NOT_FOUND') {
        purgerDocsIndisponiblesEtFermer(
          isLotMode && documentsLot ? documentsLot.map((d) => d.id) : [documentId],
          initRes.message
        );
        return;
      }
      afficherToast(initRes.message || 'Impossible de lancer le paiement.', 'Paiement indisponible', 'erreur');
      if (initRes.propose_extension && onOuvrirExtensionStockage) {
        fermerProprement();
        setTimeout(onOuvrirExtensionStockage, 250);
      }
      return;
    }

    setIntentId(initRes.intent_id);
    setMontantServeur(initRes.expected_amount ?? null);
    setDescriptionVirtuelle(initRes.description || '');

    if (estModeVirtuel) {
      setCheckoutUrl(null);
      setEtape('virtual_checkout');
      setChargement(false);
      return;
    }

    setCheckoutUrl(initRes.checkout_url || null);
    setEtape('checkout');
    setChargement(false);

    if (Platform.OS === 'web' && initRes.checkout_url) {
      Linking.openURL(initRes.checkout_url).catch(() => {});
    }

    cancelWaitRef.current?.();
    const { promise, cancel } = attendreConfirmationPaiement(initRes.intent_id);
    cancelWaitRef.current = cancel;

    const resultat = await promise;
    if (resultat.confirmed) {
      await rafraichirDroitsUtilisateur();
      onSuccess(typeOp === 'abonnement_vip' ? 'vip' : 'permanent');
      fermerProprement();
    } else if (resultat.statut === 'network_error') {
      setMessageErreurReseau(resultat.message);
      setEtape('erreur_reseau');
    } else if (resultat.statut === 'failed') {
      afficherToast(resultat.message, 'Paiement non validé', 'erreur');
      setEtape('operateur');
    }
  };

  const validerPaiementVirtuel = async () => {
    if (!intentId || chargement) return;
    setChargement(true);
    const res = await confirmerPaiementVirtuel(intentId);
    setChargement(false);

    if (res.success && res.confirmed) {
      await rafraichirDroitsUtilisateur();
      onSuccess(selectedOption === 'vip' ? 'vip' : 'permanent');
      fermerProprement();
    } else if (res.statut === 'network_error') {
      setMessageErreurReseau(res.message);
      setEtape('erreur_reseau');
    } else if (
      /retiré du catalogue|n'existe plus|n'est plus disponible/i.test(res.message || '')
    ) {
      purgerDocsIndisponiblesEtFermer(
        isLotMode && documentsLot ? documentsLot.map((d) => d.id) : [documentId],
        res.message
      );
    } else {
      afficherToast(res.message, 'Paiement non validé', 'erreur');
    }
  };

  const simulerRefusVirtuel = async () => {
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
      onSuccess(selectedOption === 'vip' ? 'vip' : 'permanent');
      fermerProprement();
    } else if (res.statut === 'network_error') {
      setMessageErreurReseau(res.message);
      setEtape('erreur_reseau');
    } else {
      afficherToast(res.message, 'Statut du paiement', res.statut === 'failed' ? 'erreur' : 'info');
    }
  };

  const montantActuel =
    selectedOption === 'vip' ? TARIFS_OFFICIELS_FCFA.abonnement_vip : prixTotalActe;
  const montantAfficheVirtuel = montantServeur ?? montantActuel;

  return (
    <>
      <Modal visible={visible} transparent animationType="slide" onRequestClose={fermerProprement}>
        <ConteneurClavierAdaptatif style={styles.overlay}>
          <View style={styles.card}>
            <View style={styles.header}>
              <View style={{ flex: 1 }}>
                <Text style={styles.title}>
                  {etape === 'erreur_reseau'
                    ? 'Connexion insuffisante'
                    : etape === 'virtual_checkout'
                    ? 'Validation virtuelle (Test)'
                    : etape === 'checkout'
                    ? 'Validation du paiement'
                    : etape === 'operateur'
                    ? 'Paiement Mobile Money'
                    : isLotMode
                    ? `Acheter ${lotCount} documents (${prixTotalActe.toLocaleString('fr-FR')} F)`
                    : forcerAchatPermanent
                    ? 'Conserver à vie (200 F)'
                    : 'Débloquer ce document'}
                </Text>
                <Text style={styles.subtitle} numberOfLines={1}>
                  {isLotMode
                    ? `${lotCount} documents sélectionnés · Accès permanent à vie`
                    : documentTitle}
                </Text>
              </View>
              <TouchableOpacity
                onPress={etape === 'operateur' ? () => setEtape('choix') : fermerProprement}
                style={styles.closeBtn}
              >
                <Ionicons name={etape === 'operateur' ? 'arrow-back' : 'close'} size={22} color={couleurs.texte} />
              </TouchableOpacity>
            </View>

            {estAuteurDuDocument ? (
              <View style={styles.alertBox}>
                <Ionicons name="shield-checkmark" size={26} color="#F59E0B" />
                <Text style={styles.alertTitle}>Vous êtes l'auteur de ce document</Text>
                <Text style={styles.alertText}>
                  Votre publication vous est déjà entièrement accessible sans achat.
                </Text>
              </View>
            ) : etape === 'erreur_reseau' ? (
              <View style={styles.alertBox}>
                <Ionicons name="cloud-offline-outline" size={38} color="#EF4444" />
                <Text style={styles.alertTitle}>Connexion interrompue</Text>
                <Text style={styles.alertText}>
                  {messageErreurReseau ||
                    "Votre connexion est insuffisante pour finaliser le paiement. Aucun accès n'a été activé sans confirmation réelle."}
                </Text>
                <View style={{ flexDirection: 'row', gap: 10, width: '100%', marginTop: 8 }}>
                  {intentId ? (
                    <TouchableOpacity
                      style={[styles.primaryBtn, { flex: 1 }]}
                      onPress={verifierManuellement}
                      disabled={chargement}
                    >
                      {chargement ? (
                        <ActivityIndicator color="#FFFFFF" size="small" />
                      ) : (
                        <Text style={styles.primaryBtnTxt}>Vérifier à nouveau</Text>
                      )}
                    </TouchableOpacity>
                  ) : (
                    <TouchableOpacity
                      style={[styles.primaryBtn, { flex: 1 }]}
                      onPress={() => lancerCheckoutServeur(dernierOperateur)}
                      disabled={chargement}
                    >
                      <Text style={styles.primaryBtnTxt}>Réessayer</Text>
                    </TouchableOpacity>
                  )}
                  <TouchableOpacity
                    style={[styles.secondaryBtn, { flex: 1 }]}
                    onPress={() => setEtape('operateur')}
                  >
                    <Text style={styles.secondaryBtnTxt}>Changer</Text>
                  </TouchableOpacity>
                </View>
              </View>
            ) : etape === 'virtual_checkout' ? (
              <View style={styles.virtualBox}>
                <View style={styles.virtualBadge}>
                  <Ionicons name="flask-outline" size={14} color="#B45309" />
                  <Text style={styles.virtualBadgeTxt}>MODE TEST VIRTUEL · AUCUN DÉBIT RÉEL</Text>
                </View>
                <Text style={styles.virtualAmount}>
                  {montantAfficheVirtuel.toLocaleString('fr-FR')} FCFA
                </Text>
                <Text style={styles.virtualDesc}>
                  {descriptionVirtuelle ||
                    (selectedOption === 'vip'
                      ? 'Pass VIP cauZon (30 jours · 10 acquisitions)'
                      : documentTitle)}{' '}
                  · Opérateur : {dernierOperateur}
                </Text>
                <TouchableOpacity
                  style={[styles.primaryBtn, { width: '100%', backgroundColor: '#10B981' }]}
                  onPress={validerPaiementVirtuel}
                  disabled={chargement}
                >
                  {chargement ? (
                    <ActivityIndicator color="#FFFFFF" size="small" />
                  ) : (
                    <>
                      <Ionicons name="checkmark-circle" size={18} color="#FFFFFF" />
                      <Text style={styles.primaryBtnTxt}>Confirmer le paiement virtuel</Text>
                    </>
                  )}
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.dangerBtn, { width: '100%' }]}
                  onPress={simulerRefusVirtuel}
                  disabled={chargement}
                >
                  <Ionicons name="close-circle-outline" size={18} color="#DC2626" />
                  <Text style={styles.dangerBtnTxt}>Simuler un refus / échec</Text>
                </TouchableOpacity>
              </View>
            ) : etape === 'checkout' && checkoutUrl ? (
              <View style={styles.checkoutWrap}>
                {Platform.OS === 'web' ? (
                  <View style={styles.webWaitBox}>
                    <ActivityIndicator size="large" color={couleurs.primaire} />
                    <Text style={styles.webWaitTitle}>Fenêtre de paiement ouverte</Text>
                    <Text style={styles.webWaitDesc}>
                      Confirmez votre paiement Mobile Money. Dès validation, vos documents seront automatiquement disponibles avec ou sans connexion.
                    </Text>
                    <TouchableOpacity style={styles.secondaryBtn} onPress={() => Linking.openURL(checkoutUrl)}>
                      <Ionicons name="open-outline" size={16} color={couleurs.primaire} />
                      <Text style={styles.secondaryBtnTxt}>Rouvrir la fenêtre de paiement</Text>
                    </TouchableOpacity>
                    <TouchableOpacity style={styles.primaryBtn} onPress={verifierManuellement} disabled={chargement}>
                      {chargement ? (
                        <ActivityIndicator color="#FFFFFF" size="small" />
                      ) : (
                        <Text style={styles.primaryBtnTxt}>J'ai validé — Vérifier maintenant</Text>
                      )}
                    </TouchableOpacity>
                  </View>
                ) : (
                  <View style={{ height: 470, borderRadius: 14, overflow: 'hidden' }}>
                    <WebView source={{ uri: checkoutUrl }} javaScriptEnabled domStorageEnabled startInLoadingState />
                    <TouchableOpacity style={[styles.primaryBtn, { marginTop: 10 }]} onPress={verifierManuellement}>
                      <Text style={styles.primaryBtnTxt}>Vérifier mon paiement</Text>
                    </TouchableOpacity>
                  </View>
                )}
              </View>
            ) : etape === 'operateur' ? (
              <View style={styles.body}>
                <Text style={styles.label}>
                  Montant à régler :{' '}
                  <Text style={{ color: couleurs.primaire, fontWeight: '900' }}>
                    {montantActuel.toLocaleString('fr-FR')} FCFA
                  </Text>
                </Text>

                <Text style={styles.smallLabel}>Numéro Mobile Money (utilisé uniquement pour cette transaction)</Text>
                <View style={styles.inputRow}>
                  <Ionicons name="phone-portrait-outline" size={18} color={couleurs.primaire} />
                  <TextInput
                    style={styles.input}
                    value={telephone}
                    onChangeText={setTelephone}
                    placeholder="Ex: 0701020304 (optionnel pour paiement Web)"
                    placeholderTextColor={couleurs.texteSecondaire}
                    keyboardType="phone-pad"
                    autoComplete="off"
                  />
                </View>

                <View style={styles.opGrid}>
                  {OPERATEURS.map((op) => (
                    <TouchableOpacity
                      key={op.id}
                      style={[styles.opBtn, { borderColor: op.couleur }]}
                      onPress={() => lancerCheckoutServeur(op.id)}
                      disabled={chargement}
                    >
                      <Text style={{ fontSize: 20 }}>{op.emoji}</Text>
                      <Text style={[styles.opTxt, { color: op.couleur }]}>{op.label}</Text>
                    </TouchableOpacity>
                  ))}
                </View>

                <TouchableOpacity
                  style={styles.secondaryBtn}
                  onPress={() => lancerCheckoutServeur('WEB')}
                  disabled={chargement}
                >
                  {chargement ? (
                    <ActivityIndicator color={couleurs.primaire} />
                  ) : (
                    <Text style={styles.secondaryBtnTxt}>🌐 Paiement Web & Carte Bancaire</Text>
                  )}
                </TouchableOpacity>
              </View>
            ) : (
              <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
                {isLotMode && lotCount >= 4 && (
                  <View style={styles.vipTipBox}>
                    <Ionicons name="sparkles" size={18} color="#D97706" />
                    <Text style={styles.vipTipTxt}>
                      Astuce : avec le <Text style={{ fontWeight: '900' }}>Pass VIP (1 000 FCFA / mois)</Text>, vous profitez de 10 acquisitions incluses et d’une consultation libre pendant 30 jours.
                    </Text>
                  </View>
                )}

                {estVipSansCredits && (
                  <View style={styles.vipTipBox}>
                    <Ionicons name="information-circle" size={18} color="#D97706" />
                    <Text style={styles.vipTipTxt}>
                      Vos 10 acquisitions incluses pour ce mois sont utilisées. Achetez ce document à l'acte (200 FCFA) ou renouvelez votre Pass VIP (+30 jours cumulés & 10 nouvelles acquisitions).
                    </Text>
                  </View>
                )}

                {isVipMode && (
                  <View style={styles.vipBox}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      <Ionicons name="sparkles" size={20} color="#D97706" />
                      <Text style={styles.vipTitle}>Pass VIP actif ({creditsAbonnementRestants} / 10 restants)</Text>
                    </View>
                    <Text style={styles.vipDesc}>
                      Ajoutez ce document à votre bibliothèque VIP pour 0 FCFA. Consultable avec ou sans connexion pendant la durée de votre abonnement.
                    </Text>
                    <TouchableOpacity
                      style={[styles.primaryBtn, { backgroundColor: '#10B981' }]}
                      onPress={executerAcquisitionVip}
                      disabled={chargement}
                    >
                      {chargement ? (
                        <ActivityIndicator color="#FFFFFF" />
                      ) : (
                        <Text style={styles.primaryBtnTxt}>Acquérir avec mon Pass VIP (0 FCFA)</Text>
                      )}
                    </TouchableOpacity>
                  </View>
                )}

                <TouchableOpacity
                  style={[styles.optionCard, selectedOption === 'single' && styles.optionActive]}
                  onPress={() => setSelectedOption('single')}
                >
                  <View style={{ flex: 1 }}>
                    <Text style={styles.optionTitle}>
                      {isLotMode
                        ? `Achat groupé (${lotCount} documents) — Accès à vie`
                        : forcerAchatPermanent
                        ? 'Transférer en bibliothèque permanente'
                        : 'Achat à l’acte — Accès à vie'}
                    </Text>
                    <Text style={styles.optionDesc}>
                      Conservé à vie dans votre bibliothèque permanente, consultable avec ou sans connexion.
                    </Text>
                  </View>
                  <Text style={styles.optionPrice}>{prixTotalActe.toLocaleString('fr-FR')} F</Text>
                </TouchableOpacity>

                {!forcerAchatPermanent && !isVipMode && (
                  <TouchableOpacity
                    style={[styles.optionCard, selectedOption === 'vip' && styles.optionActive]}
                    onPress={() => setSelectedOption('vip')}
                  >
                    <View style={{ flex: 1 }}>
                      <Text style={styles.optionTitle}>
                        {estVipActif ? 'Renouveler le Pass VIP (1 000 FCFA / mois)' : 'Pass VIP (1 000 FCFA / mois)'}
                      </Text>
                      <Text style={styles.optionDesc}>
                        {estVipActif
                          ? '+30 jours ajoutés à votre échéance, 10 nouvelles acquisitions incluses et consultation libre.'
                          : '30 jours · Consultation libre du catalogue + 10 acquisitions incluses + import de vos PDF personnels.'}
                      </Text>
                    </View>
                    <Text style={styles.optionPrice}>1 000 F</Text>
                  </TouchableOpacity>
                )}

                <TouchableOpacity style={styles.primaryBtn} onPress={ouvrirSelectionOperateur} disabled={chargement}>
                  <Ionicons name="lock-closed" size={16} color="#FFFFFF" />
                  <Text style={styles.primaryBtnTxt}>
                    Payer {montantActuel.toLocaleString('fr-FR')} FCFA
                  </Text>
                </TouchableOpacity>

                <Text style={styles.footerNote}>
                  🔒 Paiement Mobile Money sécurisé. Aucun accès n'est validé sans confirmation réelle.
                </Text>
              </ScrollView>
            )}
          </View>
        </ConteneurClavierAdaptatif>
      </Modal>

      <ModaleConnexionRequise
        visible={modaleGatingVisible}
        motif={motifGating}
        onClose={() => setModaleGatingVisible(false)}
        onAuthSuccess={() => setModaleGatingVisible(false)}
      />
    </>
  );
}

const getStyles = (c: any) =>
  StyleSheet.create({
    overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.65)', justifyContent: 'flex-end' },
    card: {
      backgroundColor: c.fondCarte,
      borderTopLeftRadius: 26,
      borderTopRightRadius: 26,
      padding: 20,
      maxHeight: '92%',
      borderWidth: 1,
      borderColor: c.bordure,
    },
    header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 },
    title: { fontSize: 18, fontWeight: '900', color: c.texte },
    subtitle: { fontSize: 12.5, color: c.texteSecondaire, marginTop: 2 },
    closeBtn: { padding: 6 },
    body: { gap: 12, paddingBottom: 10 },
    label: { fontSize: 13.5, fontWeight: '700', color: c.texte },
    smallLabel: { fontSize: 11.5, color: c.texteSecondaire },
    inputRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      borderWidth: 1.5,
      borderColor: c.bordure,
      borderRadius: 14,
      paddingHorizontal: 12,
      paddingVertical: Platform.OS === 'ios' ? 12 : 8,
      backgroundColor: c.fond,
    },
    input: { flex: 1, fontSize: 14, fontWeight: '700', color: c.texte, padding: 0 },
    opGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, justifyContent: 'space-between' },
    opBtn: { width: '48%', borderWidth: 1.8, borderRadius: 14, paddingVertical: 12, alignItems: 'center', gap: 4 },
    opTxt: { fontSize: 13, fontWeight: '800' },
    vipTipBox: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: 8,
      padding: 12,
      borderRadius: 14,
      backgroundColor: 'rgba(245,158,11,0.12)',
      borderWidth: 1,
      borderColor: 'rgba(245,158,11,0.4)',
    },
    vipTipTxt: { flex: 1, fontSize: 12, color: c.texte, lineHeight: 17 },
    vipBox: {
      padding: 14,
      borderRadius: 16,
      backgroundColor: 'rgba(16,185,129,0.08)',
      borderWidth: 1.5,
      borderColor: '#10B981',
      gap: 8,
    },
    vipTitle: { fontSize: 13.5, fontWeight: '800', color: c.texte },
    vipDesc: { fontSize: 12, color: c.texteSecondaire, lineHeight: 17 },
    optionCard: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      padding: 14,
      borderRadius: 16,
      borderWidth: 1.5,
      borderColor: c.bordure,
      backgroundColor: c.fond,
    },
    optionActive: { borderColor: c.primaire, backgroundColor: c.estSombre ? 'rgba(127,1,31,0.18)' : 'rgba(127,1,31,0.05)' },
    optionTitle: { fontSize: 14, fontWeight: '800', color: c.texte },
    optionDesc: { fontSize: 12, color: c.texteSecondaire, marginTop: 3, lineHeight: 17 },
    optionPrice: { fontSize: 17, fontWeight: '900', color: c.primaire },
    primaryBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
      backgroundColor: c.primaire,
      paddingVertical: 14,
      borderRadius: 14,
      marginTop: 4,
    },
    primaryBtnTxt: { color: '#FFFFFF', fontSize: 14, fontWeight: '800' },
    secondaryBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
      paddingVertical: 12,
      borderRadius: 14,
      borderWidth: 1.5,
      borderColor: c.bordure,
    },
    secondaryBtnTxt: { color: c.texte, fontSize: 13, fontWeight: '700' },
    dangerBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
      paddingVertical: 12,
      borderRadius: 14,
      borderWidth: 1.5,
      borderColor: 'rgba(220,38,38,0.45)',
      backgroundColor: 'rgba(220,38,38,0.08)',
    },
    dangerBtnTxt: { color: '#DC2626', fontSize: 13.5, fontWeight: '800' },
    virtualBox: { alignItems: 'center', paddingVertical: 14, gap: 12 },
    virtualBadge: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingHorizontal: 12,
      paddingVertical: 5,
      borderRadius: 20,
      backgroundColor: 'rgba(245,158,11,0.16)',
      borderWidth: 1,
      borderColor: 'rgba(245,158,11,0.45)',
    },
    virtualBadgeTxt: { fontSize: 11, fontWeight: '800', color: '#B45309', letterSpacing: 0.3 },
    virtualAmount: { fontSize: 28, fontWeight: '900', color: c.texte },
    virtualDesc: { fontSize: 12.5, color: c.texteSecondaire, textAlign: 'center', lineHeight: 18 },
    footerNote: { fontSize: 11, color: c.texteSecondaire, textAlign: 'center', marginTop: 4 },
    alertBox: { alignItems: 'center', padding: 18, gap: 10 },
    alertTitle: { fontSize: 16, fontWeight: '800', color: c.texte, textAlign: 'center' },
    alertText: { fontSize: 13, color: c.texteSecondaire, textAlign: 'center', lineHeight: 19 },
    checkoutWrap: { paddingBottom: 10 },
    webWaitBox: { alignItems: 'center', paddingVertical: 20, gap: 12 },
    webWaitTitle: { fontSize: 15, fontWeight: '800', color: c.texte, textAlign: 'center' },
    webWaitDesc: { fontSize: 12.5, color: c.texteSecondaire, textAlign: 'center', lineHeight: 18 },
  });

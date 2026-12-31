import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  StyleSheet,
  Text,
  View,
  Modal,
  TouchableOpacity,
  ScrollView,
  ActivityIndicator,
  Image,
  Platform,
} from 'react-native';
import { Ionicons } from './AppIcon';
import { useApp } from '../store/ContexteApp';
import { useProtectionCaptureEcran } from '../hooks/useProtectionCaptureEcran';
import ModaleAchat from './ModaleAchat';
import ModaleConnexionRequise from './ModaleConnexionRequise';
import {
  acquerirResultatExamenVip,
  confirmerTelechargementResultat,
  estUrlPhotoCandidatValide,
  obtenirResultatExamenDebloque,
  recupererPhotoCandidatDataUrl,
  resoudreUrlPhotoCandidat,
} from '../services/serviceResultatsExamens';
import { telechargerPdfResultatDansAppareil } from '../services/generateurPdfResultat';
import { structurerMatieresEnMatricePeriodique } from '../services/detecteurFormatResultats';
import { journaliserDiagnosticPwa } from '../utils/diagnosticPwa';
import type {
  ResultatExamenDebloque,
  ResultatExamenNeutre,
} from '../types/resultatsExamens';

interface ModaleConsultationResultatProps {
  visible: boolean;
  resultatNeutre: ResultatExamenNeutre | null;
  onClose: () => void;
  /** Appelé dès que le PDF d'une page est téléchargé pour retirer la carte de l'affichage de l'app */
  onTelechargementTermine: (entryId: string) => void;
}

/**
 * Modale isolée de consultation & téléchargement d'un résultat temporaire :
 * - Gratuit / déjà débloqué : accès direct + bannière Télécharger le PDF (1 page)
 * - Payant + abonné VIP actif : document fermé derrière la bannière d'acquisition VIP
 *   (avec bascule achat 200 FCFA si crédits VIP épuisés)
 * - Payant + non-abonné : document fermé derrière ModaleAchat (200 FCFA)
 * - Après achat/acquisition ou téléchargement gratuit : génère et télécharge le PDF d'une page
 *   vers l'explorateur de fichiers du téléphone puis retire le résultat de l'affichage de l'app.
 */
export default function ModaleConsultationResultat({
  visible,
  resultatNeutre,
  onClose,
  onTelechargementTermine,
}: ModaleConsultationResultatProps) {
  const {
    couleurs,
    estVip,
    estAbonneVIP,
    creditsAbonnementRestants,
    estConnecteGoogle,
    afficherToast,
    rafraichirDroitsUtilisateur,
  } = useApp();
  const styles = getStyles(couleurs);

  const [chargement, setChargement] = useState(false);
  const [telechargementEnCours, setTelechargementEnCours] = useState(false);
  const [acquisitionVipEnCours, setAcquisitionVipEnCours] = useState(false);
  const [resultatDebloque, setResultatDebloque] = useState<ResultatExamenDebloque | null>(null);
  const [vipCreditsEpuisesLocal, setVipCreditsEpuisesLocal] = useState(false);
  const [modaleAchatVisible, setModaleAchatVisible] = useState(false);
  const [modaleConnexionVisible, setModaleConnexionVisible] = useState(false);
  const [erreurTexte, setErreurTexte] = useState<string | null>(null);
  const [photoDebloqueeUrl, setPhotoDebloqueeUrl] = useState<string | null>(null);
  const [photoDebloqueePrete, setPhotoDebloqueePrete] = useState(false);
  const [photoDebloqueeErreur, setPhotoDebloqueeErreur] = useState(false);
  const etapeDebloqueeRef = useRef<0 | 1 | 2 | 3>(0);
  const urlsEchoueesDebloqueeRef = useRef<Set<string>>(new Set());
  const recupDebloqueeEnCoursRef = useRef(false);

  const [photoNeutreUrl, setPhotoNeutreUrl] = useState<string | null>(null);
  const [photoNeutrePrete, setPhotoNeutrePrete] = useState(false);
  const [photoNeutreErreur, setPhotoNeutreErreur] = useState(false);
  const etapeNeutreRef = useRef<0 | 1 | 2 | 3>(0);
  const urlsEchoueesNeutreRef = useRef<Set<string>>(new Set());
  const recupNeutreEnCoursRef = useRef(false);
  const estMonteRef = useRef(true);

  useEffect(() => {
    estMonteRef.current = true;
    return () => {
      estMonteRef.current = false;
    };
  }, []);

  // Synchronisation & résolution résiliente de la photo (vue débloquée)
  useEffect(() => {
    let cancelled = false;
    etapeDebloqueeRef.current = 0;
    urlsEchoueesDebloqueeRef.current = new Set();
    recupDebloqueeEnCoursRef.current = false;
    setPhotoDebloqueePrete(false);
    setPhotoDebloqueeErreur(false);

    if (!resultatDebloque) {
      setPhotoDebloqueeUrl(null);
      return;
    }

    if (estUrlPhotoCandidatValide(resultatDebloque.photoSignedUrl)) {
      setPhotoDebloqueeUrl(String(resultatDebloque.photoSignedUrl).trim());
      return;
    }

    setPhotoDebloqueeUrl(null);
    if (resultatDebloque.photoR2Key && resultatDebloque.entryId) {
      resoudreUrlPhotoCandidat({
        entryId: resultatDebloque.entryId,
        photoR2Key: resultatDebloque.photoR2Key,
      }).then((resolved) => {
        if (cancelled || !estMonteRef.current) return;
        if (resolved && estUrlPhotoCandidatValide(resolved)) {
          setPhotoDebloqueeUrl(resolved);
        }
      });
    }

    return () => {
      cancelled = true;
    };
  }, [resultatDebloque?.entryId, resultatDebloque?.photoSignedUrl, resultatDebloque?.photoR2Key]);

  // Synchronisation & résolution résiliente de la photo (vue verrouillée)
  useEffect(() => {
    let cancelled = false;
    etapeNeutreRef.current = 0;
    urlsEchoueesNeutreRef.current = new Set();
    recupNeutreEnCoursRef.current = false;
    setPhotoNeutrePrete(false);
    setPhotoNeutreErreur(false);

    if (!visible || !resultatNeutre) {
      setPhotoNeutreUrl(null);
      return;
    }

    if (estUrlPhotoCandidatValide(resultatNeutre.photoSignedUrl)) {
      setPhotoNeutreUrl(String(resultatNeutre.photoSignedUrl).trim());
      return;
    }

    setPhotoNeutreUrl(null);
    if ((resultatNeutre.hasPhoto || resultatNeutre.photoR2Key) && resultatNeutre.entryId) {
      resoudreUrlPhotoCandidat({
        entryId: resultatNeutre.entryId,
        photoR2Key: resultatNeutre.photoR2Key,
      }).then((resolved) => {
        if (cancelled || !estMonteRef.current) return;
        if (resolved && estUrlPhotoCandidatValide(resolved)) {
          setPhotoNeutreUrl(resolved);
        }
      });
    }

    return () => {
      cancelled = true;
    };
  }, [
    visible,
    resultatNeutre?.entryId,
    resultatNeutre?.photoSignedUrl,
    resultatNeutre?.photoR2Key,
    resultatNeutre?.hasPhoto,
  ]);

  const handleErreurPhotoDebloquee = () => {
    if (recupDebloqueeEnCoursRef.current) return;
    const failingUrl = photoDebloqueeUrl || '';
    if (failingUrl) urlsEchoueesDebloqueeRef.current.add(failingUrl);
    setPhotoDebloqueePrete(false);

    if (
      etapeDebloqueeRef.current >= 2 ||
      !resultatDebloque?.entryId ||
      !resultatDebloque?.photoR2Key
    ) {
      etapeDebloqueeRef.current = 3;
      journaliserDiagnosticPwa(
        'modale-resultat-photo',
        'IMAGE_LOAD',
        'Vue debloquee: repli silhouette apres cascade complete',
        { entryId: resultatDebloque?.entryId, url: failingUrl }
      );
      setPhotoDebloqueeErreur(true);
      return;
    }

    recupDebloqueeEnCoursRef.current = true;
    const executerCascade = async () => {
      try {
        if (etapeDebloqueeRef.current === 0) {
          etapeDebloqueeRef.current = 1;
          journaliserDiagnosticPwa(
            'modale-resultat-photo',
            'IMAGE_LOAD',
            'Vue debloquee: echec URL signee, tentative re-signature',
            { entryId: resultatDebloque.entryId, url: failingUrl }
          );
          const resigned = await resoudreUrlPhotoCandidat({
            entryId: resultatDebloque.entryId,
            photoR2Key: resultatDebloque.photoR2Key,
            forcerResignature: true,
          });
          if (!estMonteRef.current) return;
          if (
            resigned &&
            estUrlPhotoCandidatValide(resigned) &&
            !urlsEchoueesDebloqueeRef.current.has(resigned)
          ) {
            setPhotoDebloqueeUrl(resigned);
            return;
          }
        }

        if (etapeDebloqueeRef.current <= 1) {
          etapeDebloqueeRef.current = 2;
          journaliserDiagnosticPwa(
            'modale-resultat-photo',
            'IMAGE_LOAD',
            'Vue debloquee: echec re-signature, tentative as_data_url',
            { entryId: resultatDebloque.entryId }
          );
          const dataUrl = await recupererPhotoCandidatDataUrl(resultatDebloque.entryId);
          if (!estMonteRef.current) return;
          if (
            dataUrl &&
            estUrlPhotoCandidatValide(dataUrl) &&
            !urlsEchoueesDebloqueeRef.current.has(dataUrl)
          ) {
            setPhotoDebloqueeUrl(dataUrl);
            return;
          }
        }

        etapeDebloqueeRef.current = 3;
        if (estMonteRef.current) setPhotoDebloqueeErreur(true);
      } finally {
        recupDebloqueeEnCoursRef.current = false;
      }
    };

    void executerCascade();
  };

  const handleErreurPhotoNeutre = () => {
    if (recupNeutreEnCoursRef.current) return;
    const failingUrl = photoNeutreUrl || '';
    if (failingUrl) urlsEchoueesNeutreRef.current.add(failingUrl);
    setPhotoNeutrePrete(false);

    if (
      etapeNeutreRef.current >= 2 ||
      !resultatNeutre?.entryId ||
      (!resultatNeutre?.hasPhoto && !resultatNeutre?.photoR2Key)
    ) {
      etapeNeutreRef.current = 3;
      journaliserDiagnosticPwa(
        'modale-resultat-photo',
        'IMAGE_LOAD',
        'Vue verrouillee: repli silhouette apres cascade complete',
        { entryId: resultatNeutre?.entryId, url: failingUrl }
      );
      setPhotoNeutreErreur(true);
      return;
    }

    recupNeutreEnCoursRef.current = true;
    const executerCascade = async () => {
      try {
        if (etapeNeutreRef.current === 0) {
          etapeNeutreRef.current = 1;
          journaliserDiagnosticPwa(
            'modale-resultat-photo',
            'IMAGE_LOAD',
            'Vue verrouillee: echec URL signee, tentative re-signature',
            { entryId: resultatNeutre.entryId, url: failingUrl }
          );
          const resigned = await resoudreUrlPhotoCandidat({
            entryId: resultatNeutre.entryId,
            photoR2Key: resultatNeutre.photoR2Key,
            forcerResignature: true,
          });
          if (!estMonteRef.current) return;
          if (
            resigned &&
            estUrlPhotoCandidatValide(resigned) &&
            !urlsEchoueesNeutreRef.current.has(resigned)
          ) {
            setPhotoNeutreUrl(resigned);
            return;
          }
        }

        if (etapeNeutreRef.current <= 1) {
          etapeNeutreRef.current = 2;
          journaliserDiagnosticPwa(
            'modale-resultat-photo',
            'IMAGE_LOAD',
            'Vue verrouillee: echec re-signature, tentative as_data_url',
            { entryId: resultatNeutre.entryId }
          );
          const dataUrl = await recupererPhotoCandidatDataUrl(resultatNeutre.entryId);
          if (!estMonteRef.current) return;
          if (
            dataUrl &&
            estUrlPhotoCandidatValide(dataUrl) &&
            !urlsEchoueesNeutreRef.current.has(dataUrl)
          ) {
            setPhotoNeutreUrl(dataUrl);
            return;
          }
        }

        etapeNeutreRef.current = 3;
        if (estMonteRef.current) setPhotoNeutreErreur(true);
      } finally {
        recupNeutreEnCoursRef.current = false;
      }
    };

    void executerCascade();
  };

  const photoDebloqueeAffichable =
    !photoDebloqueeErreur && estUrlPhotoCandidatValide(photoDebloqueeUrl)
      ? photoDebloqueeUrl
      : null;
  const photoNeutreAffichable =
    !photoNeutreErreur && estUrlPhotoCandidatValide(photoNeutreUrl)
      ? photoNeutreUrl
      : null;

  // 🛡️ Protection Anti-Capture ciblée uniquement pendant la consultation du résultat / PDF
  useProtectionCaptureEcran(
    Boolean(visible && resultatNeutre),
    `exam-result-${resultatNeutre?.entryId || 'modal'}`
  );

  const estVipActif = estVip || estAbonneVIP;
  const creditsDisponibles = vipCreditsEpuisesLocal
    ? 0
    : Math.max(0, resultatNeutre?.vipCreditsRestants ?? creditsAbonnementRestants);

  const estAccesDirect = Boolean(
    resultatNeutre &&
      (resultatNeutre.estGratuit ||
        resultatNeutre.accessState === 'gratuit' ||
        resultatNeutre.accessState === 'auteur_libre' ||
        resultatNeutre.accessState === 'debloque_pret')
  );

  const chargerContenuDebloque = useCallback(
    async (entryId: string, lancerTelechargementAuto = false) => {
      setChargement(true);
      setErreurTexte(null);
      const res = await obtenirResultatExamenDebloque(entryId);
      setChargement(false);

      if (!res.success || !res.resultat) {
        setErreurTexte(res.message || 'Impossible de charger ce résultat pour le moment.');
        return;
      }

      setResultatDebloque(res.resultat);

      if (lancerTelechargementAuto) {
        await executerTelechargementPdf(res.resultat);
      }
    },
    []
  );

  useEffect(() => {
    if (!visible || !resultatNeutre) {
      setResultatDebloque(null);
      setErreurTexte(null);
      setModaleAchatVisible(false);
      setModaleConnexionVisible(false);
      setVipCreditsEpuisesLocal(false);
      setChargement(false);
      setTelechargementEnCours(false);
      setAcquisitionVipEnCours(false);
      return;
    }

    setVipCreditsEpuisesLocal(resultatNeutre.accessState === 'verrouille_vip_epuise');

    if (estAccesDirect) {
      void chargerContenuDebloque(resultatNeutre.entryId, false);
    } else if (!estVipActif && resultatNeutre.accessState === 'verrouille_achat') {
      // Non-abonné sur résultat payant : document fermé directement derrière la modale d'achat
      setModaleAchatVisible(true);
    }
  }, [visible, resultatNeutre, estAccesDirect, estVipActif, chargerContenuDebloque]);

  const executerTelechargementPdf = async (doc: ResultatExamenDebloque) => {
    if (telechargementEnCours) return;
    setTelechargementEnCours(true);
    try {
      const res = await telechargerPdfResultatDansAppareil(doc);
      if (res.success) {
        await confirmerTelechargementResultat(doc.entryId);
        afficherToast(
          `${res.message} Si vous le perdez avant expiration, refaites simplement la recherche ${doc.lookupKey}.`,
          'PDF enregistré',
          'succes'
        );
        onTelechargementTermine(doc.entryId);
        onClose();
      }
    } catch (err: any) {
      afficherToast(
        err?.message || 'Impossible de générer ou enregistrer le PDF pour le moment.',
        'Téléchargement impossible',
        'erreur'
      );
    } finally {
      setTelechargementEnCours(false);
    }
  };

  const handleAcquisitionVip = async () => {
    if (!resultatNeutre) return;
    if (!estConnecteGoogle) {
      setModaleConnexionVisible(true);
      return;
    }

    setAcquisitionVipEnCours(true);
    const res = await acquerirResultatExamenVip(resultatNeutre.entryId);
    setAcquisitionVipEnCours(false);

    if (res.success) {
      rafraichirDroitsUtilisateur().catch(() => {});
      afficherToast(res.message, 'Résultat débloqué (VIP)', 'succes');
      await chargerContenuDebloque(resultatNeutre.entryId, true);
      return;
    }

    if (res.code === 'VIP_ACQUISITION_LIMIT_REACHED') {
      setVipCreditsEpuisesLocal(true);
      afficherToast(res.message, 'Crédits VIP épuisés', 'info');
      return;
    }

    afficherToast(res.message, 'Acquisition impossible', 'erreur');
  };

  const handleSuccesAchat = async () => {
    if (!resultatNeutre) return;
    setModaleAchatVisible(false);
    rafraichirDroitsUtilisateur().catch(() => {});
    afficherToast('Paiement validé ! Préparation de votre PDF d’une page…', 'Achat confirmé', 'succes');
    await chargerContenuDebloque(resultatNeutre.entryId, true);
  };

  if (!resultatNeutre) return null;

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          {/* En-tête sobre */}
          <View style={styles.header}>
            <View style={{ flex: 1 }}>
              <Text style={styles.headerSession}>{resultatNeutre.cleCampagne}</Text>
              <Text style={styles.headerTitle} numberOfLines={1}>
                {resultatNeutre.titre}
              </Text>
            </View>
            <TouchableOpacity style={styles.closeBtn} onPress={onClose} accessibilityLabel="Fermer">
              <Ionicons name="close" size={20} color={couleurs.texte} />
            </TouchableOpacity>
          </View>

          <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
            {chargement ? (
              <View style={styles.centerBox}>
                <ActivityIndicator size="large" color={couleurs.primaire} />
                <Text style={styles.mutedTxt}>Préparation du document officiel…</Text>
              </View>
            ) : erreurTexte ? (
              <View style={styles.centerBox}>
                <Ionicons name="alert-circle-outline" size={44} color="#DC2626" />
                <Text style={styles.errorTxt}>{erreurTexte}</Text>
              </View>
            ) : resultatDebloque ? (
              /* ── VUE DÉBLOQUÉE (GRATUIT OU APRÈS ACQUISITION / ACHAT) ───────── */
              <View style={styles.unlockedWrap}>
                {/* Bannière Télécharger en haut */}
                <View style={styles.downloadBanner}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.downloadBannerTitle}>Relevé officiel prêt (1 page PDF)</Text>
                    <Text style={styles.downloadBannerSub}>
                      Téléchargez le PDF vers les fichiers de votre téléphone. Il sera ensuite retiré de l'application.
                    </Text>
                  </View>
                  <TouchableOpacity
                    style={[styles.btnDownload, telechargementEnCours && { opacity: 0.65 }]}
                    onPress={() => executerTelechargementPdf(resultatDebloque)}
                    disabled={telechargementEnCours}
                  >
                    {telechargementEnCours ? (
                      <ActivityIndicator size="small" color="#FAF6EB" />
                    ) : (
                      <>
                        <Ionicons name="download-outline" size={16} color="#FAF6EB" />
                        <Text style={styles.btnDownloadTxt}>Télécharger</Text>
                      </>
                    )}
                  </TouchableOpacity>
                </View>

                {/* Aperçu fidèle de la fiche d'une page */}
                <View style={styles.previewPaper}>
                  <View style={styles.paperTopRow}>
                    <View style={styles.paperPhotoBox}>
                      {(!photoDebloqueeAffichable || !photoDebloqueePrete) && (
                        <View style={styles.miniSilhouette}>
                          <View style={styles.miniHead} />
                          <View style={styles.miniBody} />
                        </View>
                      )}
                      {photoDebloqueeAffichable &&
                        (Platform.OS === 'web' ? (
                          React.createElement('img', {
                            src: photoDebloqueeAffichable,
                            alt: 'Photo candidat',
                            decoding: 'async',
                            loading: 'eager',
                            referrerPolicy: 'no-referrer',
                            draggable: false,
                            onLoad: () => setPhotoDebloqueePrete(true),
                            onError: handleErreurPhotoDebloquee,
                            style: {
                              position: 'absolute',
                              inset: 0,
                              width: '100%',
                              height: '100%',
                              objectFit: 'cover',
                              display: 'block',
                              opacity: photoDebloqueePrete ? 1 : 0,
                              transition: 'opacity 160ms ease',
                            },
                          })
                        ) : (
                          <Image
                            source={{ uri: photoDebloqueeAffichable }}
                            style={[
                              styles.paperPhoto,
                              { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, opacity: photoDebloqueePrete ? 1 : 0 },
                            ]}
                            resizeMode="cover"
                            onLoad={() => setPhotoDebloqueePrete(true)}
                            onError={handleErreurPhotoDebloquee}
                          />
                        ))}
                    </View>
                    <View style={{ flex: 1, gap: 4 }}>
                      <Text style={styles.paperLabel}>CANDIDAT(E)</Text>
                      <Text style={styles.paperName}>{resultatDebloque.nomPrenoms}</Text>
                      <Text style={styles.paperMeta}>Matricule : {resultatDebloque.matricule}</Text>
                      <Text style={styles.paperMeta}>Clé : {resultatDebloque.lookupKey}</Text>
                      {resultatDebloque.etablissement ? (
                        <Text style={styles.paperMeta}>{resultatDebloque.etablissement}</Text>
                      ) : null}
                    </View>
                  </View>

                  {(Boolean(resultatDebloque.moyenne?.trim()) || Boolean(resultatDebloque.statut?.trim())) && (
                    <View style={styles.summaryRow}>
                      {resultatDebloque.moyenne?.trim() ? (
                        <View style={styles.summaryBox}>
                          <Text style={styles.summaryLabel}>MOYENNE</Text>
                          <Text style={styles.summaryValue}>{resultatDebloque.moyenne.trim()}</Text>
                        </View>
                      ) : null}
                      {resultatDebloque.statut?.trim() ? (
                        <View style={styles.summaryBox}>
                          <Text style={styles.summaryLabel}>STATUT / DÉCISION</Text>
                          <Text style={styles.summaryValue}>{resultatDebloque.statut.trim()}</Text>
                        </View>
                      ) : null}
                    </View>
                  )}

                  {resultatDebloque.hasMatieresNotes && Array.isArray(resultatDebloque.matieresNotes) && (() => {
                    // Mode miroir strict : ne conserver que les matières/notes réellement présentes
                    const lignesValides = resultatDebloque.matieresNotes.filter(
                      (item) =>
                        String(item?.matiere || '').trim().length > 0 &&
                        String(item?.note || '').trim().length > 0
                    );
                    if (lignesValides.length === 0) return null;

                    const matrice = structurerMatieresEnMatricePeriodique(lignesValides);
                    if (matrice) {
                      const hasPeriodicAvgs = Object.keys(matrice.moyennesParPeriode).length > 0;
                      return (
                        <View style={styles.tableBox}>
                          <View style={styles.tableHeader}>
                            <Text style={[styles.tableHeaderTxt, { flex: 1 }]}>Matière</Text>
                            {matrice.periodCodes.map((pCode) => (
                              <Text
                                key={pCode}
                                style={[styles.tableHeaderTxt, { width: 48, textAlign: 'center' }]}
                              >
                                {pCode}
                              </Text>
                            ))}
                          </View>

                          {matrice.lignesMatieres.map((ligne, i) => (
                            <View
                              key={`${ligne.matiere}-${i}`}
                              style={[styles.tableRow, i % 2 === 1 && styles.tableRowAlt]}
                            >
                              <Text style={[styles.tableCellMat, { flex: 1 }]} numberOfLines={2}>
                                {ligne.matiere}
                              </Text>
                              {matrice.periodCodes.map((pCode) => (
                                <Text
                                  key={pCode}
                                  style={[styles.tableCellNote, { width: 48, textAlign: 'center' }]}
                                >
                                  {ligne.notesParPeriode[pCode] || '—'}
                                </Text>
                              ))}
                            </View>
                          ))}

                          {matrice.autresLignes.map((extra, i) => (
                            <View
                              key={`extra-${extra.matiere}-${i}`}
                              style={[
                                styles.tableRow,
                                (matrice.lignesMatieres.length + i) % 2 === 1 && styles.tableRowAlt,
                              ]}
                            >
                              <Text style={styles.tableCellMat}>{extra.matiere}</Text>
                              <Text style={styles.tableCellNote}>{extra.note}</Text>
                            </View>
                          ))}

                          {hasPeriodicAvgs && (
                            <View
                              style={[
                                styles.tableRow,
                                {
                                  backgroundColor: couleurs.estSombre
                                    ? 'rgba(107,17,36,0.22)'
                                    : 'rgba(107,17,36,0.08)',
                                  borderTopWidth: 1,
                                  borderTopColor: couleurs.primaire,
                                },
                              ]}
                            >
                              <Text
                                style={[
                                  styles.tableCellMat,
                                  { flex: 1, fontWeight: '800', color: couleurs.primaire },
                                ]}
                              >
                                Moyenne
                              </Text>
                              {matrice.periodCodes.map((pCode) => (
                                <Text
                                  key={pCode}
                                  style={[styles.tableCellNote, { width: 48, textAlign: 'center' }]}
                                >
                                  {matrice.moyennesParPeriode[pCode] || '—'}
                                </Text>
                              ))}
                            </View>
                          )}
                        </View>
                      );
                    }

                    return (
                      <View style={styles.tableBox}>
                        <View style={styles.tableHeader}>
                          <Text style={styles.tableHeaderTxt}>Matière</Text>
                          <Text style={styles.tableHeaderTxt}>Note</Text>
                        </View>
                        {lignesValides.map((mn, i) => (
                          <View
                            key={`${mn.matiere}-${i}`}
                            style={[styles.tableRow, i % 2 === 1 && styles.tableRowAlt]}
                          >
                            <Text style={styles.tableCellMat}>{mn.matiere}</Text>
                            <Text style={styles.tableCellNote}>{mn.note}</Text>
                          </View>
                        ))}
                      </View>
                    );
                  })()}
                </View>

                <TouchableOpacity
                  style={[styles.btnPrimaryFull, telechargementEnCours && { opacity: 0.65 }]}
                  onPress={() => executerTelechargementPdf(resultatDebloque)}
                  disabled={telechargementEnCours}
                >
                  {telechargementEnCours ? (
                    <ActivityIndicator size="small" color="#FAF6EB" />
                  ) : (
                    <>
                      <Ionicons name="document-text-outline" size={18} color="#FAF6EB" />
                      <Text style={styles.btnPrimaryFullTxt}>
                        Télécharger le PDF d’une page dans mon téléphone
                      </Text>
                    </>
                  )}
                </TouchableOpacity>
              </View>
            ) : (
              /* ── DOCUMENT FERMÉ (PAYANT) ───────────────────────────────────── */
              <View style={styles.lockedWrap}>
                <View style={styles.lockedPhotoCircle}>
                  {(!photoNeutreAffichable || !photoNeutrePrete) && (
                    <View style={styles.miniSilhouette}>
                      <View style={styles.miniHead} />
                      <View style={styles.miniBody} />
                    </View>
                  )}
                  {photoNeutreAffichable &&
                    (Platform.OS === 'web' ? (
                      React.createElement('img', {
                        src: photoNeutreAffichable,
                        alt: 'Photo candidat',
                        decoding: 'async',
                        loading: 'eager',
                        referrerPolicy: 'no-referrer',
                        draggable: false,
                        onLoad: () => setPhotoNeutrePrete(true),
                        onError: handleErreurPhotoNeutre,
                        style: {
                          position: 'absolute',
                          inset: 0,
                          width: '100%',
                          height: '100%',
                          objectFit: 'cover',
                          borderRadius: '50%',
                          display: 'block',
                          opacity: photoNeutrePrete ? 1 : 0,
                          transition: 'opacity 160ms ease',
                        },
                      })
                    ) : (
                      <Image
                        source={{ uri: photoNeutreAffichable }}
                        style={[
                          styles.lockedPhoto,
                          { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, opacity: photoNeutrePrete ? 1 : 0 },
                        ]}
                        resizeMode="cover"
                        onLoad={() => setPhotoNeutrePrete(true)}
                        onError={handleErreurPhotoNeutre}
                      />
                    ))}
                  <View style={styles.lockOverlayPill}>
                    <Ionicons name="lock-closed" size={13} color="#FFFFFF" />
                  </View>
                </View>

                <Text style={styles.lockedKey}>{resultatNeutre.lookupKey}</Text>
                <Text style={styles.lockedDesc}>
                  Ce résultat est protégé. Après déblocage, votre relevé officiel PDF (1 page) sera téléchargé directement dans l'explorateur de fichiers de votre téléphone.
                </Text>

                {estVipActif ? (
                  /* Bannière d'acquisition VIP (avec option d'achat si crédits épuisés) */
                  <View style={styles.vipGateCard}>
                    <View style={styles.vipGateHeader}>
                      <Ionicons name="sparkles" size={18} color="#6B1124" />
                      <Text style={styles.vipGateTitle}>
                        {creditsDisponibles > 0
                          ? `Abonné VIP actif · ${creditsDisponibles} crédit${creditsDisponibles > 1 ? 's' : ''} restant${creditsDisponibles > 1 ? 's' : ''}`
                          : 'Crédits d’acquisition VIP épuisés (0 / 10)'}
                      </Text>
                    </View>
                    <Text style={styles.vipGateSub}>
                      {creditsDisponibles > 0
                        ? 'Utilisez 1 crédit d’acquisition VIP pour débloquer et télécharger immédiatement votre PDF d’une page (sans occuper de place en bibliothèque).'
                        : 'Vos 10 acquisitions VIP du mois sont épuisées. Vous pouvez tout de même débloquer et télécharger ce résultat pour 200 FCFA.'}
                    </Text>

                    {creditsDisponibles > 0 ? (
                      <TouchableOpacity
                        style={[styles.btnPrimaryFull, acquisitionVipEnCours && { opacity: 0.65 }]}
                        onPress={handleAcquisitionVip}
                        disabled={acquisitionVipEnCours}
                      >
                        {acquisitionVipEnCours ? (
                          <ActivityIndicator size="small" color="#FAF6EB" />
                        ) : (
                          <>
                            <Ionicons name="sparkles-outline" size={17} color="#FAF6EB" />
                            <Text style={styles.btnPrimaryFullTxt}>
                              Acquérir (1 crédit VIP) &amp; Télécharger le PDF
                            </Text>
                          </>
                        )}
                      </TouchableOpacity>
                    ) : (
                      <TouchableOpacity
                        style={styles.btnPrimaryFull}
                        onPress={() => setModaleAchatVisible(true)}
                      >
                        <Ionicons name="card-outline" size={17} color="#FAF6EB" />
                        <Text style={styles.btnPrimaryFullTxt}>
                          Acheter ce résultat (200 FCFA) &amp; Télécharger
                        </Text>
                      </TouchableOpacity>
                    )}

                    {creditsDisponibles > 0 && (
                      <TouchableOpacity
                        style={styles.btnSecondaryOutline}
                        onPress={() => setModaleAchatVisible(true)}
                      >
                        <Text style={styles.btnSecondaryOutlineTxt}>
                          Ou acheter directement à l'acte (200 FCFA)
                        </Text>
                      </TouchableOpacity>
                    )}
                  </View>
                ) : (
                  /* Non-abonné : ouverture directe vers ModaleAchat */
                  <View style={styles.vipGateCard}>
                    <View style={styles.vipGateHeader}>
                      <Ionicons name="lock-closed" size={18} color="#6B1124" />
                      <Text style={styles.vipGateTitle}>Déblocage requis · 200 FCFA</Text>
                    </View>
                    <Text style={styles.vipGateSub}>
                      Réglez 200 FCFA par Mobile Money (ou activez le Pass VIP) pour débloquer et télécharger immédiatement votre relevé PDF d'une page.
                    </Text>
                    <TouchableOpacity
                      style={styles.btnPrimaryFull}
                      onPress={() => setModaleAchatVisible(true)}
                    >
                      <Ionicons name="key-outline" size={17} color="#FAF6EB" />
                      <Text style={styles.btnPrimaryFullTxt}>
                        Ouvrir la modale d'achat (200 FCFA)
                      </Text>
                    </TouchableOpacity>
                  </View>
                )}
              </View>
            )}
          </ScrollView>

          {/* ModaleAchat réutilisée en mode résultat d'examen (200 FCFA) */}
          <ModaleAchat
            visible={modaleAchatVisible}
            onClose={() => setModaleAchatVisible(false)}
            onSuccess={handleSuccesAchat}
            documentTitle={`Résultat : ${resultatNeutre.titre} (${resultatNeutre.lookupKey})`}
            documentId={resultatNeutre.entryId}
            documentPrix={200}
            documentAuthorId={resultatNeutre.authorId}
            forcerAchatPermanent
            resultatExamen={{
              entryId: resultatNeutre.entryId,
              titre: resultatNeutre.titre,
              prix: 200,
              authorId: resultatNeutre.authorId,
            }}
          />

          <ModaleConnexionRequise
            visible={modaleConnexionVisible}
            motif="vip"
            onClose={() => setModaleConnexionVisible(false)}
            onConnexionReussie={() => setModaleConnexionVisible(false)}
          />
        </View>
      </View>
    </Modal>
  );
}

const getStyles = (c: any) =>
  StyleSheet.create({
    backdrop: {
      flex: 1,
      backgroundColor: 'rgba(20, 8, 12, 0.64)',
      justifyContent: 'flex-end',
    },
    sheet: {
      backgroundColor: c.fond,
      borderTopLeftRadius: 24,
      borderTopRightRadius: 24,
      maxHeight: '92%',
      minHeight: '52%',
      overflow: 'hidden',
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      paddingHorizontal: 18,
      paddingVertical: 14,
      backgroundColor: c.fondCarte,
      borderBottomWidth: 1,
      borderBottomColor: c.bordure,
    },
    headerSession: {
      fontSize: 11,
      fontWeight: '800',
      color: c.primaire,
      textTransform: 'uppercase',
      letterSpacing: 0.5,
    },
    headerTitle: {
      fontSize: 15.5,
      fontWeight: '800',
      color: c.texte,
      marginTop: 2,
    },
    closeBtn: {
      width: 34,
      height: 34,
      borderRadius: 17,
      backgroundColor: c.fond,
      alignItems: 'center',
      justifyContent: 'center',
    },
    scrollContent: {
      padding: 18,
      paddingBottom: 34,
    },
    centerBox: {
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: 44,
      gap: 12,
    },
    mutedTxt: {
      fontSize: 13.5,
      color: c.texteSecondaire,
      textAlign: 'center',
    },
    errorTxt: {
      fontSize: 14,
      color: '#DC2626',
      fontWeight: '700',
      textAlign: 'center',
    },
    unlockedWrap: {
      gap: 14,
    },
    downloadBanner: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      backgroundColor: c.estSombre ? '#241418' : '#FFFDF8',
      borderWidth: 1.5,
      borderColor: '#6B1124',
      borderRadius: 16,
      padding: 14,
    },
    downloadBannerTitle: {
      fontSize: 13.5,
      fontWeight: '800',
      color: c.texte,
    },
    downloadBannerSub: {
      fontSize: 11.5,
      color: c.texteSecondaire,
      marginTop: 3,
      lineHeight: 16,
    },
    btnDownload: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      backgroundColor: '#6B1124',
      paddingHorizontal: 13,
      paddingVertical: 10,
      borderRadius: 12,
    },
    btnDownloadTxt: {
      color: '#FAF6EB',
      fontSize: 12.5,
      fontWeight: '800',
    },
    previewPaper: {
      backgroundColor: c.fondCarte,
      borderRadius: 18,
      padding: 16,
      borderWidth: 1,
      borderColor: c.bordure,
      gap: 14,
    },
    paperTopRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 14,
    },
    paperPhotoBox: {
      width: 72,
      height: 82,
      borderRadius: 12,
      backgroundColor: c.estSombre ? '#27272A' : '#ECEAE6',
      position: 'relative',
      overflow: 'hidden',
      alignItems: 'center',
      justifyContent: 'center',
    },
    paperPhoto: {
      width: '100%',
      height: '100%',
    },
    paperLabel: {
      fontSize: 10,
      fontWeight: '800',
      color: c.primaire,
      letterSpacing: 0.5,
    },
    paperName: {
      fontSize: 16,
      fontWeight: '900',
      color: c.texte,
    },
    paperMeta: {
      fontSize: 12,
      color: c.texteSecondaire,
      fontWeight: '600',
    },
    summaryRow: {
      flexDirection: 'row',
      gap: 10,
    },
    summaryBox: {
      flex: 1,
      backgroundColor: c.fond,
      borderRadius: 12,
      padding: 12,
      borderWidth: 1,
      borderColor: c.bordure,
    },
    summaryLabel: {
      fontSize: 10,
      fontWeight: '800',
      color: c.texteSecondaire,
    },
    summaryValue: {
      fontSize: 17,
      fontWeight: '900',
      color: c.primaire,
      marginTop: 4,
    },
    tableBox: {
      borderRadius: 12,
      overflow: 'hidden',
      borderWidth: 1,
      borderColor: c.bordure,
    },
    tableHeader: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      backgroundColor: '#6B1124',
      paddingHorizontal: 12,
      paddingVertical: 8,
    },
    tableHeaderTxt: {
      color: '#FAF6EB',
      fontSize: 11.5,
      fontWeight: '800',
    },
    tableRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      paddingHorizontal: 12,
      paddingVertical: 8,
      backgroundColor: c.fondCarte,
      borderTopWidth: 0.5,
      borderTopColor: c.bordure,
    },
    tableRowAlt: {
      backgroundColor: c.fond,
    },
    tableCellMat: {
      flex: 1,
      fontSize: 12.5,
      color: c.texte,
      fontWeight: '600',
      paddingRight: 8,
    },
    tableCellNote: {
      fontSize: 12.5,
      color: c.primaire,
      fontWeight: '800',
    },
    lockedWrap: {
      alignItems: 'center',
      gap: 12,
      paddingTop: 8,
    },
    lockedPhotoCircle: {
      width: 96,
      height: 96,
      borderRadius: 48,
      backgroundColor: c.estSombre ? '#27272A' : '#ECEAE6',
      alignItems: 'center',
      justifyContent: 'center',
      position: 'relative',
      overflow: 'hidden',
      borderWidth: 2,
      borderColor: c.bordure,
    },
    lockedPhoto: {
      width: '100%',
      height: '100%',
    },
    lockOverlayPill: {
      position: 'absolute',
      bottom: 4,
      right: 4,
      width: 26,
      height: 26,
      borderRadius: 13,
      backgroundColor: '#6B1124',
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: 2,
      borderColor: '#FFFFFF',
    },
    miniSilhouette: {
      alignItems: 'center',
      justifyContent: 'center',
    },
    miniHead: {
      width: 28,
      height: 28,
      borderRadius: 14,
      backgroundColor: c.estSombre ? '#52525B' : '#BDB9B4',
      marginBottom: 4,
    },
    miniBody: {
      width: 50,
      height: 24,
      borderTopLeftRadius: 25,
      borderTopRightRadius: 25,
      backgroundColor: c.estSombre ? '#52525B' : '#BDB9B4',
    },
    lockedKey: {
      fontSize: 16,
      fontWeight: '900',
      color: c.texte,
      letterSpacing: 0.4,
    },
    lockedDesc: {
      fontSize: 13,
      color: c.texteSecondaire,
      textAlign: 'center',
      lineHeight: 19,
      paddingHorizontal: 8,
    },
    vipGateCard: {
      width: '100%',
      backgroundColor: c.fondCarte,
      borderRadius: 18,
      padding: 16,
      borderWidth: 1.2,
      borderColor: c.bordureElevee || c.bordure,
      gap: 12,
      marginTop: 6,
    },
    vipGateHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
    },
    vipGateTitle: {
      flex: 1,
      fontSize: 14,
      fontWeight: '800',
      color: c.texte,
    },
    vipGateSub: {
      fontSize: 12.5,
      color: c.texteSecondaire,
      lineHeight: 18,
    },
    btnPrimaryFull: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
      backgroundColor: '#6B1124',
      paddingVertical: 14,
      paddingHorizontal: 16,
      borderRadius: 14,
      width: '100%',
    },
    btnPrimaryFullTxt: {
      color: '#FAF6EB',
      fontSize: 13.5,
      fontWeight: '800',
    },
    btnSecondaryOutline: {
      paddingVertical: 11,
      paddingHorizontal: 14,
      borderRadius: 12,
      borderWidth: 1.2,
      borderColor: '#6B1124',
      alignItems: 'center',
    },
    btnSecondaryOutlineTxt: {
      color: c.primaire,
      fontSize: 12.5,
      fontWeight: '800',
    },
  });

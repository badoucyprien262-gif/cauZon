import React, { useState, useEffect, useMemo } from 'react';
import {
  StyleSheet,
  Text,
  View,
  Modal,
  TouchableOpacity,
  TextInput,
  ScrollView,
  ActivityIndicator,
  Switch,
} from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import { Ionicons } from './AppIcon';
import { useApp } from '../store/ContexteApp';
import type { NaturePublication } from '../types';
import {
  analyserFichierResultats,
  associerZipPhotosAuxLignes,
} from '../services/parseurResultatsImport';
import {
  construireCleCampagneNormalisee,
  publierLotResultatsPosteur,
  verifierDisponibiliteCleCampagne,
} from '../services/serviceResultatsExamens';
import type {
  LigneResultatImportee,
  ResultatAnalyseFichierImport,
} from '../types/resultatsExamens';

interface ModalePublicationResultatsProps {
  visible: boolean;
  onClose: () => void;
  onSuccess: () => void;
}

const DUREES_RAPIDES = [7, 15, 30, 45];

/**
 * Assistant en 2 étapes dédié aux publications temporaires de résultats d'examens/contrôles :
 * - Étape 1 : Import `.xlsx` (prioritaire) ou `.csv` + `.zip` photos optionnel,
 *             lecture par en-têtes (ordre libre), MATRICULE & NOM_PRENOMS obligatoires,
 *             Matières & Notes optionnels mais mutuellement obligatoires si activés.
 * - Étape 2 : Choix libre Préfixe + Année (`PREFIXE-ANNEE:MATRICULE`), durée <= 45 jours,
 *             accès Gratuit (0 F) ou Payant (200 F · Commercial +50 F / Bénévole 0 F).
 */
export default function ModalePublicationResultats({
  visible,
  onClose,
  onSuccess,
}: ModalePublicationResultatsProps) {
  const { couleurs, afficherToast } = useApp();
  const styles = getStyles(couleurs);

  const [etape, setEtape] = useState<1 | 2>(1);

  // Étape 1 : Import fichiers
  const [fichierTableur, setFichierTableur] = useState<{ uri: string; name: string } | null>(null);
  const [fichierZip, setFichierZip] = useState<{ uri: string; name: string } | null>(null);
  const [activerMatieresNotes, setActiverMatieresNotes] = useState(false);
  const [analyseEnCours, setAnalyseEnCours] = useState(false);
  const [analyse, setAnalyse] = useState<ResultatAnalyseFichierImport | null>(null);
  const [lignesFinales, setLignesFinales] = useState<LigneResultatImportee[]>([]);
  const [photosAssociees, setPhotosAssociees] = useState(0);

  // Étape 2 : Paramètres finaux
  const [titre, setTitre] = useState('');
  const [etablissement, setEtablissement] = useState('');
  const [prefixe, setPrefixe] = useState('');
  const [anneeTxt, setAnneeTxt] = useState(String(new Date().getFullYear()));
  const [dureeJoursTxt, setDureeJoursTxt] = useState('30');
  const [estGratuit, setEstGratuit] = useState(true);
  const [naturePublication, setNaturePublication] = useState<NaturePublication>('commercial');

  const [verifCleEnCours, setVerifCleEnCours] = useState(false);
  const [cleDisponible, setCleDisponible] = useState<boolean | null>(null);
  const [cleMessage, setCleMessage] = useState<string>('');

  const [publicationEnCours, setPublicationEnCours] = useState(false);
  const [progressionPct, setProgressionPct] = useState(0);
  const [progressionLibelle, setProgressionLibelle] = useState('');

  useEffect(() => {
    if (!visible) {
      setEtape(1);
      setFichierTableur(null);
      setFichierZip(null);
      setActiverMatieresNotes(false);
      setAnalyse(null);
      setLignesFinales([]);
      setPhotosAssociees(0);
      setTitre('');
      setEtablissement('');
      setPrefixe('');
      setAnneeTxt(String(new Date().getFullYear()));
      setDureeJoursTxt('30');
      setEstGratuit(true);
      setNaturePublication('commercial');
      setCleDisponible(null);
      setCleMessage('');
      setPublicationEnCours(false);
      setProgressionPct(0);
      setProgressionLibelle('');
    }
  }, [visible]);

  const executerAnalyse = async (
    tableur: { uri: string; name: string },
    zip: { uri: string; name: string } | null,
    avecMatieresNotes: boolean
  ) => {
    setAnalyseEnCours(true);
    try {
      const res = await analyserFichierResultats({
        fileUri: tableur.uri,
        fileName: tableur.name,
        activerMatieresNotes: avecMatieresNotes,
      });
      setAnalyse(res);

      let lignes = res.lignesValides;
      let matched = 0;

      if (res.ok && zip) {
        const zipRes = await associerZipPhotosAuxLignes(zip.uri, lignes);
        lignes = zipRes.lignesMisesAJour;
        matched = zipRes.photosAssocieesCount;
      }

      setLignesFinales(lignes);
      setPhotosAssociees(matched);
    } finally {
      setAnalyseEnCours(false);
    }
  };

  const choisirFichierTableur = async () => {
    try {
      const pick = await DocumentPicker.getDocumentAsync({
        type: [
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'application/vnd.ms-excel',
          'text/csv',
          'text/comma-separated-values',
          '*/*',
        ],
        copyToCacheDirectory: true,
      });
      if (pick.canceled || !pick.assets?.length) return;
      const asset = pick.assets[0];
      const name = asset.name || 'resultats.xlsx';
      if (!/\.(xlsx|xls|csv)$/i.test(name)) {
        afficherToast('Choisissez un fichier .xlsx (recommandé) ou .csv.', 'Format non pris en charge', 'erreur');
        return;
      }
      const next = { uri: asset.uri, name };
      setFichierTableur(next);
      await executerAnalyse(next, fichierZip, activerMatieresNotes);
    } catch (err: any) {
      afficherToast(err?.message || 'Sélection du fichier impossible.', 'Erreur', 'erreur');
    }
  };

  const choisirFichierZip = async () => {
    try {
      const pick = await DocumentPicker.getDocumentAsync({
        type: ['application/zip', 'application/x-zip-compressed', '*/*'],
        copyToCacheDirectory: true,
      });
      if (pick.canceled || !pick.assets?.length) return;
      const asset = pick.assets[0];
      const name = asset.name || 'photos.zip';
      if (!/\.zip$/i.test(name)) {
        afficherToast('Veuillez sélectionner une archive .zip contenant les photos.', 'Format invalide', 'erreur');
        return;
      }
      const nextZip = { uri: asset.uri, name };
      setFichierZip(nextZip);
      if (fichierTableur) {
        await executerAnalyse(fichierTableur, nextZip, activerMatieresNotes);
      }
    } catch (err: any) {
      afficherToast(err?.message || 'Impossible de lire cette archive ZIP.', 'Erreur', 'erreur');
    }
  };

  const handleToggleMatieresNotes = async (val: boolean) => {
    setActiverMatieresNotes(val);
    if (fichierTableur) {
      await executerAnalyse(fichierTableur, fichierZip, val);
    }
  };

  const anneeNum = Number(anneeTxt.replace(/[^\d]/g, '').slice(0, 4));
  const dureeJoursNum = Math.min(45, Math.max(1, Math.floor(Number(dureeJoursTxt) || 0)));
  const cleApercu = useMemo(
    () => construireCleCampagneNormalisee(prefixe, anneeNum),
    [prefixe, anneeNum]
  );

  // Vérification automatique de disponibilité de PREFIXE-ANNEE à l'étape 2
  useEffect(() => {
    if (etape !== 2 || !cleApercu || anneeNum < 2000 || anneeNum > 2100) {
      setCleDisponible(null);
      setCleMessage('');
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      setVerifCleEnCours(true);
      const res = await verifierDisponibiliteCleCampagne(prefixe, anneeNum);
      if (!cancelled) {
        setVerifCleEnCours(false);
        setCleDisponible(res.available);
        setCleMessage(res.message || '');
      }
    }, 450);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [etape, cleApercu, prefixe, anneeNum]);

  const peutPasserEtape2 = Boolean(analyse?.ok && lignesFinales.length > 0 && !analyseEnCours);
  const peutPublier = Boolean(
    peutPasserEtape2 &&
      titre.trim().length >= 3 &&
      cleApercu.length >= 7 &&
      anneeNum >= 2000 &&
      anneeNum <= 2100 &&
      Number(dureeJoursTxt) >= 1 &&
      Number(dureeJoursTxt) <= 45 &&
      cleDisponible !== false &&
      !verifCleEnCours &&
      !publicationEnCours
  );

  const lancerPublication = async () => {
    if (!peutPublier || !analyse) return;
    setPublicationEnCours(true);
    setProgressionPct(5);
    setProgressionLibelle('Préparation de la publication temporaire…');

    const hasMatieresNotesFinal = Boolean(
      activerMatieresNotes || (analyse.colonnesDetectees.matieres && analyse.colonnesDetectees.notes)
    );

    const res = await publierLotResultatsPosteur({
      titre,
      etablissement,
      prefixe,
      annee: anneeNum,
      dureeJours: dureeJoursNum,
      estGratuit,
      naturePublication: estGratuit ? 'benevole' : naturePublication,
      hasMatieresNotes: hasMatieresNotesFinal,
      lignes: lignesFinales,
      onProgress: (pct, lib) => {
        setProgressionPct(pct);
        setProgressionLibelle(lib);
      },
    });

    setPublicationEnCours(false);

    if (!res.success) {
      afficherToast(res.message, 'Publication impossible', 'erreur');
      return;
    }

    afficherToast(res.message, 'Résultats publiés', 'succes');
    onSuccess();
    onClose();
  };

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={() => !publicationEnCours && onClose()}>
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          <View style={styles.header}>
            <View style={{ flex: 1 }}>
              <Text style={styles.headerStep}>
                Résultats temporaires · Étape {etape} / 2
              </Text>
              <Text style={styles.headerTitle}>
                {etape === 1 ? 'Importer le tableau & les photos' : 'Clé de recherche, durée & accès'}
              </Text>
            </View>
            {!publicationEnCours && (
              <TouchableOpacity style={styles.closeBtn} onPress={onClose}>
                <Ionicons name="close" size={20} color={couleurs.texte} />
              </TouchableOpacity>
            )}
          </View>

          <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
            {etape === 1 ? (
              <View style={styles.sectionStack}>
                {/* Rappel des colonnes */}
                <View style={styles.infoBox}>
                  <Text style={styles.infoBoxTitle}>Format reconnu par en-têtes (ordre libre)</Text>
                  <Text style={styles.infoBoxTxt}>
                    • Obligatoires : <Text style={styles.bold}>MATRICULE</Text> et <Text style={styles.bold}>NOM_PRENOMS</Text>
                    {'\n'}• Optionnels : <Text style={styles.bold}>MOYENNE</Text>, <Text style={styles.bold}>STATUT</Text>, <Text style={styles.bold}>PHOTO</Text>
                    {'\n'}• Optionnels (mutuellement obligatoires si activés) : <Text style={styles.bold}>MATIERES</Text> et <Text style={styles.bold}>NOTES</Text> (séparées par « ; »)
                  </Text>
                </View>

                {/* Bouton fichier .xlsx / .csv */}
                <TouchableOpacity style={styles.pickerBtn} onPress={choisirFichierTableur} activeOpacity={0.85}>
                  <Ionicons name="document-text-outline" size={24} color={couleurs.primaire} />
                  <View style={{ flex: 1 }}>
                    <Text style={styles.pickerTitle}>
                      {fichierTableur ? fichierTableur.name : 'Sélectionner le fichier (.xlsx prioritaire ou .csv)'}
                    </Text>
                    <Text style={styles.pickerSub}>
                      {fichierTableur ? 'Touchez pour changer de fichier' : 'Excel (.xlsx) recommandé ou CSV UTF-8'}
                    </Text>
                  </View>
                  <Ionicons name="cloud-upload-outline" size={20} color={couleurs.primaire} />
                </TouchableOpacity>

                {/* Option Matières & Notes (mutuellement obligatoires si activé) */}
                <View style={styles.toggleRow}>
                  <View style={{ flex: 1, paddingRight: 10 }}>
                    <Text style={styles.toggleTitle}>Inclure le détail Matières &amp; Notes</Text>
                    <Text style={styles.toggleSub}>
                      Optionnel par défaut. Dès l’activation, les deux colonnes MATIERES et NOTES deviennent obligatoires ensemble.
                    </Text>
                  </View>
                  <Switch
                    value={activerMatieresNotes}
                    onValueChange={handleToggleMatieresNotes}
                    trackColor={{ false: couleurs.bordure, true: '#6B1124' }}
                    thumbColor="#FFFFFF"
                  />
                </View>

                {/* Option archive .zip photos */}
                <TouchableOpacity style={styles.pickerBtnSecondary} onPress={choisirFichierZip} activeOpacity={0.85}>
                  <Ionicons name="images-outline" size={22} color={couleurs.primaire} />
                  <View style={{ flex: 1 }}>
                    <Text style={styles.pickerTitle}>
                      {fichierZip ? fichierZip.name : 'Ajouter un fichier .zip de photos (optionnel)'}
                    </Text>
                    <Text style={styles.pickerSub}>
                      Nommez les photos par MATRICULE (ex. CI001.jpg) ou via la colonne PHOTO. Sinon, silhouette grisée automatique.
                    </Text>
                  </View>
                  {fichierZip ? (
                    <TouchableOpacity
                      onPress={() => {
                        setFichierZip(null);
                        if (fichierTableur) void executerAnalyse(fichierTableur, null, activerMatieresNotes);
                      }}
                    >
                      <Ionicons name="close-circle" size={20} color="#DC2626" />
                    </TouchableOpacity>
                  ) : null}
                </TouchableOpacity>

                {analyseEnCours && (
                  <View style={styles.loadingRow}>
                    <ActivityIndicator size="small" color={couleurs.primaire} />
                    <Text style={styles.loadingTxt}>Analyse des en-têtes et vérification des candidats…</Text>
                  </View>
                )}

                {analyse && !analyseEnCours && (
                  <View style={[styles.reportBox, !analyse.ok && styles.reportBoxErr]}>
                    <View style={styles.reportHead}>
                      <Ionicons
                        name={analyse.ok ? 'checkmark-circle' : 'alert-circle'}
                        size={18}
                        color={analyse.ok ? '#10B981' : '#DC2626'}
                      />
                      <Text style={[styles.reportTitle, !analyse.ok && { color: '#DC2626' }]}>
                        {analyse.ok
                          ? `${lignesFinales.length} candidat(s) prêts à publier`
                          : 'Correction requise avant publication'}
                      </Text>
                    </View>

                    {analyse.messageErreurGlobal ? (
                      <Text style={styles.reportErrTxt}>{analyse.messageErreurGlobal}</Text>
                    ) : null}

                    {analyse.ok && (
                      <Text style={styles.reportSub}>
                        Photos associées : {photosAssociees} · Silhouettes grisées :{' '}
                        {Math.max(0, lignesFinales.length - photosAssociees)}
                        {analyse.colonnesDetectees.moyenne ? ' · Moyenne ✓' : ''}
                        {analyse.colonnesDetectees.statut ? ' · Statut ✓' : ''}
                        {analyse.colonnesDetectees.matieres && analyse.colonnesDetectees.notes
                          ? ' · Matières & Notes ✓'
                          : ''}
                      </Text>
                    )}

                    {analyse.erreurs.slice(0, 6).map((err, idx) => (
                      <Text key={`${err.ligne}-${idx}`} style={styles.reportErrLine}>
                        • Ligne {err.ligne} : {err.message}
                      </Text>
                    ))}
                  </View>
                )}

                <TouchableOpacity
                  style={[styles.btnPrimary, !peutPasserEtape2 && styles.btnDisabled]}
                  disabled={!peutPasserEtape2}
                  onPress={() => setEtape(2)}
                >
                  <Text style={styles.btnPrimaryTxt}>Continuer vers la configuration finale</Text>
                  <Ionicons name="arrow-forward" size={16} color="#FAF6EB" />
                </TouchableOpacity>
              </View>
            ) : (
              <View style={styles.sectionStack}>
                {/* Titre & Établissement */}
                <View style={styles.fieldGroup}>
                  <Text style={styles.label}>Intitulé de l'examen / contrôle *</Text>
                  <TextInput
                    style={styles.input}
                    value={titre}
                    onChangeText={setTitre}
                    placeholder="Ex. Résultats Partiel Semestre 1 — Droit L2"
                    placeholderTextColor={couleurs.texteSecondaire}
                    editable={!publicationEnCours}
                  />
                </View>

                <View style={styles.fieldGroup}>
                  <Text style={styles.label}>Établissement / Faculté (optionnel)</Text>
                  <TextInput
                    style={styles.input}
                    value={etablissement}
                    onChangeText={setEtablissement}
                    placeholder="Ex. Université Félix Houphouët-Boigny"
                    placeholderTextColor={couleurs.texteSecondaire}
                    editable={!publicationEnCours}
                  />
                </View>

                {/* Préfixe + Année libres */}
                <View style={styles.twoCols}>
                  <View style={{ flex: 1.4 }}>
                    <Text style={styles.label}>Préfixe libre *</Text>
                    <TextInput
                      style={styles.input}
                      value={prefixe}
                      onChangeText={setPrefixe}
                      placeholder="Ex. BAC, L2DROIT"
                      placeholderTextColor={couleurs.texteSecondaire}
                      autoCapitalize="characters"
                      editable={!publicationEnCours}
                    />
                  </View>
                  <View style={{ flex: 0.9 }}>
                    <Text style={styles.label}>Année *</Text>
                    <TextInput
                      style={styles.input}
                      value={anneeTxt}
                      onChangeText={(t) => setAnneeTxt(t.replace(/[^\d]/g, '').slice(0, 4))}
                      keyboardType="number-pad"
                      placeholder="2026"
                      placeholderTextColor={couleurs.texteSecondaire}
                      editable={!publicationEnCours}
                    />
                  </View>
                </View>

                {/* Aperçu de la clé exacte */}
                <View style={styles.keyPreviewBox}>
                  <Text style={styles.keyPreviewLabel}>Format exact de recherche pour vos candidats :</Text>
                  <Text style={styles.keyPreviewValue}>
                    {cleApercu ? `${cleApercu}:MATRICULE` : 'PREFIXE-ANNEE:MATRICULE'}
                  </Text>
                  {verifCleEnCours ? (
                    <Text style={styles.keyStatusNeutral}>Vérification de disponibilité…</Text>
                  ) : cleMessage ? (
                    <Text style={[styles.keyStatusNeutral, { color: cleDisponible ? '#10B981' : '#DC2626' }]}>
                      {cleMessage}
                    </Text>
                  ) : null}
                </View>

                {/* Durée de validité (1 à 45 jours max) */}
                <View style={styles.fieldGroup}>
                  <Text style={styles.label}>Durée d'affichage avant purge automatique (45 jours max) *</Text>
                  <View style={styles.pillsRow}>
                    {DUREES_RAPIDES.map((d) => {
                      const active = Number(dureeJoursTxt) === d;
                      return (
                        <TouchableOpacity
                          key={d}
                          style={[styles.pillBtn, active && styles.pillBtnActive]}
                          onPress={() => setDureeJoursTxt(String(d))}
                          disabled={publicationEnCours}
                        >
                          <Text style={[styles.pillBtnTxt, active && styles.pillBtnTxtActive]}>{d} j</Text>
                        </TouchableOpacity>
                      );
                    })}
                    <TextInput
                      style={[styles.input, { width: 72, textAlign: 'center', paddingVertical: 8 }]}
                      value={dureeJoursTxt}
                      onChangeText={(t) => {
                        const n = t.replace(/[^\d]/g, '').slice(0, 2);
                        setDureeJoursTxt(Number(n) > 45 ? '45' : n);
                      }}
                      keyboardType="number-pad"
                      editable={!publicationEnCours}
                    />
                  </View>
                </View>

                {/* Gratuit vs Payant (200 FCFA) */}
                <View style={styles.fieldGroup}>
                  <Text style={styles.label}>Modèle d'accès des candidats *</Text>
                  <View style={styles.twoCols}>
                    <TouchableOpacity
                      style={[styles.choiceCard, estGratuit && styles.choiceCardActive]}
                      onPress={() => setEstGratuit(true)}
                      disabled={publicationEnCours}
                    >
                      <Text style={[styles.choiceTitle, estGratuit && styles.choiceTitleActive]}>Gratuit (0 FCFA)</Text>
                      <Text style={styles.choiceSub}>Accès direct + téléchargement PDF</Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                      style={[styles.choiceCard, !estGratuit && styles.choiceCardActive]}
                      onPress={() => setEstGratuit(false)}
                      disabled={publicationEnCours}
                    >
                      <Text style={[styles.choiceTitle, !estGratuit && styles.choiceTitleActive]}>Payant (200 FCFA)</Text>
                      <Text style={styles.choiceSub}>VIP (1 crédit) ou achat 200 F</Text>
                    </TouchableOpacity>
                  </View>
                </View>

                {/* Mode posteur Commercial (+50 F) vs Bénévole (0 F) si payant */}
                {!estGratuit && (
                  <View style={styles.fieldGroup}>
                    <Text style={styles.label}>Rémunération posteur (règle cauZon)</Text>
                    <View style={styles.twoCols}>
                      <TouchableOpacity
                        style={[styles.choiceCard, naturePublication === 'commercial' && styles.choiceCardActive]}
                        onPress={() => setNaturePublication('commercial')}
                        disabled={publicationEnCours}
                      >
                        <Text
                          style={[
                            styles.choiceTitle,
                            naturePublication === 'commercial' && styles.choiceTitleActive,
                          ]}
                        >
                          Commercial (+50 F)
                        </Text>
                        <Text style={styles.choiceSub}>+50 FCFA par déblocage unique</Text>
                      </TouchableOpacity>

                      <TouchableOpacity
                        style={[styles.choiceCard, naturePublication === 'benevole' && styles.choiceCardActive]}
                        onPress={() => setNaturePublication('benevole')}
                        disabled={publicationEnCours}
                      >
                        <Text
                          style={[
                            styles.choiceTitle,
                            naturePublication === 'benevole' && styles.choiceTitleActive,
                          ]}
                        >
                          Bénévole (0 F)
                        </Text>
                        <Text style={styles.choiceSub}>100 % reversé à la plateforme</Text>
                      </TouchableOpacity>
                    </View>
                  </View>
                )}

                {publicationEnCours && (
                  <View style={styles.progressBox}>
                    <View style={styles.progressTrack}>
                      <View style={[styles.progressBar, { width: `${progressionPct}%` }]} />
                    </View>
                    <Text style={styles.progressTxt}>
                      {progressionLibelle} ({progressionPct}%)
                    </Text>
                  </View>
                )}

                <View style={styles.twoCols}>
                  <TouchableOpacity
                    style={[styles.btnBack, publicationEnCours && styles.btnDisabled]}
                    disabled={publicationEnCours}
                    onPress={() => setEtape(1)}
                  >
                    <Ionicons name="arrow-back" size={16} color={couleurs.texte} />
                    <Text style={styles.btnBackTxt}>Retour</Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={[styles.btnPrimary, { flex: 1.5 }, !peutPublier && styles.btnDisabled]}
                    disabled={!peutPublier}
                    onPress={lancerPublication}
                  >
                    {publicationEnCours ? (
                      <ActivityIndicator size="small" color="#FAF6EB" />
                    ) : (
                      <>
                        <Ionicons name="checkmark-circle-outline" size={17} color="#FAF6EB" />
                        <Text style={styles.btnPrimaryTxt}>Publier ({lignesFinales.length})</Text>
                      </>
                    )}
                  </TouchableOpacity>
                </View>
              </View>
            )}
          </ScrollView>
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
    headerStep: {
      fontSize: 11,
      fontWeight: '800',
      color: c.primaire,
      textTransform: 'uppercase',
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
    body: {
      padding: 18,
      paddingBottom: 34,
    },
    sectionStack: {
      gap: 14,
    },
    infoBox: {
      backgroundColor: c.fondCarte,
      borderRadius: 14,
      padding: 13,
      borderWidth: 1,
      borderColor: c.bordure,
      borderLeftWidth: 3.5,
      borderLeftColor: '#6B1124',
      gap: 6,
    },
    infoBoxTitle: {
      fontSize: 12.5,
      fontWeight: '800',
      color: c.primaire,
    },
    infoBoxTxt: {
      fontSize: 12,
      color: c.texteSecondaire,
      lineHeight: 18,
    },
    bold: {
      fontWeight: '800',
      color: c.texte,
    },
    pickerBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      backgroundColor: c.fondCarte,
      borderWidth: 1.5,
      borderColor: '#6B1124',
      borderRadius: 16,
      padding: 15,
    },
    pickerBtnSecondary: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      backgroundColor: c.fondCarte,
      borderWidth: 1,
      borderColor: c.bordure,
      borderRadius: 16,
      padding: 14,
    },
    pickerTitle: {
      fontSize: 13.5,
      fontWeight: '800',
      color: c.texte,
    },
    pickerSub: {
      fontSize: 11.5,
      color: c.texteSecondaire,
      marginTop: 2,
      lineHeight: 16,
    },
    toggleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: c.fondCarte,
      borderRadius: 14,
      padding: 13,
      borderWidth: 1,
      borderColor: c.bordure,
    },
    toggleTitle: {
      fontSize: 13,
      fontWeight: '800',
      color: c.texte,
    },
    toggleSub: {
      fontSize: 11.5,
      color: c.texteSecondaire,
      marginTop: 2,
      lineHeight: 16,
    },
    loadingRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      padding: 10,
    },
    loadingTxt: {
      fontSize: 12.5,
      color: c.texteSecondaire,
      fontWeight: '600',
    },
    reportBox: {
      backgroundColor: c.fondCarte,
      borderRadius: 14,
      padding: 13,
      borderWidth: 1,
      borderColor: '#10B981',
      gap: 6,
    },
    reportBoxErr: {
      borderColor: '#DC2626',
    },
    reportHead: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 7,
    },
    reportTitle: {
      fontSize: 13.5,
      fontWeight: '800',
      color: '#10B981',
    },
    reportSub: {
      fontSize: 12,
      color: c.texteSecondaire,
    },
    reportErrTxt: {
      fontSize: 12,
      color: '#DC2626',
      fontWeight: '700',
      lineHeight: 17,
    },
    reportErrLine: {
      fontSize: 11.5,
      color: '#DC2626',
    },
    fieldGroup: {
      gap: 6,
    },
    label: {
      fontSize: 12,
      fontWeight: '800',
      color: c.texte,
    },
    input: {
      backgroundColor: c.fondCarte,
      borderWidth: 1.2,
      borderColor: c.bordure,
      borderRadius: 12,
      paddingHorizontal: 13,
      paddingVertical: 11,
      fontSize: 13.5,
      color: c.texte,
    },
    twoCols: {
      flexDirection: 'row',
      gap: 10,
      alignItems: 'stretch',
    },
    keyPreviewBox: {
      backgroundColor: c.fondCarte,
      borderRadius: 14,
      padding: 13,
      borderWidth: 1,
      borderColor: c.bordure,
      gap: 4,
    },
    keyPreviewLabel: {
      fontSize: 11,
      fontWeight: '700',
      color: c.texteSecondaire,
    },
    keyPreviewValue: {
      fontSize: 15.5,
      fontWeight: '900',
      color: c.primaire,
      letterSpacing: 0.4,
    },
    keyStatusNeutral: {
      fontSize: 11.5,
      fontWeight: '700',
      color: c.texteSecondaire,
    },
    pillsRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      flexWrap: 'wrap',
    },
    pillBtn: {
      paddingHorizontal: 13,
      paddingVertical: 9,
      borderRadius: 10,
      backgroundColor: c.fondCarte,
      borderWidth: 1,
      borderColor: c.bordure,
    },
    pillBtnActive: {
      backgroundColor: '#6B1124',
      borderColor: '#6B1124',
    },
    pillBtnTxt: {
      fontSize: 12.5,
      fontWeight: '800',
      color: c.texte,
    },
    pillBtnTxtActive: {
      color: '#FAF6EB',
    },
    choiceCard: {
      flex: 1,
      backgroundColor: c.fondCarte,
      borderRadius: 14,
      padding: 12,
      borderWidth: 1.2,
      borderColor: c.bordure,
      gap: 4,
    },
    choiceCardActive: {
      borderColor: '#6B1124',
      backgroundColor: c.estSombre ? 'rgba(107,17,36,0.22)' : 'rgba(107,17,36,0.06)',
    },
    choiceTitle: {
      fontSize: 13,
      fontWeight: '800',
      color: c.texte,
    },
    choiceTitleActive: {
      color: c.primaire,
    },
    choiceSub: {
      fontSize: 11,
      color: c.texteSecondaire,
      lineHeight: 15,
    },
    progressBox: {
      gap: 6,
    },
    progressTrack: {
      height: 8,
      borderRadius: 4,
      backgroundColor: c.bordure,
      overflow: 'hidden',
    },
    progressBar: {
      height: 8,
      backgroundColor: '#6B1124',
    },
    progressTxt: {
      fontSize: 12,
      fontWeight: '700',
      color: c.primaire,
      textAlign: 'center',
    },
    btnPrimary: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
      backgroundColor: '#6B1124',
      paddingVertical: 14,
      paddingHorizontal: 16,
      borderRadius: 14,
    },
    btnPrimaryTxt: {
      color: '#FAF6EB',
      fontSize: 13.5,
      fontWeight: '800',
    },
    btnBack: {
      flex: 0.7,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
      backgroundColor: c.fondCarte,
      borderWidth: 1.2,
      borderColor: c.bordure,
      paddingVertical: 14,
      borderRadius: 14,
    },
    btnBackTxt: {
      fontSize: 13,
      fontWeight: '800',
      color: c.texte,
    },
    btnDisabled: {
      opacity: 0.45,
    },
  });

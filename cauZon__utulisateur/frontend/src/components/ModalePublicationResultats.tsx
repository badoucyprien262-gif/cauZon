import React, { useState, useEffect, useMemo, useRef } from 'react';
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
import ConteneurClavierAdaptatif from './ConteneurClavierAdaptatif';
import { useApp } from '../store/ContexteApp';
import type { NaturePublication } from '../types';
import {
  analyserFichierResultats,
  associerZipPhotosAuxLignes,
  parserCorrespondancePhotosTxt,
} from '../services/parseurResultatsImport';
import {
  construireConstatFactuelFichier,
  detecterFormatDepuisImage,
  LIBELLES_FORMAT_RESULTAT,
} from '../services/detecteurFormatResultats';
import {
  construireCleCampagneNormalisee,
  publierLotResultatsPosteur,
  verifierDisponibiliteCleCampagne,
} from '../services/serviceResultatsExamens';
import type {
  ConfigStatutImport,
  DetectionFormatResultat,
  LigneResultatImportee,
  ModeStatutImport,
  OperateurComparaisonStatut,
  ResultatAnalyseFichierImport,
  TypeFormatResultat,
} from '../types/resultatsExamens';

interface ModalePublicationResultatsProps {
  visible: boolean;
  /** Préférence posteur (`auto_detect_results_enabled`, true par défaut) */
  autoDetectResultsEnabled?: boolean;
  onClose: () => void;
  onSuccess: () => void;
}

interface PalierUi {
  id: string;
  operateur: OperateurComparaisonStatut;
  seuilTxt: string;
  libelle: string;
}

const DUREES_RAPIDES = [7, 15, 30, 45];
const OPERATEURS_STATUT: OperateurComparaisonStatut[] = ['>=', '>', '<=', '<'];
const DECIMALES_ARRONDI: Array<0 | 1 | 2> = [0, 1, 2];
const FORMATS_RESULTAT_CHOIX: TypeFormatResultat[] = [
  'exam_session',
  'course_grade',
  'internal_exam',
  'official_exam',
  'period_summary',
];

interface CasRapideResultat {
  id: string;
  label: string;
  resultKind: TypeFormatResultat | null;
  periodCode: string | null;
  periodLabel: string;
}

const CAS_RAPIDES_RESULTAT: CasRapideResultat[] = [
  { id: 'c1_t1', label: '1 classe · 1 trimestre', resultKind: 'internal_exam', periodCode: 'T1', periodLabel: '1er Trimestre' },
  { id: 't2', label: '2 trimestres', resultKind: 'period_summary', periodCode: 'T1_T2', periodLabel: '2 trimestres (T1-T2)' },
  { id: 't3', label: '3 trimestres', resultKind: 'period_summary', periodCode: 'T1_T2_T3', periodLabel: '3 trimestres (T1-T2-T3)' },
  { id: 's1', label: '1 semestre', resultKind: 'internal_exam', periodCode: 'S1', periodLabel: '1er Semestre' },
  { id: 's2', label: '2 semestres', resultKind: 'period_summary', periodCode: 'S1_S2', periodLabel: '2 semestres (S1-S2)' },
  { id: 'sess1', label: '1 session', resultKind: 'official_exam', periodCode: 'SESSION_1', periodLabel: '1 session' },
  { id: 'sess2', label: '2 sessions', resultKind: 'official_exam', periodCode: 'SESSION_1_2', periodLabel: '2 sessions (Normale + Rattrapage)' },
  { id: 'libre', label: 'Libre', resultKind: null, periodCode: null, periodLabel: '' },
];

function creerPaliersParDefaut(): PalierUi[] {
  return [{ id: 'palier-1', operateur: '>=', seuilTxt: '10', libelle: 'ADMIS' }];
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formaterDateChamp(d: Date): string {
  return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()}`;
}

function formaterHeureChamp(d: Date): string {
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function formaterDateHeureFr(d: Date): string {
  try {
    return `${d.toLocaleDateString('fr-FR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    })} à ${pad2(d.getHours())}h${pad2(d.getMinutes())}`;
  } catch {
    return `${formaterDateChamp(d)} à ${formaterHeureChamp(d)}`;
  }
}

function parserDateHeureLocale(dateTxt: string, heureTxt: string): Date | null {
  const dm = String(dateTxt || '').trim().match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  const hm = String(heureTxt || '').trim().match(/^(\d{2}):(\d{2})$/);
  if (!dm || !hm) return null;

  const day = Number(dm[1]);
  const month = Number(dm[2]);
  const year = Number(dm[3]);
  const hours = Number(hm[1]);
  const minutes = Number(hm[2]);

  if (month < 1 || month > 12 || day < 1 || day > 31 || hours < 0 || hours > 23 || minutes < 0 || minutes > 59) {
    return null;
  }

  const dt = new Date(year, month - 1, day, hours, minutes, 0, 0);
  if (
    Number.isNaN(dt.getTime()) ||
    dt.getFullYear() !== year ||
    dt.getMonth() !== month - 1 ||
    dt.getDate() !== day
  ) {
    return null;
  }
  return dt;
}

function dateDemainMatin(): Date {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(8, 0, 0, 0);
  return d;
}

/**
 * Assistant en 2 étapes orienté utilisateur non technique pour les résultats temporaires :
 * - Étape 1 : Fichier des candidats (.xlsx ou .csv), option "Détails des matières et notes",
 *             option "Statut / Décision" (désactivée par défaut ; colonne fichier ou règle
 *             automatique sur moyenne/note avec >, >=, <, <= et arrondi préalable),
 *             Archive des photos (.zip) et Fichier de correspondance photos (.txt) optionnel.
 * - Étape 2 : Résumé lisible, clé libre `PREFIXE-ANNEE:MATRICULE`, début d'activation
 *             (immédiat ou programmé) + durée en jours entiers (1 à 45 j) + dates calculées,
 *             accès Gratuit (0 F) ou Payant (200 F · Commercial +50 F / Bénévole 0 F).
 */
export default function ModalePublicationResultats({
  visible,
  autoDetectResultsEnabled = true,
  onClose,
  onSuccess,
}: ModalePublicationResultatsProps) {
  const { couleurs, afficherToast } = useApp();
  const styles = getStyles(couleurs);

  const [etape, setEtape] = useState<1 | 2>(1);

  // Étape 1 : Fichiers & options
  const [fichierCandidats, setFichierCandidats] = useState<{ uri: string; name: string; file?: any } | null>(null);
  const [fichierComplementMatieres, setFichierComplementMatieres] = useState<{ uri: string; name: string; file?: any } | null>(null);
  const [fichierZip, setFichierZip] = useState<{ uri: string; name: string; file?: any } | null>(null);
  const [fichierTxtPhotos, setFichierTxtPhotos] = useState<{ uri: string; name: string; count: number; file?: any } | null>(null);
  const [erreurZip, setErreurZip] = useState<string | null>(null);
  const [zipPhotosDetectees, setZipPhotosDetectees] = useState(0);
  const [erreurTxtPhotos, setErreurTxtPhotos] = useState<string | null>(null);
  const [activerMatieresNotes, setActiverMatieresNotes] = useState(false);

  // Option Statut / Décision (DÉSACTIVÉE par défaut => statut = null)
  const [activerStatut, setActiverStatut] = useState(false);
  const [modeStatutActif, setModeStatutActif] = useState<'colonne_fichier' | 'regle_moyenne'>('regle_moyenne');
  const [decimalesArrondi, setDecimalesArrondi] = useState<0 | 1 | 2>(2);
  const [paliersUi, setPaliersUi] = useState<PalierUi[]>(creerPaliersParDefaut);
  const [libelleParDefaut, setLibelleParDefaut] = useState('AJOURNÉ');

  const [analyseEnCours, setAnalyseEnCours] = useState(false);
  const [analyse, setAnalyse] = useState<ResultatAnalyseFichierImport | null>(null);
  const [lignesFinales, setLignesFinales] = useState<LigneResultatImportee[]>([]);
  const [photosAssociees, setPhotosAssociees] = useState(0);

  // Détection automatique multi-formats / multi-périodes (active uniquement si préférence cochée)
  const [detectionFormat, setDetectionFormat] = useState<DetectionFormatResultat | null>(null);
  const [resultKindSelectionne, setResultKindSelectionne] = useState<TypeFormatResultat>('exam_session');
  const [periodeLabelSelectionnee, setPeriodeLabelSelectionnee] = useState('');
  const [periodeCodeSelectionne, setPeriodeCodeSelectionne] = useState<string | null>(null);
  const [casRapideSelectionne, setCasRapideSelectionne] = useState<string | null>(null);
  const [imageScanneeNom, setImageScanneeNom] = useState<string | null>(null);

  const appliquerCasRapide = (cas: CasRapideResultat) => {
    setCasRapideSelectionne(cas.id);
    if (cas.id === 'libre') {
      setPeriodeCodeSelectionne(null);
      return;
    }
    if (cas.resultKind) {
      // Préserver `course_grade` si 1 seule matière a été détectée et que le cas est mono-période
      const garderMatiereUnique =
        detectionFormat?.subject_count === 1 && (cas.id === 'c1_t1' || cas.id === 's1');
      setResultKindSelectionne(garderMatiereUnique ? 'course_grade' : cas.resultKind);
    }
    setPeriodeCodeSelectionne(cas.periodCode);
    setPeriodeLabelSelectionnee(cas.periodLabel);
  };

  // Étape 2 : Configuration finale & programmation
  const [titre, setTitre] = useState('');
  const [etablissement, setEtablissement] = useState('');
  const [prefixe, setPrefixe] = useState('');
  const [anneeTxt, setAnneeTxt] = useState(String(new Date().getFullYear()));
  const [modeActivation, setModeActivation] = useState<'immediat' | 'programme'>('immediat');
  const [dateActivationTxt, setDateActivationTxt] = useState(() => formaterDateChamp(dateDemainMatin()));
  const [heureActivationTxt, setHeureActivationTxt] = useState(() => formaterHeureChamp(dateDemainMatin()));
  const [dureeJoursTxt, setDureeJoursTxt] = useState('30');
  const [estGratuit, setEstGratuit] = useState(true);
  const [naturePublication, setNaturePublication] = useState<NaturePublication>('commercial');

  const [verifCleEnCours, setVerifCleEnCours] = useState(false);
  const [cleDisponible, setCleDisponible] = useState<boolean | null>(null);
  const [cleMessage, setCleMessage] = useState<string>('');

  const [publicationEnCours, setPublicationEnCours] = useState(false);
  const [progressionPct, setProgressionPct] = useState(0);
  const [progressionLibelle, setProgressionLibelle] = useState('');

  const analyseReqIdRef = useRef(0);

  const configStatutCourante = useMemo<ConfigStatutImport>(() => {
    const mode: ModeStatutImport = activerStatut ? modeStatutActif : 'aucun';
    return {
      mode,
      decimalesArrondi,
      paliers: paliersUi.map((p) => {
        const parsed = Number(String(p.seuilTxt || '').trim().replace(',', '.'));
        return {
          id: p.id,
          operateur: p.operateur,
          seuil: Number.isFinite(parsed) && String(p.seuilTxt || '').trim() !== '' ? parsed : NaN,
          libelle: p.libelle.trim(),
        };
      }),
      libelleParDefaut: libelleParDefaut.trim(),
    };
  }, [activerStatut, modeStatutActif, decimalesArrondi, paliersUi, libelleParDefaut]);

  useEffect(() => {
    if (!visible) {
      const demain = dateDemainMatin();
      setEtape(1);
      setFichierCandidats(null);
      setFichierComplementMatieres(null);
      setFichierZip(null);
      setFichierTxtPhotos(null);
      setErreurZip(null);
      setZipPhotosDetectees(0);
      setErreurTxtPhotos(null);
      setActiverMatieresNotes(false);
      setActiverStatut(false);
      setModeStatutActif('regle_moyenne');
      setDecimalesArrondi(2);
      setPaliersUi(creerPaliersParDefaut());
      setLibelleParDefaut('AJOURNÉ');
      setAnalyse(null);
      setLignesFinales([]);
      setPhotosAssociees(0);
      setDetectionFormat(null);
      setResultKindSelectionne('exam_session');
      setPeriodeLabelSelectionnee('');
      setPeriodeCodeSelectionne(null);
      setCasRapideSelectionne(null);
      setImageScanneeNom(null);
      setTitre('');
      setEtablissement('');
      setPrefixe('');
      setAnneeTxt(String(new Date().getFullYear()));
      setModeActivation('immediat');
      setDateActivationTxt(formaterDateChamp(demain));
      setHeureActivationTxt(formaterHeureChamp(demain));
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
    candidatsFile: { uri: string; name: string; file?: any },
    zipFile: { uri: string; name: string; file?: any } | null,
    txtFile: { uri: string; name: string; count: number; file?: any } | null,
    complementFile: { uri: string; name: string; file?: any } | null,
    avecMatieresNotes: boolean,
    cfgStatut: ConfigStatutImport
  ) => {
    const reqId = ++analyseReqIdRef.current;
    setAnalyseEnCours(true);
    setErreurZip(null);
    setErreurTxtPhotos(null);
    try {
      const res = await analyserFichierResultats({
        fileUri: candidatsFile.uri,
        fileName: candidatsFile.name,
        webFile: candidatsFile.file,
        activerMatieresNotes: avecMatieresNotes,
        autoDetectEnabled: autoDetectResultsEnabled,
        complementMatieresUri: complementFile?.uri || null,
        complementMatieresName: complementFile?.name || null,
        complementMatieresWebFile: complementFile?.file,
        configStatut: cfgStatut,
      });
      if (reqId !== analyseReqIdRef.current) return;
      setAnalyse(res);

      if (autoDetectResultsEnabled && res.detectionAuto) {
        setDetectionFormat(res.detectionAuto);
        setResultKindSelectionne(res.detectionAuto.result_kind);
        setPeriodeLabelSelectionnee(res.detectionAuto.detected_period_label || '');
        setPeriodeCodeSelectionne(res.detectionAuto.detected_period_code || null);
        setCasRapideSelectionne(null);
        setImageScanneeNom(null);
      } else if (!autoDetectResultsEnabled) {
        setDetectionFormat(null);
        setResultKindSelectionne('exam_session');
        setPeriodeLabelSelectionnee('');
        setPeriodeCodeSelectionne(null);
        setCasRapideSelectionne(null);
        setImageScanneeNom(null);
      }

      let lignes = res.lignesValides;
      let matched = 0;
      let zipValides = 0;

      if (res.ok && zipFile) {
        let mapTxt: Map<string, string> | null = null;
        if (txtFile) {
          const parsedTxt = await parserCorrespondancePhotosTxt(txtFile.uri, txtFile.file);
          if (reqId !== analyseReqIdRef.current) return;
          if (parsedTxt.error) {
            setErreurTxtPhotos(parsedTxt.error);
          } else {
            mapTxt = parsedTxt.map;
          }
        }
        const zipRes = await associerZipPhotosAuxLignes(zipFile.uri, lignes, mapTxt, zipFile.file);
        if (reqId !== analyseReqIdRef.current) return;
        if (!zipRes.ok) {
          setErreurZip(zipRes.error || 'Impossible de lire cette archive .zip.');
          lignes = zipRes.lignesMisesAJour;
          matched = 0;
          zipValides = 0;
        } else {
          lignes = zipRes.lignesMisesAJour;
          matched = zipRes.photosAssocieesCount;
          zipValides = zipRes.photosValidesDansZipCount;
        }
      }

      setLignesFinales(lignes);
      setPhotosAssociees(matched);
      setZipPhotosDetectees(zipValides);
    } catch (err: any) {
      if (reqId === analyseReqIdRef.current) {
        setErreurZip(err?.message || 'Erreur inattendue lors de la lecture des fichiers.');
      }
    } finally {
      if (reqId === analyseReqIdRef.current) {
        setAnalyseEnCours(false);
      }
    }
  };

  // Ré-analyse débouncée quand le posteur ajuste les règles de statut sur un fichier déjà chargé
  useEffect(() => {
    if (!visible || !fichierCandidats) return;
    const timer = setTimeout(() => {
      void executerAnalyse(
        fichierCandidats,
        fichierZip,
        fichierTxtPhotos,
        fichierComplementMatieres,
        activerMatieresNotes,
        configStatutCourante
      );
    }, 260);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [configStatutCourante]);

  const choisirFichierCandidats = async () => {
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
      const name = asset.name || 'candidats.xlsx';
      if (!/\.(xlsx|xls|csv)$/i.test(name)) {
        afficherToast('Choisissez un fichier Excel (.xlsx) ou CSV (.csv).', 'Format non reconnu', 'erreur');
        return;
      }
      const next = { uri: asset.uri, name, file: (asset as any).file };
      setFichierCandidats(next);
      setFichierComplementMatieres(null);
      await executerAnalyse(next, fichierZip, fichierTxtPhotos, null, activerMatieresNotes, configStatutCourante);
    } catch (err: any) {
      afficherToast(err?.message || 'Impossible de sélectionner ce fichier.', 'Erreur', 'erreur');
    }
  };

  const scannerImageResultats = async () => {
    if (!autoDetectResultsEnabled) return;
    try {
      const pick = await DocumentPicker.getDocumentAsync({
        type: ['image/jpeg', 'image/png', 'image/webp', 'image/*'],
        copyToCacheDirectory: true,
      });
      if (pick.canceled || !pick.assets?.length) return;
      const asset = pick.assets[0];
      const name = asset.name || 'resultats.jpg';
      if (!/\.(jpe?g|png|webp)$/i.test(name)) {
        afficherToast('Choisissez une image au format .jpg, .jpeg ou .png.', 'Format non reconnu', 'erreur');
        return;
      }
      const det = await detecterFormatDepuisImage({
        fileName: name,
        mimeType: asset.mimeType || null,
        fileSize: asset.size || null,
      });
      setImageScanneeNom(name);
      setDetectionFormat(det);
      setResultKindSelectionne(det.result_kind);
      setPeriodeLabelSelectionnee(det.detected_period_label || '');
      setPeriodeCodeSelectionne(det.detected_period_code || null);
      setCasRapideSelectionne(null);
    } catch (err: any) {
      afficherToast(err?.message || 'Impossible d’analyser cette image.', 'Erreur', 'erreur');
    }
  };

  const choisirFichierComplementMatieres = async () => {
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
      const name = asset.name || 'matieres_notes.xlsx';
      if (!/\.(xlsx|xls|csv)$/i.test(name)) {
        afficherToast('Choisissez un fichier Excel (.xlsx) ou CSV (.csv).', 'Format non reconnu', 'erreur');
        return;
      }
      const nextComp = { uri: asset.uri, name, file: (asset as any).file };
      setFichierComplementMatieres(nextComp);
      if (fichierCandidats) {
        await executerAnalyse(
          fichierCandidats,
          fichierZip,
          fichierTxtPhotos,
          nextComp,
          activerMatieresNotes,
          configStatutCourante
        );
      }
    } catch (err: any) {
      afficherToast(err?.message || 'Impossible de lire ce fichier complémentaire.', 'Erreur', 'erreur');
    }
  };

  const choisirArchivePhotosZip = async () => {
    try {
      const pick = await DocumentPicker.getDocumentAsync({
        type: [
          'application/zip',
          'application/x-zip-compressed',
          'application/x-zip',
          'multipart/x-zip',
          'application/octet-stream',
          '*/*',
        ],
        copyToCacheDirectory: true,
      });
      if (pick.canceled || !pick.assets?.length) return;
      const asset = pick.assets[0];
      const name = asset.name || 'photos.zip';
      const mime = String(asset.mimeType || '').toLowerCase();
      const hasZipExt = /\.zip$/i.test(name);
      const isAllowedMime =
        !mime ||
        mime === 'application/octet-stream' ||
        mime.includes('zip');
      if (!hasZipExt && !isAllowedMime) {
        const msg = 'Veuillez choisir une archive compressée au format .zip (ex. photos.zip).';
        setErreurZip(msg);
        afficherToast(msg, 'Format invalide', 'erreur');
        return;
      }
      const nextZip = { uri: asset.uri, name, file: (asset as any).file };
      setFichierZip(nextZip);
      setErreurZip(null);

      if (fichierCandidats) {
        await executerAnalyse(
          fichierCandidats,
          nextZip,
          fichierTxtPhotos,
          fichierComplementMatieres,
          activerMatieresNotes,
          configStatutCourante
        );
      } else {
        // Validation immédiate de l'archive .zip même avant le choix du fichier candidats
        setAnalyseEnCours(true);
        try {
          const checkZip = await associerZipPhotosAuxLignes(nextZip.uri, [], null, nextZip.file);
          if (!checkZip.ok) {
            setErreurZip(checkZip.error || 'Impossible de lire cette archive .zip.');
            setZipPhotosDetectees(0);
          } else {
            setErreurZip(null);
            setZipPhotosDetectees(checkZip.photosValidesDansZipCount);
          }
        } finally {
          setAnalyseEnCours(false);
        }
      }
    } catch (err: any) {
      const msg = err?.message || 'Impossible de lire cette archive .zip.';
      setErreurZip(msg);
      afficherToast(msg, 'Erreur', 'erreur');
    }
  };

  const choisirFichierCorrespondanceTxt = async () => {
    try {
      const pick = await DocumentPicker.getDocumentAsync({
        type: ['text/plain', 'application/octet-stream', '*/*'],
        copyToCacheDirectory: true,
      });
      if (pick.canceled || !pick.assets?.length) return;
      const asset = pick.assets[0];
      const name = asset.name || 'correspondance.txt';
      const mime = String(asset.mimeType || '').toLowerCase();
      if (!/\.txt$/i.test(name) && mime && !mime.includes('text') && mime !== 'application/octet-stream') {
        afficherToast('Veuillez choisir un fichier texte (.txt).', 'Format invalide', 'erreur');
        return;
      }
      const parsed = await parserCorrespondancePhotosTxt(asset.uri, (asset as any).file);
      if (parsed.error) {
        setErreurTxtPhotos(parsed.error);
        afficherToast(parsed.error, 'Lecture .txt impossible', 'erreur');
        return;
      }
      setErreurTxtPhotos(null);
      const nextTxt = { uri: asset.uri, name, count: parsed.totalEntrees, file: (asset as any).file };
      setFichierTxtPhotos(nextTxt);
      if (fichierCandidats) {
        await executerAnalyse(
          fichierCandidats,
          fichierZip,
          nextTxt,
          fichierComplementMatieres,
          activerMatieresNotes,
          configStatutCourante
        );
      }
    } catch (err: any) {
      const msg = err?.message || 'Impossible de lire ce fichier .txt.';
      setErreurTxtPhotos(msg);
      afficherToast(msg, 'Erreur', 'erreur');
    }
  };

  const handleToggleMatieresNotes = async (val: boolean) => {
    setActiverMatieresNotes(val);
    const nextComp = val ? fichierComplementMatieres : null;
    if (!val) setFichierComplementMatieres(null);
    if (fichierCandidats) {
      await executerAnalyse(
        fichierCandidats,
        fichierZip,
        fichierTxtPhotos,
        nextComp,
        val,
        configStatutCourante
      );
    }
  };

  const ajouterPalierStatut = () => {
    if (paliersUi.length >= 6) return;
    setPaliersUi((prev) => [
      ...prev,
      {
        id: `palier-${Date.now()}-${prev.length + 1}`,
        operateur: '>=',
        seuilTxt: '12',
        libelle: '',
      },
    ]);
  };

  const modifierPalierStatut = (id: string, patch: Partial<PalierUi>) => {
    setPaliersUi((prev) => prev.map((p) => (p.id === id ? { ...p, ...patch } : p)));
  };

  const supprimerPalierStatut = (id: string) => {
    setPaliersUi((prev) => (prev.length <= 1 ? prev : prev.filter((p) => p.id !== id)));
  };

  const appliquerRaccourciProgrammation = (type: 'plus1h' | 'demain8h' | 'dans2j') => {
    const d = new Date();
    if (type === 'plus1h') {
      d.setHours(d.getHours() + 1, 0, 0, 0);
    } else if (type === 'demain8h') {
      d.setDate(d.getDate() + 1);
      d.setHours(8, 0, 0, 0);
    } else {
      d.setDate(d.getDate() + 2);
      d.setHours(8, 0, 0, 0);
    }
    setDateActivationTxt(formaterDateChamp(d));
    setHeureActivationTxt(formaterHeureChamp(d));
  };

  const anneeNum = Number(anneeTxt.replace(/[^\d]/g, '').slice(0, 4));
  const dureeJoursBrute = Number(dureeJoursTxt);
  const dureeJoursValide = Number.isInteger(dureeJoursBrute) && dureeJoursBrute >= 1 && dureeJoursBrute <= 45;
  const dureeJoursNum = Math.min(45, Math.max(1, Math.floor(dureeJoursBrute || 0)));

  const cleApercu = useMemo(
    () => construireCleCampagneNormalisee(prefixe, anneeNum),
    [prefixe, anneeNum]
  );

  // Validation de la fenêtre d'activation (immédiate ou programmée) et calcul exact de fin
  const validationProgrammation = useMemo(() => {
    const now = new Date();
    if (modeActivation === 'immediat') {
      const fin = new Date(now.getTime() + dureeJoursNum * 24 * 60 * 60 * 1000);
      return {
        valide: true,
        erreur: null as string | null,
        debut: now,
        fin,
        activatesAtIso: null as string | null,
      };
    }

    const parsed = parserDateHeureLocale(dateActivationTxt, heureActivationTxt);
    if (!parsed) {
      return {
        valide: false,
        erreur: 'Saisissez une date (JJ/MM/AAAA) et une heure (HH:MM) valides.',
        debut: null as Date | null,
        fin: null as Date | null,
        activatesAtIso: null as string | null,
      };
    }

    if (parsed.getTime() <= now.getTime() + 60_000) {
      return {
        valide: false,
        erreur: 'La date et l’heure programmées doivent être dans le futur (au moins +2 min).',
        debut: parsed,
        fin: null as Date | null,
        activatesAtIso: null as string | null,
      };
    }

    if (parsed.getTime() > now.getTime() + 365 * 24 * 60 * 60 * 1000) {
      return {
        valide: false,
        erreur: 'La programmation ne peut pas dépasser 365 jours à l’avance.',
        debut: parsed,
        fin: null as Date | null,
        activatesAtIso: null as string | null,
      };
    }

    const fin = new Date(parsed.getTime() + dureeJoursNum * 24 * 60 * 60 * 1000);
    return {
      valide: true,
      erreur: null as string | null,
      debut: parsed,
      fin,
      activatesAtIso: parsed.toISOString(),
    };
  }, [modeActivation, dateActivationTxt, heureActivationTxt, dureeJoursNum]);

  // Vérification de disponibilité de PREFIXE-ANNEE à l'étape 2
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

  const candidatsSansPhoto = Math.max(0, lignesFinales.length - photosAssociees);

  const libelleEtatMatieresNotes = useMemo(() => {
    if (!activerMatieresNotes) {
      return analyse?.colonnesIgnoreesModeSimple
        ? 'Désactivée (colonnes de notes ignorées)'
        : 'Désactivée (publication simple)';
    }
    if (analyse && analyse.matieresDetecteesCount > 0) {
      const sourceTxt =
        analyse.sourceMatieresNotes === 'feuille_annexe'
          ? 'onglet annexe'
          : analyse.sourceMatieresNotes === 'fichier_complementaire'
          ? 'fichier complémentaire'
          : 'feuille principale';
      return `Activée · ${analyse.matieresDetecteesCount} matière(s) (${sourceTxt})${
        analyse.colonnesDetectees.moyenne ? ' + Moyenne' : ''
      }`;
    }
    return 'Activée · en attente de matières et notes';
  }, [activerMatieresNotes, analyse]);

  const libelleEtatStatut = useMemo(() => {
    if (!activerStatut) return 'Désactivé (aucun statut publié)';
    const rep = analyse?.repartitionStatuts || {};
    const entries = Object.entries(rep);
    const resumeRep = entries.length > 0 ? entries.map(([k, v]) => `${k} : ${v}`).join(' · ') : '';

    if (modeStatutActif === 'colonne_fichier') {
      return resumeRep ? `Colonne fichier (${resumeRep})` : 'Colonne du fichier (STATUT / DECISION)';
    }
    const src =
      analyse?.sourceMoyennePourStatut === 'moyenne_matieres'
        ? 'moyenne des notes'
        : 'colonne MOYENNE';
    return resumeRep
      ? `Automatique sur ${src} · arrondi ${decimalesArrondi} déc. (${resumeRep})`
      : `Automatique sur ${src} · arrondi ${decimalesArrondi} déc.`;
  }, [activerStatut, modeStatutActif, decimalesArrondi, analyse]);

  const peutPasserEtape2 = Boolean(analyse?.ok && lignesFinales.length > 0 && !analyseEnCours);
  const peutPublier = Boolean(
    peutPasserEtape2 &&
      titre.trim().length >= 3 &&
      cleApercu.length >= 7 &&
      anneeNum >= 2000 &&
      anneeNum <= 2100 &&
      dureeJoursValide &&
      validationProgrammation.valide &&
      cleDisponible !== false &&
      !verifCleEnCours &&
      !publicationEnCours
  );

  const lancerPublication = async () => {
    if (!peutPublier || !analyse) return;
    setPublicationEnCours(true);
    setProgressionPct(5);
    setProgressionLibelle(
      modeActivation === 'programme'
        ? 'Préparation de la publication programmée…'
        : 'Préparation de la publication temporaire…'
    );

    const hasMatieresNotesFinal = Boolean(activerMatieresNotes);

    const res = await publierLotResultatsPosteur({
      titre,
      etablissement,
      prefixe,
      annee: anneeNum,
      dureeJours: dureeJoursNum,
      activatesAt: validationProgrammation.activatesAtIso,
      estGratuit,
      naturePublication: estGratuit ? 'benevole' : naturePublication,
      hasMatieresNotes: hasMatieresNotesFinal,
      lignes: lignesFinales,
      ...(autoDetectResultsEnabled
        ? {
            resultKind: resultKindSelectionne,
            periodCode: periodeCodeSelectionne,
            periodLabel: periodeLabelSelectionnee.trim() || null,
            schemaConfig: detectionFormat
              ? {
                  detected_period_scheme: detectionFormat.detected_period_scheme,
                  subject_count: detectionFormat.subject_count,
                  detected_subjects: detectionFormat.detected_subjects,
                  detection_source: detectionFormat.source,
                }
              : {},
          }
        : {}),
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

    afficherToast(
      res.message,
      modeActivation === 'programme' ? 'Résultats programmés' : 'Résultats publiés',
      'succes'
    );
    onSuccess();
    onClose();
  };

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={() => !publicationEnCours && onClose()}>
      <ConteneurClavierAdaptatif style={styles.backdrop}>
        <View style={styles.sheet}>
          <View style={styles.header}>
            <View style={{ flex: 1 }}>
              <Text style={styles.headerStep}>
                Publication de résultats · Étape {etape} / 2
              </Text>
              <Text style={styles.headerTitle}>
                {etape === 1 ? 'Choisir vos fichiers & options' : 'Programmation & mise en ligne'}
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
                {/* Guide simple non technique */}
                <View style={styles.infoBox}>
                  <Text style={styles.infoBoxTitle}>Comment préparer votre fichier Excel</Text>
                  <Text style={styles.infoBoxTxt}>
                    • Colonnes indispensables : <Text style={styles.bold}>MATRICULE</Text> et{' '}
                    <Text style={styles.bold}>NOM ET PRENOMS</Text> (ordre libre).
                    {'\n'}• Colonnes facultatives : <Text style={styles.bold}>MOYENNE</Text>,{' '}
                    <Text style={styles.bold}>STATUT / DECISION</Text> et les colonnes de matières (ex. Maths, Français…).
                    {'\n'}• Les classeurs multi-onglets (ex. Résultats, Matières, Photos) sont détectés automatiquement.
                  </Text>
                </View>

                {/* 1. Fichier des candidats (.xlsx ou .csv) */}
                <TouchableOpacity style={styles.pickerBtn} onPress={choisirFichierCandidats} activeOpacity={0.85}>
                  <Ionicons name="document-text-outline" size={24} color={couleurs.primaire} />
                  <View style={{ flex: 1 }}>
                    <Text style={styles.pickerTitle}>
                      {fichierCandidats ? fichierCandidats.name : 'Fichier des candidats (.xlsx ou .csv)'}
                    </Text>
                    <Text style={styles.pickerSub}>
                      {fichierCandidats
                        ? `Fichier sélectionné${analyse?.feuillePrincipale ? ` · Onglet « ${analyse.feuillePrincipale} »` : ''} — Touchez pour changer`
                        : 'Sélectionnez votre liste Excel (.xlsx conseillé) ou .csv'}
                    </Text>
                  </View>
                  <Ionicons name="cloud-upload-outline" size={20} color={couleurs.primaire} />
                </TouchableOpacity>

                {/* 1b. Pré-analyse légère d'une image (.jpg/.png) & Suggestion auto (uniquement si préférence cochée) */}
                {autoDetectResultsEnabled && (
                  <View style={{ gap: 8 }}>
                    <TouchableOpacity
                      style={styles.pickerBtnSecondary}
                      onPress={scannerImageResultats}
                      activeOpacity={0.85}
                    >
                      <Ionicons name="scan-outline" size={20} color={couleurs.primaire} />
                      <View style={{ flex: 1 }}>
                        <Text style={styles.pickerTitle}>
                          {imageScanneeNom
                            ? `Image analysée : ${imageScanneeNom}`
                            : 'Pré-analyser une image de résultats (.jpg / .png) — optionnel'}
                        </Text>
                        <Text style={styles.pickerSub}>
                          Détection légère non bloquante du format et de la période (l’import des candidats reste via Excel/CSV).
                        </Text>
                      </View>
                    </TouchableOpacity>

                    {detectionFormat && (() => {
                      const periodeRenseignee = periodeLabelSelectionnee.trim().length > 0;
                      const periodeOk = detectionFormat.period_detected || periodeRenseignee;

                      return (
                        <View style={styles.detectCard}>
                          {/* Constat factuel verrouillé en lecture seule (strictement issu des colonnes du fichier) */}
                          <View style={styles.detectFactualBox}>
                            <View style={styles.detectHeaderRow}>
                              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1 }}>
                                <Ionicons name="lock-closed-outline" size={14} color={couleurs.primaire} />
                                <Text style={styles.detectTitle}>Constat factuel importé (lecture seule)</Text>
                              </View>
                            </View>
                            <Text style={styles.detectResumeTxt}>{detectionFormat.constat_factuel}</Text>
                          </View>

                          {/* Deux indications distinctes : Format vs Période (jamais de vert global si période absente) */}
                          <View style={styles.detectStatusRow}>
                            <View
                              style={[
                                styles.detectBadge,
                                {
                                  backgroundColor:
                                    detectionFormat.format_certainty === 'certain'
                                      ? 'rgba(16,185,129,0.14)'
                                      : 'rgba(59,130,246,0.14)',
                                },
                              ]}
                            >
                              <Text
                                style={[
                                  styles.detectBadgeTxt,
                                  {
                                    color:
                                      detectionFormat.format_certainty === 'certain'
                                        ? '#059669'
                                        : '#2563EB',
                                  },
                                ]}
                              >
                                Format :{' '}
                                {detectionFormat.format_certainty === 'certain' ? 'certain' : 'probable'}
                                {detectionFormat.subject_count > 0
                                  ? ` (${detectionFormat.subject_count} matière${detectionFormat.subject_count > 1 ? 's' : ''})`
                                  : ''}
                              </Text>
                            </View>

                            <View
                              style={[
                                styles.detectBadge,
                                {
                                  backgroundColor: periodeOk
                                    ? 'rgba(16,185,129,0.14)'
                                    : 'rgba(217,119,6,0.16)',
                                },
                              ]}
                            >
                              <Text
                                style={[
                                  styles.detectBadgeTxt,
                                  { color: periodeOk ? '#059669' : '#B45309' },
                                ]}
                              >
                                Période :{' '}
                                {periodeOk
                                  ? periodeLabelSelectionnee.trim() || detectionFormat.detected_period_label
                                  : 'À préciser par vous'}
                              </Text>
                            </View>
                          </View>

                          {detectionFormat.detected_subjects.length > 0 && (
                            <Text style={styles.detectSubjectsTxt} numberOfLines={2}>
                              Matières détectées : {detectionFormat.detected_subjects.join(', ')}
                            </Text>
                          )}

                          {/* Sélecteur rapide de cas réels */}
                          <View style={{ gap: 5 }}>
                            <Text style={styles.detectSubLabel}>Cas rapide (format & période)</Text>
                            <View style={styles.detectPillsRow}>
                              {CAS_RAPIDES_RESULTAT.map((cas) => {
                                const active = casRapideSelectionne === cas.id;
                                return (
                                  <TouchableOpacity
                                    key={cas.id}
                                    style={[styles.detectQuickPill, active && styles.detectQuickPillActive]}
                                    onPress={() => appliquerCasRapide(cas)}
                                  >
                                    <Text
                                      style={[
                                        styles.detectQuickPillTxt,
                                        active && styles.detectQuickPillTxtActive,
                                      ]}
                                    >
                                      {cas.label}
                                    </Text>
                                  </TouchableOpacity>
                                );
                              })}
                            </View>
                          </View>

                          {/* Format détaillé (modifiable librement) */}
                          <View style={{ gap: 5 }}>
                            <Text style={styles.detectSubLabel}>Type de publication</Text>
                            <View style={styles.detectPillsRow}>
                              {FORMATS_RESULTAT_CHOIX.map((kind) => {
                                const active = resultKindSelectionne === kind;
                                return (
                                  <TouchableOpacity
                                    key={kind}
                                    style={[styles.detectPill, active && styles.detectPillActive]}
                                    onPress={() => setResultKindSelectionne(kind)}
                                  >
                                    <Text style={[styles.detectPillTxt, active && styles.detectPillTxtActive]}>
                                      {LIBELLES_FORMAT_RESULTAT[kind]}
                                    </Text>
                                  </TouchableOpacity>
                                );
                              })}
                            </View>
                          </View>

                          <TextInput
                            style={styles.detectInput}
                            value={periodeLabelSelectionnee}
                            onChangeText={(txt) => {
                              setPeriodeLabelSelectionnee(txt);
                              setCasRapideSelectionne('libre');
                            }}
                            placeholder="Précisez la période (ex. 1er Trimestre, T1-T2, Session Juillet 2026…)"
                            placeholderTextColor={couleurs.texteSecondaire}
                            maxLength={80}
                          />

                          {/* Ligne explicative sur l'impact du toggle "Détails des matières et notes" */}
                          {detectionFormat.has_notes_cols && (
                            <View style={styles.detectImpactBox}>
                              <Ionicons
                                name={activerMatieresNotes ? 'checkmark-circle-outline' : 'information-circle-outline'}
                                size={15}
                                color={activerMatieresNotes ? '#059669' : couleurs.primaire}
                              />
                              <Text style={styles.detectImpactTxt}>
                                {activerMatieresNotes
                                  ? 'Impact « Détails des matières et notes » (Activé) : chaque matière détectée et sa note seront affichées sur le relevé PDF de l’élève.'
                                  : 'Impact « Détails des matières et notes » (Désactivé) : seul le résultat global sera publié ; activez le bouton ci-dessous pour inclure le tableau des notes par matière.'}
                              </Text>
                            </View>
                          )}

                          {detectionFormat.warnings
                            .filter((w) => !(periodeRenseignee && w.startsWith('Période non trouvée')))
                            .map((w, idx) => (
                              <Text key={idx} style={styles.detectWarnTxt}>
                                • {w}
                              </Text>
                            ))}
                        </View>
                      );
                    })()}
                  </View>
                )}

                {/* 2. Option Détails des matières et notes */}
                <View style={styles.toggleRow}>
                  <View style={{ flex: 1, paddingRight: 10 }}>
                    <Text style={styles.toggleTitle}>Détails des matières et notes</Text>
                    <Text style={styles.toggleSub}>
                      {activerMatieresNotes
                        ? 'Activée : cauZon lit les notes par matière sur votre fichier (chaque matière doit avoir une note numérique).'
                        : 'Désactivée : seules les infos simples sont publiées ; d’éventuelles colonnes de notes sont ignorées sans bloquer.'}
                    </Text>
                  </View>
                  <Switch
                    value={activerMatieresNotes}
                    onValueChange={handleToggleMatieresNotes}
                    trackColor={{ false: couleurs.bordure, true: '#6B1124' }}
                    thumbColor="#FFFFFF"
                  />
                </View>

                {/* Complément Matières & Notes : affiché UNIQUEMENT si activé et absent du fichier principal */}
                {activerMatieresNotes && (analyse?.besoinComplementMatieresNotes || fichierComplementMatieres) && (
                  <TouchableOpacity
                    style={styles.pickerBtn}
                    onPress={choisirFichierComplementMatieres}
                    activeOpacity={0.85}
                  >
                    <Ionicons name="list-outline" size={22} color={couleurs.primaire} />
                    <View style={{ flex: 1 }}>
                      <Text style={styles.pickerTitle}>
                        {fichierComplementMatieres
                          ? fichierComplementMatieres.name
                          : 'Ajouter un fichier des matières et notes (.xlsx ou .csv)'}
                      </Text>
                      <Text style={styles.pickerSub}>
                        Aucune note par matière n’a été trouvée sur le fichier principal. Sélectionnez le tableau des notes ou désactivez l’option ci-dessus.
                      </Text>
                    </View>
                    {fichierComplementMatieres ? (
                      <TouchableOpacity
                        onPress={() => {
                          setFichierComplementMatieres(null);
                          if (fichierCandidats) {
                            void executerAnalyse(
                              fichierCandidats,
                              fichierZip,
                              fichierTxtPhotos,
                              null,
                              activerMatieresNotes,
                              configStatutCourante
                            );
                          }
                        }}
                      >
                        <Ionicons name="close-circle" size={20} color="#DC2626" />
                      </TouchableOpacity>
                    ) : null}
                  </TouchableOpacity>
                )}

                {/* 3. Option Statut / Décision (DÉSACTIVÉE par défaut pour compositions simples) */}
                <View style={styles.optionCard}>
                  <View style={styles.toggleRowInner}>
                    <View style={{ flex: 1, paddingRight: 10 }}>
                      <Text style={styles.toggleTitle}>Statut / Décision (optionnel)</Text>
                      <Text style={styles.toggleSub}>
                        {activerStatut
                          ? 'Activé : attribue un statut depuis le fichier ou par règle automatique sur la moyenne.'
                          : 'Désactivé par défaut : aucun statut (ADMIS / AJOURNÉ) n’est affiché, idéal pour les compositions simples.'}
                      </Text>
                    </View>
                    <Switch
                      value={activerStatut}
                      onValueChange={setActiverStatut}
                      trackColor={{ false: couleurs.bordure, true: '#6B1124' }}
                      thumbColor="#FFFFFF"
                    />
                  </View>

                  {activerStatut && (
                    <View style={styles.statutConfigWrap}>
                      <View style={styles.twoCols}>
                        <TouchableOpacity
                          style={[
                            styles.miniModeBtn,
                            modeStatutActif === 'colonne_fichier' && styles.miniModeBtnActive,
                          ]}
                          onPress={() => setModeStatutActif('colonne_fichier')}
                        >
                          <Text
                            style={[
                              styles.miniModeTxt,
                              modeStatutActif === 'colonne_fichier' && styles.miniModeTxtActive,
                            ]}
                          >
                            Colonne du fichier
                          </Text>
                          <Text style={styles.miniModeSub}>Lit STATUT / DECISION</Text>
                        </TouchableOpacity>

                        <TouchableOpacity
                          style={[
                            styles.miniModeBtn,
                            modeStatutActif === 'regle_moyenne' && styles.miniModeBtnActive,
                          ]}
                          onPress={() => setModeStatutActif('regle_moyenne')}
                        >
                          <Text
                            style={[
                              styles.miniModeTxt,
                              modeStatutActif === 'regle_moyenne' && styles.miniModeTxtActive,
                            ]}
                          >
                            Règle automatique
                          </Text>
                          <Text style={styles.miniModeSub}>Calculé sur la moyenne</Text>
                        </TouchableOpacity>
                      </View>

                      {modeStatutActif === 'regle_moyenne' && (
                        <View style={styles.regleBox}>
                          {/* Arrondi commercial préalable */}
                          <View style={styles.fieldGroup}>
                            <Text style={styles.smallLabel}>Arrondi des décimales avant comparaison</Text>
                            <View style={styles.pillsRow}>
                              {DECIMALES_ARRONDI.map((dec) => {
                                const active = decimalesArrondi === dec;
                                return (
                                  <TouchableOpacity
                                    key={dec}
                                    style={[styles.smallPill, active && styles.pillBtnActive]}
                                    onPress={() => setDecimalesArrondi(dec)}
                                  >
                                    <Text style={[styles.smallPillTxt, active && styles.pillBtnTxtActive]}>
                                      {dec === 0 ? 'Entier (0 déc.)' : `${dec} décimale${dec > 1 ? 's' : ''}`}
                                    </Text>
                                  </TouchableOpacity>
                                );
                              })}
                            </View>
                          </View>

                          {/* Paliers ordonnés (>, >=, <, <=) */}
                          <View style={styles.fieldGroup}>
                            <Text style={styles.smallLabel}>
                              Paliers évalués dans l'ordre (le 1er qui correspond s'applique)
                            </Text>
                            {paliersUi.map((palier, idx) => (
                              <View key={palier.id} style={styles.palierCard}>
                                <View style={styles.palierTopRow}>
                                  <Text style={styles.palierIndex}>Palier {idx + 1}</Text>
                                  <View style={styles.opsRow}>
                                    {OPERATEURS_STATUT.map((op) => {
                                      const active = palier.operateur === op;
                                      return (
                                        <TouchableOpacity
                                          key={op}
                                          style={[styles.opBtn, active && styles.opBtnActive]}
                                          onPress={() => modifierPalierStatut(palier.id, { operateur: op })}
                                        >
                                          <Text style={[styles.opBtnTxt, active && styles.opBtnTxtActive]}>{op}</Text>
                                        </TouchableOpacity>
                                      );
                                    })}
                                  </View>
                                  {paliersUi.length > 1 && (
                                    <TouchableOpacity onPress={() => supprimerPalierStatut(palier.id)}>
                                      <Ionicons name="trash-outline" size={16} color="#DC2626" />
                                    </TouchableOpacity>
                                  )}
                                </View>

                                <View style={styles.twoCols}>
                                  <TextInput
                                    style={[styles.inputCompact, { flex: 0.7 }]}
                                    value={palier.seuilTxt}
                                    onChangeText={(t) =>
                                      modifierPalierStatut(palier.id, {
                                        seuilTxt: t.replace(/[^0-9.,]/g, '').slice(0, 7),
                                      })
                                    }
                                    keyboardType="decimal-pad"
                                    placeholder="Seuil (ex. 10)"
                                    placeholderTextColor={couleurs.texteSecondaire}
                                  />
                                  <TextInput
                                    style={[styles.inputCompact, { flex: 1.3 }]}
                                    value={palier.libelle}
                                    onChangeText={(t) => modifierPalierStatut(palier.id, { libelle: t })}
                                    placeholder="Statut (ex. ADMIS, BIEN…)"
                                    placeholderTextColor={couleurs.texteSecondaire}
                                  />
                                </View>
                              </View>
                            ))}

                            {paliersUi.length < 6 && (
                              <TouchableOpacity style={styles.addPalierBtn} onPress={ajouterPalierStatut}>
                                <Ionicons name="add-circle-outline" size={16} color={couleurs.primaire} />
                                <Text style={styles.addPalierTxt}>Ajouter un palier (ex. Mention)</Text>
                              </TouchableOpacity>
                            )}
                          </View>

                          {/* Libellé par défaut si aucun palier ne correspond */}
                          <View style={styles.fieldGroup}>
                            <Text style={styles.smallLabel}>Sinon (statut par défaut, optionnel)</Text>
                            <TextInput
                              style={styles.inputCompact}
                              value={libelleParDefaut}
                              onChangeText={setLibelleParDefaut}
                              placeholder="Ex. AJOURNÉ (laisser vide si aucun)"
                              placeholderTextColor={couleurs.texteSecondaire}
                            />
                          </View>
                        </View>
                      )}
                    </View>
                  )}
                </View>

                {/* 4. Archive des photos (.zip) — optionnel */}
                <View style={{ gap: 6 }}>
                  <TouchableOpacity
                    style={[
                      styles.pickerBtnSecondary,
                      fichierZip && !erreurZip && { borderColor: '#10B981', borderWidth: 1.4 },
                      erreurZip && { borderColor: '#DC2626', borderWidth: 1.4 },
                    ]}
                    onPress={choisirArchivePhotosZip}
                    activeOpacity={0.85}
                  >
                    <Ionicons
                      name={
                        erreurZip
                          ? 'alert-circle'
                          : fichierZip
                          ? 'checkmark-circle'
                          : 'images-outline'
                      }
                      size={22}
                      color={
                        erreurZip
                          ? '#DC2626'
                          : fichierZip
                          ? '#10B981'
                          : couleurs.primaire
                      }
                    />
                    <View style={{ flex: 1 }}>
                      <Text style={styles.pickerTitle}>
                        {fichierZip ? fichierZip.name : 'Archive des photos (.zip) — optionnel'}
                      </Text>
                      <Text style={styles.pickerSub}>
                        {erreurZip
                          ? 'Archive non reconnue — touchez pour choisir un autre .zip'
                          : fichierZip
                          ? fichierCandidats
                            ? `${photosAssociees} photo(s) associée(s) sur ${zipPhotosDetectees} image(s) détectée(s)`
                            : `${zipPhotosDetectees} image(s) prête(s) dans l'archive (association dès l'import des candidats)`
                          : 'Les images nommées par matricule (ex. CI001.jpg, même dans des sous-dossiers) sont associées automatiquement. Sinon, silhouette grisée.'}
                      </Text>
                    </View>
                    {fichierZip ? (
                      <TouchableOpacity
                        style={{
                          paddingHorizontal: 9,
                          paddingVertical: 5,
                          borderRadius: 8,
                          backgroundColor: couleurs.fond,
                          borderWidth: 1,
                          borderColor: couleurs.bordure,
                        }}
                        onPress={(e: any) => {
                          e?.stopPropagation?.();
                          setFichierZip(null);
                          setFichierTxtPhotos(null);
                          setErreurZip(null);
                          setErreurTxtPhotos(null);
                          setZipPhotosDetectees(0);
                          setPhotosAssociees(0);
                          if (fichierCandidats) {
                            void executerAnalyse(
                              fichierCandidats,
                              null,
                              null,
                              fichierComplementMatieres,
                              activerMatieresNotes,
                              configStatutCourante
                            );
                          }
                        }}
                      >
                        <Text style={{ fontSize: 11, fontWeight: '700', color: couleurs.texteSecondaire }}>
                          Retirer
                        </Text>
                      </TouchableOpacity>
                    ) : null}
                  </TouchableOpacity>

                  {erreurZip ? (
                    <Text style={styles.reportErrTxt}>• {erreurZip}</Text>
                  ) : null}
                </View>

                {/* 5. Fichier de correspondance photos (.txt) — optionnel */}
                {fichierZip && !erreurZip && (
                  <View style={{ gap: 6 }}>
                    <TouchableOpacity
                      style={[
                        styles.pickerBtnSecondary,
                        fichierTxtPhotos && !erreurTxtPhotos && { borderColor: '#10B981', borderWidth: 1.4 },
                        erreurTxtPhotos && { borderColor: '#DC2626', borderWidth: 1.4 },
                      ]}
                      onPress={choisirFichierCorrespondanceTxt}
                      activeOpacity={0.85}
                    >
                      <Ionicons
                        name={
                          erreurTxtPhotos
                            ? 'alert-circle'
                            : fichierTxtPhotos
                            ? 'checkmark-circle'
                            : 'link-outline'
                        }
                        size={20}
                        color={
                          erreurTxtPhotos
                            ? '#DC2626'
                            : fichierTxtPhotos
                            ? '#10B981'
                            : couleurs.primaire
                        }
                      />
                      <View style={{ flex: 1 }}>
                        <Text style={styles.pickerTitle}>
                          {fichierTxtPhotos
                            ? `${fichierTxtPhotos.name} (${fichierTxtPhotos.count} correspondance${fichierTxtPhotos.count > 1 ? 's' : ''})`
                            : 'Fichier de correspondance photos (.txt) — optionnel'}
                        </Text>
                        <Text style={styles.pickerSub}>
                          Optionnel : utile uniquement si vos photos ne portent pas le matricule (1 ligne par candidat : MATRICULE = photo.jpg ou MATRICULE:photo.jpg).
                        </Text>
                      </View>
                      {fichierTxtPhotos ? (
                        <TouchableOpacity
                          style={{
                            paddingHorizontal: 9,
                            paddingVertical: 5,
                            borderRadius: 8,
                            backgroundColor: couleurs.fond,
                            borderWidth: 1,
                            borderColor: couleurs.bordure,
                          }}
                          onPress={(e: any) => {
                            e?.stopPropagation?.();
                            setFichierTxtPhotos(null);
                            setErreurTxtPhotos(null);
                            if (fichierCandidats) {
                              void executerAnalyse(
                                fichierCandidats,
                                fichierZip,
                                null,
                                fichierComplementMatieres,
                                activerMatieresNotes,
                                configStatutCourante
                              );
                            }
                          }}
                        >
                          <Text style={{ fontSize: 11, fontWeight: '700', color: couleurs.texteSecondaire }}>
                            Retirer
                          </Text>
                        </TouchableOpacity>
                      ) : null}
                    </TouchableOpacity>

                    {erreurTxtPhotos ? (
                      <Text style={styles.reportErrTxt}>• {erreurTxtPhotos}</Text>
                    ) : null}
                  </View>
                )}

                {analyseEnCours && (
                  <View style={styles.loadingRow}>
                    <ActivityIndicator size="small" color={couleurs.primaire} />
                    <Text style={styles.loadingTxt}>Lecture et vérification de vos fichiers…</Text>
                  </View>
                )}

                {/* Résumé clair avant passage à l'étape 2 */}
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
                          ? 'Fichier prêt pour la publication'
                          : 'Action requise avant de continuer'}
                      </Text>
                    </View>

                    {analyse.messageErreurGlobal ? (
                      <Text style={styles.reportErrTxt}>{analyse.messageErreurGlobal}</Text>
                    ) : null}

                    {analyse.ok && (() => {
                      const constatLectureSeule =
                        detectionFormat?.constat_factuel ||
                        construireConstatFactuelFichier({
                          studentCount: lignesFinales.length,
                          subjectCount: analyse.matieresDetecteesCount,
                          detectedSubjects: analyse.matieresDetecteesNoms,
                          hasMoyenneCol: analyse.colonnesDetectees.moyenne,
                          hasStatutCol:
                            analyse.colonnesDetectees.statut ||
                            Object.keys(analyse.repartitionStatuts || {}).length > 0,
                          statutLabels: Object.keys(analyse.repartitionStatuts || {}),
                          hasNotesCols: analyse.colonnesDetectees.matieres || analyse.colonnesDetectees.notes,
                        });
                      const afficherRubriqueNotes =
                        analyse.colonnesDetectees.matieres ||
                        analyse.colonnesDetectees.notes ||
                        activerMatieresNotes;
                      const afficherRubriqueStatut =
                        analyse.colonnesDetectees.statut || activerStatut;

                      return (
                        <View style={styles.summaryList}>
                          <Text style={styles.summaryLine}>
                            • Constat importé : <Text style={styles.bold}>{constatLectureSeule}</Text>
                            {analyse.feuillePrincipale ? ` (onglet « ${analyse.feuillePrincipale} »)` : ''}
                          </Text>
                          {(photosAssociees > 0 || Boolean(fichierZip)) && (
                            <Text style={styles.summaryLine}>
                              • Photos associées : <Text style={styles.bold}>{photosAssociees}</Text> · Sans photo (silhouette grisée) :{' '}
                              <Text style={styles.bold}>{candidatsSansPhoto}</Text>
                            </Text>
                          )}
                          {afficherRubriqueNotes && (
                            <Text style={styles.summaryLine}>
                              • Détails des matières et notes : <Text style={styles.bold}>{libelleEtatMatieresNotes}</Text>
                            </Text>
                          )}
                          {afficherRubriqueStatut && (
                            <Text style={styles.summaryLine}>
                              • Statut / Décision : <Text style={styles.bold}>{libelleEtatStatut}</Text>
                            </Text>
                          )}
                          {activerStatut &&
                            modeStatutActif === 'regle_moyenne' &&
                            (analyse.candidatsSansMoyennePourStatut || 0) > 0 && (
                              <Text style={styles.summaryWarn}>
                                • Note : {analyse.candidatsSansMoyennePourStatut} candidat(s) sans moyenne numérique (statut laissé vide).
                              </Text>
                            )}
                        </View>
                      );
                    })()}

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
                  <Text style={styles.btnPrimaryTxt}>Continuer vers la programmation</Text>
                  <Ionicons name="arrow-forward" size={16} color="#FAF6EB" />
                </TouchableOpacity>
              </View>
            ) : (
              <View style={styles.sectionStack}>
                {/* Rappel du résumé factuel avant publication (rubriques absentes masquées) */}
                {(() => {
                  const constatFinal =
                    detectionFormat?.constat_factuel ||
                    construireConstatFactuelFichier({
                      studentCount: lignesFinales.length,
                      subjectCount: analyse?.matieresDetecteesCount || 0,
                      detectedSubjects: analyse?.matieresDetecteesNoms || [],
                      hasMoyenneCol: Boolean(analyse?.colonnesDetectees.moyenne),
                      hasStatutCol:
                        Boolean(analyse?.colonnesDetectees.statut) ||
                        Object.keys(analyse?.repartitionStatuts || {}).length > 0,
                      statutLabels: Object.keys(analyse?.repartitionStatuts || {}),
                      hasNotesCols: Boolean(
                        analyse?.colonnesDetectees.matieres || analyse?.colonnesDetectees.notes
                      ),
                    });
                  const afficherNotesFinal = Boolean(
                    analyse?.colonnesDetectees.matieres ||
                      analyse?.colonnesDetectees.notes ||
                      activerMatieresNotes
                  );
                  const afficherStatutFinal = Boolean(
                    analyse?.colonnesDetectees.statut || activerStatut
                  );

                  return (
                    <View style={styles.recapFinalBox}>
                      <Text style={styles.recapFinalTitle}>Résumé de votre publication (lecture seule)</Text>
                      <Text style={styles.summaryLine}>
                        • <Text style={styles.bold}>{constatFinal}</Text>
                      </Text>
                      {(photosAssociees > 0 || Boolean(fichierZip)) && (
                        <Text style={styles.summaryLine}>
                          • <Text style={styles.bold}>{photosAssociees}</Text> photo(s) ·{' '}
                          <Text style={styles.bold}>{candidatsSansPhoto}</Text> silhouette(s) grisée(s)
                        </Text>
                      )}
                      {afficherNotesFinal && (
                        <Text style={styles.summaryLine}>
                          • Détails des matières et notes : <Text style={styles.bold}>{libelleEtatMatieresNotes}</Text>
                        </Text>
                      )}
                      {afficherStatutFinal && (
                        <Text style={styles.summaryLine}>
                          • Statut / Décision : <Text style={styles.bold}>{libelleEtatStatut}</Text>
                        </Text>
                      )}
                    </View>
                  );
                })()}

                {/* Titre & Établissement */}
                <View style={styles.fieldGroup}>
                  <Text style={styles.label}>Intitulé de l'examen ou du contrôle *</Text>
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
                  <Text style={styles.label}>Établissement / École (optionnel)</Text>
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
                    <Text style={styles.label}>Préfixe de recherche *</Text>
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
                  <Text style={styles.keyPreviewLabel}>Code exact que vos candidats saisiront dans la recherche :</Text>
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

                {/* Début d'activation : Immédiat ou Programmé */}
                <View style={styles.fieldGroup}>
                  <Text style={styles.label}>Début de disponibilité *</Text>
                  <View style={styles.twoCols}>
                    <TouchableOpacity
                      style={[styles.choiceCard, modeActivation === 'immediat' && styles.choiceCardActive]}
                      onPress={() => setModeActivation('immediat')}
                      disabled={publicationEnCours}
                    >
                      <Text style={[styles.choiceTitle, modeActivation === 'immediat' && styles.choiceTitleActive]}>
                        Maintenant
                      </Text>
                      <Text style={styles.choiceSub}>Activation immédiate</Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                      style={[styles.choiceCard, modeActivation === 'programme' && styles.choiceCardActive]}
                      onPress={() => setModeActivation('programme')}
                      disabled={publicationEnCours}
                    >
                      <Text style={[styles.choiceTitle, modeActivation === 'programme' && styles.choiceTitleActive]}>
                        Programmer
                      </Text>
                      <Text style={styles.choiceSub}>Date & heure d'ouverture</Text>
                    </TouchableOpacity>
                  </View>

                  {modeActivation === 'programme' && (
                    <View style={styles.scheduleBox}>
                      <View style={styles.pillsRow}>
                        <TouchableOpacity
                          style={styles.smallPill}
                          onPress={() => appliquerRaccourciProgrammation('plus1h')}
                          disabled={publicationEnCours}
                        >
                          <Text style={styles.smallPillTxt}>+1 heure</Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                          style={styles.smallPill}
                          onPress={() => appliquerRaccourciProgrammation('demain8h')}
                          disabled={publicationEnCours}
                        >
                          <Text style={styles.smallPillTxt}>Demain 08h00</Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                          style={styles.smallPill}
                          onPress={() => appliquerRaccourciProgrammation('dans2j')}
                          disabled={publicationEnCours}
                        >
                          <Text style={styles.smallPillTxt}>Dans 2 jours</Text>
                        </TouchableOpacity>
                      </View>

                      <View style={styles.twoCols}>
                        <View style={{ flex: 1.2 }}>
                          <Text style={styles.smallLabel}>Date d'activation (JJ/MM/AAAA)</Text>
                          <TextInput
                            style={styles.inputCompact}
                            value={dateActivationTxt}
                            onChangeText={(t) => setDateActivationTxt(t.replace(/[^0-9/]/g, '').slice(0, 10))}
                            placeholder="15/07/2026"
                            placeholderTextColor={couleurs.texteSecondaire}
                            keyboardType="numbers-and-punctuation"
                            editable={!publicationEnCours}
                          />
                        </View>
                        <View style={{ flex: 0.8 }}>
                          <Text style={styles.smallLabel}>Heure (HH:MM)</Text>
                          <TextInput
                            style={styles.inputCompact}
                            value={heureActivationTxt}
                            onChangeText={(t) => setHeureActivationTxt(t.replace(/[^0-9:]/g, '').slice(0, 5))}
                            placeholder="08:00"
                            placeholderTextColor={couleurs.texteSecondaire}
                            keyboardType="numbers-and-punctuation"
                            editable={!publicationEnCours}
                          />
                        </View>
                      </View>

                      {validationProgrammation.erreur ? (
                        <Text style={styles.reportErrTxt}>{validationProgrammation.erreur}</Text>
                      ) : null}
                    </View>
                  )}
                </View>

                {/* Durée de validité en jours entiers (1 à 45 jours max à partir de l'activation) */}
                <View style={styles.fieldGroup}>
                  <Text style={styles.label}>
                    Durée en jours entiers à partir de l'activation (1 à 45 jours max) *
                  </Text>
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

                  {validationProgrammation.valide && validationProgrammation.debut && validationProgrammation.fin && (
                    <View style={styles.windowPreviewBox}>
                      <Text style={styles.windowPreviewLine}>
                        • Début :{' '}
                        <Text style={styles.bold}>
                          {modeActivation === 'immediat'
                            ? 'Immédiat (dès la publication)'
                            : formaterDateHeureFr(validationProgrammation.debut)}
                        </Text>
                      </Text>
                      <Text style={styles.windowPreviewLine}>
                        • Fin automatique :{' '}
                        <Text style={styles.bold}>
                          {formaterDateHeureFr(validationProgrammation.fin)}
                        </Text>{' '}
                        ({dureeJoursNum} jour{dureeJoursNum > 1 ? 's' : ''})
                      </Text>
                    </View>
                  )}
                </View>

                {/* Gratuit vs Payant (200 FCFA) */}
                <View style={styles.fieldGroup}>
                  <Text style={styles.label}>Accès pour les candidats *</Text>
                  <View style={styles.twoCols}>
                    <TouchableOpacity
                      style={[styles.choiceCard, estGratuit && styles.choiceCardActive]}
                      onPress={() => setEstGratuit(true)}
                      disabled={publicationEnCours}
                    >
                      <Text style={[styles.choiceTitle, estGratuit && styles.choiceTitleActive]}>Gratuit (0 FCFA)</Text>
                      <Text style={styles.choiceSub}>Ouverture directe + PDF</Text>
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
                    <Text style={styles.label}>Rémunération posteur</Text>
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
                        <Ionicons
                          name={modeActivation === 'programme' ? 'calendar-outline' : 'checkmark-circle-outline'}
                          size={17}
                          color="#FAF6EB"
                        />
                        <Text style={styles.btnPrimaryTxt}>
                          {modeActivation === 'programme'
                            ? `Programmer (${lignesFinales.length})`
                            : `Publier (${lignesFinales.length})`}
                        </Text>
                      </>
                    )}
                  </TouchableOpacity>
                </View>
              </View>
            )}
          </ScrollView>
        </View>
      </ConteneurClavierAdaptatif>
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
    optionCard: {
      backgroundColor: c.fondCarte,
      borderRadius: 14,
      padding: 13,
      borderWidth: 1,
      borderColor: c.bordure,
      gap: 12,
    },
    toggleRowInner: {
      flexDirection: 'row',
      alignItems: 'center',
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
    statutConfigWrap: {
      gap: 10,
      paddingTop: 6,
      borderTopWidth: 1,
      borderTopColor: c.bordure,
    },
    miniModeBtn: {
      flex: 1,
      borderRadius: 11,
      padding: 10,
      borderWidth: 1,
      borderColor: c.bordure,
      backgroundColor: c.fond,
      gap: 2,
    },
    miniModeBtnActive: {
      borderColor: '#6B1124',
      backgroundColor: c.estSombre ? 'rgba(107,17,36,0.24)' : 'rgba(107,17,36,0.07)',
    },
    miniModeTxt: {
      fontSize: 12,
      fontWeight: '800',
      color: c.texte,
    },
    miniModeTxtActive: {
      color: c.primaire,
    },
    miniModeSub: {
      fontSize: 10.5,
      color: c.texteSecondaire,
    },
    regleBox: {
      gap: 10,
      backgroundColor: c.fond,
      borderRadius: 12,
      padding: 11,
      borderWidth: 1,
      borderColor: c.bordure,
    },
    smallLabel: {
      fontSize: 11,
      fontWeight: '700',
      color: c.texteSecondaire,
    },
    smallPill: {
      paddingHorizontal: 10,
      paddingVertical: 6,
      borderRadius: 8,
      backgroundColor: c.fondCarte,
      borderWidth: 1,
      borderColor: c.bordure,
    },
    smallPillTxt: {
      fontSize: 11.5,
      fontWeight: '700',
      color: c.texte,
    },
    palierCard: {
      backgroundColor: c.fondCarte,
      borderRadius: 10,
      padding: 10,
      borderWidth: 1,
      borderColor: c.bordure,
      gap: 8,
    },
    palierTopRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 6,
    },
    palierIndex: {
      fontSize: 11,
      fontWeight: '800',
      color: c.primaire,
    },
    opsRow: {
      flexDirection: 'row',
      gap: 5,
      flex: 1,
      justifyContent: 'flex-end',
    },
    opBtn: {
      paddingHorizontal: 9,
      paddingVertical: 4,
      borderRadius: 7,
      backgroundColor: c.fond,
      borderWidth: 1,
      borderColor: c.bordure,
    },
    opBtnActive: {
      backgroundColor: '#6B1124',
      borderColor: '#6B1124',
    },
    opBtnTxt: {
      fontSize: 12,
      fontWeight: '800',
      color: c.texte,
    },
    opBtnTxtActive: {
      color: '#FAF6EB',
    },
    inputCompact: {
      backgroundColor: c.fondCarte,
      borderWidth: 1,
      borderColor: c.bordure,
      borderRadius: 10,
      paddingHorizontal: 10,
      paddingVertical: 8,
      fontSize: 12.5,
      color: c.texte,
    },
    addPalierBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingVertical: 6,
    },
    addPalierTxt: {
      fontSize: 12,
      fontWeight: '800',
      color: c.primaire,
    },
    scheduleBox: {
      marginTop: 6,
      backgroundColor: c.fondCarte,
      borderRadius: 12,
      padding: 12,
      borderWidth: 1,
      borderColor: c.bordure,
      gap: 10,
    },
    windowPreviewBox: {
      marginTop: 6,
      backgroundColor: c.fondCarte,
      borderRadius: 11,
      padding: 10,
      borderWidth: 1,
      borderColor: c.bordure,
      borderLeftWidth: 3,
      borderLeftColor: '#6B1124',
      gap: 3,
    },
    windowPreviewLine: {
      fontSize: 11.5,
      color: c.texteSecondaire,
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
      gap: 7,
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
    summaryList: {
      gap: 4,
      paddingTop: 2,
    },
    summaryLine: {
      fontSize: 12,
      color: c.texteSecondaire,
      lineHeight: 17,
    },
    summaryWarn: {
      fontSize: 11.5,
      color: '#D97706',
      fontWeight: '700',
      lineHeight: 16,
    },
    recapFinalBox: {
      backgroundColor: c.fondCarte,
      borderRadius: 14,
      padding: 13,
      borderWidth: 1,
      borderColor: c.bordure,
      borderLeftWidth: 3.5,
      borderLeftColor: '#6B1124',
      gap: 5,
    },
    recapFinalTitle: {
      fontSize: 12.5,
      fontWeight: '800',
      color: c.primaire,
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
    detectCard: {
      backgroundColor: c.fondCarte,
      borderRadius: 14,
      padding: 12,
      borderWidth: 1.2,
      borderColor: c.primaire,
      gap: 8,
    },
    detectFactualBox: {
      backgroundColor: c.fond,
      borderRadius: 10,
      padding: 10,
      borderWidth: 1,
      borderColor: c.bordure,
      gap: 4,
    },
    detectHeaderRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
    },
    detectTitle: {
      fontSize: 12.5,
      fontWeight: '800',
      color: c.texte,
    },
    detectResumeTxt: {
      fontSize: 12.5,
      fontWeight: '700',
      color: c.texte,
      lineHeight: 18,
    },
    detectStatusRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 6,
    },
    detectSubLabel: {
      fontSize: 11,
      fontWeight: '700',
      color: c.texteSecondaire,
    },
    detectQuickPill: {
      paddingHorizontal: 9,
      paddingVertical: 5,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: c.bordure,
      backgroundColor: c.fond,
    },
    detectQuickPillActive: {
      borderColor: '#059669',
      backgroundColor: 'rgba(16,185,129,0.14)',
    },
    detectQuickPillTxt: {
      fontSize: 11,
      fontWeight: '700',
      color: c.texte,
    },
    detectQuickPillTxtActive: {
      color: '#059669',
    },
    detectImpactBox: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: 7,
      padding: 9,
      borderRadius: 10,
      backgroundColor: c.fond,
      borderWidth: 1,
      borderColor: c.bordure,
    },
    detectImpactTxt: {
      flex: 1,
      fontSize: 11.2,
      color: c.texteSecondaire,
      lineHeight: 16,
    },
    detectBadge: {
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: 8,
    },
    detectBadgeTxt: {
      fontSize: 10.5,
      fontWeight: '800',
    },
    detectMeta: {
      fontSize: 11.8,
      color: c.texteSecondaire,
    },
    detectSubjectsTxt: {
      fontSize: 11.2,
      color: c.texte,
    },
    detectPillsRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 6,
    },
    detectPill: {
      paddingHorizontal: 9,
      paddingVertical: 5,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: c.bordure,
      backgroundColor: c.fond,
    },
    detectPillActive: {
      borderColor: '#6B1124',
      backgroundColor: '#6B1124',
    },
    detectPillTxt: {
      fontSize: 11,
      fontWeight: '700',
      color: c.texteSecondaire,
    },
    detectPillTxtActive: {
      color: '#FAF6EB',
    },
    detectInput: {
      borderWidth: 1,
      borderColor: c.bordure,
      borderRadius: 10,
      paddingHorizontal: 10,
      paddingVertical: 7,
      fontSize: 12,
      color: c.texte,
      backgroundColor: c.fond,
    },
    detectWarnTxt: {
      fontSize: 11,
      color: '#B45309',
      lineHeight: 15.5,
    },
  });

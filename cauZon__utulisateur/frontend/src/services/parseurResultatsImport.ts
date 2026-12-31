// ==============================================================================
// 📊 cauZon — Parseur Intelligent d'Import Résultats (.xlsx / .csv + .zip + .txt)
// Fichier : src/services/parseurResultatsImport.ts
//
// Règles métier :
//   - Détection automatique de la feuille principale dans un classeur multi-feuilles
//     (tolère Résultats, Matières, Photos, etc. sans planter)
//   - Normalisation fine des en-têtes (accents, casse, espaces), ordre libre
//   - MATRICULE et NOM_PRENOMS obligatoires
//   - Option "Détails des matières et notes" :
//       * ACTIVÉE    : détecte les colonnes matières/notes sur la feuille principale
//                      (colonnes par matière OU paire MATIERES/NOTES) puis feuilles annexes,
//                      valide la règle mutuelle obligatoire + valeurs numériques propres ;
//                      ne demande un fichier complémentaire que si rien n'est détecté.
//       * DÉSACTIVÉE : matieresNotes = null ; n'échoue jamais si le fichier contient
//                      des notes ou une moyenne.
//   - Option "Statut / Décision" (DÉSACTIVÉE PAR DÉFAUT => statut = null) :
//       * 'aucun'           : statut = null (compositions simples)
//       * 'colonne_fichier' : lit la colonne STATUT / DECISION
//       * 'regle_moyenne'   : évalue les paliers ordonnés (>, >=, <, <=) après
//                             arrondi commercial exact à 0, 1 ou 2 décimales ;
//                             extrait la moyenne numérique même en mode simple
//                             (tout en gardant matieresNotes = null).
//   - Photos (.zip) : association auto par matricule (sous-dossiers tolérés) +
//     fichier .txt optionnel (`MATRICULE = NOM_FICHIER` ou `MATRICULE:NOM_FICHIER`)
//     + repli silhouette grisée par défaut.
// ==============================================================================

import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import { normaliserSegmentCle } from './serviceResultatsExamens';
import {
  analyserEnteteMoyennePeriodique,
  detecterConflitsColonnesNormalisees,
  detecterFormatDepuisExcel,
  extraireCodePeriodeDepuisLibelleGroupe,
  extraireMatieresDistinctesEtMoyennesPeriodiques,
  extraireRacineMatiereEtPeriode,
} from './detecteurFormatResultats';
import type {
  ConfigStatutImport,
  DetectionFormatResultat,
  ErreurImportResultat,
  LigneResultatImportee,
  MatiereNoteItem,
  OperateurComparaisonStatut,
  ResultatAnalyseFichierImport,
} from '../types/resultatsExamens';

const MAX_PHOTO_BYTES = 2 * 1024 * 1024;

const DEFAULT_CONFIG_STATUT: ConfigStatutImport = {
  mode: 'aucun',
  decimalesArrondi: 2,
  paliers: [],
  libelleParDefaut: '',
};

function normaliserEntete(raw: string): string {
  return String(raw || '')
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function normaliserNomFichier(raw: string): string {
  const base = String(raw || '').split(/[\\/]/).pop() || '';
  return base
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function extraireBaseSansExt(filename: string): string {
  const norm = normaliserNomFichier(filename);
  const dot = norm.lastIndexOf('.');
  return dot > 0 ? norm.slice(0, dot) : norm;
}

function base64ToUint8Array(base64: string): Uint8Array {
  const bin = atob(base64.replace(/\s+/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

async function lireFichierEnBytes(fileUri: string, webFile?: any): Promise<Uint8Array> {
  // Sur Web/PWA, lire directement l'objet File natif si fourni par DocumentPicker (zéro latence/blocage fetch blob:)
  if (webFile && typeof webFile.arrayBuffer === 'function') {
    const buf = await webFile.arrayBuffer();
    return new Uint8Array(buf);
  }
  if (Platform.OS === 'web') {
    const res = await fetch(fileUri);
    if (!res.ok) {
      throw new Error(`Impossible de lire le fichier sélectionné (HTTP ${res.status}).`);
    }
    const buf = await res.arrayBuffer();
    return new Uint8Array(buf);
  }
  try {
    const b64 = await FileSystem.readAsStringAsync(fileUri, {
      encoding: FileSystem.EncodingType.Base64,
    });
    return base64ToUint8Array(b64);
  } catch (err: any) {
    // Repli Android si l'URI content:// n'a pas été copié dans le cache
    if (fileUri.startsWith('content://') && FileSystem.cacheDirectory) {
      const tmpPath = `${FileSystem.cacheDirectory}cauzon_tmp_${Date.now()}.bin`;
      try {
        await FileSystem.copyAsync({ from: fileUri, to: tmpPath });
        const b64 = await FileSystem.readAsStringAsync(tmpPath, {
          encoding: FileSystem.EncodingType.Base64,
        });
        return base64ToUint8Array(b64);
      } finally {
        FileSystem.deleteAsync(tmpPath, { idempotent: true }).catch(() => {});
      }
    }
    throw new Error(err?.message || 'Impossible de lire le contenu du fichier sur cet appareil.');
  }
}

async function lireFichierTexteUtf8(fileUri: string, webFile?: any): Promise<string> {
  if (webFile && typeof webFile.text === 'function') {
    return await webFile.text();
  }
  if (Platform.OS === 'web') {
    const res = await fetch(fileUri);
    if (!res.ok) {
      throw new Error(`Impossible de lire le fichier texte (HTTP ${res.status}).`);
    }
    return await res.text();
  }
  try {
    return await FileSystem.readAsStringAsync(fileUri, {
      encoding: FileSystem.EncodingType.UTF8,
    });
  } catch (_) {
    const bytes = await lireFichierEnBytes(fileUri, webFile);
    return new TextDecoder('utf-8').decode(bytes);
  }
}

function estArchiveZipParMagicBytes(bytes: Uint8Array): boolean {
  if (!bytes || bytes.byteLength < 4) return false;
  // Signatures ZIP standard : PK\x03\x04 (local), PK\x05\x06 (vide), PK\x07\x08 (spanned)
  return (
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    ((bytes[2] === 0x03 && bytes[3] === 0x04) ||
      (bytes[2] === 0x05 && bytes[3] === 0x06) ||
      (bytes[2] === 0x07 && bytes[3] === 0x08))
  );
}

function estEntreeZipSystemeAIgnorer(entryName: string): boolean {
  const norm = String(entryName || '').replace(/\\/g, '/');
  if (!norm || norm.endsWith('/')) return true;
  const segments = norm.split('/').filter(Boolean);
  if (segments.length === 0) return true;
  if (segments.some((s) => s === '__MACOSX' || s.startsWith('.'))) return true;
  const baseLower = segments[segments.length - 1].toLowerCase();
  if (baseLower === '.ds_store' || baseLower === 'thumbs.db' || baseLower === 'desktop.ini') {
    return true;
  }
  return false;
}

function detecterMimeImage(bytes: Uint8Array): 'image/jpeg' | 'image/png' | 'image/webp' | null {
  if (bytes.byteLength < 12 || bytes.byteLength > MAX_PHOTO_BYTES) return null;
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return 'image/png';
  }
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  return null;
}

const ALIAS_MATRICULE = new Set([
  'matricule',
  'num_matricule',
  'numero_matricule',
  'n_matricule',
  'code_candidat',
  'id_candidat',
  'numero_table',
  'num_table',
  'n_table',
  'code',
]);

const ALIAS_NOM_PRENOMS = new Set([
  'nom_prenoms',
  'nom_et_prenoms',
  'nom_prenom',
  'noms_et_prenoms',
  'noms_prenoms',
  'nom_complet',
  'candidat',
  'etudiant',
  'eleve',
]);

const ALIAS_NOM = new Set(['nom', 'noms', 'nom_famille', 'nom_de_famille']);
const ALIAS_PRENOMS = new Set(['prenoms', 'prenom']);
const ALIAS_MOYENNE_PRIORITAIRE = new Set([
  'moy_gen_annuelle',
  'moyenne_generale_annuelle',
  'moy_generale_annuelle',
  'moyenne_annuelle',
  'moy_annuelle',
  'moyenne_gen_annuelle',
  'moyenne_finale',
  'moy_finale',
]);

const ALIAS_MOYENNE = new Set([
  'moyenne',
  'moy',
  'moy_gen',
  'moyenne_gen',
  'moyenne_generale',
  'moy_generale',
  'moyenne_finale',
  'moy_finale',
  'moy_gen_annuelle',
  'moyenne_generale_annuelle',
  'moy_generale_annuelle',
  'moyenne_annuelle',
  'moy_annuelle',
  'note_generale',
  'score',
  'total',
  'total_points',
]);
const ALIAS_STATUT = new Set([
  'statut',
  'decision',
  'decision_jury',
  'mention',
  'resultat',
  'admission',
  'resultat_final',
  'admis',
]);
const ALIAS_PHOTO = new Set(['photo', 'fichier_photo', 'photo_file', 'image', 'portrait', 'nom_photo']);
const ALIAS_MATIERES = new Set(['matieres', 'matiere', 'epreuves', 'epreuve', 'disciplines', 'discipline', 'ue']);
const ALIAS_NOTES = new Set(['notes', 'note', 'points', 'notes_matieres']);

// Colonnes administratives non considérées comme des matières
const COLONNES_ADMIN_NON_MATIERES = new Set([
  'n',
  'no',
  'num',
  'numero',
  'ordre',
  'rang',
  'classement',
  'classe',
  'filiere',
  'niveau',
  'serie',
  'option',
  'groupe',
  'sexe',
  'genre',
  'date_naissance',
  'date_de_naissance',
  'lieu_naissance',
  'lieu_de_naissance',
  'etablissement',
  'ecole',
  'centre',
  'centre_examen',
  'telephone',
  'tel',
  'contact',
  'email',
  'mail',
  'observation',
  'observations',
  'remarque',
  'remarques',
  'commentaire',
  'appreciation',
  'annee',
  'session',
  'semestre',
  'trimestre',
]);

function decouperListeCellule(val: string): string[] {
  const clean = String(val || '').trim();
  if (!clean) return [];
  const sep = clean.includes(';') ? ';' : clean.includes('|') ? '|' : clean.includes('\n') ? '\n' : ';';
  return clean
    .split(sep)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Arrondi commercial (half-up) exempt d'erreurs flottantes IEEE-754
 * (ex. 1.005 -> 1.01 à 2 décimales, 9.995 -> 10 à 2 décimales, 9.5 -> 10 à 0 décimale).
 */
export function arrondirCommercialAvantComparaison(valeur: number, decimales: 0 | 1 | 2 = 2): number {
  if (!Number.isFinite(valeur)) return NaN;
  const factor = Math.pow(10, decimales);
  const scaled = valeur * factor;
  const sign = scaled < 0 ? -1 : 1;
  const roundedInt = sign * Math.floor(Math.abs(scaled) + 0.5 + 1e-9);
  return roundedInt / factor;
}

/**
 * Compare une note/moyenne à un seuil avec opérateur strict (>, <) ou avec égalité (>=, <=)
 * en arrondissant d'abord les deux valeurs à `decimales` puis en comparant leurs entiers mis à l'échelle.
 */
export function comparerAvecArrondi(
  valeur: number,
  operateur: OperateurComparaisonStatut,
  seuil: number,
  decimales: 0 | 1 | 2 = 2
): boolean {
  if (!Number.isFinite(valeur) || !Number.isFinite(seuil)) return false;
  const factor = Math.pow(10, decimales);
  const valInt = Math.round(arrondirCommercialAvantComparaison(valeur, decimales) * factor);
  const seuilInt = Math.round(arrondirCommercialAvantComparaison(seuil, decimales) * factor);

  switch (operateur) {
    case '>':
      return valInt > seuilInt;
    case '>=':
      return valInt >= seuilInt;
    case '<':
      return valInt < seuilInt;
    case '<=':
      return valInt <= seuilInt;
    default:
      return false;
  }
}

/**
 * Évalue les paliers ordonnés d'une règle de statut automatique sur une valeur numérique.
 */
export function evaluerStatutSelonRegle(
  valeurNumerique: number | null,
  config: ConfigStatutImport
): string | null {
  if (valeurNumerique === null || !Number.isFinite(valeurNumerique)) return null;
  const paliers = Array.isArray(config.paliers) ? config.paliers : [];
  for (const palier of paliers) {
    const lib = String(palier.libelle || '').trim();
    if (!lib || !Number.isFinite(palier.seuil)) continue;
    if (comparerAvecArrondi(valeurNumerique, palier.operateur, palier.seuil, config.decimalesArrondi)) {
      return lib;
    }
  }
  const def = String(config.libelleParDefaut || '').trim();
  return def || null;
}

/**
 * Extrait la valeur numérique propre d'une note/moyenne (ex. "14", "14,5", "12.33333", "14,5/20").
 * Retourne null si la cellule ne représente pas un nombre valide.
 */
export function extraireValeurNumeriqueNote(raw: unknown): number | null {
  const clean = String(raw ?? '')
    .trim()
    .replace(/\u00A0|\u202F/g, ' ')
    .replace(/\s+/g, ' ');
  if (!clean) return null;

  const match = clean.match(/^(\d{1,4}(?:[.,]\d+)?)(?:\s*\/\s*(\d{1,4}(?:[.,]\d+)?))?$/);
  if (!match) return null;

  const numVal = Number(match[1].replace(',', '.'));
  if (!Number.isFinite(numVal) || numVal < 0) return null;

  if (match[2]) {
    const denVal = Number(match[2].replace(',', '.'));
    if (!Number.isFinite(denVal) || denVal <= 0 || numVal > denVal) return null;
  }

  return numVal;
}

function formaterNombreNotePropre(rawToken: string, numVal: number): string {
  const normalized = rawToken.replace(',', '.');
  const decPart = normalized.split('.')[1];
  if (decPart && decPart.length > 2) {
    const arrondi = arrondirCommercialAvantComparaison(numVal, 2);
    return String(arrondi).replace('.', ',');
  }
  return rawToken.replace('.', ',');
}

/**
 * Valide et normalise une note numérique propre (ex. "14", "14,5", "14.5/20", "12.333333" -> "12,33").
 * Retourne null si la valeur n'est pas numérique propre.
 */
function normaliserNoteNumerique(raw: unknown): string | null {
  const clean = String(raw ?? '')
    .trim()
    .replace(/\u00A0|\u202F/g, ' ')
    .replace(/\s+/g, ' ');
  if (!clean) return null;

  const match = clean.match(/^(\d{1,4}(?:[.,]\d+)?)(?:\s*\/\s*(\d{1,4}(?:[.,]\d+)?))?$/);
  if (!match) return null;

  const numVal = Number(match[1].replace(',', '.'));
  if (!Number.isFinite(numVal) || numVal < 0) return null;

  const numFmt = formaterNombreNotePropre(match[1], numVal);

  if (match[2]) {
    const denVal = Number(match[2].replace(',', '.'));
    if (!Number.isFinite(denVal) || denVal <= 0 || numVal > denVal) return null;
    const denFmt = formaterNombreNotePropre(match[2], denVal);
    return `${numFmt}/${denFmt}`;
  }

  return numFmt;
}

interface FeuilleDetectee {
  sheetName: string;
  matrix: any[][];
  headerRowIdx: number;
  headerRow: string[];
  normalizedHeaders: string[];
  idxMatricule: number;
  idxNomPrenoms: number;
  idxNom: number;
  idxPrenoms: number;
  idxMoyenne: number;
  idxStatut: number;
  idxPhoto: number;
  idxMatieres: number;
  idxNotes: number;
}

function analyserEntetesLigne(row: any[]) {
  const headerRow = (row || []).map((c) => String(c ?? '').trim());
  const normalizedHeaders = headerRow.map(normaliserEntete);

  let idxMatricule = -1;
  let idxNomPrenoms = -1;
  let idxNom = -1;
  let idxPrenoms = -1;
  let idxMoyenne = -1;
  let idxStatut = -1;
  let idxPhoto = -1;
  let idxMatieres = -1;
  let idxNotes = -1;

  normalizedHeaders.forEach((h, idx) => {
    if (!h) return;
    const rawCell = headerRow[idx] || '';
    const avgInfo = analyserEnteteMoyennePeriodique(rawCell);

    if (idxMatricule === -1 && ALIAS_MATRICULE.has(h)) idxMatricule = idx;
    else if (idxNomPrenoms === -1 && ALIAS_NOM_PRENOMS.has(h)) idxNomPrenoms = idx;
    else if (idxNom === -1 && ALIAS_NOM.has(h)) idxNom = idx;
    else if (idxPrenoms === -1 && ALIAS_PRENOMS.has(h)) idxPrenoms = idx;
    else if (ALIAS_MOYENNE_PRIORITAIRE.has(h) || avgInfo.isAnnualAvg) idxMoyenne = idx;
    else if (idxMoyenne === -1 && ALIAS_MOYENNE.has(h) && !avgInfo.isPeriodicAvg) idxMoyenne = idx;
    else if (idxStatut === -1 && ALIAS_STATUT.has(h)) idxStatut = idx;
    else if (idxPhoto === -1 && ALIAS_PHOTO.has(h)) idxPhoto = idx;
    else if (idxMatieres === -1 && ALIAS_MATIERES.has(h)) idxMatieres = idx;
    else if (idxNotes === -1 && ALIAS_NOTES.has(h)) idxNotes = idx;
  });

  const hasNomPrenoms = idxNomPrenoms !== -1 || (idxNom !== -1 && idxPrenoms !== -1);
  return {
    headerRow,
    normalizedHeaders,
    idxMatricule,
    idxNomPrenoms,
    idxNom,
    idxPrenoms,
    idxMoyenne,
    idxStatut,
    idxPhoto,
    idxMatieres,
    idxNotes,
    hasNomPrenoms,
  };
}

/**
 * Propage les en-têtes groupés / cellules fusionnées situés strictement AU-DESSUS
 * de `headerRowIdx` (ex. "1er Trimestre" au-dessus de "Maths", "Français", "Moyenne")
 * comme contexte de période sans jamais inventer ni modifier de valeurs élèves.
 */
function propagerEntetesGroupesPourLigne(
  sheet: any,
  rawMatrix: any[][],
  headerRowIdx: number,
  baseHeaderRow: string[]
): string[] {
  if (headerRowIdx <= 0) return baseHeaderRow;

  const colCount = Math.max(
    baseHeaderRow.length,
    ...rawMatrix.slice(0, headerRowIdx).map((r) => (r || []).length)
  );
  if (colCount === 0) return baseHeaderRow;

  // Copier uniquement la bande d'en-têtes groupés (lignes 0 .. headerRowIdx - 1)
  const groupBand: string[][] = [];
  for (let r = 0; r < headerRowIdx; r++) {
    const src = rawMatrix[r] || [];
    const copy = new Array<string>(colCount).fill('');
    for (let c = 0; c < colCount; c++) {
      copy[c] = String(src[c] ?? '').trim();
    }
    groupBand.push(copy);
  }

  // 1. Propagation exacte des cellules fusionnées Excel (`!merges`) dans la bande d'en-têtes
  const merges: Array<{ s: { r: number; c: number }; e: { r: number; c: number } }> =
    Array.isArray(sheet?.['!merges']) ? sheet['!merges'] : [];
  for (const m of merges) {
    if (!m?.s || !m?.e || m.s.r >= headerRowIdx) continue;
    const val = String((rawMatrix[m.s.r] || [])[m.s.c] ?? '').trim();
    if (!val) continue;
    const maxR = Math.min(m.e.r, headerRowIdx - 1);
    const maxC = Math.min(m.e.c, colCount - 1);
    for (let r = m.s.r; r <= maxR; r++) {
      for (let c = m.s.c; c <= maxC; c++) {
        if (!groupBand[r][c]) groupBand[r][c] = val;
      }
    }
  }

  // 2. Fallback sur ligne d'en-tête groupé non fusionnée (ex. "1er Trimestre" en C1 suivi de cellules vides)
  const groupPeriodByCol: Array<string | null> = new Array(colCount).fill(null);
  for (let r = headerRowIdx - 1; r >= 0; r--) {
    const rowCells = groupBand[r];
    const rowHasPeriod = rowCells.some((cell) => Boolean(extraireCodePeriodeDepuisLibelleGroupe(cell)));
    if (!rowHasPeriod) continue;

    let currentPeriod: string | null = null;
    for (let c = 0; c < colCount; c++) {
      const cell = rowCells[c];
      if (cell) {
        currentPeriod = extraireCodePeriodeDepuisLibelleGroupe(cell);
      }
      if (!groupPeriodByCol[c] && currentPeriod) {
        groupPeriodByCol[c] = currentPeriod;
      }
    }
  }

  // 3. Enrichir uniquement les sous-en-têtes de matières ou de moyennes qui n'ont pas déjà de période explicite
  return baseHeaderRow.map((subHeader, colIdx) => {
    const cleanSub = String(subHeader || '').trim();
    if (!cleanSub) return cleanSub;
    const periodCtx = groupPeriodByCol[colIdx];
    if (!periodCtx) return cleanSub;

    const normSub = normaliserEntete(cleanSub);
    if (
      ALIAS_MATRICULE.has(normSub) ||
      ALIAS_NOM_PRENOMS.has(normSub) ||
      ALIAS_NOM.has(normSub) ||
      ALIAS_PRENOMS.has(normSub) ||
      ALIAS_STATUT.has(normSub) ||
      ALIAS_PHOTO.has(normSub) ||
      COLONNES_ADMIN_NON_MATIERES.has(normSub)
    ) {
      return cleanSub;
    }

    // Ne rien ajouter si le sous-en-tête porte déjà une période ou une moyenne annuelle
    const avgInfo = analyserEnteteMoyennePeriodique(cleanSub);
    if (avgInfo.isAnnualAvg || avgInfo.isPeriodicAvg) return cleanSub;
    if (extraireRacineMatiereEtPeriode(cleanSub).periodCode) return cleanSub;

    if (periodCtx === 'ANNUEL') {
      return ALIAS_MOYENNE.has(normSub) ? `${cleanSub} Annuelle` : cleanSub;
    }
    return `${cleanSub} ${periodCtx}`;
  });
}

function scoreNomFeuillePrincipale(name: string): number {
  const norm = normaliserEntete(name);
  if (/(resultat|candidat|etudiant|eleve|deliberation|admis)/.test(norm)) return 10;
  if (/(note|matiere|photo|config|aide|instruction)/.test(norm)) return 1;
  return 5;
}

function detecterFeuillePrincipale(XLSX: any, workbook: any): FeuilleDetectee | null {
  const candidates: Array<{ score: number; order: number; feuille: FeuilleDetectee }> = [];

  (workbook.SheetNames || []).forEach((sheetName: string, sheetOrder: number) => {
    const sheet = workbook.Sheets[sheetName];
    if (!sheet) return;
    // Lire avec blankrows: true pour que les indices de `!merges` correspondent exactement aux lignes
    const rawMatrix: any[][] = XLSX.utils.sheet_to_json(sheet, {
      header: 1,
      defval: '',
      blankrows: true,
    });
    if (!rawMatrix || rawMatrix.length < 2) return;

    const maxScan = Math.min(8, rawMatrix.length - 1);
    for (let hIdx = 0; hIdx < maxScan; hIdx++) {
      const baseRow = (rawMatrix[hIdx] || []).map((c: any) => String(c ?? '').trim());
      const baseInfo = analyserEntetesLigne(baseRow);
      if (baseInfo.idxMatricule !== -1 && baseInfo.hasNomPrenoms) {
        const enrichedHeaders = propagerEntetesGroupesPourLigne(sheet, rawMatrix, hIdx, baseRow);
        const info = analyserEntetesLigne(enrichedHeaders);
        candidates.push({
          score: scoreNomFeuillePrincipale(sheetName),
          order: sheetOrder,
          feuille: {
            sheetName,
            matrix: rawMatrix,
            headerRowIdx: hIdx,
            headerRow: info.headerRow,
            normalizedHeaders: info.normalizedHeaders,
            idxMatricule: info.idxMatricule,
            idxNomPrenoms: info.idxNomPrenoms,
            idxNom: info.idxNom,
            idxPrenoms: info.idxPrenoms,
            idxMoyenne: info.idxMoyenne,
            idxStatut: info.idxStatut,
            idxPhoto: info.idxPhoto,
            idxMatieres: info.idxMatieres,
            idxNotes: info.idxNotes,
          },
        });
        break;
      }
    }
  });

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.score - a.score || a.order - b.order);
  return candidates[0].feuille;
}

function detecterColonnesMatieresDirectes(
  feuille: FeuilleDetectee
): {
  subjectCols: Array<{ idx: number; label: string }>;
  orphanNumericCols: number[];
} {
  const reserved = new Set<number>(
    [
      feuille.idxMatricule,
      feuille.idxNomPrenoms,
      feuille.idxNom,
      feuille.idxPrenoms,
      feuille.idxMoyenne,
      feuille.idxStatut,
      feuille.idxPhoto,
      feuille.idxMatieres,
      feuille.idxNotes,
    ].filter((i) => i >= 0)
  );

  const maxCols = Math.max(
    feuille.headerRow.length,
    ...feuille.matrix.slice(feuille.headerRowIdx + 1, feuille.headerRowIdx + 25).map((r) => (r || []).length)
  );

  const subjectCols: Array<{ idx: number; label: string }> = [];
  const orphanNumericCols: number[] = [];

  for (let col = 0; col < maxCols; col++) {
    if (reserved.has(col)) continue;
    const rawHeader = String(feuille.headerRow[col] || '').trim();
    const normHeader = feuille.normalizedHeaders[col] || '';

    if (normHeader && COLONNES_ADMIN_NON_MATIERES.has(normHeader)) continue;

    let nonEmpty = 0;
    let numericLike = 0;
    for (let r = feuille.headerRowIdx + 1; r < feuille.matrix.length; r++) {
      const val = String((feuille.matrix[r] || [])[col] ?? '').trim();
      if (!val) continue;
      nonEmpty += 1;
      if (normaliserNoteNumerique(val) !== null) {
        numericLike += 1;
      }
    }

    if (nonEmpty === 0) continue;

    if (!rawHeader && numericLike > 0) {
      orphanNumericCols.push(col + 1);
      continue;
    }

    if (rawHeader && numericLike > 0 && numericLike / nonEmpty >= 0.5) {
      subjectCols.push({ idx: col, label: rawHeader });
    }
  }

  return { subjectCols, orphanNumericCols };
}

function extrairePhotosFeuillesAnnexes(
  XLSX: any,
  workbook: any,
  excludeSheetName: string
): Map<string, string> {
  const map = new Map<string, string>();
  for (const sheetName of workbook.SheetNames || []) {
    if (sheetName === excludeSheetName) continue;
    const sheet = workbook.Sheets[sheetName];
    if (!sheet) continue;
    const matrix: any[][] = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '', blankrows: false });
    if (!matrix || matrix.length < 2) continue;

    const info = analyserEntetesLigne(matrix[0]);
    if (info.idxMatricule !== -1 && info.idxPhoto !== -1) {
      for (let r = 1; r < matrix.length; r++) {
        const row = matrix[r] || [];
        const mat = normaliserSegmentCle(String(row[info.idxMatricule] ?? ''));
        const photo = String(row[info.idxPhoto] ?? '').trim();
        if (mat && photo) map.set(mat, photo);
      }
    }
  }
  return map;
}

function extraireMatieresNotesDepuisMatrice(matrix: any[][]): {
  byMatricule: Map<string, MatiereNoteItem[]>;
  subjectNames: string[];
  erreurs: ErreurImportResultat[];
} {
  const byMatricule = new Map<string, MatiereNoteItem[]>();
  const subjectSet = new Set<string>();
  const erreurs: ErreurImportResultat[] = [];

  if (!matrix || matrix.length < 2) {
    return { byMatricule, subjectNames: [], erreurs };
  }

  let headerIdx = -1;
  let info: ReturnType<typeof analyserEntetesLigne> | null = null;
  for (let h = 0; h < Math.min(5, matrix.length - 1); h++) {
    const parsed = analyserEntetesLigne(matrix[h]);
    if (parsed.idxMatricule !== -1) {
      headerIdx = h;
      info = parsed;
      break;
    }
  }
  if (headerIdx === -1 || !info) {
    return { byMatricule, subjectNames: [], erreurs };
  }

  // Cas 1 : format long (`MATRICULE | MATIERE | NOTE`)
  if (info.idxMatieres !== -1 && info.idxNotes !== -1) {
    for (let r = headerIdx + 1; r < matrix.length; r++) {
      const row = matrix[r] || [];
      if (row.every((c) => String(c ?? '').trim() === '')) continue;

      const matRaw = String(row[info.idxMatricule] ?? '').trim();
      const matNorm = normaliserSegmentCle(matRaw);
      if (!matNorm) continue;

      const rawMats = decouperListeCellule(String(row[info.idxMatieres] ?? ''));
      const rawNotes = decouperListeCellule(String(row[info.idxNotes] ?? ''));

      if (rawMats.length === 0 || rawNotes.length === 0 || rawMats.length !== rawNotes.length) {
        erreurs.push({
          ligne: r + 1,
          message: `Candidat ${matRaw} : chaque matière doit avoir une note numérique correspondante.`,
        });
        continue;
      }

      const list = byMatricule.get(matNorm) || [];
      for (let i = 0; i < rawMats.length; i++) {
        const noteOk = normaliserNoteNumerique(rawNotes[i]);
        if (!noteOk) {
          erreurs.push({
            ligne: r + 1,
            message: `Candidat ${matRaw} · ${rawMats[i]} : la note "${rawNotes[i]}" n'est pas une valeur numérique valide.`,
          });
          continue;
        }
        list.push({ matiere: rawMats[i], note: noteOk });
        subjectSet.add(rawMats[i]);
      }
      byMatricule.set(matNorm, list);
    }
    return { byMatricule, subjectNames: Array.from(subjectSet), erreurs };
  }

  // Cas 2 : format large (`MATRICULE | Maths | Physique | ...`)
  const fakeFeuille: FeuilleDetectee = {
    sheetName: '',
    matrix,
    headerRowIdx: headerIdx,
    headerRow: info.headerRow,
    normalizedHeaders: info.normalizedHeaders,
    idxMatricule: info.idxMatricule,
    idxNomPrenoms: info.idxNomPrenoms,
    idxNom: info.idxNom,
    idxPrenoms: info.idxPrenoms,
    idxMoyenne: info.idxMoyenne,
    idxStatut: info.idxStatut,
    idxPhoto: info.idxPhoto,
    idxMatieres: info.idxMatieres,
    idxNotes: info.idxNotes,
  };
  const { subjectCols, orphanNumericCols } = detecterColonnesMatieresDirectes(fakeFeuille);
  if (orphanNumericCols.length > 0) {
    erreurs.push({
      ligne: headerIdx + 1,
      message: `Colonne(s) de notes sans nom de matière en en-tête (colonne ${orphanNumericCols.join(', ')}).`,
    });
  }
  if (subjectCols.length === 0) {
    return { byMatricule, subjectNames: [], erreurs };
  }

  subjectCols.forEach((sc) => subjectSet.add(sc.label));

  for (let r = headerIdx + 1; r < matrix.length; r++) {
    const row = matrix[r] || [];
    if (row.every((c) => String(c ?? '').trim() === '')) continue;

    const matRaw = String(row[info.idxMatricule] ?? '').trim();
    const matNorm = normaliserSegmentCle(matRaw);
    if (!matNorm) continue;

    const items: MatiereNoteItem[] = [];
    for (const sc of subjectCols) {
      const rawVal = String(row[sc.idx] ?? '').trim();
      if (!rawVal) {
        erreurs.push({
          ligne: r + 1,
          message: `Candidat ${matRaw} : note manquante pour la matière "${sc.label}".`,
        });
        continue;
      }
      const noteOk = normaliserNoteNumerique(rawVal);
      if (!noteOk) {
        erreurs.push({
          ligne: r + 1,
          message: `Candidat ${matRaw} · ${sc.label} : la valeur "${rawVal}" n'est pas une note numérique valide.`,
        });
        continue;
      }
      items.push({ matiere: sc.label, note: noteOk });
    }
    if (items.length > 0) {
      byMatricule.set(matNorm, items);
    }
  }

  return { byMatricule, subjectNames: Array.from(subjectSet), erreurs };
}

function calculerMoyenneDepuisItems(items: MatiereNoteItem[]): number | null {
  if (!items || items.length === 0) return null;
  let sum = 0;
  let count = 0;
  for (const it of items) {
    // Exclure les moyennes périodiques (MOY_GEN_T1..T3) pour ne pas fausser le calcul
    if (analyserEnteteMoyennePeriodique(it.matiere).isPeriodicAvg) continue;
    const v = extraireValeurNumeriqueNote(it.note);
    if (v !== null) {
      sum += v;
      count += 1;
    }
  }
  return count > 0 ? sum / count : null;
}

function calculerMoyenneColonnesDirectes(
  row: any[],
  subjectCols: Array<{ idx: number; label: string }>
): number | null {
  if (!subjectCols.length) return null;
  let sum = 0;
  let count = 0;
  for (const sc of subjectCols) {
    // Exclure les moyennes périodiques (MOY_GEN_T1..T3) pour ne pas fausser le calcul
    if (analyserEnteteMoyennePeriodique(sc.label).isPeriodicAvg) continue;
    const v = extraireValeurNumeriqueNote(row[sc.idx]);
    if (v !== null) {
      sum += v;
      count += 1;
    }
  }
  return count > 0 ? sum / count : null;
}

function resultatEchecBase(
  nomFichier: string,
  format: 'xlsx' | 'csv',
  messageErreurGlobal: string
): ResultatAnalyseFichierImport {
  return {
    ok: false,
    nomFichier,
    format,
    lignesValides: [],
    erreurs: [],
    entetesDetectes: [],
    colonnesDetectees: {
      matricule: false,
      nomPrenoms: false,
      moyenne: false,
      statut: false,
      photo: false,
      matieres: false,
      notes: false,
    },
    matieresDetecteesCount: 0,
    matieresDetecteesNoms: [],
    sourceMatieresNotes: 'aucune',
    besoinComplementMatieresNotes: false,
    colonnesIgnoreesModeSimple: false,
    photosAssocieesCount: 0,
    messageErreurGlobal,
  };
}

/**
 * Analyse intelligente du fichier principal des candidats (.xlsx prioritaire ou .csv),
 * avec prise en charge multi-feuilles, fichier complémentaire optionnel pour Matières & Notes,
 * et gestion du statut optionnel (désactivé par défaut, colonne fichier, ou règle sur la moyenne/note).
 */
export async function analyserFichierResultats(params: {
  fileUri: string;
  fileName: string;
  webFile?: any;
  activerMatieresNotes: boolean;
  /** Respecte la préférence posteur `auto_detect_results_enabled` (défaut true) */
  autoDetectEnabled?: boolean;
  complementMatieresUri?: string | null;
  complementMatieresName?: string | null;
  complementMatieresWebFile?: any;
  configStatut?: ConfigStatutImport | null;
}): Promise<ResultatAnalyseFichierImport> {
  const lower = (params.fileName || '').toLowerCase();
  const format: 'xlsx' | 'csv' = lower.endsWith('.csv') ? 'csv' : 'xlsx';
  const configStatut: ConfigStatutImport = params.configStatut || DEFAULT_CONFIG_STATUT;
  const autoDetectEnabled = params.autoDetectEnabled !== false;

  try {
    const XLSX: any = await import('xlsx');
    const bytes = await lireFichierEnBytes(params.fileUri, params.webFile);
    const workbook =
      format === 'csv'
        ? XLSX.read(new TextDecoder('utf-8').decode(bytes), { type: 'string', raw: false })
        : XLSX.read(bytes, { type: 'array', raw: false });

    if (!workbook?.SheetNames?.length) {
      return resultatEchecBase(
        params.fileName,
        format,
        'Aucune feuille exploitable trouvée dans ce fichier.'
      );
    }

    const feuille = detecterFeuillePrincipale(XLSX, workbook);
    if (!feuille) {
      return resultatEchecBase(
        params.fileName,
        format,
        'Impossible de trouver les colonnes obligatoires MATRICULE et NOM_PRENOMS (ou NOM ET PRENOMS) dans ce fichier.'
      );
    }

    const photosAnnexes = extrairePhotosFeuillesAnnexes(XLSX, workbook, feuille.sheetName);
    const { subjectCols: mainSubjectCols, orphanNumericCols } = detecterColonnesMatieresDirectes(feuille);
    const hasPairedCols = feuille.idxMatieres !== -1 || feuille.idxNotes !== -1;
    const hasBothPairedCols = feuille.idxMatieres !== -1 && feuille.idxNotes !== -1;

    // Recherche d'une éventuelle feuille annexe de matières/notes si besoin
    let annexMatieresData: ReturnType<typeof extraireMatieresNotesDepuisMatrice> | null = null;
    if (params.activerMatieresNotes && mainSubjectCols.length === 0 && !hasBothPairedCols) {
      for (const sName of workbook.SheetNames) {
        if (sName === feuille.sheetName) continue;
        const sh = workbook.Sheets[sName];
        if (!sh) continue;
        const m: any[][] = XLSX.utils.sheet_to_json(sh, { header: 1, defval: '', blankrows: false });
        const extracted = extraireMatieresNotesDepuisMatrice(m);
        if (extracted.byMatricule.size > 0 || extracted.subjectNames.length > 0) {
          annexMatieresData = extracted;
          break;
        }
      }
    }

    // Fichier complémentaire dédié (utilisé uniquement si activé et fourni)
    let complementData: ReturnType<typeof extraireMatieresNotesDepuisMatrice> | null = null;
    if (
      params.activerMatieresNotes &&
      mainSubjectCols.length === 0 &&
      !hasBothPairedCols &&
      !annexMatieresData &&
      params.complementMatieresUri
    ) {
      const compBytes = await lireFichierEnBytes(params.complementMatieresUri, params.complementMatieresWebFile);
      const isCompCsv = (params.complementMatieresName || '').toLowerCase().endsWith('.csv');
      const compWb = isCompCsv
        ? XLSX.read(new TextDecoder('utf-8').decode(compBytes), { type: 'string', raw: false })
        : XLSX.read(compBytes, { type: 'array', raw: false });
      for (const sName of compWb.SheetNames || []) {
        const sh = compWb.Sheets[sName];
        if (!sh) continue;
        const m: any[][] = XLSX.utils.sheet_to_json(sh, { header: 1, defval: '', blankrows: false });
        const extracted = extraireMatieresNotesDepuisMatrice(m);
        if (extracted.byMatricule.size > 0 || extracted.subjectNames.length > 0 || extracted.erreurs.length > 0) {
          complementData = extracted;
          break;
        }
      }
    }

    const colonnesDetectees = {
      matricule: true,
      nomPrenoms: true,
      moyenne: feuille.idxMoyenne !== -1,
      statut: feuille.idxStatut !== -1,
      photo: feuille.idxPhoto !== -1 || photosAnnexes.size > 0,
      matieres:
        mainSubjectCols.length > 0 ||
        feuille.idxMatieres !== -1 ||
        Boolean(annexMatieresData?.subjectNames.length) ||
        Boolean(complementData?.subjectNames.length),
      notes:
        mainSubjectCols.length > 0 ||
        feuille.idxNotes !== -1 ||
        Boolean(annexMatieresData?.byMatricule.size) ||
        Boolean(complementData?.byMatricule.size),
    };

    // Validation préliminaire de la configuration Statut si activée
    if (configStatut.mode === 'colonne_fichier' && feuille.idxStatut === -1) {
      return {
        ...resultatEchecBase(
          params.fileName,
          format,
          'Aucune colonne STATUT / DECISION n’a été trouvée dans ce fichier. Utilisez la règle automatique sur la moyenne ou désactivez le statut.'
        ),
        feuillePrincipale: feuille.sheetName,
        entetesDetectes: feuille.headerRow.filter(Boolean),
        colonnesDetectees,
        modeStatutApplique: configStatut.mode,
      };
    }

    if (configStatut.mode === 'regle_moyenne') {
      const paliersValides = (configStatut.paliers || []).filter(
        (p) => String(p.libelle || '').trim().length > 0 && Number.isFinite(p.seuil)
      );
      if (paliersValides.length === 0) {
        return {
          ...resultatEchecBase(
            params.fileName,
            format,
            'Ajoutez au moins un palier valide (seuil numérique et libellé, ex. >= 10 -> ADMIS) pour la règle automatique de statut.'
          ),
          feuillePrincipale: feuille.sheetName,
          entetesDetectes: feuille.headerRow.filter(Boolean),
          colonnesDetectees,
          modeStatutApplique: configStatut.mode,
        };
      }
      const aUneSourceNumerique =
        feuille.idxMoyenne !== -1 ||
        mainSubjectCols.length > 0 ||
        (params.activerMatieresNotes &&
          (hasBothPairedCols ||
            Boolean(annexMatieresData?.byMatricule.size) ||
            Boolean(complementData?.byMatricule.size)));

      if (!aUneSourceNumerique) {
        return {
          ...resultatEchecBase(
            params.fileName,
            format,
            'Aucune colonne MOYENNE (ni notes numériques) n’a été détectée pour appliquer la règle automatique de statut.'
          ),
          feuillePrincipale: feuille.sheetName,
          entetesDetectes: feuille.headerRow.filter(Boolean),
          colonnesDetectees,
          modeStatutApplique: configStatut.mode,
        };
      }
    }

    const aDesColonnesNotesPresentes =
      mainSubjectCols.length > 0 || hasPairedCols || feuille.idxMoyenne !== -1;

    // Helper d'évaluation du statut par ligne
    const repartitionStatuts: Record<string, number> = {};
    let candidatsSansMoyennePourStatut = 0;
    let sourceMoyennePourStatut: 'colonne_moyenne' | 'moyenne_matieres' | 'aucune' = 'aucune';

    const resoudreStatutLigne = (
      row: any[],
      matieresItems: MatiereNoteItem[] | null
    ): string | null => {
      if (configStatut.mode === 'aucun') {
        return null;
      }
      if (configStatut.mode === 'colonne_fichier') {
        const val = feuille.idxStatut !== -1 ? String(row[feuille.idxStatut] ?? '').trim() || null : null;
        if (val) {
          repartitionStatuts[val] = (repartitionStatuts[val] || 0) + 1;
        }
        return val;
      }
      // Mode 'regle_moyenne' : extraction numérique prioritaire depuis MOYENNE, sinon moyenne des matières
      let valNum: number | null = null;
      if (feuille.idxMoyenne !== -1) {
        valNum = extraireValeurNumeriqueNote(row[feuille.idxMoyenne]);
        if (valNum !== null && sourceMoyennePourStatut === 'aucune') {
          sourceMoyennePourStatut = 'colonne_moyenne';
        }
      }
      if (valNum === null && matieresItems && matieresItems.length > 0) {
        valNum = calculerMoyenneDepuisItems(matieresItems);
        if (valNum !== null && sourceMoyennePourStatut === 'aucune') {
          sourceMoyennePourStatut = 'moyenne_matieres';
        }
      }
      if (valNum === null && mainSubjectCols.length > 0) {
        valNum = calculerMoyenneColonnesDirectes(row, mainSubjectCols);
        if (valNum !== null && sourceMoyennePourStatut === 'aucune') {
          sourceMoyennePourStatut = 'moyenne_matieres';
        }
      }

      if (valNum === null) {
        candidatsSansMoyennePourStatut += 1;
        return null;
      }
      const computed = evaluerStatutSelonRegle(valNum, configStatut);
      if (computed) {
        repartitionStatuts[computed] = (repartitionStatuts[computed] || 0) + 1;
      }
      return computed;
    };

    // ── MODE SIMPLE (Option "Détails des matières et notes" DÉSACTIVÉE) ───────
    // Ne rejette JAMAIS le fichier pour des colonnes de notes/matières/moyenne ;
    // garde strictement matieresNotes = null (et extrait la moyenne uniquement si la règle statut est active).
    if (!params.activerMatieresNotes) {
      const lignesValides: LigneResultatImportee[] = [];
      const erreurs: ErreurImportResultat[] = [];
      const seenMatricules = new Set<string>();

      for (let r = feuille.headerRowIdx + 1; r < feuille.matrix.length; r++) {
        const row = feuille.matrix[r] || [];
        if (row.every((c) => String(c ?? '').trim() === '')) continue;

        const ligneNumero = r + 1;
        const matriculeRaw = String(row[feuille.idxMatricule] ?? '').trim();
        const matriculeNorm = normaliserSegmentCle(matriculeRaw);
        const nomPrenoms =
          feuille.idxNomPrenoms !== -1
            ? String(row[feuille.idxNomPrenoms] ?? '').trim()
            : `${String(row[feuille.idxNom] ?? '').trim()} ${String(row[feuille.idxPrenoms] ?? '').trim()}`.trim();

        if (!matriculeNorm) {
          erreurs.push({ ligne: ligneNumero, message: 'Matricule manquant ou invalide.' });
          continue;
        }
        if (nomPrenoms.length < 2) {
          erreurs.push({ ligne: ligneNumero, message: `Candidat ${matriculeRaw} : Nom et prénoms manquants.` });
          continue;
        }
        if (seenMatricules.has(matriculeNorm)) {
          erreurs.push({ ligne: ligneNumero, message: `Matricule en double : "${matriculeRaw}".` });
          continue;
        }

        seenMatricules.add(matriculeNorm);
        const photoFromCol = feuille.idxPhoto !== -1 ? String(row[feuille.idxPhoto] ?? '').trim() || null : null;
        const statutResolu = resoudreStatutLigne(row, null);

        lignesValides.push({
          ligneSource: ligneNumero,
          matriculeRaw,
          matriculeNorm,
          nomPrenoms,
          // Option Matières & Notes désactivée : matieresNotes reste strictement null
          moyenne: null,
          statut: statutResolu,
          matieresNotes: null,
          photoNomFichier: photoFromCol || photosAnnexes.get(matriculeNorm) || null,
          photoMatched: false,
          photoBase64: null,
          photoMimeType: null,
        });
      }

      const statutsColonneSimple =
        feuille.idxStatut !== -1
          ? Array.from(
              new Set(
                feuille.matrix
                  .slice(feuille.headerRowIdx + 1)
                  .map((r) => String(r?.[feuille.idxStatut] ?? '').trim())
                  .filter(Boolean)
              )
            ).slice(0, 4)
          : Object.keys(repartitionStatuts);

      const detectionSimple: DetectionFormatResultat | null = autoDetectEnabled
        ? detecterFormatDepuisExcel({
            fileName: params.fileName,
            sheetNames: workbook.SheetNames || [],
            headers: feuille.headerRow.filter(Boolean),
            detectedSubjects: mainSubjectCols.map((c) => c.label),
            studentCount: lignesValides.length,
            hasMoyenne: feuille.idxMoyenne !== -1,
            hasStatut: feuille.idxStatut !== -1 || Object.keys(repartitionStatuts).length > 0,
            hasNotes: mainSubjectCols.length > 0 || hasBothPairedCols,
            statutLabels: statutsColonneSimple,
          })
        : null;

      return {
        ok: lignesValides.length > 0 && erreurs.length === 0,
        nomFichier: params.fileName,
        format,
        feuillePrincipale: feuille.sheetName,
        lignesValides,
        erreurs,
        entetesDetectes: feuille.headerRow.filter(Boolean),
        colonnesDetectees,
        matieresDetecteesCount: 0,
        matieresDetecteesNoms: [],
        sourceMatieresNotes: 'aucune',
        besoinComplementMatieresNotes: false,
        colonnesIgnoreesModeSimple: aDesColonnesNotesPresentes,
        modeStatutApplique: configStatut.mode,
        sourceMoyennePourStatut,
        repartitionStatuts,
        candidatsSansMoyennePourStatut,
        photosAssocieesCount: 0,
        detectionAuto: detectionSimple,
        messageErreurGlobal:
          lignesValides.length === 0
            ? 'Aucun candidat valide trouvé dans ce fichier.'
            : erreurs.length > 0
            ? `${erreurs.length} ligne(s) à corriger dans le fichier des candidats.`
            : undefined,
      };
    }

    // ── MODE COMPLET (Option "Détails des matières et notes" ACTIVÉE) ─────────
    const erreurs: ErreurImportResultat[] = [];

    if (orphanNumericCols.length > 0) {
      erreurs.push({
        ligne: feuille.headerRowIdx + 1,
        message: `Une colonne de notes n'a pas de nom de matière en en-tête (colonne ${orphanNumericCols.join(', ')}).`,
      });
    }

    if (hasPairedCols && !hasBothPairedCols && mainSubjectCols.length === 0 && !annexMatieresData && !complementData) {
      return {
        ok: false,
        nomFichier: params.fileName,
        format,
        feuillePrincipale: feuille.sheetName,
        lignesValides: [],
        erreurs,
        entetesDetectes: feuille.headerRow.filter(Boolean),
        colonnesDetectees,
        matieresDetecteesCount: 0,
        matieresDetecteesNoms: [],
        sourceMatieresNotes: 'aucune',
        besoinComplementMatieresNotes: false,
        colonnesIgnoreesModeSimple: false,
        modeStatutApplique: configStatut.mode,
        photosAssocieesCount: 0,
        messageErreurGlobal:
          'Règle Matières & Notes : les colonnes MATIERES et NOTES doivent être présentes ensemble (chaque matière doit avoir sa note).',
      };
    }

    let sourceMatieresNotes: ResultatAnalyseFichierImport['sourceMatieresNotes'] = 'aucune';
    let matieresDetecteesNoms: string[] = [];

    if (mainSubjectCols.length > 0) {
      sourceMatieresNotes = 'feuille_principale';
      matieresDetecteesNoms = mainSubjectCols.map((c) => c.label);
    } else if (hasBothPairedCols) {
      sourceMatieresNotes = 'feuille_principale';
    } else if (annexMatieresData && annexMatieresData.byMatricule.size > 0) {
      sourceMatieresNotes = 'feuille_annexe';
      matieresDetecteesNoms = annexMatieresData.subjectNames;
      erreurs.push(...annexMatieresData.erreurs);
    } else if (complementData && (complementData.byMatricule.size > 0 || complementData.erreurs.length > 0)) {
      sourceMatieresNotes = 'fichier_complementaire';
      matieresDetecteesNoms = complementData.subjectNames;
      erreurs.push(...complementData.erreurs);
    }

    if (sourceMatieresNotes === 'aucune') {
      return {
        ok: false,
        nomFichier: params.fileName,
        format,
        feuillePrincipale: feuille.sheetName,
        lignesValides: [],
        erreurs,
        entetesDetectes: feuille.headerRow.filter(Boolean),
        colonnesDetectees,
        matieresDetecteesCount: 0,
        matieresDetecteesNoms: [],
        sourceMatieresNotes: 'aucune',
        besoinComplementMatieresNotes: true,
        colonnesIgnoreesModeSimple: false,
        modeStatutApplique: configStatut.mode,
        photosAssocieesCount: 0,
        messageErreurGlobal:
          'Aucune colonne de matières et notes n’a été trouvée dans votre fichier principal. Ajoutez un fichier complémentaire des matières et notes ci-dessous, ou désactivez l’option.',
      };
    }

    const lignesValides: LigneResultatImportee[] = [];
    const seenMatricules = new Set<string>();
    const pairedSubjectsSet = new Set<string>();

    for (let r = feuille.headerRowIdx + 1; r < feuille.matrix.length; r++) {
      const row = feuille.matrix[r] || [];
      if (row.every((c) => String(c ?? '').trim() === '')) continue;

      const ligneNumero = r + 1;
      const matriculeRaw = String(row[feuille.idxMatricule] ?? '').trim();
      const matriculeNorm = normaliserSegmentCle(matriculeRaw);
      const nomPrenoms =
        feuille.idxNomPrenoms !== -1
          ? String(row[feuille.idxNomPrenoms] ?? '').trim()
          : `${String(row[feuille.idxNom] ?? '').trim()} ${String(row[feuille.idxPrenoms] ?? '').trim()}`.trim();

      if (!matriculeNorm) {
        erreurs.push({ ligne: ligneNumero, message: 'Matricule manquant ou invalide.' });
        continue;
      }
      if (nomPrenoms.length < 2) {
        erreurs.push({ ligne: ligneNumero, message: `Candidat ${matriculeRaw} : Nom et prénoms manquants.` });
        continue;
      }
      if (seenMatricules.has(matriculeNorm)) {
        erreurs.push({ ligne: ligneNumero, message: `Matricule en double : "${matriculeRaw}".` });
        continue;
      }

      let matieresNotes: MatiereNoteItem[] = [];
      let ligneEnErreur = false;

      if (mainSubjectCols.length > 0) {
        for (const sc of mainSubjectCols) {
          const rawVal = String(row[sc.idx] ?? '').trim();
          if (!rawVal) {
            erreurs.push({
              ligne: ligneNumero,
              message: `Candidat ${matriculeRaw} : note manquante pour "${sc.label}".`,
            });
            ligneEnErreur = true;
            continue;
          }
          const noteOk = normaliserNoteNumerique(rawVal);
          if (!noteOk) {
            erreurs.push({
              ligne: ligneNumero,
              message: `Candidat ${matriculeRaw} · ${sc.label} : "${rawVal}" n'est pas une note numérique valide.`,
            });
            ligneEnErreur = true;
            continue;
          }
          matieresNotes.push({ matiere: sc.label, note: noteOk });
        }
      } else if (hasBothPairedCols) {
        const rawMats = decouperListeCellule(String(row[feuille.idxMatieres] ?? ''));
        const rawNotes = decouperListeCellule(String(row[feuille.idxNotes] ?? ''));
        if (rawMats.length === 0 || rawNotes.length === 0 || rawMats.length !== rawNotes.length) {
          erreurs.push({
            ligne: ligneNumero,
            message: `Candidat ${matriculeRaw} : chaque matière doit avoir sa note (${rawMats.length} matière(s) pour ${rawNotes.length} note(s)).`,
          });
          ligneEnErreur = true;
        } else {
          for (let i = 0; i < rawMats.length; i++) {
            const noteOk = normaliserNoteNumerique(rawNotes[i]);
            if (!noteOk) {
              erreurs.push({
                ligne: ligneNumero,
                message: `Candidat ${matriculeRaw} · ${rawMats[i]} : "${rawNotes[i]}" n'est pas une note numérique valide.`,
              });
              ligneEnErreur = true;
              continue;
            }
            matieresNotes.push({ matiere: rawMats[i], note: noteOk });
            pairedSubjectsSet.add(rawMats[i]);
          }
        }
      } else {
        const extMap = annexMatieresData?.byMatricule || complementData?.byMatricule;
        const foundItems = extMap?.get(matriculeNorm) || [];
        if (foundItems.length === 0) {
          erreurs.push({
            ligne: ligneNumero,
            message: `Candidat ${matriculeRaw} : aucune matière/note associée trouvée.`,
          });
          ligneEnErreur = true;
        } else {
          matieresNotes = foundItems;
        }
      }

      if (ligneEnErreur) continue;

      let moyenneVal: string | null = null;
      if (feuille.idxMoyenne !== -1) {
        const rawMoy = String(row[feuille.idxMoyenne] ?? '').trim();
        if (rawMoy) {
          const moyOk = normaliserNoteNumerique(rawMoy);
          if (!moyOk) {
            erreurs.push({
              ligne: ligneNumero,
              message: `Candidat ${matriculeRaw} : moyenne "${rawMoy}" non numérique.`,
            });
            continue;
          }
          moyenneVal = moyOk;
        }
      }

      seenMatricules.add(matriculeNorm);
      const photoFromCol = feuille.idxPhoto !== -1 ? String(row[feuille.idxPhoto] ?? '').trim() || null : null;
      const statutResolu = resoudreStatutLigne(row, matieresNotes);

      lignesValides.push({
        ligneSource: ligneNumero,
        matriculeRaw,
        matriculeNorm,
        nomPrenoms,
        moyenne: moyenneVal,
        statut: statutResolu,
        matieresNotes,
        photoNomFichier: photoFromCol || photosAnnexes.get(matriculeNorm) || null,
        photoMatched: false,
        photoBase64: null,
        photoMimeType: null,
      });
    }

    if (matieresDetecteesNoms.length === 0 && pairedSubjectsSet.size > 0) {
      matieresDetecteesNoms = Array.from(pairedSubjectsSet);
    }

    const { matieresDistinctes } = extraireMatieresDistinctesEtMoyennesPeriodiques(matieresDetecteesNoms);

    const statutsColonneComplet =
      feuille.idxStatut !== -1
        ? Array.from(
            new Set(
              feuille.matrix
                .slice(feuille.headerRowIdx + 1)
                .map((r) => String(r?.[feuille.idxStatut] ?? '').trim())
                .filter(Boolean)
            )
          ).slice(0, 4)
        : Object.keys(repartitionStatuts);

    const detectionComplet: DetectionFormatResultat | null = autoDetectEnabled
      ? detecterFormatDepuisExcel({
          fileName: params.fileName,
          sheetNames: workbook.SheetNames || [],
          headers: feuille.headerRow.filter(Boolean),
          detectedSubjects: matieresDetecteesNoms,
          studentCount: lignesValides.length,
          hasMoyenne: feuille.idxMoyenne !== -1,
          hasStatut: feuille.idxStatut !== -1 || Object.keys(repartitionStatuts).length > 0,
          hasNotes: matieresDetecteesNoms.length > 0 || hasBothPairedCols,
          statutLabels: statutsColonneComplet,
        })
      : null;

    // Vérifier aussi les doublons / conflits sur les en-têtes même en mode simple
    const conflitsModeComplet = detecterConflitsColonnesNormalisees(matieresDetecteesNoms);
    if (conflitsModeComplet.length > 0 && detectionComplet) {
      for (const w of conflitsModeComplet) {
        if (!detectionComplet.warnings.includes(w)) {
          detectionComplet.warnings.push(w);
        }
      }
    }

    return {
      ok: lignesValides.length > 0 && erreurs.length === 0,
      nomFichier: params.fileName,
      format,
      feuillePrincipale: feuille.sheetName,
      lignesValides,
      erreurs,
      entetesDetectes: feuille.headerRow.filter(Boolean),
      colonnesDetectees,
      matieresDetecteesCount: matieresDistinctes.length > 0 ? matieresDistinctes.length : matieresDetecteesNoms.length,
      matieresDetecteesNoms: matieresDistinctes.length > 0 ? matieresDistinctes : matieresDetecteesNoms,
      sourceMatieresNotes,
      besoinComplementMatieresNotes: false,
      colonnesIgnoreesModeSimple: false,
      modeStatutApplique: configStatut.mode,
      sourceMoyennePourStatut,
      repartitionStatuts,
      candidatsSansMoyennePourStatut,
      photosAssocieesCount: 0,
      detectionAuto: detectionComplet,
      messageErreurGlobal:
        lignesValides.length === 0
          ? 'Aucun candidat valide trouvé dans ce fichier.'
          : erreurs.length > 0
          ? `${erreurs.length} ligne(s) contiennent une note manquante ou non numérique.`
          : undefined,
    };
  } catch (err: any) {
    return resultatEchecBase(
      params.fileName,
      format,
      err?.message || 'Impossible de lire ce fichier Excel ou CSV.'
    );
  }
}

/**
 * Lit un fichier `.txt` optionnel de correspondance photos au format :
 *   MATRICULE = NOM_FICHIER   ou   MATRICULE:NOM_FICHIER
 */
export async function parserCorrespondancePhotosTxt(
  txtUri: string,
  webFile?: any
): Promise<{ map: Map<string, string>; totalEntrees: number; error?: string }> {
  const map = new Map<string, string>();
  try {
    const content = await lireFichierTexteUtf8(txtUri, webFile);
    const lines = content.replace(/^\uFEFF/, '').split(/\r?\n/);
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#') || line.startsWith('//')) continue;

      const eqIdx = line.indexOf('=');
      const colIdx = line.indexOf(':');
      let splitIdx = -1;
      if (eqIdx > 0 && colIdx > 0) splitIdx = Math.min(eqIdx, colIdx);
      else if (eqIdx > 0) splitIdx = eqIdx;
      else if (colIdx > 0) splitIdx = colIdx;

      if (splitIdx <= 0) continue;
      const matNorm = normaliserSegmentCle(line.slice(0, splitIdx));
      const fileTarget = line
        .slice(splitIdx + 1)
        .trim()
        .replace(/^["']|["']$/g, '')
        .trim();
      if (matNorm && fileTarget) {
        map.set(matNorm, fileTarget);
      }
    }
    return { map, totalEntrees: map.size };
  } catch (err: any) {
    return {
      map,
      totalEntrees: 0,
      error: err?.message || 'Impossible de lire le fichier de correspondance .txt.',
    };
  }
}

/**
 * Extrait un `.zip` optionnel de photos (.jpg, .jpeg, .png, .webp, sous-dossiers tolérés)
 * en ignorant __MACOSX / .DS_Store / Thumbs.db / dossiers, et associe automatiquement chaque photo :
 *   1. Correspondance explicite `.txt` (si fourni),
 *   2. Colonne PHOTO / onglet Photos (si présent),
 *   3. Nom du fichier sans extension == matricule normalisé,
 *   4. Sinon silhouette grisée par défaut.
 */
export async function associerZipPhotosAuxLignes(
  zipUri: string,
  lignes: LigneResultatImportee[],
  correspondancesTxt?: Map<string, string> | null,
  webFile?: any
): Promise<{
  ok: boolean;
  lignesMisesAJour: LigneResultatImportee[];
  photosAssocieesCount: number;
  photosValidesDansZipCount: number;
  photosIgnoreesCount: number;
  error?: string;
}> {
  try {
    const jsZipMod: any = await import('jszip');
    const JSZip = jsZipMod?.default || jsZipMod;
    if (!JSZip || (typeof JSZip.loadAsync !== 'function' && typeof JSZip !== 'function')) {
      return {
        ok: false,
        lignesMisesAJour: lignes,
        photosAssocieesCount: 0,
        photosValidesDansZipCount: 0,
        photosIgnoreesCount: 0,
        error: 'Module de décompression ZIP indisponible dans ce navigateur.',
      };
    }

    const bytes = await lireFichierEnBytes(zipUri, webFile);
    if (!bytes || bytes.byteLength < 4) {
      return {
        ok: false,
        lignesMisesAJour: lignes,
        photosAssocieesCount: 0,
        photosValidesDansZipCount: 0,
        photosIgnoreesCount: 0,
        error: 'Le fichier .zip sélectionné est vide ou illisible.',
      };
    }
    if (!estArchiveZipParMagicBytes(bytes)) {
      return {
        ok: false,
        lignesMisesAJour: lignes,
        photosAssocieesCount: 0,
        photosValidesDansZipCount: 0,
        photosIgnoreesCount: 0,
        error: 'Ce fichier ne semble pas être une archive .zip valide (signature ZIP absente). Compressez vos photos au format .zip standard (pas .rar ni .7z).',
      };
    }

    const zip =
      typeof JSZip.loadAsync === 'function'
        ? await JSZip.loadAsync(bytes)
        : await new JSZip().loadAsync(bytes);

    const byExactName = new Map<string, { base64: string; mime: 'image/jpeg' | 'image/png' | 'image/webp' }>();
    const byNormBase = new Map<string, { base64: string; mime: 'image/jpeg' | 'image/png' | 'image/webp' }>();
    let photosValidesDansZipCount = 0;
    let photosIgnoreesCount = 0;

    const entries: any[] = Object.values(zip.files || {});
    for (const entry of entries) {
      if (!entry || entry.dir) continue;
      if (estEntreeZipSystemeAIgnorer(entry.name)) continue;

      try {
        const imgBytes: Uint8Array = await entry.async('uint8array');
        const mime = detecterMimeImage(imgBytes);
        if (!mime) {
          photosIgnoreesCount += 1;
          continue;
        }
        const b64 = uint8ToBase64(imgBytes);
        const exactKey = normaliserNomFichier(entry.name);
        const baseNoExt = extraireBaseSansExt(entry.name);
        const normMat = normaliserSegmentCle(baseNoExt);

        photosValidesDansZipCount += 1;
        if (exactKey) byExactName.set(exactKey, { base64: b64, mime });
        if (normMat) byNormBase.set(normMat, { base64: b64, mime });
      } catch (_) {
        photosIgnoreesCount += 1;
      }
    }

    if (photosValidesDansZipCount === 0) {
      return {
        ok: false,
        lignesMisesAJour: lignes.map((l) => ({
          ...l,
          photoMatched: false,
          photoBase64: null,
          photoMimeType: null,
        })),
        photosAssocieesCount: 0,
        photosValidesDansZipCount: 0,
        photosIgnoreesCount,
        error:
          photosIgnoreesCount > 0
            ? `Aucune image valide trouvée dans le .zip (${photosIgnoreesCount} fichier(s) ignoré(s) : seuls JPEG, PNG et WebP ≤ 2 Mo sont acceptés).`
            : 'Cette archive .zip ne contient aucune image (JPEG, PNG ou WebP).',
      };
    }

    let photosAssocieesCount = 0;
    const lignesMisesAJour = lignes.map((ligne) => {
      let found: { base64: string; mime: 'image/jpeg' | 'image/png' | 'image/webp' } | undefined;

      const cibleTxt = correspondancesTxt?.get(ligne.matriculeNorm);
      if (cibleTxt) {
        found =
          byExactName.get(normaliserNomFichier(cibleTxt)) ||
          byNormBase.get(normaliserSegmentCle(extraireBaseSansExt(cibleTxt)));
      }

      if (!found && ligne.photoNomFichier) {
        found =
          byExactName.get(normaliserNomFichier(ligne.photoNomFichier)) ||
          byNormBase.get(normaliserSegmentCle(extraireBaseSansExt(ligne.photoNomFichier)));
      }

      if (!found) {
        found = byNormBase.get(ligne.matriculeNorm);
      }

      if (found) {
        photosAssocieesCount += 1;
        return {
          ...ligne,
          photoMatched: true,
          photoBase64: found.base64,
          photoMimeType: found.mime,
        };
      }

      return {
        ...ligne,
        photoMatched: false,
        photoBase64: null,
        photoMimeType: null,
      };
    });

    return {
      ok: true,
      lignesMisesAJour,
      photosAssocieesCount,
      photosValidesDansZipCount,
      photosIgnoreesCount,
    };
  } catch (err: any) {
    return {
      ok: false,
      lignesMisesAJour: lignes,
      photosAssocieesCount: 0,
      photosValidesDansZipCount: 0,
      photosIgnoreesCount: 0,
      error: `Impossible de lire l’archive .zip : ${err?.message || 'format corrompu ou chiffré (mot de passe non supporté).'}`,
    };
  }
}

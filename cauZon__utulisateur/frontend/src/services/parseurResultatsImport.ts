// ==============================================================================
// 📊 cauZon — Parseur Import Résultats (.xlsx prioritaire / .csv + .zip photos)
// Fichier : src/services/parseurResultatsImport.ts
//
// Règles métier strictes :
//   - Lecture par en-têtes quel que soit l'ordre des colonnes
//   - MATRICULE et NOM_PRENOMS obligatoires sur chaque ligne
//   - MOYENNE, STATUT, PHOTO optionnels (repli silhouette grisée si photo absente)
//   - MATIERES et NOTES optionnels de base, mais MUTUELLEMENT OBLIGATOIRES dès
//     que l'un des deux est activé ou présent
// ==============================================================================

import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import { normaliserSegmentCle } from './serviceResultatsExamens';
import type {
  ErreurImportResultat,
  LigneResultatImportee,
  MatiereNoteItem,
  ResultatAnalyseFichierImport,
} from '../types/resultatsExamens';

const MAX_PHOTO_BYTES = 2 * 1024 * 1024;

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

async function lireFichierEnBytes(fileUri: string): Promise<Uint8Array> {
  if (Platform.OS === 'web') {
    const res = await fetch(fileUri);
    const buf = await res.arrayBuffer();
    return new Uint8Array(buf);
  }
  const b64 = await FileSystem.readAsStringAsync(fileUri, {
    encoding: FileSystem.EncodingType.Base64,
  });
  return base64ToUint8Array(b64);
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
  'code',
]);

const ALIAS_NOM_PRENOMS = new Set([
  'nom_prenoms',
  'nom_et_prenoms',
  'nom_prenom',
  'noms_et_prenoms',
  'nom_complet',
  'candidat',
  'etudiant',
  'eleve',
]);

const ALIAS_NOM = new Set(['nom', 'noms', 'nom_famille']);
const ALIAS_PRENOMS = new Set(['prenoms', 'prenom']);
const ALIAS_MOYENNE = new Set(['moyenne', 'moy', 'moyenne_generale', 'note_generale', 'score', 'total']);
const ALIAS_STATUT = new Set(['statut', 'decision', 'mention', 'resultat', 'admission', 'observation']);
const ALIAS_PHOTO = new Set(['photo', 'fichier_photo', 'photo_file', 'image', 'portrait']);
const ALIAS_MATIERES = new Set(['matieres', 'matiere', 'epreuves', 'epreuve', 'disciplines', 'ue']);
const ALIAS_NOTES = new Set(['notes', 'note', 'points', 'notes_matieres']);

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
 * Analyse un fichier `.xlsx` (prioritaire) ou `.csv` par ses en-têtes,
 * quel que soit l'ordre des colonnes.
 */
export async function analyserFichierResultats(params: {
  fileUri: string;
  fileName: string;
  activerMatieresNotes: boolean;
}): Promise<ResultatAnalyseFichierImport> {
  const lower = (params.fileName || '').toLowerCase();
  const format: 'xlsx' | 'csv' = lower.endsWith('.csv') ? 'csv' : 'xlsx';

  try {
    const XLSX: any = await import('xlsx');
    const bytes = await lireFichierEnBytes(params.fileUri);
    const workbook =
      format === 'csv'
        ? XLSX.read(new TextDecoder('utf-8').decode(bytes), { type: 'string', raw: false })
        : XLSX.read(bytes, { type: 'array', raw: false });

    const firstSheetName = workbook.SheetNames[0];
    if (!firstSheetName) {
      return {
        ok: false,
        nomFichier: params.fileName,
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
        photosAssocieesCount: 0,
        messageErreurGlobal: 'Aucune feuille exploitable trouvée dans ce fichier.',
      };
    }

    const sheet = workbook.Sheets[firstSheetName];
    const matrix: any[][] = XLSX.utils.sheet_to_json(sheet, {
      header: 1,
      defval: '',
      blankrows: false,
    });

    if (!matrix || matrix.length < 2) {
      return {
        ok: false,
        nomFichier: params.fileName,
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
        photosAssocieesCount: 0,
        messageErreurGlobal: 'Le fichier doit contenir une ligne d’en-têtes et au moins un candidat.',
      };
    }

    const headerRow = matrix[0].map((c) => String(c ?? '').trim());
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
      if (idxMatricule === -1 && ALIAS_MATRICULE.has(h)) idxMatricule = idx;
      else if (idxNomPrenoms === -1 && ALIAS_NOM_PRENOMS.has(h)) idxNomPrenoms = idx;
      else if (idxNom === -1 && ALIAS_NOM.has(h)) idxNom = idx;
      else if (idxPrenoms === -1 && ALIAS_PRENOMS.has(h)) idxPrenoms = idx;
      else if (idxMoyenne === -1 && ALIAS_MOYENNE.has(h)) idxMoyenne = idx;
      else if (idxStatut === -1 && ALIAS_STATUT.has(h)) idxStatut = idx;
      else if (idxPhoto === -1 && ALIAS_PHOTO.has(h)) idxPhoto = idx;
      else if (idxMatieres === -1 && ALIAS_MATIERES.has(h)) idxMatieres = idx;
      else if (idxNotes === -1 && ALIAS_NOTES.has(h)) idxNotes = idx;
    });

    const hasNomPrenomsCol = idxNomPrenoms !== -1 || (idxNom !== -1 && idxPrenoms !== -1);
    const hasMatieresCol = idxMatieres !== -1;
    const hasNotesCol = idxNotes !== -1;

    const colonnesDetectees = {
      matricule: idxMatricule !== -1,
      nomPrenoms: hasNomPrenomsCol,
      moyenne: idxMoyenne !== -1,
      statut: idxStatut !== -1,
      photo: idxPhoto !== -1,
      matieres: hasMatieresCol,
      notes: hasNotesCol,
    };

    if (!colonnesDetectees.matricule || !colonnesDetectees.nomPrenoms) {
      return {
        ok: false,
        nomFichier: params.fileName,
        format,
        lignesValides: [],
        erreurs: [],
        entetesDetectes: headerRow.filter(Boolean),
        colonnesDetectees,
        photosAssocieesCount: 0,
        messageErreurGlobal:
          'Colonnes obligatoires manquantes : assurez-vous d’avoir les en-têtes MATRICULE et NOM_PRENOMS (quel que soit leur ordre).',
      };
    }

    // Règle métier : Matières et Notes optionnels de base, mais mutuellement obligatoires dès que l'un est activé ou détecté
    const exigerMatieresNotes = params.activerMatieresNotes || hasMatieresCol || hasNotesCol;
    if (exigerMatieresNotes && (!hasMatieresCol || !hasNotesCol)) {
      return {
        ok: false,
        nomFichier: params.fileName,
        format,
        lignesValides: [],
        erreurs: [],
        entetesDetectes: headerRow.filter(Boolean),
        colonnesDetectees,
        photosAssocieesCount: 0,
        messageErreurGlobal:
          'Règle Matières & Notes : les colonnes MATIERES et NOTES sont mutuellement obligatoires dès que l’une des deux est activée ou présente dans le fichier.',
      };
    }

    const lignesValides: LigneResultatImportee[] = [];
    const erreurs: ErreurImportResultat[] = [];
    const seenMatricules = new Set<string>();

    for (let r = 1; r < matrix.length; r++) {
      const row = matrix[r] || [];
      const ligneNumero = r + 1;

      const allEmpty = row.every((c) => String(c ?? '').trim() === '');
      if (allEmpty) continue;

      const matriculeRaw = String(row[idxMatricule] ?? '').trim();
      const matriculeNorm = normaliserSegmentCle(matriculeRaw);
      const nomPrenoms =
        idxNomPrenoms !== -1
          ? String(row[idxNomPrenoms] ?? '').trim()
          : `${String(row[idxNom] ?? '').trim()} ${String(row[idxPrenoms] ?? '').trim()}`.trim();

      if (!matriculeNorm) {
        erreurs.push({ ligne: ligneNumero, message: 'MATRICULE manquant ou invalide.' });
        continue;
      }
      if (nomPrenoms.length < 2) {
        erreurs.push({ ligne: ligneNumero, message: `Matricule ${matriculeRaw} : NOM_PRENOMS manquant.` });
        continue;
      }
      if (seenMatricules.has(matriculeNorm)) {
        erreurs.push({ ligne: ligneNumero, message: `Matricule en doublon : "${matriculeRaw}".` });
        continue;
      }

      let matieresNotes: MatiereNoteItem[] | null = null;
      if (exigerMatieresNotes) {
        const rawMats = decouperListeCellule(String(row[idxMatieres] ?? ''));
        const rawNotes = decouperListeCellule(String(row[idxNotes] ?? ''));
        if (rawMats.length === 0 || rawNotes.length === 0) {
          erreurs.push({
            ligne: ligneNumero,
            message: `Matricule ${matriculeRaw} : MATIERES et NOTES doivent toutes les deux être renseignées.`,
          });
          continue;
        }
        if (rawMats.length !== rawNotes.length) {
          erreurs.push({
            ligne: ligneNumero,
            message: `Matricule ${matriculeRaw} : nombre de matières (${rawMats.length}) différent du nombre de notes (${rawNotes.length}). Séparez par ";".`,
          });
          continue;
        }
        matieresNotes = rawMats.map((mat, i) => ({ matiere: mat, note: rawNotes[i] }));
      }

      seenMatricules.add(matriculeNorm);

      lignesValides.push({
        ligneSource: ligneNumero,
        matriculeRaw,
        matriculeNorm,
        nomPrenoms,
        moyenne: idxMoyenne !== -1 ? String(row[idxMoyenne] ?? '').trim() || null : null,
        statut: idxStatut !== -1 ? String(row[idxStatut] ?? '').trim() || null : null,
        matieresNotes,
        photoNomFichier: idxPhoto !== -1 ? String(row[idxPhoto] ?? '').trim() || null : null,
        photoMatched: false,
        photoBase64: null,
        photoMimeType: null,
      });
    }

    return {
      ok: lignesValides.length > 0 && erreurs.length === 0,
      nomFichier: params.fileName,
      format,
      lignesValides,
      erreurs,
      entetesDetectes: headerRow.filter(Boolean),
      colonnesDetectees,
      photosAssocieesCount: 0,
      messageErreurGlobal:
        lignesValides.length === 0
          ? 'Aucune ligne candidat valide trouvée.'
          : erreurs.length > 0
          ? `${erreurs.length} ligne(s) invalide(s) détectée(s). Corrigez votre fichier puis réessayez.`
          : undefined,
    };
  } catch (err: any) {
    return {
      ok: false,
      nomFichier: params.fileName,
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
      photosAssocieesCount: 0,
      messageErreurGlobal: err?.message || 'Impossible de lire ce fichier Excel/CSV.',
    };
  }
}

/**
 * Extrait un `.zip` optionnel de photos et associe automatiquement chaque image
 * (JPEG/PNG/WebP <= 2 Mo) par la colonne PHOTO ou par le MATRICULE normalisé.
 */
export async function associerZipPhotosAuxLignes(
  zipUri: string,
  lignes: LigneResultatImportee[]
): Promise<{
  lignesMisesAJour: LigneResultatImportee[];
  photosAssocieesCount: number;
  photosIgnoreesCount: number;
}> {
  const jsZipMod: any = await import('jszip');
  const JSZip = jsZipMod?.default || jsZipMod;
  const bytes = await lireFichierEnBytes(zipUri);
  const zip = await JSZip.loadAsync(bytes);

  const byExactName = new Map<string, { base64: string; mime: 'image/jpeg' | 'image/png' | 'image/webp' }>();
  const byNormMatricule = new Map<string, { base64: string; mime: 'image/jpeg' | 'image/png' | 'image/webp' }>();
  let photosIgnoreesCount = 0;

  const entries: any[] = Object.values(zip.files || {});
  for (const entry of entries) {
    if (entry.dir) continue;
    if (entry.name.startsWith('__MACOSX/') || entry.name.includes('/.')) continue;

    try {
      const imgBytes = await entry.async('uint8array');
      const mime = detecterMimeImage(imgBytes);
      if (!mime) {
        photosIgnoreesCount += 1;
        continue;
      }
      const b64 = uint8ToBase64(imgBytes);
      const exactKey = normaliserNomFichier(entry.name);
      const baseNoExt = extraireBaseSansExt(entry.name);
      const normMat = normaliserSegmentCle(baseNoExt);

      if (exactKey) byExactName.set(exactKey, { base64: b64, mime });
      if (normMat) byNormMatricule.set(normMat, { base64: b64, mime });
    } catch (_) {
      photosIgnoreesCount += 1;
    }
  }

  let photosAssocieesCount = 0;
  const lignesMisesAJour = lignes.map((ligne) => {
    let found: { base64: string; mime: 'image/jpeg' | 'image/png' | 'image/webp' } | undefined;

    if (ligne.photoNomFichier) {
      found =
        byExactName.get(normaliserNomFichier(ligne.photoNomFichier)) ||
        byNormMatricule.get(normaliserSegmentCle(extraireBaseSansExt(ligne.photoNomFichier)));
    }
    if (!found) {
      found = byNormMatricule.get(ligne.matriculeNorm);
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

  return { lignesMisesAJour, photosAssocieesCount, photosIgnoreesCount };
}

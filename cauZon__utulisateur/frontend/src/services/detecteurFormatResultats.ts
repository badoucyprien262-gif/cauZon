// ==============================================================================
// 🧠 cauZon — Moteur de Détection Automatique des Formats & Périodicités Résultats
// Fichier : src/services/detecteurFormatResultats.ts
//
// - Reconnaissance interne des grilles (primaire/secondaire/supérieur/périodes)
//   strictement limitée au parsing (`parsing_grid_hint`), JAMAIS affichée en UI/PDF.
// - Construit un constat factuel en lecture seule strictement à partir des colonnes
//   réellement présentes dans le fichier importé (nb étudiants, matières, moyenne,
//   statut, période), sans rubrique fantôme.
// - Sépare explicitement la certitude du FORMAT et la détection de la PÉRIODE.
// - Analyse légère non bloquante des images (.jpg / .jpeg / .png / .webp).
// - Respecte strictement la préférence `auto_detect_results_enabled` du posteur.
// ==============================================================================

import type {
  DetectionFormatResultat,
  IndiceGrilleInterne,
  PeriodiciteResultat,
  TypeFormatResultat,
  UnitePeriodeResultat,
} from '../types/resultatsExamens';

export interface AnalyseExcelDetectionInput {
  fileName: string;
  sheetNames?: string[];
  headers?: string[];
  detectedSubjects?: string[];
  studentCount?: number;
  hasMoyenne?: boolean;
  hasStatut?: boolean;
  hasNotes?: boolean;
  /** Valeurs distinctes observées dans la colonne STATUT/DECISION (ou règle active) */
  statutLabels?: string[];
}

export interface AnalyseImageDetectionInput {
  fileName: string;
  mimeType?: string | null;
  fileSize?: number | null;
  width?: number | null;
  height?: number | null;
  /** Hook optionnel prêt pour un futur OCR serveur / natif */
  ocrHook?: (input: { fileName: string; mimeType?: string | null }) => Promise<string | null>;
}

function normaliserTexteAnalyse(raw: string): string {
  return String(raw || '')
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[_\-/.()[\],:;]+/g, ' ')
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

/**
 * Chaîne de canonisation humaine exécutée AVANT toute détection de période
 * et toute déduplication de matières :
 *   - Normalise accents, casse, séparateurs (_, -, /, .) et collages lettres/chiffres (t1 -> t 1, s2 -> s 2).
 *   - Canonise les formes humaines courantes :
 *       * Trimestres : "trimestre 1", "1er trimestre", "premier trimestre", "1ere trim", "trim 1", "tr 1", "t 1", "t1" -> t1 (idem t2, t3)
 *       * Semestres  : "semestre 1", "1er semestre", "premier semestre", "sem 1", "s 1", "s1" -> s1 (idem s2..s6)
 *       * Sessions / synthèses : "1ere session", "session 1", "rattrapage", "session 2", "annuel", "bilan annuel"
 */
export function canoniserTextePeriodeHumain(raw: string): string {
  let txt = normaliserTexteAnalyse(raw);
  if (!txt) return '';

  // Séparer lettres/chiffres collés pour les marqueurs périodiques (ex. t1 -> t 1, s2 -> s 2, trim1 -> trim 1)
  txt = txt.replace(/\b(trimestre|trim|tr|t|semestre|sem|s|session|m|j)(\d+)\b/g, '$1 $2');

  // Trimestres (T1, T2, T3)
  txt = txt.replace(
    /\b(?:(?:1\s*(?:er|ere|re)?|premier|premiere)\s+(?:trimestre|trim|tr)|(?:trimestre|trim|tr|t)\s+1)\b/g,
    't1'
  );
  txt = txt.replace(
    /\b(?:(?:2\s*(?:e|eme|nd|nde)?|deuxieme|second|seconde)\s+(?:trimestre|trim|tr)|(?:trimestre|trim|tr|t)\s+2)\b/g,
    't2'
  );
  txt = txt.replace(
    /\b(?:(?:3\s*(?:e|eme)?|troisieme)\s+(?:trimestre|trim|tr)|(?:trimestre|trim|tr|t)\s+3)\b/g,
    't3'
  );

  // Semestres (S1..S6)
  txt = txt.replace(
    /\b(?:(?:1\s*(?:er|ere|re)?|premier|premiere)\s+(?:semestre|sem)|(?:semestre|sem|s)\s+1)\b/g,
    's1'
  );
  txt = txt.replace(
    /\b(?:(?:2\s*(?:e|eme|nd|nde)?|deuxieme|second|seconde)\s+(?:semestre|sem)|(?:semestre|sem|s)\s+2)\b/g,
    's2'
  );
  txt = txt.replace(
    /\b(?:(?:3\s*(?:e|eme)?|troisieme)\s+(?:semestre|sem)|(?:semestre|sem|s)\s+3)\b/g,
    's3'
  );
  txt = txt.replace(
    /\b(?:(?:4\s*(?:e|eme)?|quatrieme)\s+(?:semestre|sem)|(?:semestre|sem|s)\s+4)\b/g,
    's4'
  );
  txt = txt.replace(
    /\b(?:(?:5\s*(?:e|eme)?|cinquieme)\s+(?:semestre|sem)|(?:semestre|sem|s)\s+5)\b/g,
    's5'
  );
  txt = txt.replace(
    /\b(?:(?:6\s*(?:e|eme)?|sixieme)\s+(?:semestre|sem)|(?:semestre|sem|s)\s+6)\b/g,
    's6'
  );

  // Sessions (Session 1 / Normale, Session 2 / Rattrapage)
  txt = txt.replace(
    /\b(?:(?:1\s*(?:er|ere|re)?|premiere?)\s+session|session\s+normale|session\s+1)\b/g,
    'session 1'
  );
  txt = txt.replace(
    /\b(?:(?:2\s*(?:e|eme|nde)?|deuxieme|seconde?)\s+session|session\s+(?:de\s+)?rattrapage|session\s+2|\brattrapage\b)\b/g,
    'session 2'
  );

  return txt.replace(/\s+/g, ' ').trim();
}

/**
 * Extrait un code de période canonique depuis un libellé court (en-tête groupé ou nom d'onglet),
 * ex. "Premier trimestre" -> "T1", "2ème Semestre" -> "S2", "Session de rattrapage" -> "SESSION 2",
 * "Bilan annuel" -> "ANNUEL". Retourne null si aucun marqueur clair n'est présent.
 */
export function extraireCodePeriodeDepuisLibelleGroupe(raw: string): string | null {
  const canon = canoniserTextePeriodeHumain(raw);
  if (!canon) return null;

  const tMatch = canon.match(/\b(t[1-3])\b/);
  if (tMatch) return tMatch[1].toUpperCase();

  const sMatch = canon.match(/\b(s[1-6])\b/);
  if (sMatch) return sMatch[1].toUpperCase();

  if (/\bsession 1\b/.test(canon)) return 'SESSION 1';
  if (/\bsession 2\b/.test(canon)) return 'SESSION 2';
  if (/\b(?:annuel|annuelle|bilan annuel|moyenne generale annuelle)\b/.test(canon)) return 'ANNUEL';

  return null;
}

export interface MatricePeriodiqueResultat {
  periodCodes: string[];
  lignesMatieres: Array<{
    matiere: string;
    notesParPeriode: Record<string, string>;
  }>;
  moyennesParPeriode: Record<string, string>;
  autresLignes: Array<{ matiere: string; note: string }>;
}

const REGEX_MOYENNE_PERIODIQUE =
  /^(?:moy(?:enne)?)(?:\s+(?:gen(?:erale)?|trim(?:estrielle)?|sem(?:estrielle)?))?\s+(?:(t[1-3])|(s[1-6])|session\s+([12]))$/i;

const REGEX_MOYENNE_ANNUELLE =
  /^(?:moy(?:enne)?)(?:\s+(?:gen(?:erale)?))?\s+(?:annuel(?:le)?|finale?|generale?)|bilan\s+annuel$/i;

const REGEX_SUFFIXE_PERIODE_CANONIQUE = /^(.*?)\s+(?:(t[1-3])|(s[1-6])|session\s+([12]))$/i;

function extraireCodePeriodeMatch(
  tCode?: string,
  sCode?: string,
  sessNum?: string
): string | null {
  if (tCode) return tCode.toUpperCase();
  if (sCode) return sCode.toUpperCase();
  if (sessNum) return `SESSION ${sessNum}`;
  return null;
}

function nettoyerLibelleMatiereAffiche(raw: string): string {
  return String(raw || '')
    .replace(/[_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function formaterNomMatiereDepuisCanon(canonBase: string): string {
  const clean = String(canonBase || '').trim();
  if (!clean) return '';
  if (clean.length <= 4) return clean.toUpperCase();
  return clean
    .split(' ')
    .map((mot) => (mot.length <= 2 ? mot : mot.charAt(0).toUpperCase() + mot.slice(1)))
    .join(' ');
}

/**
 * Identifie une colonne de moyenne périodique ou annuelle après canonisation humaine
 * (ex. "Moyenne Premier Trimestre", "MOY_GEN_T1", "Moyenne Générale Annuelle").
 */
export function analyserEnteteMoyennePeriodique(raw: string): {
  isPeriodicAvg: boolean;
  isAnnualAvg: boolean;
  periodCode: string | null;
} {
  const canon = canoniserTextePeriodeHumain(raw);
  if (!canon) return { isPeriodicAvg: false, isAnnualAvg: false, periodCode: null };
  if (REGEX_MOYENNE_ANNUELLE.test(canon)) {
    return { isPeriodicAvg: false, isAnnualAvg: true, periodCode: null };
  }
  const m = canon.match(REGEX_MOYENNE_PERIODIQUE);
  if (!m) return { isPeriodicAvg: false, isAnnualAvg: false, periodCode: null };
  return {
    isPeriodicAvg: true,
    isAnnualAvg: false,
    periodCode: extraireCodePeriodeMatch(m[1], m[2], m[3]),
  };
}

/**
 * Sépare la matière racine et le code de période canonique après canonisation humaine :
 *   - "Maths Premier Trimestre" -> { matiereBase: "Maths", periodCode: "T1" }
 *   - "Maths Deuxième Trimestre" -> { matiereBase: "Maths", periodCode: "T2" }
 *   - "HISTOIRE_GEO_T3" -> { matiereBase: "Histoire Geo", periodCode: "T3" }
 */
export function extraireRacineMatiereEtPeriode(raw: string): {
  matiereBase: string;
  periodCode: string | null;
} {
  const clean = String(raw || '').trim();
  const canon = canoniserTextePeriodeHumain(clean);
  if (!canon) return { matiereBase: '', periodCode: null };

  const m = canon.match(REGEX_SUFFIXE_PERIODE_CANONIQUE);
  if (!m) {
    return { matiereBase: nettoyerLibelleMatiereAffiche(clean), periodCode: null };
  }

  const periodCode = extraireCodePeriodeMatch(m[2], m[3], m[4]);
  const canonBase = (m[1] || '').trim();
  if (!periodCode || canonBase.length < 2) {
    return { matiereBase: nettoyerLibelleMatiereAffiche(clean), periodCode: null };
  }

  // Conserver les accents d'origine lorsqu'un suffixe simple (_T1, Trimestre 1, Premier trimestre…) est en fin de libellé
  const suffixOriginal = clean.match(
    /(?:[\s_\-/.]+|\s*\(\s*)(?:(?:1\s*(?:er|ère|ere|re)?|2\s*(?:e|ème|eme|nd|nde)?|3\s*(?:e|ème|eme)?|4\s*(?:e|ème|eme)?|5\s*(?:e|ème|eme)?|6\s*(?:e|ème|eme)?|premi(?:er|ère|ere)|deuxi(?:ème|eme)|seconde?|troisi(?:ème|eme)|quatri(?:ème|eme)|cinqui(?:ème|eme)|sixi(?:ème|eme))\s+(?:trimestre|trim\.?|tr\.?|semestre|sem\.?|session)|(?:trimestre|trim\.?|tr\.?|t|semestre|sem\.?|s|session)[\s_\-/.]*[1-6]|session\s+(?:normale|(?:de\s+)?rattrapage)|rattrapage)\s*\)?$/i
  );
  const baseOriginal = suffixOriginal
    ? nettoyerLibelleMatiereAffiche(clean.slice(0, clean.length - suffixOriginal[0].length))
    : formaterNomMatiereDepuisCanon(canonBase);

  return {
    matiereBase: baseOriginal.length >= 2 ? baseOriginal : formaterNomMatiereDepuisCanon(canonBase),
    periodCode,
  };
}

/**
 * Détecte les conflits / doublons de colonnes après canonisation humaine
 * (ex. "Maths Trimestre 1" et "Maths (T1)" pointent tous deux vers Maths · T1)
 * afin d'avertir explicitement le posteur au lieu d'écraser silencieusement une note.
 */
export function detecterConflitsColonnesNormalisees(rawHeaders: string[]): string[] {
  const byCanonicalSlot = new Map<string, { label: string; sources: string[] }>();

  for (const h of rawHeaders || []) {
    const clean = String(h || '').trim();
    if (!clean) continue;

    const avgInfo = analyserEnteteMoyennePeriodique(clean);
    if (avgInfo.isAnnualAvg) {
      const slot = 'moy_annuelle';
      const cur = byCanonicalSlot.get(slot);
      if (cur) cur.sources.push(clean);
      else byCanonicalSlot.set(slot, { label: 'Moyenne annuelle', sources: [clean] });
      continue;
    }
    if (avgInfo.isPeriodicAvg && avgInfo.periodCode) {
      const slot = `moy::${avgInfo.periodCode}`;
      const cur = byCanonicalSlot.get(slot);
      if (cur) cur.sources.push(clean);
      else byCanonicalSlot.set(slot, { label: `Moyenne (${avgInfo.periodCode})`, sources: [clean] });
      continue;
    }

    const { matiereBase, periodCode } = extraireRacineMatiereEtPeriode(clean);
    const keyBase = normaliserTexteAnalyse(matiereBase);
    if (!keyBase) continue;
    const slot = periodCode ? `sub::${keyBase}::${periodCode}` : `sub::${keyBase}`;
    const label = periodCode ? `${matiereBase} (${periodCode})` : matiereBase;
    const cur = byCanonicalSlot.get(slot);
    if (cur) cur.sources.push(clean);
    else byCanonicalSlot.set(slot, { label, sources: [clean] });
  }

  const warnings: string[] = [];
  for (const entry of byCanonicalSlot.values()) {
    if (entry.sources.length >= 2) {
      const liste = entry.sources.map((s) => `« ${s} »`).join(' et ');
      warnings.push(
        `Doublon détecté après normalisation : ${liste} correspondent tous deux à ${entry.label}. Vérifiez votre fichier pour éviter un conflit de notes.`
      );
    }
  }
  return warnings;
}

/**
 * Déduplique une liste de colonnes de notes en matières distinctes après canonisation humaine
 * (ex. "Maths Premier Trimestre" + "Maths Deuxième Trimestre" -> 1 matière "Maths")
 * tout en isolant les moyennes périodiques (MOY_GEN_T1..T3).
 */
export function extraireMatieresDistinctesEtMoyennesPeriodiques(rawHeaders: string[]): {
  matieresDistinctes: string[];
  moyennesPeriodiquesCodes: string[];
} {
  const seenKey = new Set<string>();
  const matieresDistinctes: string[] = [];
  const moyPeriodsSet = new Set<string>();

  for (const h of rawHeaders || []) {
    const clean = String(h || '').trim();
    if (!clean) continue;

    const avgInfo = analyserEnteteMoyennePeriodique(clean);
    if (avgInfo.isAnnualAvg) continue;
    if (avgInfo.isPeriodicAvg) {
      if (avgInfo.periodCode) moyPeriodsSet.add(avgInfo.periodCode);
      continue;
    }

    const canonSimple = canoniserTextePeriodeHumain(clean);
    if (
      /^(t[1-3]|s[1-6]|m\s*(?:[1-9]|1[0-2])|j\s*(?:[1-9]|[12]\d|3[01])|session\s*[12]?|annuel(?:le)?|trimestre|semestre)$/.test(
        canonSimple
      )
    ) {
      continue;
    }

    const { matiereBase } = extraireRacineMatiereEtPeriode(clean);
    const key = normaliserTexteAnalyse(matiereBase);
    if (!key || seenKey.has(key)) continue;
    seenKey.add(key);
    matieresDistinctes.push(matiereBase);
  }

  const moyennesPeriodiquesCodes = Array.from(moyPeriodsSet).sort((a, b) =>
    a.localeCompare(b, 'fr', { numeric: true })
  );

  return { matieresDistinctes, moyennesPeriodiquesCodes };
}

/**
 * Regroupe automatiquement des entrées `matieresNotes` multi-périodes en tableau matriciel
 * compact 1 ligne par matière (`Matière | T1 | T2 | T3`), avec ligne récapitulative dédiée
 * pour les moyennes périodiques. En cas de doublon sur un même couple (matière, période),
 * ne remplace jamais silencieusement : conserve la première note et reporte le doublon dans `autresLignes`.
 */
export function structurerMatieresEnMatricePeriodique(
  items: Array<{ matiere: string; note: string }>
): MatricePeriodiqueResultat | null {
  if (!Array.isArray(items) || items.length < 2) return null;

  const periodSet = new Set<string>();
  const matieresMap = new Map<string, { matiere: string; notesParPeriode: Record<string, string> }>();
  const moyennesParPeriode: Record<string, string> = {};
  const autresLignes: Array<{ matiere: string; note: string }> = [];
  let periodicSubjectCells = 0;

  for (const item of items) {
    const rawMat = String(item?.matiere || '').trim();
    const rawNote = String(item?.note || '').trim();
    if (!rawMat || !rawNote) continue;

    const avgInfo = analyserEnteteMoyennePeriodique(rawMat);
    if (avgInfo.isPeriodicAvg && avgInfo.periodCode) {
      periodSet.add(avgInfo.periodCode);
      if (moyennesParPeriode[avgInfo.periodCode] && moyennesParPeriode[avgInfo.periodCode] !== rawNote) {
        autresLignes.push({ matiere: nettoyerLibelleMatiereAffiche(rawMat), note: rawNote });
      } else {
        moyennesParPeriode[avgInfo.periodCode] = rawNote;
      }
      continue;
    }

    const { matiereBase, periodCode } = extraireRacineMatiereEtPeriode(rawMat);
    if (periodCode && matiereBase.length >= 2) {
      periodSet.add(periodCode);
      periodicSubjectCells += 1;
      const key = normaliserTexteAnalyse(matiereBase);
      const existing = matieresMap.get(key);
      if (existing) {
        if (existing.notesParPeriode[periodCode] && existing.notesParPeriode[periodCode] !== rawNote) {
          // Ne jamais écraser silencieusement une note en conflit
          autresLignes.push({ matiere: nettoyerLibelleMatiereAffiche(rawMat), note: rawNote });
        } else {
          existing.notesParPeriode[periodCode] = rawNote;
        }
      } else {
        matieresMap.set(key, {
          matiere: matiereBase,
          notesParPeriode: { [periodCode]: rawNote },
        });
      }
    } else {
      autresLignes.push({ matiere: nettoyerLibelleMatiereAffiche(rawMat), note: rawNote });
    }
  }

  const periodCodes = Array.from(periodSet).sort((a, b) =>
    a.localeCompare(b, 'fr', { numeric: true })
  );

  if (periodCodes.length < 2 || periodicSubjectCells < 2 || matieresMap.size === 0) {
    return null;
  }

  return {
    periodCodes,
    lignesMatieres: Array.from(matieresMap.values()),
    moyennesParPeriode,
    autresLignes,
  };
}

const FEUILLES_TECHNIQUES_IGNOREES =
  /^(photos?|images?|matieres?|notes?|correspondance|config|parametres?|meta|aide|readme|instructions?)$/;

const MOTS_CLES_OFFICIELS: RegExp[] = [
  /\bbac\b/,
  /\bbaccalaureat\b/,
  /\bbepc\b/,
  /\bcepe\b/,
  /\bbts\b/,
  /\bcap\b/,
  /\bconcours\b/,
  /\bsession\b/,
  /\bjury\b/,
  /\bmention\b/,
  /\bserie\b/,
  /\bcentre[_\s-]*examen\b/,
  /\bnum(?:ero)?[_\s-]*table\b/,
  /\bn[_\s-]*table\b/,
  /\bexamen[_\s-]*officiel\b/,
  /\bexamen[_\s-]*blanc\b/,
];

const MOTS_CLES_SYNTHESE: RegExp[] = [
  /\bbilan\b/,
  /\bsynthese\b/,
  /\bdeliberation\b/,
  /\bcumul(?:atif)?\b/,
  /\bconsolide\b/,
  /\bannuel(?:le)?\b/,
  /\bfin[_\s-]*d?[_\s-]*annee\b/,
  /\brecapitulatif\b/,
];

const MOIS_FR: Array<{ regex: RegExp; code: string; label: string }> = [
  { regex: /\bjanvier\b|\bjanv\.?\b|\bm1\b/, code: 'M1', label: 'Janvier' },
  { regex: /\bfevrier\b|\bfev\.?\b|\bm2\b/, code: 'M2', label: 'Février' },
  { regex: /\bmars\b|\bm3\b/, code: 'M3', label: 'Mars' },
  { regex: /\bavril\b|\bavr\.?\b|\bm4\b/, code: 'M4', label: 'Avril' },
  { regex: /\bmai\b|\bm5\b/, code: 'M5', label: 'Mai' },
  { regex: /\bjuin\b|\bm6\b/, code: 'M6', label: 'Juin' },
  { regex: /\bjuillet\b|\bjuil\.?\b|\bm7\b/, code: 'M7', label: 'Juillet' },
  { regex: /\baout\b|\bm8\b/, code: 'M8', label: 'Août' },
  { regex: /\bseptembre\b|\bsept\.?\b|\bm9\b/, code: 'M9', label: 'Septembre' },
  { regex: /\boctobre\b|\boct\.?\b|\bm10\b/, code: 'M10', label: 'Octobre' },
  { regex: /\bnovembre\b|\bnov\.?\b|\bm11\b/, code: 'M11', label: 'Novembre' },
  { regex: /\bdecembre\b|\bdec\.?\b|\bm12\b/, code: 'M12', label: 'Décembre' },
];

/**
 * Reconnaissance INTERNE de grille scolaire/universitaire utilisée uniquement
 * comme indice de parsing (ex. S1..S6, UE/crédits, CEPE/BEPC/BAC).
 * NE JAMAIS exposer cette valeur en étiquette dans l'UI posteur ou sur le PDF.
 */
function detecterIndiceGrilleInterne(corpus: string): IndiceGrilleInterne {
  if (
    /\b(licence|master|doctorat|universite|faculte|ufr|bts|dut|ects|credits?|ue|l[1-3]|m[1-2]|s[1-6]|semestre)\b/.test(
      corpus
    )
  ) {
    return 'superieur';
  }
  if (
    /\b(college|lycee|6e|5e|4e|3e|2nde|seconde|1ere|premiere|terminale|tle|bepc|bac|baccalaureat|trimestre|t[1-3])\b/.test(
      corpus
    )
  ) {
    return 'secondaire';
  }
  if (/\b(primaire|ecole[_\s-]*primaire|cp[12]?|ce[12]|cm[12]|cepe)\b/.test(corpus)) {
    return 'primaire';
  }
  return 'indetermine';
}

interface InfoPeriodiciteDetectee {
  scheme: PeriodiciteResultat;
  unit: UnitePeriodeResultat;
  count: number;
  label: string | null;
  code: string | null;
  resumePeriode: string;
  periodDetected: boolean;
  multiPeriodMarkersCount: number;
  hasSummaryKeyword: boolean;
}

function detecterPeriodiciteDepuisCorpus(corpus: string): InfoPeriodiciteDetectee {
  const hasSummaryKeyword = MOTS_CLES_SYNTHESE.some((r) => r.test(corpus));

  // 1. Trimestriel (1, 2 ou 3 trimestres)
  const trimMatches: Array<{ code: string; label: string }> = [];
  if (/\bt1\b|\b1(?:er)?[_\s-]*trim(?:estre)?\b|\btrim(?:estre)?[_\s-]*1\b/.test(corpus)) {
    trimMatches.push({ code: 'T1', label: '1er Trimestre' });
  }
  if (/\bt2\b|\b2(?:e|eme)?[_\s-]*trim(?:estre)?\b|\btrim(?:estre)?[_\s-]*2\b/.test(corpus)) {
    trimMatches.push({ code: 'T2', label: '2e Trimestre' });
  }
  if (/\bt3\b|\b3(?:e|eme)?[_\s-]*trim(?:estre)?\b|\btrim(?:estre)?[_\s-]*3\b/.test(corpus)) {
    trimMatches.push({ code: 'T3', label: '3e Trimestre' });
  }
  if (trimMatches.length > 0 || /\btrimestriel(?:le)?\b|\btrimestre\b/.test(corpus)) {
    const count = Math.max(1, trimMatches.length);
    const codes = trimMatches.map((m) => m.code);
    if (count >= 2) {
      const codeJoin = codes.join('-');
      return {
        scheme: 'trimestriel',
        unit: 'trimestre',
        count,
        code: codes.join('_'),
        label: count === 3 ? '3 trimestres (T1-T2-T3)' : `${count} trimestres (${codeJoin})`,
        resumePeriode: `${count} trimestres (${codeJoin})`,
        periodDetected: true,
        multiPeriodMarkersCount: count,
        hasSummaryKeyword,
      };
    }
    const singleLabel = trimMatches[0]?.label || '1 trimestre';
    const singleCode = trimMatches[0]?.code || 'T1';
    return {
      scheme: 'trimestriel',
      unit: 'trimestre',
      count: 1,
      code: singleCode,
      label: singleLabel,
      resumePeriode: trimMatches[0] ? `1 trimestre (${singleCode})` : '1 trimestre',
      periodDetected: true,
      multiPeriodMarkersCount: 1,
      hasSummaryKeyword,
    };
  }

  // 2. Semestriel (1, 2 ou N semestres : S1..S6)
  const semMatches: Array<{ num: number; code: string; label: string }> = [];
  for (let n = 1; n <= 6; n++) {
    const rx = new RegExp(
      `\\bs${n}\\b|\\b${n}(?:er|e|eme)?[_\\s-]*sem(?:estre)?\\b|\\bsem(?:estre)?[_\\s-]*${n}\\b`
    );
    if (rx.test(corpus)) {
      semMatches.push({
        num: n,
        code: `S${n}`,
        label: n === 1 ? '1er Semestre' : `${n}e Semestre`,
      });
    }
  }
  if (semMatches.length > 0 || /\bsemestriel(?:le)?\b|\bsemestre\b/.test(corpus)) {
    const count = Math.max(1, semMatches.length);
    const codes = semMatches.map((m) => m.code);
    if (count >= 2) {
      const codeJoin = codes.join('-');
      return {
        scheme: 'semestriel',
        unit: 'semestre',
        count,
        code: codes.join('_'),
        label: `${count} semestres (${codeJoin})`,
        resumePeriode: `${count} semestres (${codeJoin})`,
        periodDetected: true,
        multiPeriodMarkersCount: count,
        hasSummaryKeyword,
      };
    }
    const singleLabel = semMatches[0]?.label || '1 semestre';
    const singleCode = semMatches[0]?.code || 'S1';
    return {
      scheme: 'semestriel',
      unit: 'semestre',
      count: 1,
      code: singleCode,
      label: singleLabel,
      resumePeriode: semMatches[0] ? `1 semestre (${singleCode})` : '1 semestre',
      periodDetected: true,
      multiPeriodMarkersCount: 1,
      hasSummaryKeyword,
    };
  }

  // 3. Sessions (1 session, 2 sessions : normale / rattrapage, session 1 / session 2)
  const sessionMatches: string[] = [];
  if (/\bsession[_\s-]*1\b|\b1(?:ere)?[_\s-]*session\b|\bsession[_\s-]*normale\b/.test(corpus)) {
    sessionMatches.push('Session 1');
  }
  if (/\bsession[_\s-]*2\b|\b2(?:e|eme)?[_\s-]*session\b|\brattrapage\b|\bsession[_\s-]*rattrapage\b/.test(corpus)) {
    sessionMatches.push('Session 2');
  }
  if (sessionMatches.length > 0 || /\bsession\b/.test(corpus)) {
    const count = Math.max(1, sessionMatches.length);
    return {
      scheme: 'session',
      unit: 'session',
      count,
      code: count >= 2 ? 'SESSION_1_2' : 'SESSION_1',
      label: count >= 2 ? '2 sessions (Normale + Rattrapage)' : '1 session',
      resumePeriode: count >= 2 ? '2 sessions' : '1 session',
      periodDetected: true,
      multiPeriodMarkersCount: count,
      hasSummaryKeyword,
    };
  }

  // 4. Mensuel (mois, janvier..décembre, M1..M12)
  const moisTrouves = MOIS_FR.filter((m) => m.regex.test(corpus));
  if (moisTrouves.length > 0 || /\bmensuel(?:le)?\b|\bmois\b/.test(corpus)) {
    const count = Math.max(1, moisTrouves.length);
    if (count >= 2) {
      return {
        scheme: 'mensuel',
        unit: 'mois',
        count,
        code: `${moisTrouves[0].code}_${moisTrouves[moisTrouves.length - 1].code}`,
        label: `Mensuel (${count} mois)`,
        resumePeriode: `mensuel (${count} mois)`,
        periodDetected: true,
        multiPeriodMarkersCount: count,
        hasSummaryKeyword,
      };
    }
    return {
      scheme: 'mensuel',
      unit: 'mois',
      count: 1,
      code: moisTrouves[0]?.code || 'MOIS',
      label: moisTrouves[0]?.label || 'Mensuel',
      resumePeriode: moisTrouves[0] ? `mensuel (${moisTrouves[0].label})` : 'mensuel',
      periodDetected: true,
      multiPeriodMarkersCount: 1,
      hasSummaryKeyword,
    };
  }

  // 5. Journalier (date/jour, J1..J31, dd/mm/yyyy)
  const joursMatches = corpus.match(/\bj(?:[1-9]|[12]\d|3[01])\b/g) || [];
  const uniqueJours = Array.from(new Set(joursMatches));
  const hasDateHeader = /\b\d{2}[/-]\d{2}[/-]\d{2,4}\b|\b\d{4}-\d{2}-\d{2}\b|\bjournalier\b|\bquotidien\b|\bjour\b/.test(
    corpus
  );
  if (uniqueJours.length > 0 || hasDateHeader) {
    const count = Math.max(1, uniqueJours.length);
    return {
      scheme: 'journalier',
      unit: 'jour',
      count,
      code: uniqueJours.length === 1 ? uniqueJours[0].toUpperCase() : 'JOUR',
      label: count >= 2 ? `Journalier (${count} jours)` : 'Journalier',
      resumePeriode: count >= 2 ? `journalier (${count} jours)` : 'journalier',
      periodDetected: true,
      multiPeriodMarkersCount: count,
      hasSummaryKeyword,
    };
  }

  // 6. Annuel explicite
  if (/\bannuel(?:le)?\b|\bannee[_\s-]*scolaire\b|\bbilan[_\s-]*general\b/.test(corpus)) {
    return {
      scheme: 'annuel',
      unit: 'annuel',
      count: 1,
      code: 'ANNUEL',
      label: 'Annuel',
      resumePeriode: 'annuel',
      periodDetected: true,
      multiPeriodMarkersCount: 1,
      hasSummaryKeyword: true,
    };
  }

  return {
    scheme: 'inconnu',
    unit: 'inconnue',
    count: 0,
    code: null,
    label: null,
    resumePeriode: 'période non trouvée dans le fichier',
    periodDetected: false,
    multiPeriodMarkersCount: 0,
    hasSummaryKeyword,
  };
}

function formaterLibelleStatutCourt(val: string): string {
  const clean = String(val || '').trim();
  if (!clean) return '';
  // Met en forme sobre sans crier en MAJUSCULES tout en préservant les sigles courts
  if (clean.length <= 3) return clean.toUpperCase();
  return clean.charAt(0).toUpperCase() + clean.slice(1).toLowerCase();
}

/**
 * Construit un constat factuel strictement à partir des colonnes et données réellement
 * présentes dans le fichier importé (aucune étiquette de niveau scolaire/universitaire,
 * aucune rubrique inventée si absente).
 * Exemple : "119 étudiants · 5 matières · sans moyenne · statut Admis/Ajourné"
 */
export function construireConstatFactuelFichier(params: {
  studentCount: number;
  scopeCount?: number;
  subjectCount: number;
  detectedSubjects?: string[];
  hasMoyenneCol: boolean;
  periodicAvgCodes?: string[];
  hasStatutCol: boolean;
  statutLabels?: string[];
  hasNotesCols: boolean;
  periodeDetecteeTexte?: string | null;
}): string {
  const segments: string[] = [];

  if (params.studentCount > 0) {
    segments.push(`${params.studentCount} étudiant${params.studentCount > 1 ? 's' : ''}`);
  }

  if ((params.scopeCount || 1) > 1) {
    segments.push(`${params.scopeCount} onglets`);
  }

  if (params.subjectCount > 0) {
    if (params.subjectCount === 1 && params.detectedSubjects?.[0]) {
      segments.push(`1 matière (${params.detectedSubjects[0]})`);
    } else {
      segments.push(`${params.subjectCount} matière${params.subjectCount > 1 ? 's' : ''}`);
    }
  } else if (params.hasNotesCols) {
    segments.push('notes détectées');
  }

  const periodAvgs = (params.periodicAvgCodes || []).filter(Boolean);
  if (params.hasMoyenneCol && periodAvgs.length > 0) {
    segments.push(`moyennes ${periodAvgs.join('/')} + annuelle`);
  } else if (periodAvgs.length > 0) {
    segments.push(`moyennes ${periodAvgs.join('/')}`);
  } else if (params.hasMoyenneCol) {
    segments.push('avec moyenne');
  } else if (params.subjectCount > 0 || params.hasNotesCols || params.hasStatutCol) {
    segments.push('sans moyenne');
  }

  const labelsStatutPropres = Array.from(
    new Set((params.statutLabels || []).map(formaterLibelleStatutCourt).filter(Boolean))
  ).slice(0, 3);

  if (params.hasStatutCol) {
    if (labelsStatutPropres.length > 0) {
      segments.push(`statut ${labelsStatutPropres.join('/')}`);
    } else {
      segments.push('colonne statut présente');
    }
  }

  if (params.periodeDetecteeTexte && params.periodeDetecteeTexte !== 'période non trouvée dans le fichier') {
    segments.push(params.periodeDetecteeTexte);
  }

  if (segments.length === 0) {
    return 'Matricule et nom uniquement';
  }

  return segments.join(' · ');
}

/**
 * Construit un résumé humain explicite neutre (sans jamais exposer d'étiquette de niveau
 * primaire/secondaire/supérieur).
 */
export function construireResumeExpliciteResultat(params: {
  scopeLabel: string;
  resultKind: TypeFormatResultat;
  subjectCount: number;
  detectedSubjects?: string[];
  periodeTexte: string | null;
}): string {
  const contenu = (() => {
    if (params.resultKind === 'course_grade') {
      const mat = params.detectedSubjects?.[0];
      return mat ? `1 matière (${mat})` : '1 matière';
    }
    if (params.resultKind === 'official_exam') {
      return params.subjectCount > 0
        ? `session officielle (${params.subjectCount} matière${params.subjectCount > 1 ? 's' : ''})`
        : 'session officielle';
    }
    if (params.resultKind === 'period_summary') {
      return params.subjectCount > 0
        ? `bilan / synthèse (${params.subjectCount} matière${params.subjectCount > 1 ? 's' : ''})`
        : 'bilan / synthèse périodique';
    }
    if (params.resultKind === 'internal_exam') {
      return params.subjectCount > 0
        ? `${params.subjectCount} matière${params.subjectCount > 1 ? 's' : ''} (évaluation multi-matières)`
        : 'évaluation multi-matières';
    }
    return params.subjectCount > 0
      ? `session (${params.subjectCount} matière${params.subjectCount > 1 ? 's' : ''})`
      : 'session standard';
  })();

  const periode = params.periodeTexte?.trim()
    ? params.periodeTexte.trim()
    : 'période non trouvée dans le fichier';

  return `${params.scopeLabel} · ${contenu} · ${periode}`;
}

/**
 * Retourne un résultat neutre lorsque `auto_detect_results_enabled === false`.
 */
export function creerDetectionBypassSimple(): DetectionFormatResultat {
  return {
    result_kind: 'exam_session',
    detected_period_scheme: 'inconnu',
    detected_period_label: null,
    detected_period_code: null,
    subject_count: 0,
    detected_subjects: [],
    student_count: 0,
    has_moyenne_col: false,
    has_statut_col: false,
    has_notes_cols: false,
    detected_statut_labels: [],
    parsing_grid_hint: 'indetermine',
    scope_count: 1,
    scope_label: '1 classe / onglet',
    period_count: 0,
    period_unit: 'inconnue',
    format_certainty: 'probable',
    period_detected: false,
    constat_factuel: 'Mode simple (détection automatique désactivée)',
    resume_explicite: 'Mode simple (détection automatique désactivée)',
    confidence: 'faible',
    source: 'bypass_simple',
    requires_manual_confirmation: false,
    warnings: [],
  };
}

/**
 * Analyse automatiquement un classeur Excel / CSV pour produire un constat factuel
 * verrouillé en lecture seule + suggestions de format/période, sans jamais exposer
 * d'étiquette de niveau ("primaire", "secondaire", "supérieur").
 */
export function detecterFormatDepuisExcel(input: AnalyseExcelDetectionInput): DetectionFormatResultat {
  const warnings: string[] = [];

  // Portée : nombre de feuilles de résultats (en excluant les onglets annexes photos/matières)
  const allSheets = (input.sheetNames || []).map((s) => String(s || '').trim()).filter(Boolean);
  const contentSheets = allSheets.filter((s) => !FEUILLES_TECHNIQUES_IGNOREES.test(normaliserTexteAnalyse(s)));
  const scopeCount = Math.max(1, contentSheets.length || 1);
  const scopeLabel =
    scopeCount === 1 ? '1 classe / onglet' : `${scopeCount} onglets détectés`;

  const { matieresDistinctes: detectedSubjects, moyennesPeriodiquesCodes } =
    extraireMatieresDistinctesEtMoyennesPeriodiques([
      ...(input.detectedSubjects || []),
      ...(input.headers || []).filter((h) => analyserEnteteMoyennePeriodique(h).isPeriodicAvg),
    ]);
  const subjectCount = detectedSubjects.length;
  const studentCount = Math.max(0, Math.floor(Number(input.studentCount || 0)));
  const hasMoyenneCol = Boolean(input.hasMoyenne);
  const hasStatutCol = Boolean(input.hasStatut);
  const hasNotesCols = Boolean(input.hasNotes) || subjectCount > 0;
  const detectedStatutLabels = Array.from(
    new Set((input.statutLabels || []).map(formaterLibelleStatutCourt).filter(Boolean))
  ).slice(0, 4);

  const corpusParts = [input.fileName || '', ...allSheets, ...(input.headers || [])];
  const corpus = canoniserTextePeriodeHumain(corpusParts.join(' | '));
  // Indice interne strictement réservé au parsing (jamais affiché en UI/PDF)
  const parsingGridHint = detecterIndiceGrilleInterne(corpus);
  const periodicite = detecterPeriodiciteDepuisCorpus(corpus);
  const officialHits = MOTS_CLES_OFFICIELS.filter((r) => r.test(corpus)).length;

  // Détection explicite des conflits/doublons après normalisation humaine (ex. "Maths Trimestre 1" + "Maths (T1)")
  const conflitsColonnes = detecterConflitsColonnesNormalisees(input.detectedSubjects || []);
  warnings.push(...conflitsColonnes);

  let resultKind: TypeFormatResultat = 'exam_session';
  let formatCertainty: 'certain' | 'probable' = 'probable';

  if (
    periodicite.multiPeriodMarkersCount >= 2 ||
    (periodicite.hasSummaryKeyword &&
      (periodicite.scheme === 'trimestriel' ||
        periodicite.scheme === 'semestriel' ||
        periodicite.scheme === 'annuel' ||
        periodicite.scheme === 'mensuel'))
  ) {
    resultKind = 'period_summary';
    formatCertainty = periodicite.multiPeriodMarkersCount >= 2 ? 'certain' : 'probable';
  } else if (officialHits >= 1) {
    resultKind = 'official_exam';
    formatCertainty = officialHits >= 2 ? 'certain' : 'probable';
  } else if (subjectCount === 1) {
    resultKind = 'course_grade';
    formatCertainty = 'certain';
  } else if (subjectCount >= 2) {
    resultKind = 'internal_exam';
    formatCertainty = 'certain';
  } else {
    resultKind = 'exam_session';
    formatCertainty = 'probable';
  }

  if (!periodicite.periodDetected) {
    warnings.push(
      'Aucune période détectée dans le fichier — corrigez votre fichier source si besoin.'
    );
  }

  const confidence: DetectionFormatResultat['confidence'] =
    formatCertainty === 'certain' && periodicite.periodDetected
      ? 'elevee'
      : formatCertainty === 'certain' || periodicite.periodDetected
      ? 'moyenne'
      : 'faible';

  const constatFactuel = construireConstatFactuelFichier({
    studentCount,
    scopeCount,
    subjectCount,
    detectedSubjects,
    hasMoyenneCol,
    periodicAvgCodes: moyennesPeriodiquesCodes,
    hasStatutCol,
    statutLabels: detectedStatutLabels,
    hasNotesCols,
    periodeDetecteeTexte: periodicite.periodDetected ? periodicite.resumePeriode : null,
  });

  return {
    result_kind: resultKind,
    detected_period_scheme: periodicite.scheme,
    detected_period_label: periodicite.label,
    detected_period_code: periodicite.code,
    subject_count: subjectCount,
    detected_subjects: detectedSubjects,
    student_count: studentCount,
    has_moyenne_col: hasMoyenneCol,
    has_statut_col: hasStatutCol,
    has_notes_cols: hasNotesCols,
    detected_statut_labels: detectedStatutLabels,
    parsing_grid_hint: parsingGridHint,
    scope_count: scopeCount,
    scope_label: scopeLabel,
    period_count: periodicite.count,
    period_unit: periodicite.unit,
    format_certainty: formatCertainty,
    period_detected: periodicite.periodDetected,
    constat_factuel: constatFactuel,
    resume_explicite: constatFactuel,
    confidence,
    source: 'excel_auto',
    requires_manual_confirmation: formatCertainty !== 'certain' || !periodicite.periodDetected,
    warnings,
  };
}

/**
 * Détection légère non bloquante sur une image (.jpg / .jpeg / .png / .webp).
 */
export async function detecterFormatDepuisImage(
  input: AnalyseImageDetectionInput
): Promise<DetectionFormatResultat> {
  const warnings: string[] = [];
  const fileName = String(input.fileName || '').trim();
  let ocrText = '';

  if (typeof input.ocrHook === 'function') {
    try {
      const extracted = await input.ocrHook({ fileName, mimeType: input.mimeType });
      if (extracted) ocrText = extracted;
    } catch {
      warnings.push('Le service OCR n’a pas répondu : passage en détection légère par nom de fichier.');
    }
  }

  const corpus = canoniserTextePeriodeHumain([fileName, ocrText].filter(Boolean).join(' | '));
  const parsingGridHint = detecterIndiceGrilleInterne(corpus);
  const periodicite = detecterPeriodiciteDepuisCorpus(corpus);
  const officialHits = MOTS_CLES_OFFICIELS.filter((r) => r.test(corpus)).length;

  let resultKind: TypeFormatResultat = 'exam_session';
  if (periodicite.multiPeriodMarkersCount >= 2 || periodicite.hasSummaryKeyword) {
    resultKind = 'period_summary';
  } else if (officialHits >= 1) {
    resultKind = 'official_exam';
  } else if (/\bcomposition\b|\bdevoir\b|\bcontrole\b|\binterro\b|\bexamen\b/.test(corpus)) {
    resultKind = 'internal_exam';
  } else if (/\bcours\b|\bmatiere\b|\bmaths?\b|\bfrancais\b|\bphysique\b|\bchimie\b|\bsvt\b|\banglais\b/.test(corpus)) {
    resultKind = 'course_grade';
  }

  if (!ocrText) {
    warnings.push(
      'Analyse légère de l’image effectuée (aucun moteur OCR local actif). Aucune donnée candidat n’est modifiée : importez votre fichier Excel/CSV source pour publier.'
    );
  }

  if (input.fileSize && input.fileSize > 8 * 1024 * 1024) {
    warnings.push('Image volumineuse (> 8 Mo) : privilégiez un export Excel (.xlsx) ou une capture compressée.');
  }

  const constatImage = periodicite.periodDetected
    ? `Image analysée (${fileName}) · ${periodicite.resumePeriode}`
    : `Image analysée (${fileName}) · période non trouvée dans le fichier`;

  return {
    result_kind: resultKind,
    detected_period_scheme: periodicite.scheme,
    detected_period_label: periodicite.label,
    detected_period_code: periodicite.code,
    subject_count: 0,
    detected_subjects: [],
    student_count: 0,
    has_moyenne_col: false,
    has_statut_col: false,
    has_notes_cols: false,
    detected_statut_labels: [],
    parsing_grid_hint: parsingGridHint,
    scope_count: 1,
    scope_label: 'Image scannée (1 fichier)',
    period_count: periodicite.count,
    period_unit: periodicite.unit,
    format_certainty: 'probable',
    period_detected: periodicite.periodDetected,
    constat_factuel: constatImage,
    resume_explicite: constatImage,
    confidence: 'faible',
    source: 'image_light',
    requires_manual_confirmation: true,
    warnings,
  };
}

export const LIBELLES_FORMAT_RESULTAT: Record<TypeFormatResultat, string> = {
  exam_session: 'Standard (session)',
  course_grade: '1 matière',
  internal_exam: 'Multi-matières / Composition',
  official_exam: 'Session officielle',
  period_summary: 'Bilan / Synthèse périodique',
};

export const LIBELLES_PERIODICITE_RESULTAT: Record<PeriodiciteResultat, string> = {
  trimestriel: 'Trimestriel',
  semestriel: 'Semestriel',
  session: 'Session',
  mensuel: 'Mensuel',
  journalier: 'Journalier',
  annuel: 'Annuel',
  inconnu: 'Non précisée',
};

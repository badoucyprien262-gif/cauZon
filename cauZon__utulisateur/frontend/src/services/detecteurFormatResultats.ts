// ==============================================================================
// 🧠 cauZon — Moteur de Détection Automatique des Formats & Périodicités Résultats
// Fichier : src/services/detecteurFormatResultats.ts
//
// - Analyse non bloquante des classeurs Excel / CSV (portée classes/onglets,
//   en-têtes, matières, mots-clés d'examens officiels et marqueurs temporels).
// - Sépare explicitement la certitude du FORMAT et la détection de la PÉRIODE.
// - Génère un résumé humain explicite (`resume_explicite`).
// - Analyse légère non bloquante des images (.jpg / .jpeg / .png / .webp) avec
//   hook OCR optionnel prêt pour un futur moteur OCR côté serveur.
// - Respecte strictement la préférence `auto_detect_results_enabled` du posteur.
// ==============================================================================

import type {
  DetectionFormatResultat,
  PeriodiciteResultat,
  TypeFormatResultat,
  UnitePeriodeResultat,
} from '../types/resultatsExamens';

export interface AnalyseExcelDetectionInput {
  fileName: string;
  sheetNames?: string[];
  headers?: string[];
  detectedSubjects?: string[];
  hasMoyenne?: boolean;
  hasStatut?: boolean;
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
    .toLowerCase();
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

  // 3. Sessions d'examen (1 session, 2 sessions : normale / rattrapage, session 1 / session 2)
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

/**
 * Construit un résumé humain explicite à partir de la portée, du contenu et de la période.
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
        ? `session d'examen officiel (${params.subjectCount} matière${params.subjectCount > 1 ? 's' : ''})`
        : "session d'examen officiel";
    }
    if (params.resultKind === 'period_summary') {
      return params.subjectCount > 0
        ? `bilan / synthèse (${params.subjectCount} matière${params.subjectCount > 1 ? 's' : ''})`
        : 'bilan / synthèse périodique';
    }
    if (params.resultKind === 'internal_exam') {
      return params.subjectCount > 0
        ? `${params.subjectCount} matière${params.subjectCount > 1 ? 's' : ''} (examen interne)`
        : 'examen interne / composition';
    }
    return params.subjectCount > 0
      ? `session d'examen (${params.subjectCount} matière${params.subjectCount > 1 ? 's' : ''})`
      : "session d'examen";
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
    scope_count: 1,
    scope_label: '1 classe / onglet',
    period_count: 0,
    period_unit: 'inconnue',
    format_certainty: 'probable',
    period_detected: false,
    resume_explicite: "1 classe / onglet · session d'examen · mode simple sans détection auto",
    confidence: 'faible',
    source: 'bypass_simple',
    requires_manual_confirmation: false,
    warnings: [],
  };
}

/**
 * Analyse automatiquement un classeur Excel / CSV pour suggérer portée, format, périodicité
 * et matières détectées sans jamais bloquer l'import.
 */
export function detecterFormatDepuisExcel(input: AnalyseExcelDetectionInput): DetectionFormatResultat {
  const warnings: string[] = [];

  // Portée : nombre de feuilles de résultats (en excluant les onglets annexes photos/matières)
  const allSheets = (input.sheetNames || []).map((s) => String(s || '').trim()).filter(Boolean);
  const contentSheets = allSheets.filter((s) => !FEUILLES_TECHNIQUES_IGNOREES.test(normaliserTexteAnalyse(s)));
  const scopeCount = Math.max(1, contentSheets.length || 1);
  const scopeLabel =
    scopeCount === 1 ? '1 classe / onglet' : `${scopeCount} onglets / classes détectés`;

  const rawSubjects = Array.from(
    new Set((input.detectedSubjects || []).map((s) => String(s || '').trim()).filter(Boolean))
  );
  // Exclure d'éventuelles colonnes purement temporelles du décompte des matières
  const detectedSubjects = rawSubjects.filter((s) => {
    const n = normaliserTexteAnalyse(s);
    return !/^(t[1-3]|s[1-6]|m(?:[1-9]|1[0-2])|j(?:[1-9]|[12]\d|3[01])|trim(?:estre)?\s*[1-3]|sem(?:estre)?\s*[1-6]|session\s*[12]?|annuel|moy(?:enne)?\s*(t[1-3]|s[1-6]|annuelle))$/.test(
      n
    );
  });
  const subjectCount = detectedSubjects.length;

  const corpusParts = [input.fileName || '', ...allSheets, ...(input.headers || [])];
  const corpus = normaliserTexteAnalyse(corpusParts.join(' | '));
  const periodicite = detecterPeriodiciteDepuisCorpus(corpus);
  const officialHits = MOTS_CLES_OFFICIELS.filter((r) => r.test(corpus)).length;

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
    warnings.push(
      'Aucune colonne de matière distincte n’a été identifiée automatiquement. Choisissez librement le format si besoin.'
    );
  }

  if (!periodicite.periodDetected) {
    warnings.push(
      'Période non trouvée dans le fichier : sélectionnez un cas rapide ci-dessous ou précisez votre libellé.'
    );
  }

  const confidence: DetectionFormatResultat['confidence'] =
    formatCertainty === 'certain' && periodicite.periodDetected
      ? 'elevee'
      : formatCertainty === 'certain' || periodicite.periodDetected
      ? 'moyenne'
      : 'faible';

  const resumeExplicite = construireResumeExpliciteResultat({
    scopeLabel,
    resultKind,
    subjectCount,
    detectedSubjects,
    periodeTexte: periodicite.resumePeriode,
  });

  return {
    result_kind: resultKind,
    detected_period_scheme: periodicite.scheme,
    detected_period_label: periodicite.label,
    detected_period_code: periodicite.code,
    subject_count: subjectCount,
    detected_subjects: detectedSubjects,
    scope_count: scopeCount,
    scope_label: scopeLabel,
    period_count: periodicite.count,
    period_unit: periodicite.unit,
    format_certainty: formatCertainty,
    period_detected: periodicite.periodDetected,
    resume_explicite: resumeExplicite,
    confidence,
    source: 'excel_auto',
    requires_manual_confirmation: formatCertainty !== 'certain' || !periodicite.periodDetected,
    warnings,
  };
}

/**
 * Détection légère non bloquante sur une image (.jpg / .jpeg / .png / .webp).
 * Analyse le nom du fichier + métadonnées (et appelle un éventuel hook OCR si configuré)
 * puis invite le posteur à confirmer manuellement format, période et nombre de matières.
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

  const corpus = normaliserTexteAnalyse([fileName, ocrText].filter(Boolean).join(' | '));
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
      'Analyse légère de l’image effectuée (aucun moteur OCR local actif). Confirmez manuellement le format, la période et le nombre de matières, puis importez votre tableau Excel/CSV pour publier les candidats.'
    );
  }

  if (input.fileSize && input.fileSize > 8 * 1024 * 1024) {
    warnings.push('Image volumineuse (> 8 Mo) : privilégiez un export Excel (.xlsx) ou une capture compressée.');
  }

  const scopeLabel = 'Image scannée (1 document)';
  const resumeExplicite = construireResumeExpliciteResultat({
    scopeLabel,
    resultKind,
    subjectCount: 0,
    detectedSubjects: [],
    periodeTexte: periodicite.resumePeriode,
  });

  return {
    result_kind: resultKind,
    detected_period_scheme: periodicite.scheme,
    detected_period_label: periodicite.label,
    detected_period_code: periodicite.code,
    subject_count: 0,
    detected_subjects: [],
    scope_count: 1,
    scope_label: scopeLabel,
    period_count: periodicite.count,
    period_unit: periodicite.unit,
    format_certainty: 'probable',
    period_detected: periodicite.periodDetected,
    resume_explicite: resumeExplicite,
    confidence: 'faible',
    source: 'image_light',
    requires_manual_confirmation: true,
    warnings,
  };
}

export const LIBELLES_FORMAT_RESULTAT: Record<TypeFormatResultat, string> = {
  exam_session: 'Standard (session)',
  course_grade: 'Cours / 1 matière',
  internal_exam: 'Examen interne / Composition',
  official_exam: 'Examen officiel (BEPC, Bac…)',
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

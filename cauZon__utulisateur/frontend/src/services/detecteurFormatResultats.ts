// ==============================================================================
// 🧠 cauZon — Moteur de Détection Automatique des Formats & Périodicités Résultats
// Fichier : src/services/detecteurFormatResultats.ts
//
// - Analyse non bloquante des classeurs Excel / CSV (onglets, en-têtes, matières,
//   mots-clés d'examens officiels et marqueurs temporels).
// - Analyse légère non bloquante des images (.jpg / .jpeg / .png / .webp) avec
//   hook OCR optionnel prêt pour un futur moteur OCR côté serveur.
// - Respecte strictement la préférence `auto_detect_results_enabled` du posteur.
// ==============================================================================

import type {
  DetectionFormatResultat,
  PeriodiciteResultat,
  TypeFormatResultat,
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
  label: string | null;
  code: string | null;
  multiPeriodMarkersCount: number;
  hasSummaryKeyword: boolean;
}

function detecterPeriodiciteDepuisCorpus(corpus: string): InfoPeriodiciteDetectee {
  const hasSummaryKeyword = MOTS_CLES_SYNTHESE.some((r) => r.test(corpus));

  // 1. Trimestriel (T1, T2, T3, trimestre)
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
    if (trimMatches.length >= 2) {
      return {
        scheme: 'trimestriel',
        code: trimMatches.map((m) => m.code).join('_'),
        label: `Synthèse ${trimMatches.map((m) => m.code).join(' / ')}`,
        multiPeriodMarkersCount: trimMatches.length,
        hasSummaryKeyword,
      };
    }
    return {
      scheme: 'trimestriel',
      code: trimMatches[0]?.code || 'TRIM',
      label: trimMatches[0]?.label || 'Trimestre',
      multiPeriodMarkersCount: trimMatches.length,
      hasSummaryKeyword,
    };
  }

  // 2. Semestriel (S1, S2, semestre)
  const semMatches: Array<{ code: string; label: string }> = [];
  if (/\bs1\b|\b1(?:er)?[_\s-]*sem(?:estre)?\b|\bsem(?:estre)?[_\s-]*1\b/.test(corpus)) {
    semMatches.push({ code: 'S1', label: '1er Semestre' });
  }
  if (/\bs2\b|\b2(?:e|eme)?[_\s-]*sem(?:estre)?\b|\bsem(?:estre)?[_\s-]*2\b/.test(corpus)) {
    semMatches.push({ code: 'S2', label: '2e Semestre' });
  }
  if (semMatches.length > 0 || /\bsemestriel(?:le)?\b|\bsemestre\b/.test(corpus)) {
    if (semMatches.length >= 2) {
      return {
        scheme: 'semestriel',
        code: 'S1_S2',
        label: 'Synthèse S1 / S2',
        multiPeriodMarkersCount: semMatches.length,
        hasSummaryKeyword,
      };
    }
    return {
      scheme: 'semestriel',
      code: semMatches[0]?.code || 'SEM',
      label: semMatches[0]?.label || 'Semestre',
      multiPeriodMarkersCount: semMatches.length,
      hasSummaryKeyword,
    };
  }

  // 3. Mensuel (mois, janvier..décembre, M1..M12)
  const moisTrouves = MOIS_FR.filter((m) => m.regex.test(corpus));
  if (moisTrouves.length > 0 || /\bmensuel(?:le)?\b|\bmois\b/.test(corpus)) {
    if (moisTrouves.length >= 2) {
      return {
        scheme: 'mensuel',
        code: `${moisTrouves[0].code}_${moisTrouves[moisTrouves.length - 1].code}`,
        label: `Suivi mensuel (${moisTrouves.length} mois)`,
        multiPeriodMarkersCount: moisTrouves.length,
        hasSummaryKeyword,
      };
    }
    return {
      scheme: 'mensuel',
      code: moisTrouves[0]?.code || 'MOIS',
      label: moisTrouves[0]?.label || 'Mensuel',
      multiPeriodMarkersCount: moisTrouves.length,
      hasSummaryKeyword,
    };
  }

  // 4. Journalier (date/jour, J1..J31, dd/mm/yyyy)
  const joursMatches = corpus.match(/\bj(?:[1-9]|[12]\d|3[01])\b/g) || [];
  const uniqueJours = Array.from(new Set(joursMatches));
  const hasDateHeader = /\b\d{2}[/-]\d{2}[/-]\d{2,4}\b|\b\d{4}-\d{2}-\d{2}\b|\bjournalier\b|\bquotidien\b|\bjour\b/.test(
    corpus
  );
  if (uniqueJours.length > 0 || hasDateHeader) {
    return {
      scheme: 'journalier',
      code: uniqueJours.length === 1 ? uniqueJours[0].toUpperCase() : 'JOUR',
      label: uniqueJours.length >= 2 ? `Suivi journalier (${uniqueJours.length} jours)` : 'Évaluation journalière',
      multiPeriodMarkersCount: uniqueJours.length,
      hasSummaryKeyword,
    };
  }

  // 5. Annuel
  if (/\bannuel(?:le)?\b|\bannee[_\s-]*scolaire\b|\bbilan[_\s-]*general\b/.test(corpus)) {
    return {
      scheme: 'annuel',
      code: 'ANNUEL',
      label: 'Bilan annuel',
      multiPeriodMarkersCount: 0,
      hasSummaryKeyword: true,
    };
  }

  return {
    scheme: 'inconnu',
    code: null,
    label: null,
    multiPeriodMarkersCount: 0,
    hasSummaryKeyword,
  };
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
    confidence: 'faible',
    source: 'bypass_simple',
    requires_manual_confirmation: false,
    warnings: [],
  };
}

/**
 * Analyse automatiquement un classeur Excel / CSV pour suggérer le format, la périodicité
 * et les matières détectées sans jamais bloquer l'import.
 */
export function detecterFormatDepuisExcel(input: AnalyseExcelDetectionInput): DetectionFormatResultat {
  const warnings: string[] = [];
  const rawSubjects = Array.from(
    new Set((input.detectedSubjects || []).map((s) => String(s || '').trim()).filter(Boolean))
  );
  // Exclure d'éventuelles colonnes purement temporelles (T1/T2/T3/S1/S2/Annuel) du décompte des matières
  const detectedSubjects = rawSubjects.filter((s) => {
    const n = normaliserTexteAnalyse(s);
    return !/^(t[1-3]|s[12]|m(?:[1-9]|1[0-2])|j(?:[1-9]|[12]\d|3[01])|trim(?:estre)?\s*[1-3]|sem(?:estre)?\s*[12]|annuel|moy(?:enne)?\s*(t[1-3]|s[12]|annuelle))$/.test(
      n
    );
  });
  const subjectCount = detectedSubjects.length;

  const corpusParts = [
    input.fileName || '',
    ...(input.sheetNames || []),
    ...(input.headers || []),
  ];
  const corpus = normaliserTexteAnalyse(corpusParts.join(' | '));
  const periodicite = detecterPeriodiciteDepuisCorpus(corpus);
  const officialHits = MOTS_CLES_OFFICIELS.filter((r) => r.test(corpus)).length;

  let resultKind: TypeFormatResultat = 'exam_session';
  let confidence: DetectionFormatResultat['confidence'] = 'moyenne';

  if (
    periodicite.multiPeriodMarkersCount >= 2 ||
    (periodicite.hasSummaryKeyword &&
      (periodicite.scheme === 'trimestriel' ||
        periodicite.scheme === 'semestriel' ||
        periodicite.scheme === 'annuel' ||
        periodicite.scheme === 'mensuel'))
  ) {
    resultKind = 'period_summary';
    confidence = periodicite.multiPeriodMarkersCount >= 2 ? 'elevee' : 'moyenne';
  } else if (officialHits >= 1) {
    resultKind = 'official_exam';
    confidence = officialHits >= 2 ? 'elevee' : 'moyenne';
  } else if (subjectCount === 1) {
    resultKind = 'course_grade';
    confidence = 'elevee';
  } else if (subjectCount >= 2) {
    resultKind = 'internal_exam';
    confidence = 'elevee';
  } else {
    resultKind = 'exam_session';
    confidence = 'faible';
    warnings.push(
      'Aucune colonne de matière distincte n’a été identifiée automatiquement. Vous pouvez choisir librement le format ci-dessous.'
    );
  }

  if (periodicite.scheme === 'inconnu') {
    warnings.push('Périodicité non détectée dans le fichier : vous pouvez la préciser manuellement si besoin.');
  }

  return {
    result_kind: resultKind,
    detected_period_scheme: periodicite.scheme,
    detected_period_label: periodicite.label,
    detected_period_code: periodicite.code,
    subject_count: subjectCount,
    detected_subjects: detectedSubjects,
    confidence,
    source: 'excel_auto',
    requires_manual_confirmation: confidence === 'faible',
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

  return {
    result_kind: resultKind,
    detected_period_scheme: periodicite.scheme,
    detected_period_label: periodicite.label,
    detected_period_code: periodicite.code,
    subject_count: 0,
    detected_subjects: [],
    confidence: ocrText ? 'moyenne' : 'faible',
    source: 'image_light',
    requires_manual_confirmation: !ocrText,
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
  mensuel: 'Mensuel',
  journalier: 'Journalier',
  annuel: 'Annuel',
  inconnu: 'Non précisée',
};

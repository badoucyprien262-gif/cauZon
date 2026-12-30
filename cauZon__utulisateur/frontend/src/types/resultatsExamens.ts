// ==============================================================================
// 🎓 cauZon — Types du Module Isolé Résultats d'Examens / Contrôles Temporaires
// Fichier : src/types/resultatsExamens.ts
// ==============================================================================

import type { NaturePublication } from './index';

export type TypeFormatResultat =
  | 'exam_session'
  | 'course_grade'
  | 'internal_exam'
  | 'official_exam'
  | 'period_summary';

export type PeriodiciteResultat =
  | 'trimestriel'
  | 'semestriel'
  | 'session'
  | 'mensuel'
  | 'journalier'
  | 'annuel'
  | 'inconnu';

export type UnitePeriodeResultat =
  | 'trimestre'
  | 'semestre'
  | 'session'
  | 'mois'
  | 'jour'
  | 'annuel'
  | 'inconnue';

export type IndiceGrilleInterne = 'primaire' | 'secondaire' | 'superieur' | 'indetermine';

export interface DetectionFormatResultat {
  result_kind: TypeFormatResultat;
  detected_period_scheme: PeriodiciteResultat;
  detected_period_label: string | null;
  detected_period_code?: string | null;
  subject_count: number;
  detected_subjects: string[];
  /** Nombre réel de candidats/étudiants valides dans le fichier */
  student_count: number;
  /** Présence factuelle des colonnes dans le fichier importé */
  has_moyenne_col: boolean;
  has_statut_col: boolean;
  has_notes_cols: boolean;
  /** Valeurs distinctes de statut réellement observées (ex. ['Admis', 'Ajourné']) */
  detected_statut_labels: string[];
  /** Indice interne de grille utilisé uniquement pour le parsing — NE JAMAIS afficher dans l'UI ni le PDF */
  parsing_grid_hint: IndiceGrilleInterne;
  /** Portée détectée (1 classe / onglet vs plusieurs onglets) */
  scope_count: number;
  scope_label: string;
  /** Nombre et unité de périodes détectées (0 si aucune période trouvée) */
  period_count: number;
  period_unit: UnitePeriodeResultat;
  /** Certitude distincte sur le format (indépendante de la période) */
  format_certainty: 'certain' | 'probable';
  /** Vrai uniquement si une période concrète a été détectée dans le fichier */
  period_detected: boolean;
  /** Constat factuel en lecture seule construit strictement depuis les colonnes présentes */
  constat_factuel: string;
  /** Résumé humain explicite aligné sur le constat factuel (sans étiquette de niveau) */
  resume_explicite: string;
  confidence: 'elevee' | 'moyenne' | 'faible';
  source: 'excel_auto' | 'image_light' | 'bypass_simple';
  requires_manual_confirmation?: boolean;
  warnings: string[];
}

export interface MatiereNoteItem {
  matiere: string;
  note: string;
}

export type OperateurComparaisonStatut = '>' | '>=' | '<' | '<=';

export type ModeStatutImport = 'aucun' | 'colonne_fichier' | 'regle_moyenne';

export interface PalierStatutRegle {
  id: string;
  operateur: OperateurComparaisonStatut;
  seuil: number;
  libelle: string;
}

export interface ConfigStatutImport {
  mode: ModeStatutImport;
  /** Nombre de décimales d'arrondi commercial appliqué avant toute comparaison (0, 1 ou 2) */
  decimalesArrondi: 0 | 1 | 2;
  /** Paliers évalués dans l'ordre (le premier palier satisfait détermine le statut) */
  paliers: PalierStatutRegle[];
  /** Libellé appliqué si aucun palier ne correspond (optionnel, ex. "AJOURNÉ") */
  libelleParDefaut?: string;
}

export interface LigneResultatImportee {
  ligneSource: number;
  matriculeRaw: string;
  matriculeNorm: string;
  nomPrenoms: string;
  moyenne?: string | null;
  statut?: string | null;
  matieresNotes?: MatiereNoteItem[] | null;
  photoNomFichier?: string | null;
  photoMatched?: boolean;
  photoBase64?: string | null;
  photoMimeType?: 'image/jpeg' | 'image/png' | 'image/webp' | null;
}

export interface ErreurImportResultat {
  ligne: number;
  message: string;
}

export interface ResultatAnalyseFichierImport {
  ok: boolean;
  nomFichier: string;
  format: 'xlsx' | 'csv';
  feuillePrincipale?: string;
  lignesValides: LigneResultatImportee[];
  erreurs: ErreurImportResultat[];
  entetesDetectes: string[];
  colonnesDetectees: {
    matricule: boolean;
    nomPrenoms: boolean;
    moyenne: boolean;
    statut: boolean;
    photo: boolean;
    matieres: boolean;
    notes: boolean;
  };
  matieresDetecteesCount: number;
  matieresDetecteesNoms: string[];
  sourceMatieresNotes: 'feuille_principale' | 'feuille_annexe' | 'fichier_complementaire' | 'aucune';
  besoinComplementMatieresNotes: boolean;
  colonnesIgnoreesModeSimple: boolean;
  /** Statistiques de statut calculées (uniquement si l'option Statut est activée) */
  modeStatutApplique?: ModeStatutImport;
  sourceMoyennePourStatut?: 'colonne_moyenne' | 'moyenne_matieres' | 'aucune';
  repartitionStatuts?: Record<string, number>;
  candidatsSansMoyennePourStatut?: number;
  photosAssocieesCount: number;
  /** Suggestion issue du moteur de détection automatique (omise si préférence désactivée) */
  detectionAuto?: DetectionFormatResultat | null;
  messageErreurGlobal?: string;
}

export type EtatAccesResultat =
  | 'gratuit'
  | 'auteur_libre'
  | 'debloque_pret'
  | 'verrouille_vip_dispo'
  | 'verrouille_vip_epuise'
  | 'verrouille_achat';

/**
 * Carte neutre retournée par `rechercher_resultat_examen` :
 * ne révèle JAMAIS le nom, la moyenne, le statut ni les notes avant déblocage.
 */
export interface ResultatExamenNeutre {
  entryId: string;
  batchId: string;
  authorId: string;
  titre: string;
  etablissement?: string | null;
  cleCampagne: string;
  lookupKey: string;
  estGratuit: boolean;
  prixFcfa: number;
  activatesAt?: string;
  expiresAt: string;
  hasPhoto: boolean;
  photoR2Key?: string | null;
  photoSignedUrl?: string | null;
  accessState: EtatAccesResultat;
  vipCreditsRestants: number;
  wasRedownloadReset?: boolean;
  resultKind?: TypeFormatResultat;
  periodGroupId?: string | null;
  periodCode?: string | null;
  periodLabel?: string | null;
  schemaConfig?: Record<string, unknown>;
  freeIfAllSourcesUnlocked?: boolean;
  unlockedViaSources?: boolean;
}

/**
 * Données complètes renvoyées uniquement après autorisation serveur
 * pour l'affichage et la génération du PDF d'une page.
 */
export interface ResultatExamenDebloque {
  entryId: string;
  batchId: string;
  titre: string;
  etablissement?: string | null;
  cleCampagne: string;
  matricule: string;
  lookupKey: string;
  nomPrenoms: string;
  moyenne?: string | null;
  statut?: string | null;
  hasMatieresNotes: boolean;
  matieresNotes: MatiereNoteItem[];
  photoR2Key?: string | null;
  photoSignedUrl?: string | null;
  estGratuit: boolean;
  activatesAt?: string;
  expiresAt: string;
  resultKind?: TypeFormatResultat;
  periodGroupId?: string | null;
  periodCode?: string | null;
  periodLabel?: string | null;
  schemaConfig?: Record<string, unknown>;
  evaluationPayload?: Record<string, unknown>;
  schemaVersion?: number;
}

/**
 * Carte de suivi affichée uniquement dans l'Espace Posteur (programmés + actifs <= 45 jours).
 */
export interface LotResultatPosteur {
  id: string;
  titre: string;
  etablissement?: string | null;
  prefixe_raw: string;
  prefixe_norm: string;
  annee: number;
  cle_campagne_norm: string;
  est_gratuit: boolean;
  prix_fcfa: number;
  nature_publication: NaturePublication;
  duree_jours: number;
  activates_at?: string;
  expires_at: string;
  has_matieres_notes: boolean;
  total_candidats: number;
  downloads_count: number;
  created_at: string;
  est_programme?: boolean;
  jours_avant_activation?: number;
  jours_restants: number;
  result_kind?: TypeFormatResultat;
  period_group_id?: string | null;
  period_code?: string | null;
  period_label?: string | null;
  period_order?: number | null;
  period_weight?: number | null;
  source_batch_ids?: string[] | null;
  schema_config?: Record<string, unknown>;
  free_if_all_sources_unlocked?: boolean;
}

export interface EntreeResultatRectifiable {
  id: string;
  matricule_raw: string;
  matricule_norm: string;
  nom_prenoms: string;
  moyenne: string | null;
  statut: string | null;
  matieres_notes: MatiereNoteItem[] | null;
  has_photo: boolean;
}

export interface RectificationEntreePayload {
  entry_id?: string;
  matricule_norm?: string;
  moyenne?: string | null;
  matieres_notes?: MatiereNoteItem[] | null;
  matiere_patch?: { matiere: string; note: string };
  photo_base64?: string | null;
  remove_photo?: boolean;
}

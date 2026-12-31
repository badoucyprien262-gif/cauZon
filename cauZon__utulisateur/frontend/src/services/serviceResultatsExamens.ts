// ==============================================================================
// 🎓 cauZon — Service API du Module Isolé Résultats d'Examens / Contrôles
// Fichier : src/services/serviceResultatsExamens.ts
//
// - Zéro interaction avec `public.documents` ou `public.user_library_items`
// - Normalisation stricte `PREFIXE-ANNEE:MATRICULE`
// - Recherche neutre (1 seul résultat max), acquisition VIP, déblocage & confirmation
// - Création de lot posteur + upload photos par paquets + suivi & suppression
// ==============================================================================

import { Platform } from 'react-native';
import { supabase, SUPABASE_ANON_KEY, SUPABASE_URL } from '../lib/supabase';
import { classifierErreurPwa, journaliserDiagnosticPwa } from '../utils/diagnosticPwa';
import type { NaturePublication } from '../types';
import type {
  EntreeResultatRectifiable,
  LigneResultatImportee,
  LotResultatPosteur,
  RectificationEntreePayload,
  ResultatExamenDebloque,
  ResultatExamenNeutre,
  TypeFormatResultat,
} from '../types/resultatsExamens';

const EXAM_MANAGER_URL = `${SUPABASE_URL.replace(/\/+$/, '')}/functions/v1/exam-results-manager`;

/**
 * Normalise un segment de clé (préfixe ou matricule) identiquement à la fonction SQL.
 */
export function normaliserSegmentCle(val: string): string {
  return String(val || '')
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9._/-]+/g, '');
}

/**
 * Détecte si une saisie de la barre de recherche correspond au format
 * exact `PREFIXE-ANNEE:MATRICULE` (tolérant espaces/accents/casse).
 */
export function estRequeteCleResultatExamen(query: string): boolean {
  const raw = String(query || '').trim();
  const colonIdx = raw.indexOf(':');
  if (colonIdx <= 1 || colonIdx >= raw.length - 1) return false;
  const left = raw.slice(0, colonIdx).trim();
  const right = raw.slice(colonIdx + 1).trim();
  const match = left.match(/^(.+)-\s*(\d{4})$/);
  if (!match) return false;
  const prefixNorm = normaliserSegmentCle(match[1]);
  const matNorm = normaliserSegmentCle(right);
  return prefixNorm.length >= 2 && matNorm.length >= 1;
}

export function construireCleCampagneNormalisee(prefixe: string, annee: number | string): string {
  const p = normaliserSegmentCle(prefixe);
  const y = String(annee || '').replace(/[^\d]/g, '').slice(0, 4);
  if (!p || y.length !== 4) return '';
  return `${p}-${y}`;
}

async function appelerExamManager(
  payload: Record<string, any>,
  requireAuth = true,
  timeoutMs = 20000
): Promise<any> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    apikey: SUPABASE_ANON_KEY,
  };
  const sessionRes = await Promise.race([
    supabase.auth.getSession(),
    new Promise<{ data: { session: null } }>((resolve) =>
      setTimeout(() => resolve({ data: { session: null } }), 2500)
    ),
  ]).catch(() => ({ data: { session: null } }));
  const token = sessionRes?.data?.session?.access_token;
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  } else if (requireAuth) {
    return { success: false, code: 'UNAUTHENTICATED', message: 'Connectez-vous pour poursuivre.' };
  }

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;

  try {
    const res = await fetch(EXAM_MANAGER_URL, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      ...(controller ? { signal: controller.signal } : {}),
    });
    const parsed = await res.json().catch(() => ({}));
    if (!res.ok) {
      const codeHttp = parsed?.code || `HTTP_${res.status}`;
      journaliserDiagnosticPwa(
        'exam-manager',
        classifierErreurPwa(null, res.status),
        `Action "${String(payload?.action || '')}" HTTP ${res.status}`,
        { action: String(payload?.action || ''), status: res.status, code: codeHttp }
      );
      return {
        success: false,
        code: codeHttp,
        status: res.status,
        message: parsed?.message || 'Erreur serveur lors de l’opération.',
      };
    }
    return parsed;
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      journaliserDiagnosticPwa(
        'exam-manager',
        'TIMEOUT',
        `Timeout (${timeoutMs}ms) sur action "${String(payload?.action || '')}"`,
        { action: String(payload?.action || ''), timeoutMs }
      );
      return {
        success: false,
        code: 'TIMEOUT',
        message: 'Le serveur met trop de temps à répondre. Vérifiez votre connexion et réessayez.',
      };
    }
    journaliserDiagnosticPwa(
      'exam-manager',
      classifierErreurPwa(err),
      err?.message || `Erreur reseau/CORS sur action "${String(payload?.action || '')}"`,
      { action: String(payload?.action || '') }
    );
    return {
      success: false,
      code: 'NETWORK_ERROR',
      message: 'Connexion insuffisante pour joindre le serveur. Vérifiez votre réseau et réessayez.',
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Vérifie qu'une source photo est directement affichable de manière sûre sur Web/PWA et mobile
 * (URL HTTPS absolue, Data URL image, ou Blob URL locale de session).
 * Rejette explicitement les chemins locaux (`file://`, `content://`, `/data/`, clés R2 brutes...).
 */
export function estUrlPhotoCandidatValide(url?: string | null): boolean {
  if (typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (/^https:\/\/[^\s]+$/i.test(trimmed)) return true;
  if (/^data:image\/(jpeg|jpg|png|webp);base64,[a-z0-9+/=\s]+$/i.test(trimmed)) return true;
  if (Platform.OS === 'web' && /^blob:https?:\/\/[^\s]+$/i.test(trimmed)) return true;
  return false;
}

function estCheminLocalInexploitable(raw: string): boolean {
  return /^(file:|content:|ph:|assets-library:|\/data\/|\/storage\/emulated\/|[a-z]:\\)/i.test(raw);
}

/**
 * Tente de convertir un chemin Supabase Storage éventuel en URL HTTPS signée (ou publique).
 * Retourne `null` si le chemin ne correspond pas à Supabase Storage.
 */
async function resoudreCheminSupabaseStorage(rawPath: string): Promise<string | null> {
  const cleaned = rawPath.trim();
  if (!cleaned) return null;

  // Format `/storage/v1/object/public/<bucket>/<path>` ou `/storage/v1/object/sign/...`
  if (cleaned.startsWith('/storage/v1/object/')) {
    const full = `${SUPABASE_URL.replace(/\/+$/, '')}${cleaned}`;
    return estUrlPhotoCandidatValide(full) ? full : null;
  }

  // Format explicite `storage:<bucket>/<path>` ou `supabase://<bucket>/<path>`
  const matchPrefix = cleaned.match(/^(?:storage:|supabase:\/\/)([^/\s]+)\/(.+)$/i);
  if (!matchPrefix) return null;

  const bucket = matchPrefix[1].trim();
  const objectPath = matchPrefix[2].replace(/^\/+/, '').trim();
  if (!bucket || !objectPath) return null;

  try {
    const { data: signedData } = await supabase.storage
      .from(bucket)
      .createSignedUrl(objectPath, 900);
    if (signedData?.signedUrl && estUrlPhotoCandidatValide(signedData.signedUrl)) {
      return signedData.signedUrl;
    }
  } catch (_) {}

  try {
    const { data: pubData } = supabase.storage.from(bucket).getPublicUrl(objectPath);
    if (pubData?.publicUrl && estUrlPhotoCandidatValide(pubData.publicUrl)) {
      return pubData.publicUrl;
    }
  } catch (_) {}

  return null;
}

export async function signerPhotoCandidat(entryId: string): Promise<string | null> {
  if (!entryId) return null;
  // Sur PWA, inclut le pré-vol CORS (OPTIONS) + cold-start Edge Function : timeout 9 s + 1 retry transitoire
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await appelerExamManager({ action: 'sign_photo', entry_id: entryId }, true, 9000);
    if (res?.success && typeof res.signedUrl === 'string' && estUrlPhotoCandidatValide(res.signedUrl)) {
      return res.signedUrl.trim();
    }
    const isTransient = res?.code === 'TIMEOUT' || res?.code === 'NETWORK_ERROR';
    if (!isTransient || attempt === 1) {
      journaliserDiagnosticPwa(
        'exam-photo-sign',
        classifierErreurPwa(res?.message || res?.code, res?.status),
        `Echec sign_photo apres tentative ${attempt + 1}`,
        { entryId, code: res?.code || 'EMPTY_URL' }
      );
      return null;
    }
    await new Promise((r) => setTimeout(r, 350));
  }
  return null;
}

/**
 * Repli serveur-à-serveur (data URL base64 via `exam-results-manager`) utile sur PWA
 * si le chargement direct R2 (`<img>` ou `fetch()` pour le PDF) est bloqué par CORS,
 * un pare-feu réseau ou une expiration transitoire. Ne lève jamais d'exception.
 */
export async function recupererPhotoCandidatDataUrl(entryId: string): Promise<string | null> {
  if (!entryId) return null;
  try {
    const res = await appelerExamManager(
      { action: 'sign_photo', entry_id: entryId, as_data_url: true },
      true,
      10000
    );
    if (res?.success && typeof res.dataUrl === 'string' && estUrlPhotoCandidatValide(res.dataUrl)) {
      return res.dataUrl.trim();
    }
    journaliserDiagnosticPwa(
      'exam-photo-dataurl',
      classifierErreurPwa(res?.message || res?.code, res?.status),
      'Repli as_data_url indisponible ou vide',
      { entryId, code: res?.code || 'NO_DATA_URL' }
    );
  } catch (err) {
    journaliserDiagnosticPwa('exam-photo-dataurl', classifierErreurPwa(err), 'Exception repli as_data_url', {
      entryId,
    });
  }
  return null;
}

/**
 * Résout tout identifiant / chemin photo candidat (clé privée R2 `exam-results/...`,
 * chemin Supabase Storage, ou URL HTTPS déjà valide) vers une URL HTTPS affichable.
 * Ne bloque jamais l'affichage des notes/moyennes : retourne `null` en cas d'échec
 * afin de basculer proprement sur la silhouette par défaut.
 */
export async function resoudreUrlPhotoCandidat(params: {
  entryId?: string | null;
  photoR2Key?: string | null;
  photoSignedUrl?: string | null;
  forcerResignature?: boolean;
}): Promise<string | null> {
  try {
    const { entryId, photoR2Key, photoSignedUrl, forcerResignature = false } = params;

    if (!forcerResignature && estUrlPhotoCandidatValide(photoSignedUrl)) {
      return String(photoSignedUrl).trim();
    }

    const rawKey = typeof photoR2Key === 'string' ? photoR2Key.trim() : '';
    if (rawKey) {
      if (estUrlPhotoCandidatValide(rawKey)) {
        return rawKey;
      }
      if (estCheminLocalInexploitable(rawKey)) {
        return null;
      }
      const storageUrl = await resoudreCheminSupabaseStorage(rawKey);
      if (storageUrl) {
        return storageUrl;
      }
    }

    if (entryId) {
      return await signerPhotoCandidat(entryId);
    }

    return null;
  } catch (_) {
    return null;
  }
}

/**
 * Recherche exacte `PREFIXE-ANNEE:MATRICULE` :
 * retourne au maximum 1 carte neutre (photo/silhouette + session/clé, zéro fuite de notes).
 * Protégée par un timeout strict de 10 s pour ne jamais rester bloquée sur PWA.
 */
export async function rechercherResultatExamenExact(
  query: string
): Promise<{
  found: boolean;
  invalidFormat?: boolean;
  unauthenticated?: boolean;
  notYetActive?: boolean;
  activatesAt?: string;
  normalizedKey?: string;
  resultat?: ResultatExamenNeutre | null;
  error?: string;
}> {
  try {
    // Garde stricte côté client avec timeout court : connexion Google authentifiée obligatoire
    const sessionRes = await Promise.race([
      supabase.auth.getSession(),
      new Promise<{ data: { session: null } }>((resolve) =>
        setTimeout(() => resolve({ data: { session: null } }), 2500)
      ),
    ]).catch(() => ({ data: { session: null } }));
    const user = sessionRes?.data?.session?.user;
    const isAnonymous = Boolean((user as any)?.is_anonymous);
    if (!user || isAnonymous) {
      return {
        found: false,
        unauthenticated: true,
        resultat: null,
        error: 'Connectez-vous avec votre compte Google pour rechercher et consulter un résultat d’examen.',
      };
    }

    const rpcPromise = supabase.rpc('rechercher_resultat_examen', {
      p_query: String(query || '').trim(),
    });
    const timeoutPromise = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('TIMEOUT_RECHERCHE_RESULTAT')), 10000)
    );

    const { data, error } = (await Promise.race([rpcPromise, timeoutPromise])) as any;
    if (error) {
      const msg = String(error.message || '');
      const isAuthDenied =
        error.code === '42501' ||
        /permission denied|unauthenticated|jwt/i.test(msg);
      if (isAuthDenied) {
        return {
          found: false,
          unauthenticated: true,
          resultat: null,
          error: 'Connectez-vous avec votre compte Google pour rechercher et consulter un résultat d’examen.',
        };
      }
      return { found: false, error: error.message };
    }
    if (data?.unauthenticated) {
      return {
        found: false,
        unauthenticated: true,
        resultat: null,
        error:
          data?.message ||
          'Connectez-vous avec votre compte Google pour rechercher et consulter un résultat d’examen.',
      };
    }
    if (!data?.found) {
      return {
        found: false,
        invalidFormat: Boolean(data?.invalid_format),
        notYetActive: Boolean(data?.not_yet_active),
        activatesAt: typeof data?.activates_at === 'string' ? data.activates_at : undefined,
        normalizedKey: data?.normalized_key,
        resultat: null,
      };
    }

    let photoSignedUrl: string | null = null;
    if ((data.has_photo || data.photo_r2_key) && data.entry_id) {
      photoSignedUrl = await resoudreUrlPhotoCandidat({
        entryId: data.entry_id,
        photoR2Key: data.photo_r2_key || null,
      });
    }

    const resultat: ResultatExamenNeutre = {
      entryId: data.entry_id,
      batchId: data.batch_id,
      authorId: data.author_id,
      titre: data.titre,
      etablissement: data.etablissement || null,
      cleCampagne: data.cle_campagne,
      lookupKey: data.lookup_key,
      estGratuit: Boolean(data.est_gratuit),
      prixFcfa: Number(data.prix_fcfa || 0),
      activatesAt: typeof data.activates_at === 'string' ? data.activates_at : undefined,
      expiresAt: data.expires_at,
      hasPhoto: Boolean(data.has_photo),
      photoR2Key: data.photo_r2_key || null,
      photoSignedUrl,
      accessState: data.access_state || 'verrouille_achat',
      vipCreditsRestants: Number(data.vip_credits_restants || 0),
      wasRedownloadReset: Boolean(data.was_redownload_reset),
      resultKind: (data.result_kind as TypeFormatResultat) || 'exam_session',
      periodGroupId: data.period_group_id || null,
      periodCode: data.period_code || null,
      periodLabel: data.period_label || null,
      schemaConfig:
        data.schema_config && typeof data.schema_config === 'object' ? data.schema_config : {},
      freeIfAllSourcesUnlocked: Boolean(data.free_if_all_sources_unlocked),
      unlockedViaSources: Boolean(data.unlocked_via_sources),
    };

    return { found: true, resultat };
  } catch (err: any) {
    if (err?.message === 'TIMEOUT_RECHERCHE_RESULTAT') {
      return {
        found: false,
        error: 'La recherche a expiré (connexion lente). Appuyez sur Réessayer.',
      };
    }
    return {
      found: false,
      error: err?.message || 'Impossible de vérifier ce code pour le moment.',
    };
  }
}

export async function acquerirResultatExamenVip(entryId: string): Promise<{
  success: boolean;
  code?: string;
  acquisitionsRestantes?: number;
  message: string;
}> {
  const { data, error } = await supabase.rpc('acquerir_resultat_examen_vip', {
    p_entry_id: entryId,
  });
  if (error) {
    return {
      success: false,
      code: 'RPC_ERROR',
      message: error.message || "Impossible d'acquérir ce résultat pour le moment.",
    };
  }
  return {
    success: Boolean(data?.success),
    code: data?.code,
    acquisitionsRestantes:
      typeof data?.acquisitions_restantes === 'number' ? data.acquisitions_restantes : undefined,
    message: data?.message || (data?.success ? 'Résultat débloqué.' : 'Acquisition refusée.'),
  };
}

export async function obtenirResultatExamenDebloque(entryId: string): Promise<{
  success: boolean;
  code?: string;
  message?: string;
  resultat?: ResultatExamenDebloque | null;
}> {
  const { data, error } = await supabase.rpc('obtenir_resultat_examen_debloque', {
    p_entry_id: entryId,
  });
  if (error) {
    return { success: false, message: error.message };
  }
  if (!data?.success) {
    return { success: false, code: data?.code, message: data?.message || 'Accès non autorisé.' };
  }

  let photoSignedUrl: string | null = null;
  if (data.photo_r2_key && data.entry_id) {
    photoSignedUrl = await resoudreUrlPhotoCandidat({
      entryId: data.entry_id,
      photoR2Key: data.photo_r2_key,
    });
  }

  return {
    success: true,
    resultat: {
      entryId: data.entry_id,
      batchId: data.batch_id,
      titre: data.titre,
      etablissement: data.etablissement || null,
      cleCampagne: data.cle_campagne,
      matricule: data.matricule,
      lookupKey: data.lookup_key,
      nomPrenoms: data.nom_prenoms,
      moyenne: data.moyenne || null,
      statut: data.statut || null,
      hasMatieresNotes: Boolean(data.has_matieres_notes),
      matieresNotes: Array.isArray(data.matieres_notes) ? data.matieres_notes : [],
      photoR2Key: data.photo_r2_key || null,
      photoSignedUrl,
      estGratuit: Boolean(data.est_gratuit),
      activatesAt: typeof data.activates_at === 'string' ? data.activates_at : undefined,
      expiresAt: data.expires_at,
      resultKind: (data.result_kind as TypeFormatResultat) || 'exam_session',
      periodGroupId: data.period_group_id || null,
      periodCode: data.period_code || null,
      periodLabel: data.period_label || null,
      schemaConfig:
        data.schema_config && typeof data.schema_config === 'object' ? data.schema_config : {},
      evaluationPayload:
        data.evaluation_payload && typeof data.evaluation_payload === 'object'
          ? data.evaluation_payload
          : {},
      schemaVersion: typeof data.schema_version === 'number' ? data.schema_version : 1,
    },
  };
}

export async function confirmerTelechargementResultat(entryId: string): Promise<boolean> {
  try {
    const { data, error } = await supabase.rpc('confirmer_telechargement_resultat', {
      p_entry_id: entryId,
    });
    return !error && Boolean(data?.success);
  } catch (_) {
    return false;
  }
}

export async function verifierDisponibiliteCleCampagne(
  prefixe: string,
  annee: number
): Promise<{ available: boolean; cle?: string; message?: string }> {
  const res = await appelerExamManager({
    action: 'check_prefix',
    prefixe,
    annee,
  });
  return {
    available: Boolean(res?.available),
    cle: res?.cle_campagne_norm,
    message: res?.message,
  };
}

export async function publierLotResultatsPosteur(params: {
  titre: string;
  etablissement?: string;
  prefixe: string;
  annee: number;
  dureeJours: number;
  activatesAt?: string | null;
  estGratuit: boolean;
  naturePublication: NaturePublication;
  hasMatieresNotes: boolean;
  lignes: LigneResultatImportee[];
  /** Métadonnées additives rétrocompatibles (omises en mode simple) */
  resultKind?: TypeFormatResultat;
  periodCode?: string | null;
  periodLabel?: string | null;
  schemaConfig?: Record<string, unknown>;
  onProgress?: (pct: number, libelle: string) => void;
}): Promise<{
  success: boolean;
  batchId?: string;
  cleCampagne?: string;
  activatesAt?: string;
  expiresAt?: string;
  message: string;
}> {
  params.onProgress?.(12, 'Enregistrement sécurisé des résultats…');

  const createRes = await appelerExamManager({
    action: 'create_batch',
    titre: params.titre.trim(),
    etablissement: params.etablissement?.trim() || null,
    prefixe: params.prefixe.trim(),
    annee: params.annee,
    duree_jours: Math.min(45, Math.max(1, Math.floor(params.dureeJours))),
    ...(params.activatesAt ? { activates_at: params.activatesAt } : {}),
    est_gratuit: params.estGratuit,
    nature_publication: params.naturePublication,
    has_matieres_notes: params.hasMatieresNotes,
    ...(params.resultKind ? { result_kind: params.resultKind } : {}),
    ...(params.periodCode ? { period_code: params.periodCode } : {}),
    ...(params.periodLabel ? { period_label: params.periodLabel } : {}),
    ...(params.schemaConfig ? { schema_config: params.schemaConfig } : {}),
    entries: params.lignes.map((l) => ({
      matriculeRaw: l.matriculeRaw,
      nomPrenoms: l.nomPrenoms,
      moyenne: l.moyenne || null,
      statut: l.statut || null,
      matieresNotes: params.hasMatieresNotes ? l.matieresNotes || [] : null,
    })),
  });

  if (!createRes?.success || !createRes.batch_id) {
    return {
      success: false,
      message: createRes?.message || 'Impossible de publier ce lot de résultats.',
    };
  }

  const batchId: string = createRes.batch_id;
  const lignesAvecPhoto = params.lignes.filter((l) => l.photoMatched && l.photoBase64);

  if (lignesAvecPhoto.length > 0) {
    const CHUNK = 8;
    for (let i = 0; i < lignesAvecPhoto.length; i += CHUNK) {
      const slice = lignesAvecPhoto.slice(i, i + CHUNK);
      const pct = Math.min(96, 30 + Math.round(((i + slice.length) / lignesAvecPhoto.length) * 66));
      params.onProgress?.(
        pct,
        `Dépôt sécurisé des photos (${Math.min(i + slice.length, lignesAvecPhoto.length)}/${lignesAvecPhoto.length})…`
      );
      await appelerExamManager({
        action: 'upload_photos_chunk',
        batch_id: batchId,
        photos: slice.map((p) => ({
          matricule_norm: p.matriculeNorm,
          base64: p.photoBase64,
        })),
      });
    }
  }

  const estProgramme =
    Boolean(createRes.activates_at) && new Date(createRes.activates_at).getTime() > Date.now() + 60_000;

  params.onProgress?.(100, estProgramme ? 'Publication programmée avec succès !' : 'Publication des résultats terminée !');
  return {
    success: true,
    batchId,
    cleCampagne: createRes.cle_campagne_norm,
    activatesAt: createRes.activates_at,
    expiresAt: createRes.expires_at,
    message: estProgramme
      ? `Résultats programmés (${createRes.total_candidats} candidats · clé ${createRes.cle_campagne_norm}:MATRICULE).`
      : `Résultats publiés (${createRes.total_candidats} candidats · clé ${createRes.cle_campagne_norm}:MATRICULE).`,
  };
}

export async function listerMesLotsResultatsPosteur(): Promise<LotResultatPosteur[]> {
  try {
    const { data, error } = await supabase.rpc('lister_mes_lots_resultats');
    if (error || !data?.success || !Array.isArray(data.lots)) return [];
    return data.lots as LotResultatPosteur[];
  } catch (_) {
    return [];
  }
}

export async function supprimerLotResultatsPosteur(
  batchId: string
): Promise<{ success: boolean; message: string }> {
  const res = await appelerExamManager({ action: 'delete_batch', batch_id: batchId });
  return {
    success: Boolean(res?.success),
    message: res?.message || (res?.success ? 'Publication supprimée.' : 'Échec de suppression.'),
  };
}

/**
 * Charge les entrées d'un lot actif appartenant au posteur originel
 * afin de rectifier uniquement les notes/moyennes (par ligne ou colonne) et les photos.
 */
export async function chargerEntreesLotPourRectification(
  batchId: string,
  search = '',
  limit = 250,
  offset = 0
): Promise<{
  success: boolean;
  entries: EntreeResultatRectifiable[];
  matieresColonnes: string[];
  hasMatieresNotes: boolean;
  message?: string;
}> {
  const res = await appelerExamManager({
    action: 'get_batch_entries',
    batch_id: batchId,
    search: search.trim(),
    limit,
    offset,
  });

  if (!res?.success) {
    return {
      success: false,
      entries: [],
      matieresColonnes: [],
      hasMatieresNotes: false,
      message: res?.message || 'Impossible de charger les candidats de ce lot.',
    };
  }

  return {
    success: true,
    entries: Array.isArray(res.entries) ? (res.entries as EntreeResultatRectifiable[]) : [],
    matieresColonnes: Array.isArray(res.matieres_colonnes) ? res.matieres_colonnes : [],
    hasMatieresNotes: Boolean(res.batch?.has_matieres_notes),
  };
}

/**
 * Enregistre des rectifications ciblées (notes/moyennes et/ou photos) par le posteur originel.
 * Met immédiatement à jour la base + R2 et réinitialise `downloaded_at` pour les candidats
 * rectifiés afin qu'ils puissent retélécharger le PDF d'une page mis à jour sans repayer.
 */
export async function rectifierLotResultatsPosteur(
  batchId: string,
  updates: RectificationEntreePayload[]
): Promise<{
  success: boolean;
  updatedCount: number;
  photosUpdated: number;
  message: string;
}> {
  if (!batchId || !Array.isArray(updates) || updates.length === 0) {
    return {
      success: false,
      updatedCount: 0,
      photosUpdated: 0,
      message: 'Aucune rectification sélectionnée.',
    };
  }

  const res = await appelerExamManager(
    {
      action: 'rectify_batch_entries',
      batch_id: batchId,
      updates,
    },
    true,
    45000
  );

  return {
    success: Boolean(res?.success),
    updatedCount: Number(res?.updated_count || 0),
    photosUpdated: Number(res?.photos_updated || 0),
    message:
      res?.message ||
      (res?.success
        ? 'Rectifications enregistrées. Le PDF d’une page est immédiatement à jour.'
        : 'Impossible d’enregistrer les rectifications.'),
  };
}

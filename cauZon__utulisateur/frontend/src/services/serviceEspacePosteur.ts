// ==============================================================================
// 🎬 cauZon — Service Espace Posteur (profil créateur, solde live & retraits)
// Aligné sur :
//   - RPC get_historique_financier_posteur (solde rouge/vert, seuil 5 000 F, historique)
//   - RPC supprimer_document_catalogue (soft-delete respectant la règle d'immunité)
//   - Edge Function feexpay-payout (retrait partiel ou total >= 5 000 FCFA, zéro tel stocké)
// ==============================================================================

import { supabase } from '../lib/supabase';
import { avecTimeoutSecurise } from './serviceReseau';
import type {
  NaturePublication,
  HistoriqueFinancierPosteur,
  MouvementFinancierPosteur,
} from '../types';

export const SEUIL_RETRAIT_FCFA = 5000;
export const TAUX_FRAIS_RETRAIT_DEFAUT = 0.015;
export const calculerFraisRetraitEstimes = (
  montantNet: number,
  taux: number = TAUX_FRAIS_RETRAIT_DEFAUT
): number => {
  const net = Math.floor(Number(montantNet) || 0);
  if (net <= 0) return 0;
  return Math.max(0, Math.ceil(net * taux));
};
export const calculerTotalDebiteRetrait = (
  montantNet: number,
  taux: number = TAUX_FRAIS_RETRAIT_DEFAUT
): number => {
  const net = Math.floor(Number(montantNet) || 0);
  if (net <= 0) return 0;
  return net + calculerFraisRetraitEstimes(net, taux);
};
export const SEUIL_SOLDE_RETRAIT_MIN_FCFA = calculerTotalDebiteRetrait(SEUIL_RETRAIT_FCFA);
export const calculerMontantNetMaxRetirable = (
  soldeDisponible: number,
  taux: number = TAUX_FRAIS_RETRAIT_DEFAUT
): number => {
  const solde = Math.floor(Math.max(0, Number(soldeDisponible) || 0));
  if (solde <= 0) return 0;
  let net = Math.floor(solde / (1 + taux));
  while (calculerTotalDebiteRetrait(net + 1, taux) <= solde) {
    net += 1;
  }
  while (net > 0 && calculerTotalDebiteRetrait(net, taux) > solde) {
    net -= 1;
  }
  return net;
};
export const GAIN_PAR_ACQUISITION_FCFA = 50;
export const QUOTA_POSTEUR_BASE_MO = 400;
export const SEUIL_ALERTE_POSTEUR_BASE_MO = 380;
export const EXTENSION_POSTEUR_MO = 400;
export const PRIX_EXTENSION_POSTEUR_FCFA = 1500;
export const TAILLE_MAX_PDF_MO = 100;
export const TAILLE_MAX_COUVERTURE_MO = 5;
export const MIN_PAGES_PDF = 2;

export type { NaturePublication, HistoriqueFinancierPosteur, MouvementFinancierPosteur };

export interface WalletPosteur {
  user_id: string;
  est_posteur_actif: boolean;
  est_bloque?: boolean;
  motif_blocage?: string | null;
  bloque_le?: string | null;
  pseudo_createur: string | null;
  bio_createur: string | null;
  avatar_url: string | null;
  quota_stockage_mo: number;
  seuil_alerte_stockage_mo: number;
  espace_utilise_mo: number;
  solde_retirable: number;
  cumul_gains_historique: number;
  total_acquisitions_recues: number;
  /** Préférence posteur : analyse automatique Excel/images lors d'un post de résultats (défaut true) */
  auto_detect_results_enabled?: boolean;
}

export interface PublicationPosteur {
  id: string;
  titre: string;
  categorie?: string | null;
  description?: string | null;
  tags: string | null;
  prix?: number | null;
  taille_mo: number | null;
  status: string | null;
  cover_url: string | null;
  file_key?: string | null;
  file_path?: string | null;
  storage_provider?: string | null;
  nombre_pages: number | null;
  pages_gratuites?: number | null;
  nature_publication: NaturePublication;
  downloads_count: number;
  est_verrouille?: boolean | null;
  est_certifie?: boolean | null;
  author_id?: string | null;
  author_pseudo?: string | null;
  author_avatar_url?: string | null;
  created_at?: string | null;
}

export interface DemandeRetrait {
  id: string;
  montant: number;
  operateur: string;
  statut: string;
  reference_feexpay_payout?: string | null;
  motif_rejet?: string | null;
  created_at: string;
}

export interface EspacePosteur {
  wallet: WalletPosteur | null;
  financier: HistoriqueFinancierPosteur | null;
  publications: PublicationPosteur[];
  retraits: DemandeRetrait[];
  espaceUtiliseMo: number;
}

export const chargerEspacePosteur = async (userId: string): Promise<EspacePosteur> => {
  // 1. Vérification légère prioritaire de l'état posteur/wallet (1 seule requête sur un compte neuf)
  const walletRes = await avecTimeoutSecurise(
    Promise.resolve(
      supabase.from('posteurs_wallets').select('*').eq('user_id', userId).maybeSingle()
    ),
    8000,
    { data: null, error: { message: 'TIMEOUT_WALLET' } } as any
  );

  if (walletRes?.error) {
    throw new Error(walletRes.error.message || "Impossible de vérifier votre espace posteur.");
  }

  const wallet = (walletRes?.data as WalletPosteur | null) ?? null;

  // Compte neuf ou posteur non encore activé : inutile de charger documents, historique ou retraits
  if (!wallet || !wallet.est_posteur_actif) {
    return {
      wallet,
      financier: null,
      publications: [],
      retraits: [],
      espaceUtiliseMo: 0,
    };
  }

  // 2. Posteur actif : chargement parallèle non bloquant des données annexes (chaque requête bornée à 9 s)
  const [docsSettled, finSettled, retraitsSettled] = await Promise.allSettled([
    avecTimeoutSecurise(
      Promise.resolve(
        supabase
          .from('documents')
          .select(
            'id, titre, categorie, description, tags, prix, taille_mo, status, cover_url, file_key, file_path, storage_provider, nombre_pages, pages_gratuites, nature_publication, downloads_count, est_verrouille, est_certifie, author_id, author_pseudo, author_avatar_url, created_at'
          )
          .eq('author_id', userId)
          .is('deleted_at', null)
          .order('created_at', { ascending: false })
      ),
      9000,
      { data: [], error: null } as any
    ),
    avecTimeoutSecurise(
      Promise.resolve(supabase.rpc('get_historique_financier_posteur', { p_limit: 50 })),
      9000,
      { data: null, error: { message: 'TIMEOUT_FINANCIER' } } as any
    ),
    avecTimeoutSecurise(
      Promise.resolve(
        supabase
          .from('demandes_retrait_posteurs')
          .select('id, montant, operateur, statut, reference_feexpay_payout, motif_rejet, created_at')
          .eq('posteur_id', userId)
          .order('created_at', { ascending: false })
          .limit(20)
      ),
      9000,
      { data: [], error: null } as any
    ),
  ]);

  const docsRes = docsSettled.status === 'fulfilled' ? docsSettled.value : { data: [] };
  const finRes = finSettled.status === 'fulfilled' ? finSettled.value : { data: null, error: true };
  const retraitsRes = retraitsSettled.status === 'fulfilled' ? retraitsSettled.value : { data: [] };

  const publications: PublicationPosteur[] = ((docsRes?.data as any[]) ?? []).map((d) => ({
    ...d,
    nature_publication: d.nature_publication === 'benevole' ? 'benevole' : 'commercial',
    downloads_count: Number(d.downloads_count) || 0,
  }));
  const retraits = ((retraitsRes?.data as DemandeRetrait[]) ?? []);
  const financier =
    !finRes?.error && finRes?.data && typeof finRes.data === 'object'
      ? (finRes.data as HistoriqueFinancierPosteur)
      : null;

  const sommeDocs = publications.reduce((acc, d) => acc + (Number(d.taille_mo) || 0), 0);
  const espaceUtiliseMo = Math.max(
    Number(financier?.espace_utilise_mo ?? wallet?.espace_utilise_mo ?? 0),
    Number(sommeDocs.toFixed(2))
  );

  return { wallet, financier, publications, retraits, espaceUtiliseMo };
};

export const activerEspacePosteur = async (
  pseudo: string,
  bio: string,
  avatarUrl?: string | null
): Promise<{ success: boolean; message: string }> => {
  const { data, error } = await supabase.rpc('activer_espace_posteur', {
    p_pseudo: pseudo,
    p_bio: bio,
    p_avatar_url: avatarUrl ?? null,
  });

  if (error) {
    return { success: false, message: error.message || "Impossible d'activer l'Espace Posteur." };
  }

  return {
    success: Boolean(data?.success),
    message: data?.message || 'Espace posteur activé avec succès.',
  };
};

export const mettreAJourProfilPosteur = async (
  userId: string,
  pseudo: string,
  bio: string,
  avatarUrl?: string | null
): Promise<{ success: boolean; message: string }> => {
  const payload: Record<string, any> = {
    pseudo_createur: pseudo.trim() || null,
    bio_createur: bio.trim() || null,
  };
  if (avatarUrl !== undefined) {
    payload.avatar_url = avatarUrl;
  }

  const { error } = await supabase
    .from('posteurs_wallets')
    .update(payload)
    .eq('user_id', userId);

  return error
    ? { success: false, message: error.message }
    : { success: true, message: 'Profil créateur mis à jour.' };
};

/**
 * Met à jour la préférence `auto_detect_results_enabled` du posteur
 * (protégée par privilège colonne + RLS `auth.uid() = user_id`).
 */
export const mettreAJourPreferenceDetectionPosteur = async (
  userId: string,
  enabled: boolean
): Promise<{ success: boolean; message: string }> => {
  const { error } = await supabase
    .from('posteurs_wallets')
    .update({ auto_detect_results_enabled: Boolean(enabled) } as any)
    .eq('user_id', userId);

  if (error) {
    return {
      success: false,
      message: error.message || 'Impossible de mettre à jour cette préférence pour le moment.',
    };
  }

  return {
    success: true,
    message: enabled
      ? 'Détection automatique des résultats activée.'
      : 'Détection automatique désactivée : mode simple classique actif.',
  };
};

/**
 * Retire une publication du catalogue central (soft-delete) sans supprimer
 * l'accès des étudiants qui l'ont déjà dans leur bibliothèque (règle d'immunité).
 */
export const supprimerPublicationPosteur = async (
  documentId: string
): Promise<{ success: boolean; message: string; active_library_holders?: number }> => {
  const { data, error } = await supabase.rpc('supprimer_document_catalogue', {
    p_document_id: documentId,
  });

  if (error) {
    return { success: false, message: error.message || 'Impossible de retirer ce document.' };
  }

  return {
    success: Boolean(data?.success),
    message: data?.message || 'Document retiré du catalogue.',
    active_library_holders: data?.active_library_holders,
  };
};

/** Clé d'idempotence stable pour une tentative de retrait (à conserver jusqu'au succès). */
export const genererCleIdempotenceRetrait = (): string =>
  `payout_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;

/**
 * Demande de retrait Mobile Money (montant net >= 5 000 FCFA, frais estimés à la charge du posteur).
 * Le numéro n'est jamais stocké : envoyé une seule fois à `feexpay-payout` puis effacé.
 */
export const demanderRetraitPosteur = async (params: {
  montant: number;
  operateur: string;
  telephone: string;
  idempotencyKey: string;
}): Promise<{
  success: boolean;
  code?: string;
  rejetDefinitif?: boolean;
  statut?: 'valide' | 'en_traitement' | 'rejete' | string;
  solde_retirable?: number;
  montant_net?: number;
  payout_fee_poster_borne?: number;
  montant_total_debite?: number;
  reference_payout?: string | null;
  message: string;
}> => {
  const montantNetEntier = Math.floor(Number(params.montant));
  if (!Number.isFinite(montantNetEntier) || montantNetEntier < SEUIL_RETRAIT_FCFA) {
    return {
      success: false,
      code: 'SEUIL',
      rejetDefinitif: true,
      message: `Le montant net minimum de retrait est de ${SEUIL_RETRAIT_FCFA.toLocaleString('fr-FR')} FCFA (+ frais estimés à votre charge).`,
    };
  }

  const { data, error } = await supabase.functions.invoke('feexpay-payout', {
    body: {
      montant_net: montantNetEntier,
      montant: montantNetEntier,
      operateur: params.operateur,
      telephone: params.telephone,
      idempotencyKey: params.idempotencyKey,
    },
  });

  if (error) {
    let payload: any = null;
    let httpStatus: number | null = null;
    try {
      const ctx: any = (error as any).context;
      if (typeof ctx?.status === 'number') httpStatus = ctx.status;
      if (ctx?.json) payload = await ctx.json();
    } catch (_) {}

    const codeErreur = typeof payload?.code === 'string' ? payload.code : undefined;
    const codesRejetMetier = new Set([
      'SEUIL',
      'SOLDE_INSUFFISANT',
      'OPERATEUR',
      'TELEPHONE',
      'ACCOUNT_BANNED',
      'POSTER_LOCKED',
      'STATUT',
      'IDEMPOTENCE',
      'PAYOUT_ALREADY_IN_PROGRESS',
      'BELOW_MIN_THRESHOLD',
      'INSUFFICIENT_BALANCE_WITH_FEES',
    ]);
    // Rejet définitif uniquement si confirmé par un payload structuré du serveur
    // (jamais sur timeout, coupure réseau ou erreur 500/503/504 sans rejet explicite).
    const rejetDefinitif = Boolean(
      payload &&
        (payload.statut === 'rejete' ||
          (codeErreur && codesRejetMetier.has(codeErreur)) ||
          (httpStatus !== null && httpStatus >= 400 && httpStatus < 500 && httpStatus !== 408 && httpStatus !== 429))
    );

    return {
      success: false,
      code: codeErreur,
      rejetDefinitif,
      statut: payload?.statut || (rejetDefinitif ? 'rejete' : 'inconnu'),
      solde_retirable: payload?.solde_retirable,
      montant_net: payload?.montant_net,
      payout_fee_poster_borne: payload?.payout_fee_poster_borne,
      montant_total_debite: payload?.required_total_fcfa ?? payload?.montant_total_debite,
      message:
        payload?.message ||
        (rejetDefinitif
          ? error.message || 'Retrait refusé.'
          : 'Connexion instable ou délai dépassé. Vérifiez votre historique avant de réessayer.'),
    };
  }

  return {
    success: Boolean(data?.success),
    code: data?.code,
    rejetDefinitif: data?.success ? false : Boolean(data?.statut === 'rejete'),
    statut: data?.statut,
    solde_retirable: data?.solde_retirable ?? data?.nouveau_solde_retirable,
    montant_net: data?.montant_net,
    payout_fee_poster_borne: data?.payout_fee_poster_borne,
    montant_total_debite: data?.montant_total_debite ?? data?.montant_retire,
    reference_payout: data?.reference_payout ?? null,
    message: data?.message || 'Retrait traité.',
  };
};

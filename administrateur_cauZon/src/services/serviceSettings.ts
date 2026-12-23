import { supabase } from '../lib/supabase';
import type {
  GlobalConfig,
  TransactionRow,
  FinancialStats,
  AdminGlobalStats,
  AdminTransactionDetail,
  PaginatedTransactionsResult,
  VueComptableCauzon,
  AdminPayoutRequest,
} from '../types';

const CONFIG_KEY = 'global_config';

export const fetchConfig = async (): Promise<GlobalConfig | null> => {
  const { data } = await supabase.from('settings').select('value').eq('key', CONFIG_KEY).maybeSingle();
  return data ? (data.value as GlobalConfig) : null;
};

export const saveConfig = async (config: GlobalConfig): Promise<void> => {
  const { error } = await supabase.from('settings').upsert({ key: CONFIG_KEY, value: config });
  if (error) throw error;
};

const formatOperationLabel = (typeOp?: string | null, docTitle?: string | null): string => {
  switch (typeOp) {
    case 'achat_acte':
      return docTitle ? `📄 ${docTitle}` : "📄 Achat Cours à l'acte (200 F)";
    case 'part_posteur_vip':
      return docTitle ? `👑 Part Posteur VIP (+50 F) — ${docTitle}` : '👑 Part Posteur VIP (+50 F)';
    case 'achat_resultat_examen':
      return docTitle ? `🎓 ${docTitle}` : "🎓 Achat Résultat d'examen (200 F)";
    case 'vip_resultat_examen':
      return docTitle ? `👑 Résultat VIP (+50 F) — ${docTitle}` : "👑 Résultat d'examen VIP (+50 F)";
    case 'abonnement_vip':
      return '👑 Abonnement Pass VIP (1 000 F / 30j)';
    case 'extension_lambda':
      return '📦 Extension Bibliothèque (+21 docs / 1 500 F)';
    case 'extension_posteur':
      return '🚀 Extension Stockage Posteur (+400 Mo / 1 500 F)';
    case 'retrait_posteur':
      return '💸 Retrait Posteur Mobile Money';
    default:
      return docTitle ? `📄 ${docTitle}` : '💳 Opération cauZon';
  }
};

/**
 * Récupère les indicateurs financiers officiels via RPC `get_vue_comptable_cauzon()`
 * et l'historique immuable depuis `public.ledger_transactions`.
 */
export const fetchFinancialData = async (): Promise<FinancialStats> => {
  const docsMap = new Map<string, string>();
  const profilesMap = new Map<string, { username: string; avatar: string | null; email: string | null }>();

  const [vueRes, ledgerRes, docsRes, profsRes] = await Promise.allSettled([
    supabase.rpc('get_vue_comptable_cauzon'),
    supabase
      .from('ledger_transactions')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(200),
    supabase.from('documents').select('id, titre'),
    supabase.from('profiles').select('id, username, nom_complet, email, avatar_url'),
  ]);

  if (docsRes.status === 'fulfilled' && docsRes.value.data) {
    docsRes.value.data.forEach((d: { id: string; titre: string | null }) => {
      if (d.id && d.titre) docsMap.set(d.id, d.titre);
    });
  }

  if (profsRes.status === 'fulfilled' && profsRes.value.data) {
    profsRes.value.data.forEach((p: { id: string; username: string | null; nom_complet?: string | null; email?: string | null; avatar_url: string | null }) => {
      if (p.id) {
        profilesMap.set(p.id, {
          username: p.nom_complet?.trim() || p.username?.trim() || (p.email ? p.email.split('@')[0] : 'Utilisateur cauZon'),
          avatar: p.avatar_url,
          email: p.email || null,
        });
      }
    });
  }

  let vue: Partial<VueComptableCauzon> = {};
  if (vueRes.status === 'fulfilled' && vueRes.value.data) {
    const raw = vueRes.value.data;
    vue = Array.isArray(raw) ? (raw[0] || {}) : (raw as Partial<VueComptableCauzon>);
  }

  const list: TransactionRow[] = [];
  let countCours = 0;
  let countVip = 0;
  let countStockage = 0;
  let countPosteur = 0;

  if (ledgerRes.status === 'fulfilled' && ledgerRes.value.data) {
    ledgerRes.value.data.forEach((tx: Record<string, unknown>) => {
      const typeOp = String(tx.type_operation || 'achat_acte');
      const montantBrut = Number(tx.montant_brut ?? 0);
      const partPosteur = Number(tx.part_posteur ?? 0);
      const partCauzon = Number(tx.part_cauzon_nette ?? 0);
      const userId = (tx.user_id as string) || (tx.posteur_id as string) || null;
      const docId = (tx.document_id as string) || null;
      const profile = userId ? profilesMap.get(userId) : undefined;
      const docTitle = docId ? docsMap.get(docId) : null;

      if (typeOp === 'achat_acte') countCours++;
      else if (typeOp === 'abonnement_vip') countVip++;
      else if (typeOp === 'extension_lambda') countStockage++;
      else if (typeOp === 'extension_posteur') countPosteur++;

      const isWithdrawal = typeOp === 'retrait_posteur';

      list.push({
        date: tx.created_at
          ? new Date(String(tx.created_at)).toLocaleString('fr-FR', {
              day: '2-digit',
              month: '2-digit',
              year: 'numeric',
              hour: '2-digit',
              minute: '2-digit',
            })
          : '—',
        id: String(tx.reference_externe || tx.id),
        userName: profile?.username || 'Utilisateur cauZon',
        userAvatar: profile?.avatar || null,
        userEmail: profile?.email || null,
        doc: formatOperationLabel(typeOp, docTitle),
        price: `${isWithdrawal ? '-' : ''}${Math.abs(montantBrut).toLocaleString('fr-FR')} FCFA`,
        partPosteur,
        partCauzon,
        method: isWithdrawal ? '💸 FeexPay Payout' : '📱 FeexPay',
        status: 'Complété',
        typeOperation: typeOp,
      });
    });
  }

  return {
    revenue: Number(vue.ca_brut_total ?? 0),
    netCauzon: Number(vue.ca_propre_net_cauzon ?? 0),
    count: list.length,
    revenueCours: Number(vue.ca_achats_acte ?? 0),
    revenueVip: Number(vue.ca_abonnements_vip ?? 0),
    revenueStockage: Number(vue.ca_extensions_lambda ?? 0),
    revenuePosteur: Number(vue.ca_extensions_posteur ?? 0),
    partsPosteursDues: Number(vue.total_parts_posteurs_dues ?? 0),
    retraitsVerses: Number(vue.total_retraits_verses ?? 0),
    soldeDuPosteurs: Number(vue.solde_restant_du_aux_posteurs ?? 0),
    fraisPasserelle: Number(vue.total_frais_passerelle ?? 0),
    countCours,
    countVip,
    countStockage,
    countPosteur,
    transactions: list,
  };
};

export const fetchStatistiquesGlobales = async (): Promise<AdminGlobalStats> => {
  try {
    const nowIso = new Date().toISOString();
    const [profilesRes, vipRes, finRes] = await Promise.allSettled([
      supabase.from('profiles').select('id', { count: 'exact', head: true }),
      supabase
        .from('abonnements_etudiants')
        .select('id', { count: 'exact', head: true })
        .eq('statut', 'actif')
        .gt('date_fin', nowIso),
      fetchFinancialData(),
    ]);

    const totalProfiles = profilesRes.status === 'fulfilled' ? (profilesRes.value.count || 0) : 0;
    const activeVipSubscribers = vipRes.status === 'fulfilled' ? (vipRes.value.count || 0) : 0;
    const fin = finRes.status === 'fulfilled' ? finRes.value : null;

    return {
      totalProfiles,
      totalRevenue: fin?.revenue ?? 0,
      netCauzon: fin?.netCauzon ?? 0,
      activeVipSubscribers,
      totalTransactions: fin?.count ?? 0,
      revenueCours: fin?.revenueCours ?? 0,
      revenueVip: fin?.revenueVip ?? 0,
      revenueStockage: fin?.revenueStockage ?? 0,
      revenuePosteur: fin?.revenuePosteur ?? 0,
      partsPosteursDues: fin?.partsPosteursDues ?? 0,
      soldeDuPosteurs: fin?.soldeDuPosteurs ?? 0,
    };
  } catch (error) {
    console.error('Erreur fetchStatistiquesGlobales :', error);
    return {
      totalProfiles: 0,
      totalRevenue: 0,
      netCauzon: 0,
      activeVipSubscribers: 0,
      totalTransactions: 0,
      revenueCours: 0,
      revenueVip: 0,
      revenueStockage: 0,
      revenuePosteur: 0,
      partsPosteursDues: 0,
      soldeDuPosteurs: 0,
    };
  }
};

export const fetchHistoriqueTransactionsAdmin = async (
  page: number = 1,
  limit: number = 20
): Promise<PaginatedTransactionsResult> => {
  const from = Math.max(0, (page - 1) * limit);
  const to = from + limit - 1;

  try {
    const { data: rawTxs, count, error } = await supabase
      .from('ledger_transactions')
      .select('*', { count: 'exact' })
      .order('created_at', { ascending: false })
      .range(from, to);

    if (error) throw error;

    const total = count ?? (rawTxs?.length || 0);
    const totalPages = Math.ceil(total / limit) || 1;
    if (!rawTxs || rawTxs.length === 0) {
      return { data: [], total, page, limit, totalPages };
    }

    const userIds = Array.from(
      new Set(rawTxs.map((t: Record<string, unknown>) => t.user_id || t.posteur_id).filter(Boolean))
    ) as string[];
    const docIds = Array.from(
      new Set(rawTxs.map((t: Record<string, unknown>) => t.document_id).filter(Boolean))
    ) as string[];

    const [profilesRes, docsRes] = await Promise.allSettled([
      userIds.length > 0
        ? supabase.from('profiles').select('id, username, nom_complet, email, avatar_url').in('id', userIds)
        : Promise.resolve({ data: [] }),
      docIds.length > 0
        ? supabase.from('documents').select('id, titre').in('id', docIds)
        : Promise.resolve({ data: [] }),
    ]);

    const profilesMap = new Map<string, { nom: string; email: string | null; avatar: string | null }>();
    if (profilesRes.status === 'fulfilled' && (profilesRes.value as { data?: unknown[] })?.data) {
      ((profilesRes.value as { data: Record<string, unknown>[] }).data).forEach((p) => {
        profilesMap.set(String(p.id), {
          nom: String(p.nom_complet || p.username || 'Utilisateur cauZon').trim(),
          email: (p.email as string) || null,
          avatar: (p.avatar_url as string) || null,
        });
      });
    }

    const docsMap = new Map<string, string>();
    if (docsRes.status === 'fulfilled' && (docsRes.value as { data?: unknown[] })?.data) {
      ((docsRes.value as { data: Record<string, unknown>[] }).data).forEach((d) => {
        docsMap.set(String(d.id), String(d.titre || 'Document'));
      });
    }

    const data: AdminTransactionDetail[] = rawTxs.map((t: Record<string, unknown>) => {
      const userId = (t.user_id as string) || (t.posteur_id as string) || null;
      const p = userId ? profilesMap.get(userId) : null;
      const typeOp = String(t.type_operation || 'achat_acte');
      const docId = (t.document_id as string) || null;
      const docTitle = docId ? docsMap.get(docId) || null : null;

      return {
        id: String(t.id),
        transaction_id: String(t.reference_externe || t.id),
        created_at: String(t.created_at || new Date().toISOString()),
        type_achat: typeOp,
        montant: Number(t.montant_brut ?? 0),
        part_posteur: Number(t.part_posteur ?? 0),
        part_cauzon: Number(t.part_cauzon_nette ?? 0),
        devise: 'XOF',
        operateur: typeOp === 'retrait_posteur' ? 'FeexPay Payout' : 'FeexPay',
        statut: 'completed',
        user_id: userId,
        document_id: docId,
        document_titre: formatOperationLabel(typeOp, docTitle),
        nom_client: p?.nom || 'Utilisateur cauZon',
        email_client: p?.email || null,
        user_avatar: p?.avatar || null,
      };
    });

    return { data, total, page, limit, totalPages };
  } catch (err) {
    console.error('Erreur fetchHistoriqueTransactionsAdmin :', err);
    return { data: [], total: 0, page, limit, totalPages: 1 };
  }
};

/**
 * Liste les demandes de retrait des posteurs (pour suivi, réconciliation S2S et clôture manuelle).
 */
export const fetchDemandesRetraitAdmin = async (
  statutFilter?: string
): Promise<AdminPayoutRequest[]> => {
  let query = supabase
    .from('demandes_retrait_posteurs')
    .select(
      'id, posteur_id, montant, montant_net, payout_fee_poster_borne, payout_fee_platform_borne, operateur, statut, idempotency_key, reference_feexpay_payout, motif_rejet, traite_par, traite_le, created_at, updated_at'
    )
    .order('created_at', { ascending: false })
    .limit(200);

  if (statutFilter && statutFilter !== 'tous') {
    query = query.eq('statut', statutFilter);
  }

  const { data: rows, error } = await query;
  if (error) throw error;
  if (!rows || rows.length === 0) return [];

  const posteurIds = Array.from(new Set(rows.map((r) => r.posteur_id).filter(Boolean)));
  const [profsRes, walletsRes] = await Promise.allSettled([
    posteurIds.length > 0
      ? supabase.from('profiles').select('id, username, nom_complet, email, avatar_url').in('id', posteurIds)
      : Promise.resolve({ data: [] }),
    posteurIds.length > 0
      ? supabase.from('posteurs_wallets').select('user_id, pseudo_createur').in('user_id', posteurIds)
      : Promise.resolve({ data: [] }),
  ]);

  const profsMap = new Map<string, { nom: string; email: string | null; avatar: string | null }>();
  if (profsRes.status === 'fulfilled' && profsRes.value.data) {
    for (const p of profsRes.value.data as Record<string, unknown>[]) {
      profsMap.set(String(p.id), {
        nom: String(p.nom_complet || p.username || 'Posteur cauZon').trim(),
        email: (p.email as string) || null,
        avatar: (p.avatar_url as string) || null,
      });
    }
  }

  const pseudoMap = new Map<string, string>();
  if (walletsRes.status === 'fulfilled' && walletsRes.value.data) {
    for (const w of walletsRes.value.data as Record<string, unknown>[]) {
      if (w.user_id && w.pseudo_createur) {
        pseudoMap.set(String(w.user_id), String(w.pseudo_createur));
      }
    }
  }

  return rows.map((r) => {
    const prof = profsMap.get(r.posteur_id);
    const pseudo = pseudoMap.get(r.posteur_id);
    const totalDebite = Number(r.montant ?? 0);
    const feePoster = Number(r.payout_fee_poster_borne ?? 0);
    const feePlatform = Number(r.payout_fee_platform_borne ?? 0);
    const montantNet = r.montant_net != null ? Number(r.montant_net) : Math.max(0, totalDebite - feePoster);

    return {
      id: r.id,
      posteur_id: r.posteur_id,
      posteur_nom: pseudo || prof?.nom || 'Posteur cauZon',
      posteur_email: prof?.email || null,
      posteur_avatar: prof?.avatar || null,
      montant: totalDebite,
      montant_net: montantNet,
      payout_fee_poster_borne: feePoster,
      payout_fee_platform_borne: feePlatform,
      operateur: r.operateur,
      statut: r.statut,
      idempotency_key: r.idempotency_key,
      reference_feexpay_payout: r.reference_feexpay_payout ?? null,
      motif_rejet: r.motif_rejet ?? null,
      traite_par: r.traite_par ?? null,
      traite_le: r.traite_le ?? null,
      created_at: r.created_at,
      updated_at: r.updated_at,
    };
  });
};

async function extrairePayloadErreurFonction(error: unknown): Promise<Record<string, unknown> | null> {
  try {
    const ctx = (error as { context?: { json?: () => Promise<Record<string, unknown>> } })?.context;
    if (ctx && typeof ctx.json === 'function') {
      return await ctx.json();
    }
  } catch {
    // Ignore parse errors
  }
  return null;
}

/**
 * Interroge l'API FeexPay S2S côté serveur pour une demande de retrait en attente/traitement
 * et clôture automatiquement si FeexPay renvoie un statut terminal clair.
 */
export const verifierRetraitS2SAdmin = async (
  demandeId: string,
  autoFinalize: boolean = true
): Promise<{
  success: boolean;
  checked?: boolean;
  finalized?: boolean;
  statut?: string;
  remote_status?: string;
  message: string;
}> => {
  const { data, error } = await supabase.functions.invoke('feexpay-payout', {
    body: {
      action: 'admin_verify_s2s',
      demande_id: demandeId,
      auto_finalize: autoFinalize,
    },
  });

  if (error) {
    const payload = await extrairePayloadErreurFonction(error);
    return {
      success: false,
      message: String(payload?.message || error.message || 'Erreur lors de la vérification S2S FeexPay.'),
    };
  }

  return {
    success: Boolean(data?.success),
    checked: Boolean(data?.checked),
    finalized: Boolean(data?.finalized),
    statut: data?.statut,
    remote_status: data?.remote_status,
    message: String(data?.message || 'Vérification S2S terminée.'),
  };
};

/**
 * Clôture ou rejette manuellement une demande de retrait (avec recrédit atomique du wallet en cas de rejet).
 */
export const finaliserRetraitAdmin = async (params: {
  demandeId: string;
  succes: boolean;
  referencePayout?: string;
  motif?: string;
}): Promise<{
  success: boolean;
  statut?: string;
  solde_retirable?: number;
  message: string;
}> => {
  const { data, error } = await supabase.functions.invoke('feexpay-payout', {
    body: {
      action: 'admin_finalize',
      demande_id: params.demandeId,
      succes: params.succes,
      reference_payout: params.referencePayout?.trim() || undefined,
      motif: params.motif?.trim() || undefined,
    },
  });

  if (error) {
    const payload = await extrairePayloadErreurFonction(error);
    return {
      success: false,
      message: String(payload?.message || error.message || 'Impossible de finaliser cette demande de retrait.'),
    };
  }

  return {
    success: Boolean(data?.success),
    statut: data?.statut,
    solde_retirable: data?.solde_retirable,
    message: String(data?.message || 'Demande mise à jour.'),
  };
};

/**
 * Service de Paiement Mobile Money — FeexPay (100 % confirmé côté serveur)
 *
 * - Supporte : achat_acte (200 F), achat_lot (N x 200 F), abonnement_vip (1 000 F),
 *   extension_lambda (1 500 F), extension_posteur (1 500 F).
 * - Détecte immédiatement les coupures réseau pendant l'initialisation ou l'attente
 *   et informe l'utilisateur sans jargon technique ni attente bloquante trompeuse.
 */

import { Platform } from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import { supabase } from '../../lib/supabase';
import type { TypeOperationPaiement } from '../../types';

export type FeexPayOperateur =
  | 'ORANGE_CI'
  | 'MTN_CI'
  | 'MOOV_CI'
  | 'WAVE_CI'
  | 'ORANGE_SN'
  | 'WAVE_SN'
  | 'FREE_SN'
  | 'MTN_BJ'
  | 'MOOV_BJ'
  | 'CELTIS_BJ'
  | 'MOOV_TG'
  | 'TOGOCOM_TG'
  | 'CARD'
  | 'WEB';

export const TARIFS_OFFICIELS_FCFA: Record<TypeOperationPaiement, number> = {
  achat_acte: 200,
  achat_lot: 200,
  achat_resultat_examen: 200,
  abonnement_vip: 1000,
  extension_lambda: 1500,
  extension_posteur: 1500,
};

export interface InitPaiementParams {
  type_operation: TypeOperationPaiement;
  document_id?: string | null;
  document_ids?: string[] | null;
  result_entry_id?: string | null;
  operateur?: FeexPayOperateur;
  /** Numéro Mobile Money transmis une seule fois, jamais enregistré */
  phone?: string;
  return_url?: string;
  error_url?: string;
}

export interface InitPaiementResult {
  success: boolean;
  code?: string;
  message?: string;
  intent_id?: string;
  idempotency_key?: string;
  expected_amount?: number;
  feexpay_reference?: string | null;
  checkout_url?: string | null;
  mode?: 'virtual_test' | 'sandbox' | 'live' | string;
  description?: string;
  propose_extension?: boolean;
  available_slots?: number;
  requested_slots?: number;
  library_count?: number;
  library_quota_limit?: number;
  document_ids?: string[] | null;
}

export interface ActionVirtuelleResult {
  success: boolean;
  confirmed?: boolean;
  statut?: string;
  reference?: string;
  nouveau_solde?: number;
  montant_credite?: number;
  message: string;
}

export interface ModePaiementServeurResult {
  mode: 'virtual_test' | 'sandbox' | 'live';
  testToolsEnabled: boolean;
}

export interface StatutPaiementResult {
  confirmed: boolean;
  statut: 'pending' | 'succeeded' | 'failed' | 'cancelled' | 'network_error';
  message: string;
}

export const formatPhoneFeexPay = (phone: string): string => phone.replace(/[^\d+]/g, '');

async function estReseauDisponible(): Promise<boolean> {
  if (Platform.OS === 'web') {
    if (typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean') {
      return navigator.onLine;
    }
    return true;
  }
  try {
    const net = await Promise.race([
      NetInfo.fetch(),
      new Promise<null>((r) => setTimeout(() => r(null), 1000)),
    ]);
    if (!net) return true;
    return net.isConnected !== false && net.isInternetReachable !== false;
  } catch (_) {
    return true;
  }
}

function buildDefaultReturnUrls(): { return_url: string; error_url: string } {
  const origin =
    Platform.OS === 'web' && typeof window !== 'undefined' && window.location?.origin?.startsWith('https://')
      ? window.location.origin
      : 'https://app.cauzon.ci';
  return {
    return_url: `${origin}/paiement-retour`,
    error_url: `${origin}/paiement-echec`,
  };
}

export async function initierPaiementFeexPay(
  params: InitPaiementParams
): Promise<InitPaiementResult> {
  const enLigne = await estReseauDisponible();
  if (!enLigne) {
    return {
      success: false,
      code: 'NETWORK_OFFLINE',
      message: 'Connexion insuffisante pour démarrer le paiement. Vérifiez votre réseau et réessayez.',
    };
  }

  try {
    const { data: sessionData } = await supabase.auth.getSession();
    if (!sessionData?.session?.access_token) {
      return {
        success: false,
        code: 'UNAUTHENTICATED',
        message: 'Connectez-vous avec votre compte Google pour effectuer ce paiement.',
      };
    }

    const defaults = buildDefaultReturnUrls();
    const { data, error } = await supabase.functions.invoke('feexpay-init-payment', {
      body: {
        type_operation: params.type_operation,
        document_id: params.document_id ?? null,
        document_ids: params.document_ids ?? undefined,
        result_entry_id: params.result_entry_id ?? undefined,
        operateur: params.operateur || 'WEB',
        phone: params.phone ? formatPhoneFeexPay(params.phone) : '',
        return_url: params.return_url || defaults.return_url,
        error_url: params.error_url || defaults.error_url,
      },
    });

    if (error) {
      let errPayload: any = null;
      try {
        const ctx: any = (error as any).context;
        if (ctx && typeof ctx.json === 'function') {
          errPayload = await ctx.json();
        }
      } catch (_) {}

      const estReseau =
        !errPayload &&
        (String(error.message || '').toLowerCase().includes('fetch') ||
          String(error.message || '').toLowerCase().includes('network') ||
          !(await estReseauDisponible()));

      return {
        success: false,
        code: estReseau ? 'NETWORK_OFFLINE' : errPayload?.code || 'INIT_FAILED',
        message: estReseau
          ? 'Connexion insuffisante pour finaliser le paiement. Vérifiez votre réseau et réessayez.'
          : errPayload?.message || 'Impossible de lancer le paiement pour le moment. Réessayez.',
        propose_extension: Boolean(errPayload?.propose_extension),
        available_slots: errPayload?.available_slots,
        requested_slots: errPayload?.requested_slots,
        library_count: errPayload?.library_count,
        library_quota_limit: errPayload?.library_quota_limit,
      };
    }

    if (!data?.success || !data?.intent_id) {
      return {
        success: false,
        code: data?.code || 'INIT_REJECTED',
        message: data?.message || "Le paiement n'a pas pu être lancé.",
        propose_extension: Boolean(data?.propose_extension),
        available_slots: data?.available_slots,
        requested_slots: data?.requested_slots,
        library_count: data?.library_count,
        library_quota_limit: data?.library_quota_limit,
      };
    }

    return data as InitPaiementResult;
  } catch (_) {
    return {
      success: false,
      code: 'NETWORK_OFFLINE',
      message: 'Connexion insuffisante pour finaliser le paiement. Vérifiez votre réseau et réessayez.',
    };
  }
}

export async function verifierStatutPaiementIntent(
  intentId: string
): Promise<StatutPaiementResult> {
  if (!intentId) {
    return { confirmed: false, statut: 'failed', message: 'Paiement introuvable.' };
  }

  const enLigne = await estReseauDisponible();
  if (!enLigne) {
    return {
      confirmed: false,
      statut: 'network_error',
      message: 'Connexion insuffisante pour finaliser le paiement. Vérifiez votre réseau et réessayez.',
    };
  }

  try {
    const { data, error } = await supabase
      .from('payment_intents')
      .select('statut')
      .eq('id', intentId)
      .maybeSingle();

    if (error) {
      return {
        confirmed: false,
        statut: 'network_error',
        message: 'Connexion instable pendant la vérification du paiement.',
      };
    }

    if (!data) {
      return {
        confirmed: false,
        statut: 'pending',
        message: 'En attente de confirmation de votre paiement…',
      };
    }

    if (data.statut === 'succeeded') {
      return { confirmed: true, statut: 'succeeded', message: 'Paiement confirmé avec succès !' };
    }
    if (data.statut === 'failed') {
      return { confirmed: false, statut: 'failed', message: "Le paiement n'a pas abouti." };
    }
    if (data.statut === 'cancelled') {
      return { confirmed: false, statut: 'cancelled', message: 'Le paiement a été annulé.' };
    }

    return {
      confirmed: false,
      statut: 'pending',
      message: 'En attente de validation Mobile Money…',
    };
  } catch (_) {
    return {
      confirmed: false,
      statut: 'network_error',
      message: 'Connexion insuffisante pour finaliser le paiement. Vérifiez votre réseau et réessayez.',
    };
  }
}

/**
 * Écoute la confirmation réelle du paiement avec détection immédiate des coupures réseau.
 */
export function attendreConfirmationPaiement(
  intentId: string,
  options?: {
    timeoutMs?: number;
    onStatutChange?: (statut: 'pending' | 'succeeded' | 'failed' | 'cancelled' | 'network_error') => void;
  }
): { promise: Promise<StatutPaiementResult>; cancel: () => void } {
  const timeoutMs = options?.timeoutMs ?? 180_000;
  let settled = false;
  let consecutiveNetErrors = 0;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let timeoutTimer: ReturnType<typeof setTimeout> | null = null;
  let channel: ReturnType<typeof supabase.channel> | null = null;
  let unsubNet: (() => void) | null = null;
  let webOfflineHandler: (() => void) | null = null;
  let resolveOuter: ((val: StatutPaiementResult) => void) | null = null;

  const cleanup = () => {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    if (timeoutTimer) {
      clearTimeout(timeoutTimer);
      timeoutTimer = null;
    }
    if (channel) {
      supabase.removeChannel(channel);
      channel = null;
    }
    if (unsubNet) {
      unsubNet();
      unsubNet = null;
    }
    if (webOfflineHandler && Platform.OS === 'web' && typeof window !== 'undefined') {
      window.removeEventListener('offline', webOfflineHandler);
      webOfflineHandler = null;
    }
  };

  const finish = (res: StatutPaiementResult) => {
    if (settled) return;
    settled = true;
    cleanup();
    resolveOuter?.(res);
  };

  const triggerNetworkDrop = () => {
    options?.onStatutChange?.('network_error');
    finish({
      confirmed: false,
      statut: 'network_error',
      message:
        'Connexion insuffisante pour finaliser le paiement. Aucun accès n’est validé sans confirmation réelle. Réessayez dès que votre réseau sera stable.',
    });
  };

  const handleStatut = (statut: string | undefined) => {
    if (!statut) return;
    if (statut === 'succeeded') {
      options?.onStatutChange?.('succeeded');
      finish({ confirmed: true, statut: 'succeeded', message: 'Paiement validé avec succès !' });
    } else if (statut === 'failed') {
      options?.onStatutChange?.('failed');
      finish({ confirmed: false, statut: 'failed', message: 'Le paiement a été refusé par votre opérateur.' });
    } else if (statut === 'cancelled') {
      options?.onStatutChange?.('cancelled');
      finish({ confirmed: false, statut: 'cancelled', message: 'Paiement annulé.' });
    }
  };

  const promise = new Promise<StatutPaiementResult>((resolve) => {
    resolveOuter = resolve;

    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      webOfflineHandler = () => triggerNetworkDrop();
      window.addEventListener('offline', webOfflineHandler);
    } else {
      try {
        unsubNet = NetInfo.addEventListener((state) => {
          if (state.isConnected === false || state.isInternetReachable === false) {
            triggerNetworkDrop();
          }
        });
      } catch (_) {}
    }

    verifierStatutPaiementIntent(intentId)
      .then((res) => {
        if (res.statut === 'network_error') {
          triggerNetworkDrop();
        } else if (res.statut !== 'pending') {
          handleStatut(res.statut);
        }
      })
      .catch(() => {});

    channel = supabase
      .channel(`payment-intent-${intentId}`)
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'payment_intents',
          filter: `id=eq.${intentId}`,
        },
        (payload: any) => {
          handleStatut(payload?.new?.statut);
        }
      )
      .subscribe();

    pollTimer = setInterval(async () => {
      try {
        const res = await verifierStatutPaiementIntent(intentId);
        if (res.statut === 'network_error') {
          consecutiveNetErrors += 1;
          if (consecutiveNetErrors >= 2) {
            triggerNetworkDrop();
          }
        } else {
          consecutiveNetErrors = 0;
          if (res.statut !== 'pending') {
            handleStatut(res.statut);
          }
        }
      } catch (_) {
        consecutiveNetErrors += 1;
        if (consecutiveNetErrors >= 2) {
          triggerNetworkDrop();
        }
      }
    }, 3000);

    timeoutTimer = setTimeout(() => {
      finish({
        confirmed: false,
        statut: 'pending',
        message:
          "La confirmation prend plus de temps que prévu. Si vous avez validé sur votre téléphone, vos droits apparaîtront automatiquement dès confirmation.",
      });
    }, timeoutMs);
  });

  const cancel = () => {
    finish({ confirmed: false, statut: 'cancelled', message: 'Suivi de paiement interrompu.' });
  };

  return { promise, cancel };
}

/**
 * Interroge le serveur pour savoir si le mode test virtuel (CAUZON_PAYMENT_MODE=virtual_test) est actif.
 * Ne se fie jamais à une variable client.
 */
export async function obtenirModePaiementServeur(): Promise<ModePaiementServeurResult> {
  try {
    const { data, error } = await supabase.functions.invoke('feexpay-init-payment', {
      body: { action: 'get_payment_mode' },
    });
    if (!error && data?.success) {
      const mode =
        data.mode === 'virtual_test' || data.mode === 'sandbox' ? data.mode : 'live';
      return {
        mode,
        testToolsEnabled: mode === 'virtual_test',
      };
    }
  } catch (_) {}
  return { mode: 'live', testToolsEnabled: false };
}

/**
 * Confirme un paiement en mode test virtuel côté serveur (HTTP 403 hors virtual_test).
 * Exécute la même transaction serveur que les paiements réels.
 */
export async function confirmerPaiementVirtuel(intentId: string): Promise<ActionVirtuelleResult> {
  const enLigne = await estReseauDisponible();
  if (!enLigne) {
    return {
      success: false,
      statut: 'network_error',
      message: 'Connexion insuffisante pour finaliser le paiement. Vérifiez votre réseau et réessayez.',
    };
  }
  try {
    const { data, error } = await supabase.functions.invoke('feexpay-init-payment', {
      body: { action: 'confirm_virtual', intent_id: intentId },
    });
    if (error) {
      let errPayload: any = null;
      try {
        const ctx: any = (error as any).context;
        if (ctx?.json) errPayload = await ctx.json();
      } catch (_) {}
      return {
        success: false,
        message: errPayload?.message || 'Impossible de confirmer le paiement virtuel.',
      };
    }
    return {
      success: Boolean(data?.success),
      confirmed: Boolean(data?.confirmed),
      reference: data?.reference,
      message: data?.message || 'Paiement virtuel confirmé !',
    };
  } catch (_) {
    return {
      success: false,
      statut: 'network_error',
      message: 'Connexion insuffisante pour finaliser le paiement.',
    };
  }
}

/**
 * Simule un refus / échec de paiement en mode test virtuel côté serveur (HTTP 403 hors virtual_test).
 */
export async function refuserPaiementVirtuel(intentId: string): Promise<ActionVirtuelleResult> {
  try {
    const { data, error } = await supabase.functions.invoke('feexpay-init-payment', {
      body: { action: 'reject_virtual', intent_id: intentId },
    });
    if (error) {
      return {
        success: false,
        statut: 'failed',
        message: "Paiement refusé (simulation test). Aucun accès n'a été activé.",
      };
    }
    return {
      success: Boolean(data?.success),
      statut: data?.statut || 'failed',
      message: data?.message || "Paiement refusé (simulation test). Aucun accès n'a été activé.",
    };
  } catch (_) {
    return {
      success: false,
      statut: 'failed',
      message: "Paiement annulé. Aucun accès n'a été activé.",
    };
  }
}

/**
 * Outils dédiés au mode test virtuel (inactifs et refusés en HTTP 403 en mode live) :
 * - 'test_expire_vip' : expire immédiatement le Pass VIP actif et verrouille les documents VIP
 * - 'test_credit_poster_balance' : crédite +5 000 FCFA virtuels sur le solde posteur
 */
export async function executerOutilTestVirtuel(
  action: 'test_expire_vip' | 'test_credit_poster_balance',
  amount = 5000
): Promise<ActionVirtuelleResult> {
  try {
    const { data, error } = await supabase.functions.invoke('feexpay-init-payment', {
      body: action === 'test_credit_poster_balance' ? { action, amount } : { action },
    });
    if (error) {
      let errPayload: any = null;
      try {
        const ctx: any = (error as any).context;
        if (ctx?.json) errPayload = await ctx.json();
      } catch (_) {}
      return {
        success: false,
        message: errPayload?.message || 'Outil de test indisponible.',
      };
    }
    return {
      success: Boolean(data?.success),
      nouveau_solde: data?.nouveau_solde,
      montant_credite: data?.montant_credite,
      message: data?.message || 'Opération de test exécutée.',
    };
  } catch (_) {
    return {
      success: false,
      message: 'Connexion insuffisante pour exécuter cet outil de test.',
    };
  }
}

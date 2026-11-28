import { Platform } from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import { supabase } from '../lib/supabase';
import { useCallback } from 'react';
import { useApp } from '../store/ContexteApp';

export type MotifAuthPaiement = 'achat' | 'vip' | 'extension' | 'partage' | 'posteur';

export interface OptionsEligibiliteAchat {
  utilisateur?: any | null;
  estConnecteGoogle?: boolean;
  afficherToast?: (message: string, titre?: string, type?: 'erreur' | 'succes' | 'info' | any) => void;
  onDeclencherAuth?: (motif?: MotifAuthPaiement) => void;
  motif?: MotifAuthPaiement;
}

/**
 * Vérifie instantanément l'état effectif de la connexion Internet.
 */
export async function verifierEstEnLigne(): Promise<boolean> {
  if (Platform.OS === 'web') {
    if (typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean') {
      return navigator.onLine;
    }
    return true;
  }

  try {
    const netState = await Promise.race([
      NetInfo.fetch(),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 800)),
    ]);

    if (!netState) return true;
    return netState.isConnected !== false && netState.isInternetReachable !== false;
  } catch (_) {
    return true;
  }
}

/**
 * Garde Universelle d'Éligibilité à l'Achat / Paiement :
 * 1. Contrôle connexion Internet
 * 2. Contrôle session Supabase authentifiée
 */
export async function verifierEligibiliteAchat(
  options: OptionsEligibiliteAchat = {}
): Promise<boolean> {
  const estEnLigne = await verifierEstEnLigne();
  if (!estEnLigne) {
    if (options.afficherToast) {
      options.afficherToast(
        'Connexion Internet requise. Vous devez être connecté à Internet pour effectuer un paiement sécurisé.',
        'Hors-Ligne 📡',
        'erreur'
      );
    }
    return false;
  }

  let estAuthentifie = Boolean(options.utilisateur || options.estConnecteGoogle);
  if (!estAuthentifie) {
    try {
      const { data } = await supabase.auth.getSession();
      if (data?.session?.user) {
        estAuthentifie = true;
      }
    } catch (_) {}
  }

  if (!estAuthentifie) {
    if (options.onDeclencherAuth) {
      options.onDeclencherAuth(options.motif || 'achat');
    }
    return false;
  }

  return true;
}

export function useEligibiliteAchat() {
  const { utilisateur, estConnecteGoogle, afficherToast } = useApp();

  const verifier = useCallback(
    async (params?: {
      onDeclencherAuth?: (motif?: MotifAuthPaiement) => void;
      motif?: MotifAuthPaiement;
    }): Promise<boolean> => {
      return verifierEligibiliteAchat({
        utilisateur,
        estConnecteGoogle,
        afficherToast: (msg, titre, type) => {
          afficherToast(msg, titre, type);
        },
        onDeclencherAuth: params?.onDeclencherAuth,
        motif: params?.motif,
      });
    },
    [utilisateur, estConnecteGoogle, afficherToast]
  );

  return { verifierEligibiliteAchat: verifier };
}

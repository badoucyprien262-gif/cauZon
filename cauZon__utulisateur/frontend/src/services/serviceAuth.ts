import { supabase } from '../lib/supabase';
import { avecTimeoutSecurise } from './serviceReseau';
import {
  completerSessionAuthInitiale,
  obtenirUrlRedirectionOAuthPlateforme,
  obtenirInfosPlateformeAppareil,
  executerConnexionGooglePlateforme,
} from '../platform/auth';
import type { DeviceVerificationResult, UserDevice } from '../types';

completerSessionAuthInitiale();

export const obtenirUrlRedirectionOAuth = (customRedirect?: string): string => {
  return obtenirUrlRedirectionOAuthPlateforme(customRedirect);
};

export const extraireParamsDepuisUrl = (url: string): { [key: string]: string } => {
  const params: { [key: string]: string } = {};
  if (!url) return params;

  try {
    const match = url.match(/[#?](.*)/);
    if (!match || !match[1]) return params;

    const fullStr = match[1].replace(/[#?]/g, '&');
    const segments = fullStr.split('&');

    for (const segment of segments) {
      if (!segment) continue;
      const eqIdx = segment.indexOf('=');
      if (eqIdx === -1) continue;

      const rawKey = segment.slice(0, eqIdx);
      const rawVal = segment.slice(eqIdx + 1);

      try {
        params[decodeURIComponent(rawKey)] = decodeURIComponent(rawVal);
      } catch {
        params[rawKey] = rawVal;
      }
    }
  } catch (err) {
    console.warn('⚠️ Erreur analyse paramètres URL OAuth :', err);
  }

  return params;
};

export const GOOGLE_WEB_CLIENT_ID = (
  process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID ||
  '843173177415-rsjoi9cto15k6kfh80ko94g5uhqrghdj.apps.googleusercontent.com'
).trim();

export const seConnecterAvecGoogleWeb = async (
  customRedirectUrl?: string
): Promise<{ success: boolean; error?: string }> => {
  return executerConnexionGooglePlateforme({
    customRedirectUrl,
    googleWebClientId: GOOGLE_WEB_CLIENT_ID,
    onUserAuthenticated: synchroniserProfilGoogle,
    gererUrlRetour: gererUrlRetourAuth,
    extraireParams: extraireParamsDepuisUrl,
  });
};

export const connexionAvecGoogle = async (
  customRedirectUrl?: string
): Promise<{ success: boolean; error?: string }> => {
  return executerConnexionGooglePlateforme({
    customRedirectUrl,
    googleWebClientId: GOOGLE_WEB_CLIENT_ID,
    onUserAuthenticated: synchroniserProfilGoogle,
    gererUrlRetour: gererUrlRetourAuth,
    extraireParams: extraireParamsDepuisUrl,
  });
};

export const deconnexionAuth = async (): Promise<void> => {
  try {
    await supabase.auth.signOut();
  } catch (_) {}
};

export const gererUrlRetourAuth = async (url: string): Promise<boolean> => {
  try {
    if (!url) return false;
    const params = extraireParamsDepuisUrl(url);

    if (params.access_token && params.refresh_token) {
      const res = await avecTimeoutSecurise(
        supabase.auth.setSession({
          access_token: params.access_token,
          refresh_token: params.refresh_token,
        }),
        3500,
        { data: { session: null, user: null }, error: new Error('Timeout setSession') } as any
      );
      if (res?.error) return false;
      const sessionUser = res?.data?.session?.user || res?.data?.user;
      if (sessionUser) {
        synchroniserProfilGoogle(sessionUser).catch(() => {});
        return true;
      }
      return false;
    }

    if (params.code) {
      const sessionExistante = await avecTimeoutSecurise(
        supabase.auth.getSession(),
        1000,
        { data: { session: null }, error: null } as any
      );
      if (sessionExistante?.data?.session?.user) {
        synchroniserProfilGoogle(sessionExistante.data.session.user).catch(() => {});
        return true;
      }

      const res = await avecTimeoutSecurise(
        supabase.auth.exchangeCodeForSession(params.code),
        3500,
        { data: { session: null, user: null }, error: new Error('Timeout exchangeCodeForSession') } as any
      );
      const pkceUser = res?.data?.session?.user || res?.data?.user;
      if (!res?.error && pkceUser) {
        synchroniserProfilGoogle(pkceUser).catch(() => {});
        return true;
      }

      if (res?.error) {
        const fallbackRes = await avecTimeoutSecurise(
          supabase.auth.exchangeCodeForSession(url),
          2500,
          { data: { session: null, user: null }, error: null } as any
        );
        const fallbackUser = fallbackRes?.data?.session?.user || fallbackRes?.data?.user;
        if (fallbackUser) {
          synchroniserProfilGoogle(fallbackUser).catch(() => {});
          return true;
        }
      }

      const sessionFinale = await avecTimeoutSecurise(
        supabase.auth.getSession(),
        1000,
        { data: { session: null }, error: null } as any
      );
      return Boolean(sessionFinale?.data?.session?.user);
    }

    return false;
  } catch (_) {
    return false;
  }
};

/**
 * Synchronise uniquement les champs autorisés du profil (RLS strict, zéro numéro/device_id sur profiles).
 */
export const synchroniserProfilGoogle = async (user: any): Promise<void> => {
  if (!user?.id) return;

  try {
    const meta = user.user_metadata || {};
    const nomComplet =
      meta.full_name || meta.name || meta.given_name || user.email?.split('@')[0] || 'Étudiant cauZon';
    const avatarUrl = meta.avatar_url || meta.picture || null;

    await supabase
      .from('profiles')
      .update({
        username: nomComplet,
        nom_complet: nomComplet,
        avatar_url: avatarUrl,
        updated_at: new Date().toISOString(),
      })
      .eq('id', user.id);
  } catch (err: any) {
    console.warn('Note synchronisation profil Google :', err?.message);
  }
};

/**
 * Construit les métadonnées stables de l'appareil courant pour la limite stricte à 2 appareils.
 */
export const obtenirInfosAppareilCourant = async (): Promise<{
  fingerprint: string;
  deviceName: string;
  platform: 'android' | 'ios' | 'web_desktop' | 'web_mobile';
}> => {
  const { getDeviceId } = await import('./serviceDocument');
  const fingerprint = await getDeviceId();
  const { deviceName, platform } = obtenirInfosPlateformeAppareil();
  return { fingerprint, deviceName, platform };
};

/**
 * Enregistre ou vérifie l'appareil courant auprès de Supabase (limite stricte à 2 appareils max).
 */
export const enregistrerOuVerifierAppareil = async (): Promise<DeviceVerificationResult> => {
  try {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session?.user) {
      return { allowed: true };
    }

    const { fingerprint, deviceName, platform } = await obtenirInfosAppareilCourant();
    const { data, error } = await supabase.rpc('register_or_verify_device', {
      p_device_fingerprint: fingerprint,
      p_device_name: deviceName,
      p_platform: platform,
    });

    if (error) {
      console.warn('⚠️ [register_or_verify_device] :', error.message);
      return { allowed: true };
    }

    return (data || { allowed: true }) as DeviceVerificationResult;
  } catch (err: any) {
    console.warn('⚠️ Exception register_or_verify_device :', err?.message);
    return { allowed: true };
  }
};

/**
 * Dissocie l'un des 2 appareils actifs du compte (quota souple : 2 dissociations libres / 7 jours glissants).
 */
export const dissocierAppareilUtilisateur = async (
  deviceId: string
): Promise<{
  success: boolean;
  code?: string;
  message: string;
  revocations_used_7d?: number;
  revocations_limit_7d?: number;
  revocations_remaining_7d?: number;
  can_revoke_now?: boolean;
  next_revocation_available_at?: string | null;
}> => {
  try {
    const { data, error } = await supabase.rpc('revoke_user_device', {
      p_device_id: deviceId,
    });

    if (error) {
      return { success: false, message: error.message || "Impossible de dissocier l'appareil." };
    }

    return {
      success: Boolean(data?.success),
      code: data?.code,
      message: data?.message || 'Appareil dissocié.',
      revocations_used_7d:
        typeof data?.revocations_used_7d === 'number' ? data.revocations_used_7d : undefined,
      revocations_limit_7d:
        typeof data?.revocations_limit_7d === 'number' ? data.revocations_limit_7d : 2,
      revocations_remaining_7d:
        typeof data?.revocations_remaining_7d === 'number' ? data.revocations_remaining_7d : undefined,
      can_revoke_now:
        typeof data?.can_revoke_now === 'boolean' ? data.can_revoke_now : undefined,
      next_revocation_available_at: data?.next_revocation_available_at ?? null,
    };
  } catch (err: any) {
    return { success: false, message: err?.message || "Erreur lors de la dissociation de l'appareil." };
  }
};

/**
 * Liste les appareils actifs du compte connecté + état du quota souple (2 dissociations / 7 jours glissants).
 */
export const listerAppareilsUtilisateur = async (): Promise<{
  devices: UserDevice[];
  currentFingerprint: string;
  canRevokeNow: boolean;
  revocationsUsed7d: number;
  revocationsLimit7d: number;
  revocationsRemaining7d: number;
  nextRevocationAvailableAt: string | null;
}> => {
  const { fingerprint } = await obtenirInfosAppareilCourant();
  const defaut = {
    devices: [] as UserDevice[],
    currentFingerprint: fingerprint,
    canRevokeNow: true,
    revocationsUsed7d: 0,
    revocationsLimit7d: 2,
    revocationsRemaining7d: 2,
    nextRevocationAvailableAt: null as string | null,
  };

  try {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return defaut;

    // 1. Source de vérité serveur (RPC get_device_management_status)
    const { data: rpcData, error: rpcErr } = await supabase.rpc('get_device_management_status');
    if (!rpcErr && rpcData && rpcData.authenticated) {
      const limit7d = Number(rpcData.revocations_limit_7d ?? 2);
      const used7d = Number(rpcData.revocations_used_7d ?? 0);
      const remaining7d = Number(rpcData.revocations_remaining_7d ?? Math.max(0, limit7d - used7d));
      const activeDevs = Array.isArray(rpcData.active_devices) ? rpcData.active_devices : [];

      return {
        devices: activeDevs.map((d: any) => ({
          id: d.id,
          device_name: d.device_name,
          platform: d.platform,
          is_active: d.is_active ?? true,
          last_seen_at: d.last_seen_at,
          created_at: d.created_at,
          device_fingerprint: d.device_fingerprint,
        })),
        currentFingerprint: fingerprint,
        canRevokeNow: Boolean(rpcData.can_revoke_now ?? remaining7d > 0),
        revocationsUsed7d: used7d,
        revocationsLimit7d: limit7d,
        revocationsRemaining7d: remaining7d,
        nextRevocationAvailableAt: rpcData.next_revocation_available_at ?? null,
      };
    }

    // 2. Repli sécurisé si la migration n'est pas encore déployée côté DB
    const sevenDaysAgoIso = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString();
    const [devRes, eventsRes] = await Promise.all([
      supabase
        .from('user_devices')
        .select('id, device_fingerprint, device_name, platform, is_active, last_seen_at, created_at')
        .eq('user_id', user.id)
        .eq('is_active', true)
        .order('last_seen_at', { ascending: false }),
      supabase
        .from('device_revocation_events')
        .select('revoked_at')
        .eq('user_id', user.id)
        .gt('revoked_at', sevenDaysAgoIso)
        .order('revoked_at', { ascending: false }),
    ]);

    const limit7d = 2;
    const recentEvents = !eventsRes.error && Array.isArray(eventsRes.data) ? eventsRes.data : [];
    const used7d = recentEvents.length;
    const remaining7d = Math.max(0, limit7d - used7d);
    const canRevokeNow = used7d < limit7d;
    let nextAllowedIso: string | null = null;
    if (!canRevokeNow && recentEvents[limit7d - 1]?.revoked_at) {
      nextAllowedIso = new Date(
        new Date(recentEvents[limit7d - 1].revoked_at).getTime() + 7 * 24 * 3600 * 1000
      ).toISOString();
    }

    return {
      devices: ((devRes.data || []) as any[]).map((d) => ({
        id: d.id,
        device_name: d.device_name,
        platform: d.platform,
        is_active: d.is_active,
        last_seen_at: d.last_seen_at,
        created_at: d.created_at,
        device_fingerprint: d.device_fingerprint,
      })),
      currentFingerprint: fingerprint,
      canRevokeNow,
      revocationsUsed7d: used7d,
      revocationsLimit7d: limit7d,
      revocationsRemaining7d: remaining7d,
      nextRevocationAvailableAt: nextAllowedIso,
    };
  } catch (_) {
    return defaut;
  }
};

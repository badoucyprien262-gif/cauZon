import { Platform } from 'react-native';
import * as WebBrowser from 'expo-web-browser';
import { makeRedirectUri } from 'expo-auth-session';
import { GoogleSignin, statusCodes } from '@react-native-google-signin/google-signin';
import { supabase } from '../lib/supabase';
import { avecTimeoutSecurise } from './serviceReseau';
import type { DeviceVerificationResult, UserDevice } from '../types';

try {
  if (Platform.OS === 'web') {
    WebBrowser.maybeCompleteAuthSession();
  }
} catch (_) {}

export const obtenirUrlRedirectionOAuth = (customRedirect?: string): string => {
  if (Platform.OS === 'web') {
    if (customRedirect) return customRedirect;
    return typeof window !== 'undefined' && window?.location?.origin
      ? window.location.origin
      : 'https://app.cauzon.ci';
  }
  return makeRedirectUri({
    scheme: 'cauzon',
    path: 'auth/callback',
  });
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

export const GOOGLE_WEB_CLIENT_ID =
  process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID ||
  '843173177415-rsjoi9cto15k6kfh80ko94g5uhqrghdj.apps.googleusercontent.com';

export const seConnecterAvecGoogleWeb = async (
  customRedirectUrl?: string
): Promise<{ success: boolean; error?: string }> => {
  try {
    const redirectUrl =
      customRedirectUrl ||
      (typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin
        : 'https://app.cauzon.ci');

    const { data, error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: redirectUrl,
        queryParams: {
          access_type: 'offline',
          prompt: 'select_account',
        },
      },
    });

    if (error) return { success: false, error: error.message };
    if (data?.url && typeof window !== 'undefined') {
      window.location.href = data.url;
    }
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Erreur de connexion Google' };
  }
};

export const connexionAvecGoogle = async (
  customRedirectUrl?: string
): Promise<{ success: boolean; error?: string }> => {
  try {
    if (Platform.OS === 'web') {
      return await seConnecterAvecGoogleWeb(customRedirectUrl);
    }

    if (Platform.OS === 'android') {
      GoogleSignin.configure({
        webClientId: GOOGLE_WEB_CLIENT_ID,
        scopes: ['email', 'profile'],
      });

      await GoogleSignin.hasPlayServices({ showPlayServicesUpdateDialog: true });
      const response = await GoogleSignin.signIn();

      if (response.type === 'cancelled') {
        return { success: false, error: 'Connexion annulée' };
      }

      let idToken: string | null = (response as any)?.data?.idToken || (response as any)?.idToken || null;
      if (!idToken) {
        try {
          const tokens = await GoogleSignin.getTokens();
          idToken = tokens?.idToken || null;
        } catch (_) {}
      }

      if (!idToken) {
        throw new Error('Jeton Google (idToken) manquant. Vérifiez la configuration Google OAuth.');
      }

      const { data: authData, error: authErr } = await supabase.auth.signInWithIdToken({
        provider: 'google',
        token: idToken,
      });

      if (authErr) throw authErr;
      if (authData?.user) {
        await synchroniserProfilGoogle(authData.user);
        return { success: true };
      }

      return { success: false, error: "Échec de l'authentification avec le compte Google." };
    }

    const redirectUrl = obtenirUrlRedirectionOAuth(customRedirectUrl);
    const { data, error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: redirectUrl,
        skipBrowserRedirect: true,
        queryParams: {
          access_type: 'offline',
          prompt: 'select_account',
        },
      },
    });

    if (error) throw error;
    if (!data?.url) {
      return { success: false, error: 'Impossible de préparer la session de connexion Google.' };
    }

    const authResult = await WebBrowser.openAuthSessionAsync(data.url, redirectUrl, {
      showInRecents: false,
      preferEphemeralSession: false,
      toolbarColor: '#6B1124',
      secondaryToolbarColor: '#6B1124',
      enableBarCollapsing: true,
      showTitle: false,
    });

    if (authResult.type === 'success' && authResult.url) {
      const params = extraireParamsDepuisUrl(authResult.url);
      if (params.access_token && params.refresh_token) {
        const { data: sessionData, error: sessionErr } = await supabase.auth.setSession({
          access_token: params.access_token,
          refresh_token: params.refresh_token,
        });
        if (!sessionErr && sessionData?.user) {
          await synchroniserProfilGoogle(sessionData.user);
          return { success: true };
        }
      } else if (params.code) {
        const { data: sessionData, error: codeErr } = await supabase.auth.exchangeCodeForSession(params.code);
        if (!codeErr && sessionData?.user) {
          await synchroniserProfilGoogle(sessionData.user);
          return { success: true };
        }
      }

      const success = await gererUrlRetourAuth(authResult.url);
      return { success };
    } else if (authResult.type === 'dismiss') {
      await new Promise((resolve) => setTimeout(resolve, 800));
      const { data: { session } } = await supabase.auth.getSession();
      if (session?.user) {
        await synchroniserProfilGoogle(session.user);
        return { success: true };
      }
      return { success: false, error: 'Connexion annulée ou fermée.' };
    } else if (authResult.type === 'cancel') {
      return { success: false, error: 'Connexion annulée' };
    }

    return { success: true };
  } catch (error: any) {
    if (
      error?.code === statusCodes?.SIGN_IN_CANCELLED ||
      error?.message?.includes('SIGN_IN_CANCELLED') ||
      error?.message?.toLowerCase().includes('cancel')
    ) {
      return { success: false, error: 'Connexion annulée' };
    }
    if (error?.code === statusCodes?.IN_PROGRESS) {
      return { success: false, error: 'Connexion Google déjà en cours...' };
    }
    if (error?.code === statusCodes?.PLAY_SERVICES_NOT_AVAILABLE) {
      return {
        success: false,
        error: 'Les services Google Play sont indisponibles ou obsolètes sur votre appareil.',
      };
    }

    const userMsg = error?.message?.toLowerCase().includes('network')
      ? 'Problème de connexion internet. Veuillez vérifier votre réseau.'
      : error?.message || 'Échec de la connexion avec Google. Veuillez réessayer.';
    return { success: false, error: userMsg };
  }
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

  if (Platform.OS === 'android') {
    return { fingerprint, deviceName: 'Téléphone Android', platform: 'android' };
  }
  if (Platform.OS === 'ios') {
    return { fingerprint, deviceName: 'iPhone / iPad', platform: 'ios' };
  }

  // Web : distinguer navigateur mobile vs ordinateur
  let isMobileWeb = false;
  let browserLabel = 'Navigateur Web';
  if (typeof navigator !== 'undefined' && navigator.userAgent) {
    const ua = navigator.userAgent;
    isMobileWeb = /Android|iPhone|iPad|iPod|Mobile/i.test(ua);
    if (/Edg\//i.test(ua)) browserLabel = 'Microsoft Edge';
    else if (/Chrome\//i.test(ua)) browserLabel = 'Google Chrome';
    else if (/Safari\//i.test(ua)) browserLabel = 'Safari';
    else if (/Firefox\//i.test(ua)) browserLabel = 'Firefox';
  }

  return {
    fingerprint,
    deviceName: isMobileWeb ? `${browserLabel} (Mobile)` : `${browserLabel} (Ordinateur)`,
    platform: isMobileWeb ? 'web_mobile' : 'web_desktop',
  };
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

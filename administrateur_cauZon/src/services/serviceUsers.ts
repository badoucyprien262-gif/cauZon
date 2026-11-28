import { supabase } from '../lib/supabase';
import type { ProfileRow, BanDuration } from '../types';

export const formatErrorMessage = (e: unknown): string => {
  if (!e) return 'Une erreur inconnue est survenue.';
  if (typeof e === 'string') return e;
  if (e instanceof Error && e.message) return e.message;
  if (typeof e === 'object') {
    const obj = e as Record<string, unknown>;
    if (obj.message && typeof obj.message === 'string') return obj.message;
    if (obj.error_description && typeof obj.error_description === 'string') return obj.error_description;
    if (obj.error && typeof obj.error === 'string') return obj.error;
    if (obj.details && typeof obj.details === 'string') return obj.details;
    try {
      return JSON.stringify(e, null, 2);
    } catch (_) {}
  }
  return String(e);
};

/**
 * Charge tous les profils utilisateurs enrichis par :
 * - leur abonnement VIP actif (`abonnements_etudiants`)
 * - leur nombre d'appareils synchronisés actifs (`user_devices`, max 2)
 */
export const fetchProfiles = async (): Promise<ProfileRow[]> => {
  const nowIso = new Date().toISOString();

  const [profsRes, vipsRes, devicesRes] = await Promise.allSettled([
    supabase
      .from('profiles')
      .select('id, username, nom_complet, email, avatar_url, role, library_quota_limit, is_banned, banned_until, ban_reason, est_actif, desactive_le, created_at, updated_at')
      .order('updated_at', { ascending: false }),
    supabase
      .from('abonnements_etudiants')
      .select('user_id, date_fin')
      .eq('statut', 'actif')
      .gt('date_fin', nowIso),
    supabase
      .from('user_devices')
      .select('user_id')
      .is('revoked_at', null),
  ]);

  const vipByUser = new Map<string, string>();
  if (vipsRes.status === 'fulfilled' && vipsRes.value.data) {
    vipsRes.value.data.forEach((a: { user_id: string; date_fin: string }) => {
      const existing = vipByUser.get(a.user_id);
      if (!existing || new Date(a.date_fin) > new Date(existing)) {
        vipByUser.set(a.user_id, a.date_fin);
      }
    });
  }

  const devicesCountByUser = new Map<string, number>();
  if (devicesRes.status === 'fulfilled' && devicesRes.value.data) {
    devicesRes.value.data.forEach((d: { user_id: string }) => {
      devicesCountByUser.set(d.user_id, (devicesCountByUser.get(d.user_id) || 0) + 1);
    });
  }

  if (profsRes.status !== 'fulfilled' || profsRes.value.error) {
    console.warn('Erreur lecture profiles :', profsRes.status === 'fulfilled' ? profsRes.value.error?.message : profsRes.reason);
    return [];
  }

  return (profsRes.value.data || []).map((p: Record<string, unknown>) => {
    const id = String(p.id);
    const email = (p.email as string) || null;
    const nomPropre =
      String(p.nom_complet || '').trim() ||
      String(p.username || '').trim() ||
      (email ? email.split('@')[0] : 'Étudiant cauZon');
    const vipExp = vipByUser.get(id) || null;

    return {
      id,
      username: nomPropre,
      nom_complet: nomPropre,
      email,
      avatar_url: (p.avatar_url as string) || null,
      role: (p.role as string) || 'lambda',
      library_quota_limit: Number(p.library_quota_limit ?? 21),
      active_devices_count: devicesCountByUser.get(id) || 0,
      is_banned: Boolean(p.is_banned),
      banned_until: (p.banned_until as string) || null,
      ban_reason: (p.ban_reason as string) || null,
      has_vip_pass: Boolean(vipExp),
      vip_expiration_date: vipExp,
      est_actif: p.est_actif !== false,
      desactive_le: (p.desactive_le as string) || null,
      created_at: (p.created_at as string) || (p.updated_at as string) || null,
      updated_at: (p.updated_at as string) || null,
    };
  });
};

/**
 * Suspension d'un utilisateur via RPC sécurisée `admin_set_user_ban`.
 */
export const banUser = async (
  userId: string,
  duration: BanDuration,
  reason: string
): Promise<void> => {
  if (!reason.trim()) throw new Error('Motif de suspension obligatoire.');
  const durations: Record<BanDuration, number> = {
    '1d': 1, '3d': 3, '7d': 7, '14d': 14, '30d': 30, 'permanent': 3650
  };
  const bannedUntil = new Date(Date.now() + durations[duration] * 24 * 3600 * 1000).toISOString();

  const { data, error } = await supabase.rpc('admin_set_user_ban', {
    p_target_user_id: userId,
    p_is_banned: true,
    p_banned_until: bannedUntil,
    p_ban_reason: reason.trim(),
  });

  if (error) throw new Error(error.message || 'Erreur lors de la suspension du compte.');
  const res = data as { success?: boolean; message?: string } | null;
  if (res && res.success === false) {
    throw new Error(res.message || 'Suspension refusée par le serveur.');
  }
};

/**
 * Levée de suspension via RPC sécurisée `admin_set_user_ban`.
 */
export const unbanUser = async (userId: string): Promise<void> => {
  const { data, error } = await supabase.rpc('admin_set_user_ban', {
    p_target_user_id: userId,
    p_is_banned: false,
    p_banned_until: null,
    p_ban_reason: null,
  });

  if (error) throw new Error(error.message || 'Erreur lors de la levée de suspension.');
  const res = data as { success?: boolean; message?: string } | null;
  if (res && res.success === false) {
    throw new Error(res.message || 'Débannissement refusé par le serveur.');
  }
};

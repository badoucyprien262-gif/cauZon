/**
 * Service sécurisé de gestion des avatars utilisateur / posteur.
 *
 * - Avatars prédéfinis ('avatar-1'..'avatar-8') : persistance immédiate via `upload-avatar`.
 * - Import d'image depuis l'appareil : contrôle taille max (2 Mo) puis inspection stricte
 *   des octets réels côté serveur (magic bytes + intégrité) avant publication persistante.
 */

import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import { supabase } from '../lib/supabase';

const UPLOAD_AVATAR_URL = `${process.env.EXPO_PUBLIC_SUPABASE_URL}/functions/v1/upload-avatar`;
const MAX_AVATAR_BYTES = 2 * 1024 * 1024; // 2 Mo

export interface AvatarUploadResult {
  success: boolean;
  avatarUrl?: string;
  message: string;
}

async function getAuthHeaders(isJson = true): Promise<Record<string, string> | null> {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session?.access_token) return null;
  const headers: Record<string, string> = {
    Authorization: `Bearer ${session.access_token}`,
    apikey: process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY || '',
  };
  if (isJson) headers['Content-Type'] = 'application/json';
  return headers;
}

export async function enregistrerAvatarPredefini(presetId: string): Promise<AvatarUploadResult> {
  try {
    const headers = await getAuthHeaders(true);
    if (!headers) {
      return { success: false, message: 'Connectez-vous pour enregistrer votre avatar.' };
    }

    const res = await fetch(UPLOAD_AVATAR_URL, {
      method: 'POST',
      headers,
      body: JSON.stringify({ presetId }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.success || !data?.avatarUrl) {
      return {
        success: false,
        message: data?.message || "Impossible d'enregistrer cet avatar pour le moment.",
      };
    }

    return {
      success: true,
      avatarUrl: data.avatarUrl,
      message: 'Avatar enregistré.',
    };
  } catch (_) {
    return {
      success: false,
      message: 'Connexion insuffisante pour enregistrer votre avatar. Réessayez.',
    };
  }
}

export async function televerserAvatarSecurise(params: {
  uri: string;
  base64?: string | null;
  fileSize?: number | null;
  webFile?: File | null;
}): Promise<AvatarUploadResult> {
  try {
    if (params.fileSize && params.fileSize > MAX_AVATAR_BYTES) {
      return {
        success: false,
        message: "L'image choisie est trop lourde (maximum 2 Mo).",
      };
    }

    const { data: { session } } = await supabase.auth.getSession();
    if (!session?.access_token) {
      return { success: false, message: 'Connectez-vous pour modifier votre photo de profil.' };
    }

    // 1. Si un File Web natif est disponible -> multipart/form-data direct
    if (Platform.OS === 'web' && params.webFile) {
      if (params.webFile.size > MAX_AVATAR_BYTES) {
        return { success: false, message: "L'image choisie est trop lourde (maximum 2 Mo)." };
      }
      const fd = new FormData();
      fd.append('file', params.webFile);
      const res = await fetch(UPLOAD_AVATAR_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${session.access_token}`,
          apikey: process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY || '',
        },
        body: fd,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success || !data?.avatarUrl) {
        return {
          success: false,
          message: data?.message || "Image refusée : format invalide ou fichier endommagé.",
        };
      }
      return { success: true, avatarUrl: data.avatarUrl, message: 'Photo de profil enregistrée.' };
    }

    // 2. Lecture en base64 (Android / iOS / Web data/blob URI)
    let b64 = params.base64 || '';
    if (!b64) {
      if (Platform.OS === 'web') {
        const resp = await fetch(params.uri);
        const blob = await resp.blob();
        if (blob.size > MAX_AVATAR_BYTES) {
          return { success: false, message: "L'image choisie est trop lourde (maximum 2 Mo)." };
        }
        const fd = new FormData();
        fd.append('file', blob, 'avatar');
        const res = await fetch(UPLOAD_AVATAR_URL, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${session.access_token}`,
            apikey: process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY || '',
          },
          body: fd,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data?.success || !data?.avatarUrl) {
          return {
            success: false,
            message: data?.message || "Image refusée : format invalide ou fichier endommagé.",
          };
        }
        return { success: true, avatarUrl: data.avatarUrl, message: 'Photo de profil enregistrée.' };
      } else {
        const info = await FileSystem.getInfoAsync(params.uri);
        if (info.exists && info.size && info.size > MAX_AVATAR_BYTES) {
          return { success: false, message: "L'image choisie est trop lourde (maximum 2 Mo)." };
        }
        b64 = await FileSystem.readAsStringAsync(params.uri, {
          encoding: FileSystem.EncodingType.Base64,
        });
      }
    }

    const headers = await getAuthHeaders(true);
    if (!headers) {
      return { success: false, message: 'Connectez-vous pour modifier votre photo de profil.' };
    }

    const res = await fetch(UPLOAD_AVATAR_URL, {
      method: 'POST',
      headers,
      body: JSON.stringify({ base64: b64 }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.success || !data?.avatarUrl) {
      return {
        success: false,
        message: data?.message || "Image refusée : format invalide ou fichier endommagé.",
      };
    }

    return {
      success: true,
      avatarUrl: data.avatarUrl,
      message: 'Photo de profil enregistrée.',
    };
  } catch (_) {
    return {
      success: false,
      message: "Connexion insuffisante pour enregistrer l'image. Réessayez.",
    };
  }
}

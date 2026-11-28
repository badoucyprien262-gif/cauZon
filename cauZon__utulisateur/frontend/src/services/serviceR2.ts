/**
 * Service de lecture et d'envoi sécurisé des documents privés cauZon.
 *
 * - Transmet l'empreinte de l'appareil (`x-device-fingerprint`) pour appliquer
 *   la limite stricte de 2 appareils actifs.
 * - Si un appareil légitime (1er ou 2e) tente une lecture avant la fin de
 *   l'enregistrement initial (`DEVICE_NOT_ACTIVE`), déclenche automatiquement
 *   une vérification d'appareil et réessaie une fois de façon transparente.
 */

import { supabase } from '../lib/supabase';

const R2_SIGNED_URL_FUNCTION = `${process.env.EXPO_PUBLIC_SUPABASE_URL}/functions/v1/r2-signed-url`;

const urlCache = new Map<string, { url: string; accessLevel: 'full' | 'preview'; freePages?: number | null; expiresAt: number }>();
const CACHE_TTL_MS = 10 * 60 * 1000;

export interface R2ReadResult {
  success: boolean;
  signedUrl?: string;
  accessLevel?: 'full' | 'preview';
  freePages?: number | null;
  fileKey?: string;
  expiresAt?: string;
  code?: string;
  error?: string;
}

export interface R2UploadPresignResult {
  success: boolean;
  uploadUrl?: string;
  fileKey?: string;
  expiresAt?: string;
  code?: string;
  error?: string;
}

async function getAuthAndDeviceHeaders(): Promise<Record<string, string>> {
  const { data: { session } } = await supabase.auth.getSession();
  const anonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY || '';
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    apikey: anonKey,
  };
  if (session?.access_token) {
    headers['Authorization'] = `Bearer ${session.access_token}`;
  } else if (anonKey) {
    headers['Authorization'] = `Bearer ${anonKey}`;
  }

  try {
    const { getDeviceId } = await import('./serviceDocument');
    const fp = await getDeviceId();
    if (fp) headers['x-device-fingerprint'] = fp;
  } catch (_) {}

  return headers;
}

async function tenterEnregistrementAppareilSilencieux(): Promise<boolean> {
  try {
    const { enregistrerOuVerifierAppareil } = await import('./serviceAuth');
    const check = await enregistrerOuVerifierAppareil();
    return Boolean(check.allowed);
  } catch (_) {
    return false;
  }
}

export async function obtenirAccesLectureR2(params: {
  fileKey?: string;
  documentId?: string;
  libraryItemId?: string;
  forceRefresh?: boolean;
  _retryAfterDeviceRegister?: boolean;
}): Promise<R2ReadResult> {
  const cleanKey = (params.fileKey || '').replace(/^\/+/, '');
  const cacheKey = params.libraryItemId
    ? `item:${params.libraryItemId}`
    : params.documentId
    ? `doc:${params.documentId}`
    : `key:${cleanKey}`;

  if (!params.forceRefresh) {
    const cached = urlCache.get(cacheKey);
    if (cached && Date.now() < cached.expiresAt) {
      return {
        success: true,
        signedUrl: cached.url,
        accessLevel: cached.accessLevel,
        freePages: cached.freePages,
        fileKey: cleanKey,
      };
    }
  }

  try {
    const headers = await getAuthAndDeviceHeaders();
    const response = await fetch(R2_SIGNED_URL_FUNCTION, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        action: 'read',
        fileKey: cleanKey || undefined,
        documentId: params.documentId || undefined,
        libraryItemId: params.libraryItemId || undefined,
      }),
    });

    const data = (await response.json().catch(() => ({}))) as R2ReadResult;
    if (!response.ok || !data?.success || !data?.signedUrl) {
      // Si l'appareil n'était pas encore enregistré lors du démarrage, tenter une seule fois
      if (data?.code === 'DEVICE_NOT_ACTIVE' && !params._retryAfterDeviceRegister) {
        const registered = await tenterEnregistrementAppareilSilencieux();
        if (registered) {
          return obtenirAccesLectureR2({ ...params, forceRefresh: true, _retryAfterDeviceRegister: true });
        }
      }
      return {
        success: false,
        code: data?.code || `HTTP_${response.status}`,
        error: data?.error || "Impossible d'ouvrir ce document pour le moment. Vérifiez votre connexion.",
      };
    }

    const ttlMs = data.accessLevel === 'preview' ? 4 * 60 * 1000 : CACHE_TTL_MS;
    urlCache.set(cacheKey, {
      url: data.signedUrl,
      accessLevel: data.accessLevel || 'full',
      freePages: data.freePages,
      expiresAt: Date.now() + ttlMs,
    });

    return data;
  } catch (_) {
    return {
      success: false,
      code: 'NETWORK_ERROR',
      error: 'Connexion insuffisante pour ouvrir ce document. Réessayez dès que votre réseau sera stable.',
    };
  }
}

export async function obtenirUrlPresigneeR2(
  fileKey: string,
  _ttlSeconds: number = 900,
  documentId?: string,
  libraryItemId?: string
): Promise<string | null> {
  const res = await obtenirAccesLectureR2({ fileKey, documentId, libraryItemId });
  return res.success && res.signedUrl ? res.signedUrl : null;
}

export async function demanderUrlUploadR2(params: {
  purpose: 'poster_document' | 'personal_import' | 'admin_document';
  fileName: string;
  fileSizeBytes: number;
  _retryAfterDeviceRegister?: boolean;
}): Promise<R2UploadPresignResult> {
  try {
    const headers = await getAuthAndDeviceHeaders();
    const response = await fetch(R2_SIGNED_URL_FUNCTION, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        action: 'upload',
        purpose: params.purpose,
        fileName: params.fileName,
        fileSizeBytes: params.fileSizeBytes,
      }),
    });

    const data = (await response.json().catch(() => ({}))) as R2UploadPresignResult;
    if (!response.ok || !data?.success || !data?.uploadUrl || !data?.fileKey) {
      if (data?.code === 'DEVICE_NOT_ACTIVE' && !params._retryAfterDeviceRegister) {
        const registered = await tenterEnregistrementAppareilSilencieux();
        if (registered) {
          return demanderUrlUploadR2({ ...params, _retryAfterDeviceRegister: true });
        }
      }
      return {
        success: false,
        code: data?.code || `HTTP_${response.status}`,
        error: data?.error || "Impossible d'envoyer ce document pour le moment.",
      };
    }

    return data;
  } catch (_) {
    return {
      success: false,
      code: 'NETWORK_ERROR',
      error: 'Connexion insuffisante pour envoyer ce document. Réessayez dès que votre réseau sera stable.',
    };
  }
}

export async function televerserBinaireVersR2(
  uploadUrl: string,
  body: Blob | Uint8Array | ArrayBuffer
): Promise<{ success: boolean; error?: string }> {
  try {
    const res = await fetch(uploadUrl, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/pdf',
      },
      body: body as any,
    });

    if (!res.ok) {
      return {
        success: false,
        error: "L'envoi du document n'a pas pu aboutir. Vérifiez votre connexion et réessayez.",
      };
    }

    return { success: true };
  } catch (_) {
    return {
      success: false,
      error: 'Connexion interrompue pendant l’envoi du document. Réessayez dès que votre réseau sera stable.',
    };
  }
}

export async function resoudreUrlDocumentR2(document: {
  file_key?: string;
  file_path?: string;
  cloud_path?: string;
  local_uri?: string;
  id?: string;
  library_item_id?: string;
  est_importe?: boolean;
}): Promise<string | null> {
  if (document.local_uri) {
    return document.local_uri;
  }

  const key = document.file_key || document.file_path || document.cloud_path;
  if (key || document.library_item_id) {
    const res = await obtenirAccesLectureR2({
      fileKey: key,
      documentId: document.est_importe ? undefined : document.id,
      libraryItemId: document.est_importe ? (document.library_item_id || document.id) : undefined,
    });
    if (res.success && res.signedUrl) return res.signedUrl;
  }

  return null;
}

export function invaliderCacheR2(fileKey: string): void {
  const cleanKey = fileKey.replace(/^\/+/, '');
  urlCache.delete(`key:${cleanKey}`);
}

export function viderCacheR2(): void {
  urlCache.clear();
}

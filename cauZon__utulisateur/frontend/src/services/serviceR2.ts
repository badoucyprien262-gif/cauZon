/**
 * Service de lecture et d'envoi sécurisé des documents privés cauZon.
 *
 * - Transmet l'empreinte de l'appareil (`x-device-fingerprint`) pour appliquer
 *   la limite stricte de 2 appareils actifs.
 * - Cloisonne le cache mémoire d'URLs signées par identifiant utilisateur (`userId`).
 * - Supporte la vérification serveur post-upload (`verify_upload`) et les aperçus
 *   tronqués (`document_preview`) afin de ne jamais exposer un PDF complet aux visiteurs.
 */

import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import { supabase } from '../lib/supabase';

const R2_SIGNED_URL_FUNCTION = `${process.env.EXPO_PUBLIC_SUPABASE_URL}/functions/v1/r2-signed-url`;

const urlCache = new Map<
  string,
  {
    url: string;
    accessLevel: 'full' | 'preview';
    isPreviewTruncated?: boolean;
    freePages?: number | null;
    expiresAt: number;
  }
>();
const CACHE_TTL_MS = 10 * 60 * 1000;

export interface R2ReadResult {
  success: boolean;
  signedUrl?: string;
  accessLevel?: 'full' | 'preview';
  isPreviewTruncated?: boolean;
  freePages?: number | null;
  fileKey?: string;
  expiresAt?: string;
  serverTimeIso?: string;
  code?: string;
  error?: string;
}

export interface R2UploadPresignResult {
  success: boolean;
  uploadUrl?: string;
  fileKey?: string;
  expiresAt?: string;
  serverTimeIso?: string;
  code?: string;
  error?: string;
}

export interface R2VerifyUploadResult {
  success: boolean;
  fileKey?: string;
  sizeBytes?: number;
  tailleMo?: number;
  serverTimeIso?: string;
  code?: string;
  error?: string;
}

async function getAuthAndDeviceHeaders(): Promise<{ headers: Record<string, string>; userId: string }> {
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

  return { headers, userId: session?.user?.id || 'anon' };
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

  try {
    const { headers, userId } = await getAuthAndDeviceHeaders();
    const baseKey = params.libraryItemId
      ? `item:${params.libraryItemId}`
      : params.documentId
        ? `doc:${params.documentId}`
        : `key:${cleanKey}`;
    const cacheKey = `${userId}:${baseKey}`;

    if (!params.forceRefresh) {
      const cached = urlCache.get(cacheKey);
      if (cached && Date.now() < cached.expiresAt) {
        return {
          success: true,
          signedUrl: cached.url,
          accessLevel: cached.accessLevel,
          isPreviewTruncated: cached.isPreviewTruncated,
          freePages: cached.freePages,
          fileKey: cleanKey,
        };
      }
    }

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

    if (data.serverTimeIso) {
      import('./gestionnaireCachePdf')
        .then((m) => m.enregistrerHorodatageServeurFiable(data.serverTimeIso!))
        .catch(() => {});
    }

    const ttlMs = data.accessLevel === 'preview' ? 4 * 60 * 1000 : CACHE_TTL_MS;
    urlCache.set(cacheKey, {
      url: data.signedUrl,
      accessLevel: data.accessLevel || 'full',
      isPreviewTruncated: data.isPreviewTruncated,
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
  purpose: 'poster_document' | 'document_preview' | 'personal_import' | 'admin_document';
  fileName: string;
  fileSizeBytes: number;
  _retryAfterDeviceRegister?: boolean;
}): Promise<R2UploadPresignResult> {
  try {
    const { headers } = await getAuthAndDeviceHeaders();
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

export async function verifierUploadR2(fileKey: string): Promise<R2VerifyUploadResult> {
  try {
    const { headers } = await getAuthAndDeviceHeaders();
    const response = await fetch(R2_SIGNED_URL_FUNCTION, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        action: 'verify_upload',
        fileKey,
      }),
    });

    const data = (await response.json().catch(() => ({}))) as R2VerifyUploadResult;
    if (!response.ok || !data?.success) {
      return {
        success: false,
        code: data?.code || `HTTP_${response.status}`,
        error: data?.error || 'Le fichier téléversé n’a pas pu être validé côté serveur.',
      };
    }

    return data;
  } catch (_) {
    return {
      success: false,
      code: 'NETWORK_ERROR',
      error: 'Connexion insuffisante pendant la validation du fichier.',
    };
  }
}

const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function uint8ArrayToBase64(bytes: Uint8Array): string {
  let out = '';
  const len = bytes.length;
  for (let i = 0; i < len; i += 3) {
    const a = bytes[i];
    const b = i + 1 < len ? bytes[i + 1] : 0;
    const c = i + 2 < len ? bytes[i + 2] : 0;
    const triple = (a << 16) | (b << 8) | c;
    out += B64_CHARS[(triple >> 18) & 63];
    out += B64_CHARS[(triple >> 12) & 63];
    out += i + 1 < len ? B64_CHARS[(triple >> 6) & 63] : '=';
    out += i + 2 < len ? B64_CHARS[triple & 63] : '=';
  }
  return out;
}

/**
 * Envoie un fichier local natif (Android/iOS) vers une URL PUT pré-signée R2
 * en binaire natif via `FileSystem.uploadAsync` (évite tout bug OkHttp / Uint8Array
 * et limite la consommation RAM sur les gros PDF jusqu'à 100 Mo).
 * Copie préalablement toute URI `content://` ou contenant des espaces dans le cache local
 * et effectue 1 nouvelle tentative automatique en cas de coupure transitoire.
 */
export async function televerserFichierVersR2(
  uploadUrl: string,
  localFileUri: string,
  contentType: string = 'application/pdf'
): Promise<{ success: boolean; code?: string; error?: string }> {
  let uriToUpload = localFileUri;
  let copiedTempPath: string | null = null;

  try {
    const needsSafeCopy =
      uriToUpload.startsWith('content://') || /[\s#?%()[\]]/.test(uriToUpload);
    if (needsSafeCopy) {
      const baseDir = FileSystem.cacheDirectory || FileSystem.documentDirectory || '';
      if (baseDir) {
        copiedTempPath = `${baseDir}cauzon_upload_safe_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.pdf`;
        await FileSystem.copyAsync({ from: uriToUpload, to: copiedTempPath });
        uriToUpload = copiedTempPath;
      }
    }

    let lastStatus = 0;
    let lastErrMsg = '';

    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const uploadResult = await FileSystem.uploadAsync(uploadUrl, uriToUpload, {
          httpMethod: 'PUT',
          uploadType: FileSystem.FileSystemUploadType.BINARY_CONTENT,
          headers: {
            'Content-Type': contentType,
          },
        });
        if (uploadResult.status >= 200 && uploadResult.status < 300) {
          return { success: true };
        }
        lastStatus = uploadResult.status;
        // Ne pas réessayer sur rejet définitif 4xx (ex. 400 / 403 signature)
        if (uploadResult.status >= 400 && uploadResult.status < 500) {
          break;
        }
      } catch (err: any) {
        lastErrMsg = err?.message || String(err || '');
        if (__DEV__) console.warn(`[serviceR2] uploadAsync tentative ${attempt + 1} échouée :`, lastErrMsg);
      }

      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 1200));
      }
    }

    if (lastStatus > 0) {
      return {
        success: false,
        code: `HTTP_${lastStatus}`,
        error:
          lastStatus === 403
            ? "L'autorisation d'envoi sécurisé a expiré. Veuillez réessayer la publication."
            : `L'envoi du document n'a pas pu aboutir (HTTP ${lastStatus}). Réessayez dans quelques instants.`,
      };
    }

    return {
      success: false,
      code: 'NATIVE_UPLOAD_ERROR',
      error:
        "Impossible d'envoyer le fichier vers le stockage sécurisé. Vérifiez votre connexion Internet et réessayez.",
    };
  } catch (err: any) {
    if (__DEV__) console.warn('[serviceR2] Préparation upload natif échouée :', err?.message || err);
    return {
      success: false,
      code: 'NATIVE_FILE_PREP_ERROR',
      error: 'Impossible de lire le fichier PDF sélectionné sur cet appareil. Essayez de le sélectionner à nouveau.',
    };
  } finally {
    if (copiedTempPath) {
      FileSystem.deleteAsync(copiedTempPath, { idempotent: true }).catch(() => {});
    }
  }
}

const MAX_WEB_PROXY_UPLOAD_BYTES = 18 * 1024 * 1024;

function extraireFileKeyDepuisUploadUrl(uploadUrl: string): string {
  try {
    const parsed = new URL(uploadUrl);
    const segments = parsed.pathname.replace(/^\/+/, '').split('/').filter(Boolean);
    if (segments.length >= 2) {
      return decodeURIComponent(segments.slice(1).join('/'));
    }
  } catch (_) {}
  return '';
}

function obtenirTailleBodyOctets(body: Blob | Uint8Array | ArrayBuffer): number {
  if (typeof Blob !== 'undefined' && body instanceof Blob) return body.size;
  if (body instanceof Uint8Array) return body.byteLength;
  if (body instanceof ArrayBuffer) return body.byteLength;
  return 0;
}

/**
 * Repli serveur-à-serveur via `r2-signed-url` (`action: 'proxy_upload'`) pour Web/PWA
 * lorsque le navigateur bloque le PUT direct vers Cloudflare R2 (CORS / réseau filtré).
 * Limité aux PDF <= 18 Mo ; les gros fichiers jusqu'à 100 Mo passent par PUT direct R2.
 */
async function televerserViaProxyR2(
  fileKey: string,
  body: Blob | Uint8Array | ArrayBuffer,
  contentType: string = 'application/pdf'
): Promise<{ success: boolean; code?: string; error?: string }> {
  try {
    const { headers } = await getAuthAndDeviceHeaders();
    const proxyHeaders: Record<string, string> = {};
    if (headers['Authorization']) proxyHeaders['Authorization'] = headers['Authorization'];
    if (headers['apikey']) proxyHeaders['apikey'] = headers['apikey'];
    if (headers['x-device-fingerprint']) proxyHeaders['x-device-fingerprint'] = headers['x-device-fingerprint'];

    const blob =
      typeof Blob !== 'undefined' && body instanceof Blob
        ? body
        : new Blob([body as any], { type: contentType });

    const fd = new FormData();
    fd.append('action', 'proxy_upload');
    fd.append('fileKey', fileKey);
    fd.append('contentType', contentType);
    fd.append('file', blob, fileKey.split('/').pop() || 'document.pdf');

    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timeoutId = controller ? setTimeout(() => controller.abort(), 120000) : null;
    try {
      const res = await fetch(R2_SIGNED_URL_FUNCTION, {
        method: 'POST',
        headers: proxyHeaders,
        body: fd,
        signal: controller?.signal,
      });
      if (timeoutId) clearTimeout(timeoutId);
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success) {
        return {
          success: false,
          code: data?.code || `PROXY_HTTP_${res.status}`,
          error: data?.error || "L'envoi sécurisé du document n'a pas pu aboutir.",
        };
      }
      return { success: true };
    } catch (err: any) {
      if (timeoutId) clearTimeout(timeoutId);
      return {
        success: false,
        code: err?.name === 'AbortError' ? 'PROXY_TIMEOUT' : 'PROXY_NETWORK_ERROR',
        error: "Connexion interrompue pendant l'envoi sécurisé du document.",
      };
    }
  } catch (_) {
    return {
      success: false,
      code: 'PROXY_ERROR',
      error: "Impossible de finaliser l'envoi sécurisé du document.",
    };
  }
}

export async function televerserBinaireVersR2(
  uploadUrl: string,
  body: Blob | Uint8Array | ArrayBuffer,
  options?: { localFileUri?: string; contentType?: string; fileKey?: string }
): Promise<{ success: boolean; code?: string; error?: string }> {
  const contentType = options?.contentType || 'application/pdf';

  if (Platform.OS !== 'web') {
    if (options?.localFileUri) {
      return televerserFichierVersR2(uploadUrl, options.localFileUri, contentType);
    }

    let tempPath: string | null = null;
    try {
      const bytes =
        body instanceof Uint8Array
          ? body
          : body instanceof ArrayBuffer
            ? new Uint8Array(body)
            : null;

      if (bytes) {
        const baseDir = FileSystem.cacheDirectory || FileSystem.documentDirectory || '';
        tempPath = `${baseDir}cauzon_r2_put_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.pdf`;
        await FileSystem.writeAsStringAsync(tempPath, uint8ArrayToBase64(bytes), {
          encoding: FileSystem.EncodingType.Base64,
        });
        return await televerserFichierVersR2(uploadUrl, tempPath, contentType);
      }
    } catch (_) {
      return {
        success: false,
        code: 'NATIVE_TEMP_WRITE_ERROR',
        error: 'Impossible de préparer le fichier local pour le téléversement sécurisé.',
      };
    } finally {
      if (tempPath) {
        FileSystem.deleteAsync(tempPath, { idempotent: true }).catch(() => {});
      }
    }
  }

  let lastStatus = 0;
  let lastErr: any = null;

  for (let attempt = 0; attempt < 2; attempt++) {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timeoutId = controller ? setTimeout(() => controller.abort(), 180000) : null;
    try {
      const res = await fetch(uploadUrl, {
        method: 'PUT',
        mode: 'cors',
        headers: {
          'Content-Type': contentType,
        },
        body: body as any,
        signal: controller?.signal,
      });

      if (timeoutId) clearTimeout(timeoutId);

      if (res.ok) {
        return { success: true };
      }

      lastStatus = res.status;
      if (res.status >= 400 && res.status < 500) {
        break;
      }
    } catch (err: any) {
      if (timeoutId) clearTimeout(timeoutId);
      lastErr = err;
      try {
        const u = new URL(uploadUrl);
        const bucketSeg = u.pathname.replace(/^\/+/, '').split('/')[0] || '';
        console.warn(`[serviceR2] PUT direct échoué (${u.origin}/${bucketSeg}, essai ${attempt + 1}) :`, err?.message || err);
      } catch (_) {}
    }

    if (attempt === 0) {
      await new Promise((r) => setTimeout(r, 900));
    }
  }

  const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
  const isAbort = lastErr?.name === 'AbortError';

  // Filet de secours automatique Web/PWA : si le navigateur bloque le PUT direct R2 (CORS/réseau filtré)
  // et que le fichier fait <= 18 Mo, basculer silencieusement sur l'upload serveur-à-serveur `proxy_upload`.
  if (!isOffline && !isAbort && lastStatus === 0) {
    const resolvedKey = options?.fileKey || extraireFileKeyDepuisUploadUrl(uploadUrl);
    const bodySize = obtenirTailleBodyOctets(body);
    if (resolvedKey && bodySize > 0 && bodySize <= MAX_WEB_PROXY_UPLOAD_BYTES) {
      const proxyRes = await televerserViaProxyR2(resolvedKey, body, contentType);
      if (proxyRes.success) {
        return { success: true };
      }
    }
  }

  if (lastStatus > 0) {
    return {
      success: false,
      code: `HTTP_${lastStatus}`,
      error:
        lastStatus === 403
          ? "L'autorisation d'envoi sécurisé a expiré. Veuillez réessayer la publication."
          : `L'envoi du document n'a pas pu aboutir (HTTP ${lastStatus}). Réessayez dans quelques instants.`,
    };
  }

  return {
    success: false,
    code: isOffline ? 'OFFLINE' : isAbort ? 'TIMEOUT' : 'CORS_OR_NETWORK',
    error: isOffline
      ? 'Vous semblez hors-ligne. Reconnectez-vous à Internet puis relancez la publication.'
      : isAbort
        ? "L'envoi du PDF a pris trop de temps. Essayez avec un réseau plus stable."
        : "Impossible de joindre le stockage sécurisé pour envoyer ce PDF (blocage navigateur/CORS ou coupure réseau). Vérifiez la règle CORS du stockage R2 ou réessayez.",
  };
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
  for (const k of Array.from(urlCache.keys())) {
    if (k.endsWith(`:key:${cleanKey}`)) {
      urlCache.delete(k);
    }
  }
}

export function viderCacheR2(): void {
  urlCache.clear();
}

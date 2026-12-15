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
  proxyUploadSupported?: boolean;
  proxyMaxBytes?: number;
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

async function fetchR2AvecTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = 12000
): Promise<Response> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    return await fetch(url, {
      ...init,
      ...(controller ? { signal: controller.signal } : {}),
    });
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function getAuthAndDeviceHeaders(): Promise<{ headers: Record<string, string>; userId: string }> {
  const sessionRes = await Promise.race([
    supabase.auth.getSession(),
    new Promise<{ data: { session: null } }>((resolve) =>
      setTimeout(() => resolve({ data: { session: null } }), 2500)
    ),
  ]).catch(() => ({ data: { session: null } }));
  const session = sessionRes?.data?.session;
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

    const response = await fetchR2AvecTimeout(
      R2_SIGNED_URL_FUNCTION,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          action: 'read',
          fileKey: cleanKey || undefined,
          documentId: params.documentId || undefined,
          libraryItemId: params.libraryItemId || undefined,
        }),
      },
      12000
    );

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
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      return {
        success: false,
        code: 'TIMEOUT',
        error: 'Le serveur met trop de temps à préparer ce document. Appuyez sur Réessayer.',
      };
    }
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
 * Repli serveur-à-serveur via `r2-signed-url` (`proxy_upload`) pour Web/PWA
 * lorsque le navigateur bloque le PUT direct vers Cloudflare R2 (CORS / réseau filtré).
 * - Si `useRawBinary` est vrai (Edge Function à jour), envoie le PDF en binaire brut
 *   sans surcoût RAM `FormData`.
 * - Sinon, utilise `multipart/form-data` pour rester compatible avec l'ancienne version.
 */
async function televerserViaProxyR2(
  fileKey: string,
  body: Blob | Uint8Array | ArrayBuffer,
  contentType: string = 'application/pdf',
  useRawBinary: boolean = false,
  _retryAfterDeviceRegister: boolean = false
): Promise<{ success: boolean; status?: number; code?: string; error?: string; rawEdgeError?: string }> {
  try {
    const { headers } = await getAuthAndDeviceHeaders();
    const proxyHeaders: Record<string, string> = {};
    if (headers['Authorization']) proxyHeaders['Authorization'] = headers['Authorization'];
    if (headers['apikey']) proxyHeaders['apikey'] = headers['apikey'];
    if (headers['x-device-fingerprint']) proxyHeaders['x-device-fingerprint'] = headers['x-device-fingerprint'];

    let requestBody: any;
    if (useRawBinary) {
      proxyHeaders['Content-Type'] = contentType;
      proxyHeaders['x-cauzon-action'] = 'proxy_upload';
      proxyHeaders['x-cauzon-file-key'] = encodeURIComponent(fileKey);
      requestBody = body;
    } else {
      const blob =
        typeof Blob !== 'undefined' && body instanceof Blob
          ? body
          : new Blob([body as any], { type: contentType });
      const fd = new FormData();
      fd.append('action', 'proxy_upload');
      fd.append('fileKey', fileKey);
      fd.append('contentType', contentType);
      fd.append('file', blob, fileKey.split('/').pop() || 'document.pdf');
      requestBody = fd;
    }

    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timeoutId = controller ? setTimeout(() => controller.abort(), 120000) : null;
    try {
      const res = await fetch(R2_SIGNED_URL_FUNCTION, {
        method: 'POST',
        headers: proxyHeaders,
        body: requestBody,
        signal: controller?.signal,
      });
      if (timeoutId) clearTimeout(timeoutId);
      const data = (await res.json().catch(() => ({}))) as {
        success?: boolean;
        code?: string;
        stage?: string;
        detail?: string;
        error?: string;
        r2Status?: number;
      };

      if (!res.ok || !data?.success) {
        if (data?.code === 'DEVICE_NOT_ACTIVE' && !_retryAfterDeviceRegister) {
          const registered = await tenterEnregistrementAppareilSilencieux();
          if (registered) {
            return televerserViaProxyR2(fileKey, body, contentType, useRawBinary, true);
          }
        }
        const detailServeur = data?.error || `Erreur serveur HTTP ${res.status}`;
        const codeServeur = data?.code || `PROXY_HTTP_${res.status}`;
        const stageInfo = data?.stage ? `, étape ${data.stage}` : '';
        const extraDetail =
          data?.detail && !detailServeur.includes(data.detail) ? ` — ${data.detail}` : '';
        return {
          success: false,
          status: res.status,
          code: codeServeur,
          rawEdgeError: data?.error,
          error:
            res.status === 502 && data?.r2Status
              ? `${detailServeur} (code ${codeServeur}${stageInfo}).`
              : `${detailServeur}${extraDetail} (${codeServeur}${stageInfo}, HTTP ${res.status}).`,
        };
      }
      return { success: true, status: res.status };
    } catch (err: any) {
      if (timeoutId) clearTimeout(timeoutId);
      const isAbort = err?.name === 'AbortError';
      return {
        success: false,
        status: 0,
        code: isAbort ? 'PROXY_TIMEOUT' : 'PROXY_NETWORK_ERROR',
        error: isAbort
          ? "L'envoi via le relais sécurisé a expiré (délai dépassé). Réessayez avec une connexion plus stable."
          : `Le relais d'envoi sécurisé (r2-signed-url) est injoignable (${err?.message || 'coupure réseau ou rejet préflight'}).`,
      };
    }
  } catch (err: any) {
    return {
      success: false,
      status: 0,
      code: 'PROXY_ERROR',
      error: `Impossible de préparer l'envoi sécurisé du document (${err?.message || 'erreur interne'}).`,
    };
  }
}

export async function televerserBinaireVersR2(
  uploadUrl: string,
  body: Blob | Uint8Array | ArrayBuffer,
  options?: {
    localFileUri?: string;
    contentType?: string;
    fileKey?: string;
    proxyUploadSupported?: boolean;
    proxyMaxBytes?: number;
  }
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
  let r2OriginForLog = '';
  let r2BucketForLog = '';
  try {
    const parsedUrl = new URL(uploadUrl);
    r2OriginForLog = parsedUrl.origin;
    r2BucketForLog = parsedUrl.pathname.replace(/^\/+/, '').split('/')[0] || '';
  } catch (_) {}

  for (let attempt = 0; attempt < 2; attempt++) {
    const attemptStart = Date.now();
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
      const elapsedMs = Date.now() - attemptStart;
      console.warn(
        `[serviceR2] PUT direct échoué (${r2OriginForLog}/${r2BucketForLog}, essai ${attempt + 1}, ${elapsedMs}ms) :`,
        err?.message || err
      );
      // Un rejet CORS/preflight échoue quasi instantanément (< 2.5s) : inutile de réessayer un 2e PUT identique,
      // basculer immédiatement sur le relais serveur `proxy_upload`.
      const isOnlineNow = typeof navigator === 'undefined' || navigator.onLine !== false;
      if (attempt === 0 && isOnlineNow && err?.name !== 'AbortError' && elapsedMs < 2500) {
        break;
      }
    }

    if (attempt === 0) {
      await new Promise((r) => setTimeout(r, 900));
    }
  }

  const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
  const isAbort = lastErr?.name === 'AbortError';

  // Filet de secours automatique Web/PWA : si le navigateur bloque le PUT direct R2 (CORS/réseau filtré),
  // basculer sur l'upload serveur-à-serveur `proxy_upload` et remonter son diagnostic exact en cas d'échec.
  if (!isOffline && !isAbort && lastStatus === 0) {
    const resolvedKey = (options?.fileKey || extraireFileKeyDepuisUploadUrl(uploadUrl)).replace(/^\/+/, '');
    const bodySize = obtenirTailleBodyOctets(body);
    const maxProxyBytes = options?.proxyMaxBytes || MAX_WEB_PROXY_UPLOAD_BYTES;

    if (bodySize > maxProxyBytes) {
      const tailleMo = (bodySize / (1024 * 1024)).toFixed(1);
      const maxMo = Math.round(maxProxyBytes / (1024 * 1024));
      return {
        success: false,
        code: 'CORS_FILE_TOO_LARGE_FOR_PROXY',
        error: `Envoi direct vers R2 bloqué par le navigateur (CORS/réseau) et ce PDF (${tailleMo} Mo) dépasse la limite du relais serveur (${maxMo} Mo). Vérifiez la règle CORS du bucket R2 (${r2BucketForLog || 'privé'}).`,
      };
    }

    if (resolvedKey && bodySize > 0) {
      const useRawBinary = options?.proxyUploadSupported === true;
      const proxyRes = await televerserViaProxyR2(resolvedKey, body, contentType, useRawBinary);
      if (proxyRes.success) {
        return { success: true };
      }

      console.warn('[serviceR2] Repli proxy_upload échoué :', {
        origin: r2OriginForLog,
        bucket: r2BucketForLog,
        fileKey: resolvedKey,
        bodySize,
        useRawBinary,
        status: proxyRes.status,
        code: proxyRes.code,
        error: proxyRes.error,
      });

      // Ancienne version de `r2-signed-url` encore déployée (ne connaît pas `proxy_upload` → répond 400 "Document introuvable.")
      if (
        proxyRes.status === 400 &&
        (!proxyRes.code || proxyRes.code === 'PROXY_HTTP_400') &&
        /document introuvable/i.test(proxyRes.rawEdgeError || '')
      ) {
        return {
          success: false,
          code: 'PROXY_NOT_DEPLOYED_AND_CORS_BLOCKED',
          error:
            "Le navigateur bloque l'envoi direct vers R2 (CORS) et le relais serveur `r2-signed-url` n'est pas encore à jour sur Supabase (HTTP 400). Redéployez `r2-signed-url` ou vérifiez la règle CORS du bucket R2.",
        };
      }

      return {
        success: false,
        code: proxyRes.code || 'PROXY_UPLOAD_FAILED',
        error:
          proxyRes.error ||
          "L'envoi sécurisé via le relais serveur a échoué après blocage CORS/réseau sur R2.",
      };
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

// ==============================================================================
// 📚 cauZon — Service de Publication de Documents par les Créateurs / Posteurs
// - Choix obligatoire : Commercial (+50 FCFA) vs Bénévole (0 FCFA, 100 % cauZon)
// - Règles strictes : PDF <= 100 Mo, >= 2 pages, pages_gratuites >= 1 et < nombre_pages
// - Compression non destructive pdf-lib (useObjectStreams: true + garde anti-alourdissement)
// - Version unique principale sur R2 privé + mini-extrait tronqué (`preview_file_key`)
// - Couvertures <= 5 Mo validées côté serveur via Edge Function `upload-cover` (R2 public)
// ==============================================================================

import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import { supabase } from '../lib/supabase';
import {
  TAILLE_MAX_PDF_MO,
  TAILLE_MAX_COUVERTURE_MO,
  MIN_PAGES_PDF,
  type NaturePublication,
} from './serviceEspacePosteur';
import {
  demanderUrlUploadR2,
  televerserBinaireVersR2,
  verifierUploadR2,
} from './serviceR2';
import { invaliderCacheAccueil } from './serviceDocument';
import { verifierConnexionReseauRapide } from './serviceReseau';
import { prechaufferCouverture } from './gestionnaireCacheCouvertures';

export const MAX_COVER_BYTES = TAILLE_MAX_COUVERTURE_MO * 1024 * 1024;
// Au-delà de 35 Mo sur mobile natif, évite de charger tout le PDF en Base64 JS (évite les OOM Android)
const MAX_NATIVE_JS_PARSE_BYTES = 35 * 1024 * 1024;
const UPLOAD_COVER_URL = `${process.env.EXPO_PUBLIC_SUPABASE_URL}/functions/v1/upload-cover`;

export interface ParametresPublicationPosteur {
  userId: string;
  authorPseudo: string;
  authorAvatarUrl?: string | null;
  fileUri: string;
  fileName: string;
  fileSizeBytes: number;
  titre: string;
  categorie: string;
  tags?: string;
  description: string;
  naturePublication: NaturePublication;
  coverImageUri?: string | null;
  coverFileSizeBytes?: number | null;
  pagesGratuites: number;
  quotaActuelMo: number;
  espaceUtiliseMo: number;
  onProgress?: (pourcentage: number, libelle: string) => void;
}

export interface ResultatPublicationPosteur {
  success: boolean;
  message: string;
  documentId?: string;
  tailleMo?: number;
  nombrePages?: number;
  codeErreur?:
    | 'FICHIER_INVALIDE'
    | 'TAILLE_TROP_GRANDE'
    | 'PAGES_INSUFFISANTES'
    | 'COUVERTURE_INVALIDE'
    | 'QUOTA_EXCEDE'
    | 'POSTEUR_BLOQUE'
    | 'UPLOAD_ECHOUE'
    | 'DB_ECHOUE';
}

export interface ResultatDetectionPagesPdf {
  /** Nombre de pages détecté, ou `null` si indéterminé (ne bloque pas la publication sur un faux négatif). */
  pages: number | null;
  /** `true` uniquement lorsque `pdf-lib` a parsé la structure PDF et confirmé le décompte exact. */
  confirmed: boolean;
  /** Taille réelle détectée en octets si disponible. */
  sizeBytes?: number;
}

const B64_LOOKUP = (() => {
  const table = new Uint8Array(256);
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < chars.length; i++) {
    table[chars.charCodeAt(i)] = i;
  }
  return table;
})();

function base64ToUint8Array(base64: string): Uint8Array {
  const clean = base64.replace(/[\r\n\s]/g, '');
  if (typeof atob === 'function') {
    try {
      const binaryString = atob(clean);
      const bytes = new Uint8Array(binaryString.length);
      for (let i = 0; i < binaryString.length; i++) {
        bytes[i] = binaryString.charCodeAt(i);
      }
      return bytes;
    } catch (_) {
      // Fallback pur JS ci-dessous si atob échoue sur Hermes
    }
  }

  let padding = 0;
  if (clean.endsWith('==')) padding = 2;
  else if (clean.endsWith('=')) padding = 1;

  const byteLen = Math.max(0, Math.floor((clean.length * 3) / 4) - padding);
  const bytes = new Uint8Array(byteLen);
  let p = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const a = B64_LOOKUP[clean.charCodeAt(i)];
    const b = B64_LOOKUP[clean.charCodeAt(i + 1)];
    const c = B64_LOOKUP[clean.charCodeAt(i + 2)];
    const d = B64_LOOKUP[clean.charCodeAt(i + 3)];
    const triple = (a << 18) | (b << 12) | (c << 6) | d;
    if (p < byteLen) bytes[p++] = (triple >> 16) & 255;
    if (p < byteLen) bytes[p++] = (triple >> 8) & 255;
    if (p < byteLen) bytes[p++] = triple & 255;
  }
  return bytes;
}

function bytesSliceToLatin1(bytes: Uint8Array, start: number, end: number): string {
  const parts: string[] = [];
  const chunk = 16384;
  for (let i = start; i < end; i += chunk) {
    const limit = Math.min(i + chunk, end);
    let s = '';
    for (let j = i; j < limit; j++) {
      s += String.fromCharCode(bytes[j]);
    }
    parts.push(s);
  }
  return parts.join('');
}

/**
 * Détection heuristique du nombre de pages sur les octets bruts d'un PDF :
 * - Inspecte le début (2 Mo) ET la fin (1 Mo) pour trouver `/Pages ... /Count N`
 *   même sur les PDF linéarisés ou compressés avec `/ObjStm`.
 * - Retourne `null` si aucun indice fiable n'est trouvé (jamais un faux `1`).
 */
function detecterNombrePagesFallback(bytes: Uint8Array): number | null {
  try {
    const headEnd = Math.min(bytes.length, 2 * 1024 * 1024);
    let text = bytesSliceToLatin1(bytes, 0, headEnd);
    if (bytes.length > headEnd) {
      const tailStart = Math.max(headEnd, bytes.length - 1024 * 1024);
      text += '\n' + bytesSliceToLatin1(bytes, tailStart, bytes.length);
    }

    let maxCount = 0;
    const countMatches = text.matchAll(/\/Count\s+(\d{1,5})\b/g);
    for (const m of countMatches) {
      const val = parseInt(m[1], 10);
      if (Number.isFinite(val) && val > maxCount && val < 20000) {
        maxCount = val;
      }
    }

    const pageMatches = text.match(/\/Type\s*\/Page(?!s)\b/g);
    const pageTagCount = pageMatches ? pageMatches.length : 0;

    const best = Math.max(maxCount, pageTagCount);
    return best > 0 ? best : null;
  } catch (_) {
    return null;
  }
}

function verifierSignatureImage(bytes: Uint8Array): { ext: string; mime: string } | null {
  if (bytes.length < 12) return null;
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { ext: 'jpg', mime: 'image/jpeg' };
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return { ext: 'png', mime: 'image/png' };
  }
  // WebP: RIFF....WEBP
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return { ext: 'webp', mime: 'image/webp' };
  }
  return null;
}

/**
 * Résout la taille réelle en octets d'un fichier sélectionné (utile lorsque
 * `expo-document-picker` renvoie `size: undefined` sur certains appareils Android).
 */
export async function obtenirTailleFichierOctets(
  fileUri: string,
  knownSizeBytes?: number | null
): Promise<number> {
  if (knownSizeBytes && knownSizeBytes > 0) return knownSizeBytes;
  try {
    if (Platform.OS === 'web') {
      const res = await fetch(fileUri);
      const blob = await res.blob();
      return blob.size || 0;
    }
    const info = await FileSystem.getInfoAsync(fileUri);
    if (info.exists && 'size' in info && typeof info.size === 'number') {
      return info.size;
    }
  } catch (_) {}
  return 0;
}

/**
 * Inspecte rapidement le nombre de pages d'un PDF sélectionné avant publication
 * (vérifie >= 2 pages et borne `pages_gratuites` dans [1, nb - 1]).
 * Ne renvoie JAMAIS un faux `1` si la lecture échoue ou si le PDF est trop lourd pour le parseur JS.
 */
export async function detecterNombrePagesPdf(
  fileUri: string,
  knownSizeBytes?: number | null
): Promise<ResultatDetectionPagesPdf> {
  try {
    const sizeBytes = await obtenirTailleFichierOctets(fileUri, knownSizeBytes);

    if (Platform.OS !== 'web' && sizeBytes > MAX_NATIVE_JS_PARSE_BYTES) {
      return { pages: null, confirmed: false, sizeBytes };
    }

    let rawBytes: Uint8Array;
    if (Platform.OS === 'web') {
      const response = await fetch(fileUri);
      rawBytes = new Uint8Array(await response.arrayBuffer());
    } else {
      const base64 = await FileSystem.readAsStringAsync(fileUri, {
        encoding: FileSystem.EncodingType.Base64,
      });
      rawBytes = base64ToUint8Array(base64);
    }

    const effectiveSize = sizeBytes > 0 ? sizeBytes : rawBytes.byteLength;
    let pages: number | null = detecterNombrePagesFallback(rawBytes);
    let confirmed = false;

    try {
      const pdfLibModule = await import('pdf-lib').catch(() => null);
      const PDFDocumentClass = pdfLibModule?.PDFDocument || (pdfLibModule as any)?.default?.PDFDocument;
      if (PDFDocumentClass && typeof PDFDocumentClass.load === 'function') {
        const pdfDoc = await PDFDocumentClass.load(rawBytes, {
          ignoreEncryption: true,
          updateMetadata: false,
        });
        const real = pdfDoc.getPageCount();
        if (real > 0) {
          pages = real;
          confirmed = true;
        }
      }
    } catch (_) {}

    return { pages, confirmed, sizeBytes: effectiveSize };
  } catch (_) {
    return { pages: null, confirmed: false };
  }
}

async function optimiserEtExtraireApercuPdf(
  fileUri: string,
  titre: string,
  pagesGratuitesDemandees: number,
  knownSizeBytes: number
): Promise<{
  bytes: Uint8Array | Blob | null;
  localFileUriForDirectUpload?: string;
  previewBytes: Uint8Array | Blob | null;
  previewSizeBytes: number;
  sizeBytes: number;
  nombrePages: number;
  pagesConfirmees: boolean;
  pagesGratuitesValides: number;
  tailleMo: number;
  isOptimized: boolean;
}> {
  const realKnownSize = await obtenirTailleFichierOctets(fileUri, knownSizeBytes);

  // Sur Android/iOS, pour les très gros PDF (> 35 Mo), éviter le décodage Base64 complet en RAM JS
  // et envoyer le fichier natif directement via `FileSystem.uploadAsync`.
  if (Platform.OS !== 'web' && realKnownSize > MAX_NATIVE_JS_PARSE_BYTES) {
    const tailleMo = Math.max(0.01, parseFloat((realKnownSize / (1024 * 1024)).toFixed(2)));
    const pagesGratuitesValides = Math.max(1, Math.floor(Number(pagesGratuitesDemandees) || 1));
    return {
      bytes: null,
      localFileUriForDirectUpload: fileUri,
      previewBytes: null,
      previewSizeBytes: 0,
      sizeBytes: realKnownSize,
      nombrePages: Math.max(MIN_PAGES_PDF, pagesGratuitesValides + 1),
      pagesConfirmees: false,
      pagesGratuitesValides,
      tailleMo,
      isOptimized: false,
    };
  }

  let rawBytes: Uint8Array;

  if (Platform.OS === 'web') {
    const response = await fetch(fileUri);
    const arrayBuffer = await response.arrayBuffer();
    rawBytes = new Uint8Array(arrayBuffer);
  } else {
    const base64 = await FileSystem.readAsStringAsync(fileUri, {
      encoding: FileSystem.EncodingType.Base64,
    });
    rawBytes = base64ToUint8Array(base64);
  }

  // Vérification signature %PDF-
  if (
    rawBytes.byteLength < 5 ||
    rawBytes[0] !== 0x25 ||
    rawBytes[1] !== 0x50 ||
    rawBytes[2] !== 0x44 ||
    rawBytes[3] !== 0x46 ||
    rawBytes[4] !== 0x2d
  ) {
    throw new Error("Le fichier sélectionné n'est pas un PDF valide.");
  }

  const fallbackPages = detecterNombrePagesFallback(rawBytes);
  let nombrePages = fallbackPages ?? Math.max(MIN_PAGES_PDF, Math.floor(Number(pagesGratuitesDemandees) || 1) + 1);
  let pagesConfirmees = false;
  let bytesFinaux: Uint8Array = rawBytes;
  let isOptimized = false;
  let previewRaw: Uint8Array | null = null;

  try {
    const pdfLibModule = await import('pdf-lib').catch(() => null);
    const PDFDocumentClass = pdfLibModule?.PDFDocument || (pdfLibModule as any)?.default?.PDFDocument;

    if (PDFDocumentClass && typeof PDFDocumentClass.load === 'function') {
      const pdfDoc = await PDFDocumentClass.load(rawBytes, {
        ignoreEncryption: true,
        updateMetadata: false,
      });

      const pagesReelles = pdfDoc.getPageCount();
      if (pagesReelles && pagesReelles > 0) {
        nombrePages = pagesReelles;
        pagesConfirmees = true;
      }

      // 1. Génération du mini-extrait tronqué (strictement limité aux `pagesGratuites` premières pages)
      const nbApercu = Math.min(
        Math.max(1, Math.floor(Number(pagesGratuitesDemandees) || 1)),
        Math.max(1, nombrePages - 1)
      );
      if (nombrePages >= MIN_PAGES_PDF && typeof PDFDocumentClass.create === 'function') {
        try {
          const previewDoc = await PDFDocumentClass.create();
          const indices = Array.from({ length: nbApercu }, (_, i) => i);
          const copied = await previewDoc.copyPages(pdfDoc, indices);
          copied.forEach((p: any) => previewDoc.addPage(p));
          try {
            previewDoc.setTitle(`${titre} — Aperçu`);
            previewDoc.setProducer('cauZon Platform');
          } catch (_) {}
          const savedPreview = await previewDoc.save({
            useObjectStreams: true,
            addDefaultPage: false,
          });
          if (savedPreview && savedPreview.byteLength > 64 && savedPreview.byteLength <= 25 * 1024 * 1024) {
            previewRaw = savedPreview;
          }
        } catch (_) {
          previewRaw = null;
        }
      }

      // 2. Compression structurelle non destructive : ne JAMAIS remplacer si plus lourd que l'original
      try {
        pdfDoc.setTitle(titre);
        pdfDoc.setProducer('cauZon Platform');
        pdfDoc.setCreator('cauZon Posteur');
      } catch (_) {}

      const fastSaved = await pdfDoc.save({
        useObjectStreams: true,
        addDefaultPage: false,
        objectsPerTick: 200,
      });

      if (fastSaved && fastSaved.byteLength > 64 && fastSaved.byteLength < rawBytes.byteLength) {
        bytesFinaux = fastSaved;
        isOptimized = true;
      }
    }
  } catch (_) {
    bytesFinaux = rawBytes;
    isOptimized = false;
  }

  const pagesGratuitesValides = Math.min(
    Math.max(1, Math.floor(Number(pagesGratuitesDemandees) || 1)),
    Math.max(1, nombrePages - 1)
  );
  const sizeBytes = bytesFinaux.byteLength;
  const tailleMo = Math.max(0.01, parseFloat((sizeBytes / (1024 * 1024)).toFixed(2)));
  const previewSizeBytes = previewRaw ? previewRaw.byteLength : 0;

  if (Platform.OS === 'web') {
    return {
      bytes: new Blob([bytesFinaux as any], { type: 'application/pdf' }),
      previewBytes: previewRaw ? new Blob([previewRaw as any], { type: 'application/pdf' }) : null,
      previewSizeBytes,
      sizeBytes,
      nombrePages,
      pagesConfirmees,
      pagesGratuitesValides,
      tailleMo,
      isOptimized,
    };
  }

  return {
    bytes: bytesFinaux,
    // Si non optimisé sur natif, uploader directement le fichier source via FileSystem.uploadAsync
    localFileUriForDirectUpload: !isOptimized ? fileUri : undefined,
    previewBytes: previewRaw,
    previewSizeBytes,
    sizeBytes,
    nombrePages,
    pagesConfirmees,
    pagesGratuitesValides,
    tailleMo,
    isOptimized,
  };
}

/**
 * Fallback couverture vers Supabase Storage uniquement si l'Edge Function `upload-cover`
 * n'est pas encore déployée (HTTP 404) sur le projet Supabase.
 * Applique strictement la validation taille <= 5 Mo + magic bytes JPEG/PNG/WebP.
 */
async function televerserCouvertureFallbackStorage(
  bytes: Uint8Array,
  docId: string
): Promise<{ ok: boolean; coverUrl?: string; message?: string }> {
  if (bytes.byteLength > MAX_COVER_BYTES) {
    return { ok: false, message: "L'image de couverture dépasse 5 Mo maximum." };
  }
  const sig = verifierSignatureImage(bytes);
  if (!sig) {
    return { ok: false, message: 'Format de couverture non pris en charge (JPEG, PNG ou WebP uniquement).' };
  }

  const storagePath = `covers/${docId}.${sig.ext}`;
  const { error } = await supabase.storage
    .from('cours-documents')
    .upload(storagePath, bytes, {
      contentType: sig.mime,
      cacheControl: '31536000',
      upsert: true,
    });

  if (error) {
    return { ok: false, message: `Impossible d'enregistrer la couverture : ${error.message}` };
  }

  const { data } = supabase.storage.from('cours-documents').getPublicUrl(storagePath);
  return { ok: true, coverUrl: data.publicUrl };
}

async function fetchAvecTimeoutCouverture(
  url: string,
  init: RequestInit,
  timeoutMs: number = 25000
): Promise<Response> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    return await fetch(url, {
      ...init,
      signal: controller?.signal,
    });
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Valide (<= 5 Mo) et téléverse la couverture via l'Edge Function `upload-cover`
 * (inspection magic bytes côté serveur + stockage Cloudflare R2 public immutable).
 * Inclut timeout 25s, détection hors-ligne immédiate et 1 retry court sur coupure transitoire.
 */
async function televerserCouvertureSecurisee(
  imageUri: string,
  docId: string,
  knownFileSize?: number | null
): Promise<{ ok: boolean; coverUrl?: string; message?: string }> {
  try {
    const enLigne = await verifierConnexionReseauRapide();
    if (!enLigne) {
      return {
        ok: false,
        message: "Vous semblez hors-ligne. Reconnectez-vous à Internet pour envoyer la couverture.",
      };
    }

    if (knownFileSize && knownFileSize > MAX_COVER_BYTES) {
      return { ok: false, message: "L'image de couverture dépasse 5 Mo maximum." };
    }

    const { data: { session } } = await supabase.auth.getSession();
    if (!session?.access_token) {
      return { ok: false, message: 'Session expirée. Veuillez vous reconnecter.' };
    }

    const anonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY || '';

    if (Platform.OS === 'web') {
      const resp = await fetch(imageUri);
      const blob = await resp.blob();
      if (blob.size > MAX_COVER_BYTES) {
        return { ok: false, message: "L'image de couverture dépasse 5 Mo maximum." };
      }

      let lastErr: { ok: false; message: string } | null = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const fd = new FormData();
          fd.append('file', blob, `${docId}_cover.jpg`);
          fd.append('docId', docId);

          const res = await fetchAvecTimeoutCouverture(
            UPLOAD_COVER_URL,
            {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${session.access_token}`,
                apikey: anonKey,
              },
              body: fd,
            },
            25000
          );

          if (res.status === 404) {
            const bytes = new Uint8Array(await blob.arrayBuffer());
            return televerserCouvertureFallbackStorage(bytes, docId);
          }

          const data = await res.json().catch(() => ({}));
          if (res.ok && data?.success && data?.coverUrl) {
            return { ok: true, coverUrl: data.coverUrl };
          }

          if (data?.diagnostics || data?.detail || data?.code) {
            console.warn('[servicePublicationPosteur] Échec upload-cover :', {
              attempt: attempt + 1,
              status: res.status,
              code: data?.code,
              stage: data?.stage,
              r2Status: data?.r2Status,
              detail: data?.detail,
              diagnostics: data?.diagnostics,
            });
          }

          const baseMsg = data?.message || `L'image de couverture a été refusée (HTTP ${res.status}).`;
          const extraDetail =
            data?.detail && !baseMsg.includes(data.detail) ? ` — ${data.detail}` : '';
          const codeSuffix = data?.code && !baseMsg.includes(data.code) ? ` (${data.code})` : '';
          lastErr = { ok: false, message: `${baseMsg}${extraDetail}${codeSuffix}` };

          // Ne jamais réessayer sur un rejet définitif 4xx (image invalide, compte bloqué, etc.)
          if (res.status >= 400 && res.status < 500) {
            return lastErr;
          }
        } catch (err: any) {
          const isAbort = err?.name === 'AbortError';
          lastErr = {
            ok: false,
            message: isAbort
              ? "L'envoi de la couverture a pris trop de temps sur cette connexion. Réessayez dès que votre réseau est plus stable."
              : "Connexion interrompue pendant l'envoi de la couverture. Réessayez dans un instant.",
          };
        }

        if (attempt === 0) {
          await new Promise((r) => setTimeout(r, 1200));
        }
      }

      return lastErr || { ok: false, message: "Impossible d'envoyer l'image de couverture pour le moment." };
    }

    const info = await FileSystem.getInfoAsync(imageUri).catch(() => null);
    if (info && info.exists && 'size' in info && typeof info.size === 'number' && info.size > MAX_COVER_BYTES) {
      return { ok: false, message: "L'image de couverture dépasse 5 Mo maximum." };
    }

    const b64 = await FileSystem.readAsStringAsync(imageUri, {
      encoding: FileSystem.EncodingType.Base64,
    });

    let lastNativeErr: { ok: false; message: string } | null = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetchAvecTimeoutCouverture(
          UPLOAD_COVER_URL,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${session.access_token}`,
              apikey: anonKey,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ base64: b64, docId }),
          },
          25000
        );

        if (res.status === 404) {
          const bytes = base64ToUint8Array(b64);
          return televerserCouvertureFallbackStorage(bytes, docId);
        }

        const data = await res.json().catch(() => ({}));
        if (res.ok && data?.success && data?.coverUrl) {
          return { ok: true, coverUrl: data.coverUrl };
        }

        const baseMsg = data?.message || `L'image de couverture a été refusée (HTTP ${res.status}).`;
        const extraDetail =
          data?.detail && !baseMsg.includes(data.detail) ? ` — ${data.detail}` : '';
        const codeSuffix = data?.code && !baseMsg.includes(data.code) ? ` (${data.code})` : '';
        lastNativeErr = { ok: false, message: `${baseMsg}${extraDetail}${codeSuffix}` };

        if (res.status >= 400 && res.status < 500) {
          return lastNativeErr;
        }
      } catch (err: any) {
        const isAbort = err?.name === 'AbortError';
        lastNativeErr = {
          ok: false,
          message: isAbort
            ? "L'envoi de la couverture a pris trop de temps. Réessayez avec une connexion plus stable."
            : "Connexion interrompue pendant l'envoi de la couverture. Réessayez.",
        };
      }

      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 1200));
      }
    }

    return lastNativeErr || { ok: false, message: "Impossible d'envoyer l'image de couverture pour le moment." };
  } catch (_) {
    return { ok: false, message: "Impossible d'envoyer l'image de couverture pour le moment." };
  }
}

const CODES_REJET_INTEGRITE_SERVEUR = new Set([
  'FILE_TOO_LARGE',
  'INVALID_PDF',
  'UPLOAD_MISSING',
  'UNAUTHENTICATED',
  'ACCOUNT_BANNED',
  'DEVICE_REVOKED',
  'DEVICE_NOT_ACTIVE',
  'POSTER_LOCKED',
]);

/**
 * Publie un document par un posteur connecté vers Cloudflare R2 privé (version unique optimisée
 * + mini-extrait d'aperçu) + couverture R2 publique + table `documents`.
 */
export async function publierDocumentPosteur(
  params: ParametresPublicationPosteur
): Promise<ResultatPublicationPosteur> {
  try {
    if (!params.fileUri) {
      return { success: false, message: 'Veuillez sélectionner un fichier PDF.', codeErreur: 'FICHIER_INVALIDE' };
    }
    if (params.naturePublication !== 'commercial' && params.naturePublication !== 'benevole') {
      return {
        success: false,
        message: 'Veuillez choisir la nature du document : Commercial ou Bénévole.',
        codeErreur: 'FICHIER_INVALIDE',
      };
    }

    const realFileSizeBytes = await obtenirTailleFichierOctets(params.fileUri, params.fileSizeBytes);
    const tailleEstimeeMo = realFileSizeBytes / (1024 * 1024);
    if (tailleEstimeeMo > TAILLE_MAX_PDF_MO) {
      return {
        success: false,
        message: `Le fichier dépasse la taille maximale autorisée (${tailleEstimeeMo.toFixed(1)} Mo / ${TAILLE_MAX_PDF_MO} Mo max).`,
        codeErreur: 'TAILLE_TROP_GRANDE',
      };
    }

    const espaceDisponibleMo = Math.max(0, params.quotaActuelMo - params.espaceUtiliseMo);
    if (tailleEstimeeMo > espaceDisponibleMo) {
      return {
        success: false,
        message: `Espace insuffisant (${tailleEstimeeMo.toFixed(1)} Mo requis, ${espaceDisponibleMo.toFixed(1)} Mo restants). Étendez votre espace (+400 Mo pour 1 500 FCFA).`,
        codeErreur: 'QUOTA_EXCEDE',
      };
    }

    params.onProgress?.(16, 'Analyse, optimisation non destructive et préparation de l’aperçu…');
    const {
      bytes,
      localFileUriForDirectUpload,
      previewBytes,
      previewSizeBytes,
      sizeBytes,
      nombrePages,
      pagesConfirmees,
      pagesGratuitesValides,
      tailleMo,
      isOptimized,
    } = await optimiserEtExtraireApercuPdf(
      params.fileUri,
      params.titre,
      params.pagesGratuites,
      realFileSizeBytes
    );

    if (pagesConfirmees && nombrePages < MIN_PAGES_PDF) {
      return {
        success: false,
        message: `Un document publié sur cauZon doit contenir au minimum ${MIN_PAGES_PDF} pages (document détecté : ${nombrePages} page).`,
        codeErreur: 'PAGES_INSUFFISANTES',
      };
    }

    if (tailleMo > TAILLE_MAX_PDF_MO) {
      return {
        success: false,
        message: `Le fichier dépasse la taille maximale autorisée (${tailleMo.toFixed(1)} Mo / ${TAILLE_MAX_PDF_MO} Mo max).`,
        codeErreur: 'TAILLE_TROP_GRANDE',
      };
    }

    // Étape 1 : Demande d'URL pré-signée PUT sur le bucket Cloudflare R2 privé
    params.onProgress?.(35, 'Autorisation de stockage sécurisé Cloudflare R2…');
    const presign = await demanderUrlUploadR2({
      purpose: 'poster_document',
      fileName: params.fileName || 'cours.pdf',
      fileSizeBytes: sizeBytes,
    });

    if (!presign.success || !presign.uploadUrl || !presign.fileKey) {
      return {
        success: false,
        message: presign.error || "Impossible d'obtenir l'autorisation de téléversement R2.",
        codeErreur:
          presign.code === 'POSTER_QUOTA_EXCEEDED'
            ? 'QUOTA_EXCEDE'
            : presign.code === 'POSTER_LOCKED'
              ? 'POSTEUR_BLOQUE'
              : 'UPLOAD_ECHOUE',
      };
    }

    // Étape 2 : Envoi direct de la version unique principale vers R2 privé (avec repli serveur Web si bloqué CORS)
    params.onProgress?.(52, 'Téléversement privé du PDF vers Cloudflare R2…');
    const putRes = await televerserBinaireVersR2(
      presign.uploadUrl,
      bytes || new Uint8Array(0),
      {
        localFileUri: localFileUriForDirectUpload,
        fileKey: presign.fileKey,
        proxyUploadSupported: presign.proxyUploadSupported,
        proxyMaxBytes: presign.proxyMaxBytes,
      }
    );
    if (!putRes.success) {
      return {
        success: false,
        message: putRes.error || 'Échec du téléversement du PDF vers Cloudflare R2.',
        codeErreur: 'UPLOAD_ECHOUE',
      };
    }

    // Étape 2b : Validation serveur post-upload (taille réelle <= 100 Mo + signature %PDF-)
    // Si l'Edge Function en ligne n'a pas encore été redéployée avec `verify_upload` (404),
    // on poursuit sans bloquer tout en respectant strictement les vrais rejets d'intégrité.
    params.onProgress?.(64, 'Vérification d’intégrité côté serveur…');
    const verifyRes = await verifierUploadR2(presign.fileKey);
    if (!verifyRes.success && verifyRes.code && CODES_REJET_INTEGRITE_SERVEUR.has(verifyRes.code)) {
      return {
        success: false,
        message: verifyRes.error || 'Le fichier PDF a été rejeté lors de la vérification serveur.',
        codeErreur:
          verifyRes.code === 'FILE_TOO_LARGE'
            ? 'TAILLE_TROP_GRANDE'
            : verifyRes.code === 'POSTER_LOCKED'
              ? 'POSTEUR_BLOQUE'
              : 'FICHIER_INVALIDE',
      };
    }

    // Étape 2c : Upload du mini-extrait tronqué (strictement les `pagesGratuitesValides` premières pages)
    let previewFileKey: string | null = null;
    if (previewBytes && previewSizeBytes > 64) {
      params.onProgress?.(72, 'Envoi du mini-aperçu sécurisé…');
      const prevPresign = await demanderUrlUploadR2({
        purpose: 'document_preview',
        fileName: params.fileName || 'cours.pdf',
        fileSizeBytes: previewSizeBytes,
      });
      if (prevPresign.success && prevPresign.uploadUrl && prevPresign.fileKey) {
        const prevPut = await televerserBinaireVersR2(prevPresign.uploadUrl, previewBytes, {
          fileKey: prevPresign.fileKey,
          proxyUploadSupported: prevPresign.proxyUploadSupported,
          proxyMaxBytes: prevPresign.proxyMaxBytes,
        });
        if (prevPut.success) {
          const prevVerify = await verifierUploadR2(prevPresign.fileKey);
          if (
            prevVerify.success ||
            !prevVerify.code ||
            !CODES_REJET_INTEGRITE_SERVEUR.has(prevVerify.code)
          ) {
            previewFileKey = prevPresign.fileKey;
          }
        }
      }
    }

    const docId =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
            const r = (Math.random() * 16) | 0;
            return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
          });

    // Étape 3 : Couverture validée serveur (<= 5 Mo + magic bytes + R2 public)
    params.onProgress?.(82, 'Validation et dépôt de la couverture…');
    let finalCoverUrl = params.coverImageUri || null;
    if (params.coverImageUri && !params.coverImageUri.startsWith('http')) {
      const coverRes = await televerserCouvertureSecurisee(
        params.coverImageUri,
        docId,
        params.coverFileSizeBytes
      );
      if (!coverRes.ok) {
        return {
          success: false,
          message: coverRes.message || "L'image de couverture n'est pas valide (JPEG/PNG/WebP, 5 Mo max).",
          codeErreur: 'COUVERTURE_INVALIDE',
        };
      }
      finalCoverUrl = coverRes.coverUrl || null;
      if (finalCoverUrl) {
        prechaufferCouverture(finalCoverUrl);
      }
    }

    // Étape 4 : Insertion en base (trigger Postgres valide prix=200, >=2 pages, pages_gratuites < nombre_pages, quota & non-bloqué)
    params.onProgress?.(92, 'Publication dans le catalogue cauZon…');
    const finalSizeBytes = (verifyRes.success && verifyRes.sizeBytes) || sizeBytes;
    const finalTailleMo = (verifyRes.success && verifyRes.tailleMo) || tailleMo;
    const nombrePagesFinal = Math.max(MIN_PAGES_PDF, nombrePages);
    const pagesGratuitesFinales = Math.min(Math.max(1, pagesGratuitesValides), nombrePagesFinal - 1);

    const payloadBase: Record<string, any> = {
      id: docId,
      titre: params.titre.trim(),
      categorie: params.categorie.trim() || 'Général',
      description: params.description.trim(),
      tags: params.tags ? params.tags.trim() : null,
      prix: 200,
      nature_publication: params.naturePublication,
      est_certifie: false,
      est_verrouille: true,
      nombre_pages: nombrePagesFinal,
      pages_gratuites: pagesGratuitesFinales,
      limite_apercu_pages: pagesGratuitesFinales,
      limite_apercu_type: 'page',
      limite_apercu_valeur: pagesGratuitesFinales,
      taille_mo: finalTailleMo,
      file_size_bytes: finalSizeBytes,
      file_path: presign.fileKey,
      file_key: presign.fileKey,
      preview_file_key: previewFileKey,
      is_optimized: isOptimized,
      storage_provider: 'r2',
      cover_url: finalCoverUrl,
      status: 'published',
      author_id: params.userId,
      author_pseudo: params.authorPseudo || 'Créateur',
      author_avatar_url: params.authorAvatarUrl || null,
    };

    let { error: dbErr } = await supabase.from('documents').insert([payloadBase]);

    // Compatibilité rétroactive multi-colonnes si une migration optionnelle (ex. 20261202)
    // n'est pas encore appliquée ou si le cache de schéma PostgREST n'a pas encore été rechargé.
    const colonnesOptionnelles = [
      'preview_file_key',
      'is_optimized',
      'file_size_bytes',
      'limite_apercu_pages',
      'limite_apercu_type',
      'limite_apercu_valeur',
      'author_avatar_url',
    ];
    let payloadCourant = { ...payloadBase };
    let tentativesCompat = 0;

    while (
      dbErr &&
      tentativesCompat < 4 &&
      /schema cache|could not find|column .* does not exist/i.test(dbErr.message || '')
    ) {
      tentativesCompat += 1;
      let modifie = false;
      const msg = dbErr.message || '';
      for (const col of colonnesOptionnelles) {
        if (col in payloadCourant && (msg.includes(col) || /preview_file_key|is_optimized/i.test(msg))) {
          delete payloadCourant[col];
          modifie = true;
        }
      }
      if (!modifie) {
        // Retirer au minimum les deux colonnes de la migration 20261202
        if ('preview_file_key' in payloadCourant || 'is_optimized' in payloadCourant) {
          delete payloadCourant.preview_file_key;
          delete payloadCourant.is_optimized;
          modifie = true;
        }
      }
      if (!modifie) break;
      const retry = await supabase.from('documents').insert([payloadCourant]);
      dbErr = retry.error;
    }

    if (dbErr) {
      return {
        success: false,
        message: `Erreur lors de l'enregistrement du document : ${dbErr.message}`,
        codeErreur: 'DB_ECHOUE',
      };
    }

    // Invalider immédiatement le cache du fil d'actualité et pré-chauffer la couverture publiée
    if (finalCoverUrl) {
      prechaufferCouverture(finalCoverUrl);
    }
    invaliderCacheAccueil();
    params.onProgress?.(100, 'Publication terminée avec succès !');

    const labelNature =
      params.naturePublication === 'commercial'
        ? 'Commercial (+50 FCFA / acquisition)'
        : 'Bénévole (contribution solidaire)';

    return {
      success: true,
      message: `Votre cours "${params.titre}" (${labelNature}) est désormais en ligne !`,
      documentId: docId,
      tailleMo: finalTailleMo,
      nombrePages: nombrePagesFinal,
    };
  } catch (err: any) {
    return {
      success: false,
      message: err?.message || 'Une erreur inattendue est survenue pendant la publication.',
      codeErreur: 'UPLOAD_ECHOUE',
    };
  }
}

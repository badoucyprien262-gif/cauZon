// ==============================================================================
// 📚 cauZon — Service de Publication de Documents par les Créateurs / Posteurs
// - Choix obligatoire : Commercial (+50 FCFA) vs Bénévole (0 FCFA, 100 % cauZon)
// - Règles strictes : PDF <= 100 Mo, >= 2 pages, pages_gratuites >= 1 et < nombre_pages
// - Compression non destructive pdf-lib (useObjectStreams: true + garde anti-alourdissement)
// - Version unique principale sur R2 privé + mini-extrait tronqué (`preview_file_key`)
// - Couvertures <= 5 Mo validées côté serveur via Edge Function `upload-cover` (R2 public)
// ==============================================================================

import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system';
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

export const MAX_COVER_BYTES = TAILLE_MAX_COUVERTURE_MO * 1024 * 1024;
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

function base64ToUint8Array(base64: string): Uint8Array {
  const binaryString = atob(base64);
  const bytes = new Uint8Array(binaryString.length);
  for (let i = 0; i < binaryString.length; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  return bytes;
}

function detecterNombrePagesFallback(bytes: Uint8Array): number {
  try {
    let str = '';
    const limiteScan = Math.min(bytes.length, 2 * 1024 * 1024);
    for (let i = 0; i < limiteScan; i++) {
      str += String.fromCharCode(bytes[i]);
    }
    const matches = str.match(/\/Type\s*\/Page(?!s)\b/g);
    return matches && matches.length > 0 ? matches.length : 1;
  } catch (_) {
    return 1;
  }
}

/**
 * Inspecte rapidement le nombre de pages d'un PDF sélectionné avant publication
 * (vérifie >= 2 pages et borne `pages_gratuites` dans [1, nb - 1]).
 */
export async function detecterNombrePagesPdf(fileUri: string): Promise<number> {
  try {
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

    let pages = detecterNombrePagesFallback(rawBytes);
    try {
      const pdfLibModule = await import('pdf-lib').catch(() => null);
      const PDFDocumentClass = pdfLibModule?.PDFDocument || (pdfLibModule as any)?.default?.PDFDocument;
      if (PDFDocumentClass && typeof PDFDocumentClass.load === 'function') {
        const pdfDoc = await PDFDocumentClass.load(rawBytes, {
          ignoreEncryption: true,
          updateMetadata: false,
        });
        const real = pdfDoc.getPageCount();
        if (real > 0) pages = real;
      }
    } catch (_) {}
    return Math.max(1, pages);
  } catch (_) {
    return 1;
  }
}

async function optimiserEtExtraireApercuPdf(
  fileUri: string,
  titre: string,
  pagesGratuitesDemandees: number
): Promise<{
  bytes: Uint8Array | Blob;
  previewBytes: Uint8Array | Blob | null;
  previewSizeBytes: number;
  sizeBytes: number;
  nombrePages: number;
  pagesGratuitesValides: number;
  tailleMo: number;
  isOptimized: boolean;
}> {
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

  let nombrePages = detecterNombrePagesFallback(rawBytes);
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
      pagesGratuitesValides,
      tailleMo,
      isOptimized,
    };
  }

  return {
    bytes: bytesFinaux,
    previewBytes: previewRaw,
    previewSizeBytes,
    sizeBytes,
    nombrePages,
    pagesGratuitesValides,
    tailleMo,
    isOptimized,
  };
}

/**
 * Valide (<= 5 Mo) et téléverse la couverture via l'Edge Function `upload-cover`
 * (inspection magic bytes côté serveur + stockage Cloudflare R2 public immutable).
 */
async function televerserCouvertureSecurisee(
  imageUri: string,
  docId: string,
  knownFileSize?: number | null
): Promise<{ ok: boolean; coverUrl?: string; message?: string }> {
  try {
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
      const fd = new FormData();
      fd.append('file', blob, `${docId}_cover`);
      fd.append('docId', docId);

      const res = await fetch(UPLOAD_COVER_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${session.access_token}`,
          apikey: anonKey,
        },
        body: fd,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success || !data?.coverUrl) {
        return { ok: false, message: data?.message || "L'image de couverture a été refusée." };
      }
      return { ok: true, coverUrl: data.coverUrl };
    }

    const info = await FileSystem.getInfoAsync(imageUri).catch(() => null);
    if (info && info.exists && 'size' in info && typeof info.size === 'number' && info.size > MAX_COVER_BYTES) {
      return { ok: false, message: "L'image de couverture dépasse 5 Mo maximum." };
    }

    const b64 = await FileSystem.readAsStringAsync(imageUri, {
      encoding: FileSystem.EncodingType.Base64,
    });

    const res = await fetch(UPLOAD_COVER_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${session.access_token}`,
        apikey: anonKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ base64: b64, docId }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.success || !data?.coverUrl) {
      return { ok: false, message: data?.message || "L'image de couverture a été refusée." };
    }
    return { ok: true, coverUrl: data.coverUrl };
  } catch (_) {
    return { ok: false, message: "Impossible d'envoyer l'image de couverture pour le moment." };
  }
}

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

    const tailleEstimeeMo = params.fileSizeBytes / (1024 * 1024);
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
      previewBytes,
      previewSizeBytes,
      sizeBytes,
      nombrePages,
      pagesGratuitesValides,
      tailleMo,
      isOptimized,
    } = await optimiserEtExtraireApercuPdf(params.fileUri, params.titre, params.pagesGratuites);

    if (nombrePages < MIN_PAGES_PDF) {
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

    // Étape 2 : Envoi direct de la version unique principale vers R2 privé
    params.onProgress?.(52, 'Téléversement privé du PDF vers Cloudflare R2…');
    const putRes = await televerserBinaireVersR2(presign.uploadUrl, bytes);
    if (!putRes.success) {
      return {
        success: false,
        message: putRes.error || 'Échec du téléversement du PDF vers Cloudflare R2.',
        codeErreur: 'UPLOAD_ECHOUE',
      };
    }

    // Étape 2b : Validation serveur post-upload (taille réelle <= 100 Mo + signature %PDF-)
    params.onProgress?.(64, 'Vérification d’intégrité côté serveur…');
    const verifyRes = await verifierUploadR2(presign.fileKey);
    if (!verifyRes.success) {
      return {
        success: false,
        message: verifyRes.error || 'Le fichier PDF a été rejeté lors de la vérification serveur.',
        codeErreur: verifyRes.code === 'FILE_TOO_LARGE' ? 'TAILLE_TROP_GRANDE' : 'FICHIER_INVALIDE',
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
        const prevPut = await televerserBinaireVersR2(prevPresign.uploadUrl, previewBytes);
        if (prevPut.success) {
          const prevVerify = await verifierUploadR2(prevPresign.fileKey);
          if (prevVerify.success) {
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
    }

    // Étape 4 : Insertion en base (trigger Postgres valide prix=200, >=2 pages, pages_gratuites < nombre_pages, quota & non-bloqué)
    params.onProgress?.(92, 'Publication dans le catalogue cauZon…');
    const finalSizeBytes = verifyRes.sizeBytes || sizeBytes;
    const finalTailleMo = verifyRes.tailleMo || tailleMo;

    const { error: dbErr } = await supabase.from('documents').insert([
      {
        id: docId,
        titre: params.titre.trim(),
        categorie: params.categorie.trim() || 'Général',
        description: params.description.trim(),
        tags: params.tags ? params.tags.trim() : null,
        prix: 200,
        nature_publication: params.naturePublication,
        est_certifie: false,
        est_verrouille: true,
        nombre_pages: nombrePages,
        pages_gratuites: pagesGratuitesValides,
        limite_apercu_pages: pagesGratuitesValides,
        limite_apercu_type: 'page',
        limite_apercu_valeur: pagesGratuitesValides,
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
      },
    ]);

    if (dbErr) {
      return {
        success: false,
        message: `Erreur lors de l'enregistrement du document : ${dbErr.message}`,
        codeErreur: 'DB_ECHOUE',
      };
    }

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
      nombrePages,
    };
  } catch (err: any) {
    return {
      success: false,
      message: err?.message || 'Une erreur inattendue est survenue pendant la publication.',
      codeErreur: 'UPLOAD_ECHOUE',
    };
  }
}

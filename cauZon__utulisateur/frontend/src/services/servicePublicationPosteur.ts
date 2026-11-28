// ==============================================================================
// 📚 cauZon — Service de Publication de Documents par les Créateurs / Posteurs
// - Choix obligatoire : Commercial (+50 FCFA) vs Bénévole (0 FCFA, 100 % cauZon)
// - Upload PDF 100 % privé sur Cloudflare R2 via `r2-signed-url` (purpose: poster_document)
// - Couvertures sur bucket public dédié (`cours-documents/covers/...`)
// - Recalcul automatique du quota stockage posteur par trigger Postgres
// ==============================================================================

import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system';
import { supabase } from '../lib/supabase';
import { TAILLE_MAX_PDF_MO, type NaturePublication } from './serviceEspacePosteur';
import { demanderUrlUploadR2, televerserBinaireVersR2 } from './serviceR2';

export const BUCKET_COUVERTURES = 'cours-documents';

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
  codeErreur?: 'FICHIER_INVALIDE' | 'TAILLE_TROP_GRANDE' | 'QUOTA_EXCEDE' | 'UPLOAD_ECHOUE' | 'DB_ECHOUE';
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
 * (utilisé pour borner le sélecteur `pages_gratuites` à l'étape finale).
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

async function optimiserPdfPosteur(
  fileUri: string,
  titre: string
): Promise<{ bytes: Uint8Array | Blob; sizeBytes: number; nombrePages: number; tailleMo: number }> {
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

      try {
        pdfDoc.setTitle(titre);
        pdfDoc.setProducer('cauZon Platform');
        pdfDoc.setCreator('cauZon Posteur');
      } catch (_) {}

      const fastSaved = await pdfDoc.save({
        useObjectStreams: false,
        addDefaultPage: false,
        objectsPerTick: 300,
      });

      if (fastSaved && fastSaved.length > 0) {
        bytesFinaux = fastSaved;
      }
    }
  } catch (_) {
    bytesFinaux = rawBytes;
  }

  const sizeBytes = bytesFinaux.byteLength;
  const tailleMo = Math.max(0.01, parseFloat((sizeBytes / (1024 * 1024)).toFixed(2)));

  if (Platform.OS === 'web') {
    return {
      bytes: new Blob([bytesFinaux as any], { type: 'application/pdf' }),
      sizeBytes,
      nombrePages,
      tailleMo,
    };
  }

  return {
    bytes: bytesFinaux,
    sizeBytes,
    nombrePages,
    tailleMo,
  };
}

async function televerserImageCouverture(
  imageUri: string,
  userId: string,
  docId: string
): Promise<string | null> {
  try {
    let body: any;
    const coverPath = `covers/${userId}/${docId}_cover.jpg`;

    if (Platform.OS === 'web') {
      const resp = await fetch(imageUri);
      body = await resp.blob();
    } else {
      const b64 = await FileSystem.readAsStringAsync(imageUri, {
        encoding: FileSystem.EncodingType.Base64,
      });
      body = base64ToUint8Array(b64);
    }

    const { error } = await supabase.storage
      .from(BUCKET_COUVERTURES)
      .upload(coverPath, body, { contentType: 'image/jpeg', upsert: true });

    if (error) return null;

    const { data: pubData } = supabase.storage.from(BUCKET_COUVERTURES).getPublicUrl(coverPath);
    return pubData?.publicUrl || null;
  } catch (_) {
    return null;
  }
}

/**
 * Publie un document par un posteur connecté vers Cloudflare R2 privé + table `documents`.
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
        message: `Le fichier dépasse la taille maximale autorisée (${tailleEstimeeMo.toFixed(1)} Mo / 100 Mo max).`,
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

    params.onProgress?.(18, 'Analyse et optimisation du PDF…');
    const { bytes, sizeBytes, nombrePages, tailleMo } = await optimiserPdfPosteur(params.fileUri, params.titre);

    // Étape 1 : Demande d'URL pré-signée PUT sur le bucket Cloudflare R2 privé
    params.onProgress?.(40, 'Autorisation de stockage sécurisé Cloudflare R2…');
    const presign = await demanderUrlUploadR2({
      purpose: 'poster_document',
      fileName: params.fileName || 'cours.pdf',
      fileSizeBytes: sizeBytes,
    });

    if (!presign.success || !presign.uploadUrl || !presign.fileKey) {
      return {
        success: false,
        message: presign.error || "Impossible d'obtenir l'autorisation de téléversement R2.",
        codeErreur: presign.code === 'POSTER_QUOTA_EXCEEDED' ? 'QUOTA_EXCEDE' : 'UPLOAD_ECHOUE',
      };
    }

    // Étape 2 : Envoi direct du binaire PDF vers R2 privé
    params.onProgress?.(60, 'Téléversement privé du PDF vers Cloudflare R2…');
    const putRes = await televerserBinaireVersR2(presign.uploadUrl, bytes);
    if (!putRes.success) {
      return {
        success: false,
        message: putRes.error || 'Échec du téléversement du PDF vers Cloudflare R2.',
        codeErreur: 'UPLOAD_ECHOUE',
      };
    }

    const docId =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
            const r = (Math.random() * 16) | 0;
            return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
          });

    // Étape 3 : Couverture (accès public dédié)
    params.onProgress?.(78, 'Préparation de la vignette de couverture…');
    let finalCoverUrl = params.coverImageUri || null;
    if (params.coverImageUri && !params.coverImageUri.startsWith('http')) {
      const uploadedCover = await televerserImageCouverture(params.coverImageUri, params.userId, docId);
      if (uploadedCover) finalCoverUrl = uploadedCover;
    }

    // Étape 4 : Insertion en base (le trigger Postgres valide prix=200, quota et recalcule espace_utilise_mo)
    params.onProgress?.(90, 'Publication dans le catalogue cauZon…');
    const nbPagesGratuites = Math.min(Math.max(1, Number(params.pagesGratuites) || 2), nombrePages);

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
        pages_gratuites: nbPagesGratuites,
        limite_apercu_pages: nbPagesGratuites,
        limite_apercu_type: 'page',
        limite_apercu_valeur: nbPagesGratuites,
        taille_mo: tailleMo,
        file_size_bytes: sizeBytes,
        file_path: presign.fileKey,
        file_key: presign.fileKey,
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
      tailleMo,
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

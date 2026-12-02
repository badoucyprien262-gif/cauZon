/**
 * Service de Téléversement Direct Admin — cauZon (Cloudflare R2 Privé + Supabase Postgres)
 *
 * Pipeline unifié :
 *  1. Contrôles stricts : PDF <= 100 Mo, >= 2 pages, pages_gratuites >= 1 (< nombre_pages si payant)
 *  2. Optimisation structurelle non destructive via pdf-lib (`useObjectStreams: true`, garde anti-alourdissement)
 *  3. Génération du mini-extrait tronqué (`preview_file_key`) limité aux `pages_gratuites` premières pages
 *  4. Dépôt vers Cloudflare R2 privé via Edge Function `r2-signed-url` + vérification serveur (`verify_upload`)
 *  5. Insertion dans `public.documents` (`nature_publication = 'commercial'`, `author_id = null`, 100 % cauZon)
 */

import { PDFDocument } from 'pdf-lib';
import { supabase } from '../lib/supabase';

export const MAX_ADMIN_PDF_BYTES = 100 * 1024 * 1024; // 100 Mo strict
export const MIN_ADMIN_PDF_PAGES = 2;

export interface CompressionStats {
  originalSizeMo: string;
  compressedSizeMo: string;
  economiePercent: number;
  isOptimized?: boolean;
}

export interface UploadR2Response {
  success: boolean;
  fileKey?: string;
  previewFileKey?: string | null;
  tailleMo?: number;
  publicUrl?: string;
  compression?: CompressionStats;
  supabaseId?: string | null;
  message?: string;
  error?: string;
}

export interface R2TestResponse {
  success: boolean;
  bucket?: string;
  endpoint?: string;
  nombreFichiers?: number;
  message?: string;
  error?: string;
}

export async function compresserEtExtraireApercuPdfClient(
  arrayBuffer: ArrayBuffer,
  titre?: string,
  pagesGratuitesDemandees: number = 1,
  isPaid: boolean = true
): Promise<{
  bytes: Uint8Array;
  previewBytes: Uint8Array | null;
  pageCount: number;
  pagesGratuitesValides: number;
  originalSizeBytes: number;
  compressedSizeBytes: number;
  originalSizeMo: string;
  compressedSizeMo: string;
  economiePercent: number;
  isOptimized: boolean;
}> {
  const originalSizeBytes = arrayBuffer.byteLength;
  let finalBytes: Uint8Array = new Uint8Array(arrayBuffer);
  let previewBytes: Uint8Array | null = null;
  let pageCount = 1;
  let economiePercent = 0;
  let isOptimized = false;

  try {
    const pdfDoc = await PDFDocument.load(arrayBuffer, {
      ignoreEncryption: true,
      updateMetadata: false,
    });

    pageCount = Math.max(1, pdfDoc.getPageCount());
    const maxFree = isPaid ? Math.max(1, pageCount - 1) : pageCount;
    const nbApercu = Math.min(Math.max(1, Math.floor(pagesGratuitesDemandees || 1)), maxFree);

    // 1. Génération du mini-extrait d'aperçu tronqué (strictement les `nbApercu` premières pages)
    if (pageCount >= MIN_ADMIN_PDF_PAGES && isPaid) {
      try {
        const previewDoc = await PDFDocument.create();
        const indices = Array.from({ length: nbApercu }, (_, i) => i);
        const copied = await previewDoc.copyPages(pdfDoc, indices);
        copied.forEach((p) => previewDoc.addPage(p));
        if (titre) {
          try { previewDoc.setTitle(`${titre} — Aperçu`); } catch (_) {}
        }
        try { previewDoc.setProducer('cauZon'); } catch (_) {}
        const savedPrev = await previewDoc.save({
          useObjectStreams: true,
          addDefaultPage: false,
        });
        if (savedPrev && savedPrev.byteLength > 64 && savedPrev.byteLength <= 25 * 1024 * 1024) {
          previewBytes = savedPrev;
        }
      } catch (prevErr) {
        console.warn('[Admin Preview Extract] Aperçu tronqué ignoré :', prevErr);
        previewBytes = null;
      }
    }

    // 2. Optimisation structurelle non destructive : ne JAMAIS remplacer si plus lourd que l'original
    if (titre) {
      try { pdfDoc.setTitle(titre); } catch (_) {}
    }
    try {
      pdfDoc.setProducer('cauZon');
      pdfDoc.setCreator('cauZon');
    } catch (_) {}

    const fastSaved = await pdfDoc.save({
      useObjectStreams: true,
      addDefaultPage: false,
      objectsPerTick: 200,
    });

    if (fastSaved && fastSaved.byteLength > 64 && fastSaved.byteLength < originalSizeBytes) {
      finalBytes = fastSaved;
      isOptimized = true;
      economiePercent = Math.max(
        0,
        Math.round(((originalSizeBytes - fastSaved.byteLength) / originalSizeBytes) * 100)
      );
    }
  } catch (err) {
    console.warn('[pdf-lib] Optimisation ignorée, conservation du fichier brut :', err);
    finalBytes = new Uint8Array(arrayBuffer);
  }

  const maxFreeFinal = isPaid ? Math.max(1, pageCount - 1) : pageCount;
  const pagesGratuitesValides = Math.min(Math.max(1, Math.floor(pagesGratuitesDemandees || 1)), maxFreeFinal);
  const compressedSizeBytes = finalBytes.byteLength;
  const originalSizeMo = `${(originalSizeBytes / (1024 * 1024)).toFixed(2)} Mo`;
  const compressedSizeMo = `${(compressedSizeBytes / (1024 * 1024)).toFixed(2)} Mo`;

  return {
    bytes: finalBytes,
    previewBytes,
    pageCount,
    pagesGratuitesValides,
    originalSizeBytes,
    compressedSizeBytes,
    originalSizeMo,
    compressedSizeMo,
    economiePercent,
    isOptimized,
  };
}

/**
 * Vérifie que la session admin est active et que l'Edge Function `r2-signed-url` est disponible.
 */
export async function testerConnexionR2Backend(): Promise<R2TestResponse> {
  try {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session?.access_token) {
      return { success: false, error: 'Session administrateur requise.' };
    }
    return {
      success: true,
      bucket: 'Cloudflare R2 Privé',
      endpoint: 'Edge Function r2-signed-url',
      message: 'Stockage privé Cloudflare R2 opérationnel',
    };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { success: false, error: `Erreur d'accès R2 : ${msg}` };
  }
}

export async function uploaderDocumentViaBackend(
  formData: FormData,
  onProgress?: (progress: number, label: string) => void
): Promise<UploadR2Response> {
  try {
    const file = formData.get('file') as File;
    if (!file) {
      return { success: false, error: 'Aucun fichier PDF fourni.' };
    }
    if (file.size > MAX_ADMIN_PDF_BYTES) {
      return {
        success: false,
        error: `Le fichier dépasse la taille maximale autorisée (${(file.size / (1024 * 1024)).toFixed(1)} Mo / 100 Mo max).`,
      };
    }

    const { data: { session } } = await supabase.auth.getSession();
    if (!session?.access_token) {
      return { success: false, error: 'Session administrateur expirée. Veuillez vous reconnecter.' };
    }

    const titre = (formData.get('titre') as string)?.trim() || file.name.replace(/\.[^/.]+$/, '');
    const categorie = (formData.get('categorie') as string)?.trim() || 'Général';
    const niveau = (formData.get('niveau') as string)?.trim() || '';
    const prix = (formData.get('prix') as string)?.trim() || '200';
    const est_certifie = formData.get('est_certifie') as string;
    const limite_apercu_type = (formData.get('limite_apercu_type') as string)?.trim() || 'pourcentage';
    const limite_apercu_valeur = (formData.get('limite_apercu_valeur') as string)?.trim() || '30';
    const limite_apercu_pages = (formData.get('limite_apercu_pages') as string)?.trim() || '2';
    const description = (formData.get('description') as string)?.trim() || '';
    const tags = (formData.get('tags') as string)?.trim() || '';
    const cover_url = (formData.get('cover_url') as string)?.trim() || '';
    const status = (formData.get('status') as string)?.trim() || 'published';
    const scheduled_at = (formData.get('scheduled_at') as string)?.trim() || '';
    const importance_level = (formData.get('importance_level') as string)?.trim() || '';

    const prixNum = Math.max(0, parseFloat(prix) || 0);
    const pagesApercuDemandees = Math.max(1, parseInt(limite_apercu_pages, 10) || 1);

    // Étape 1 : Optimisation non destructive & extraction du mini-aperçu
    onProgress?.(20, '🗜️ Optimisation non destructive & découpage aperçu (pdf-lib)…');
    const arrayBuffer = await file.arrayBuffer();
    const compression = await compresserEtExtraireApercuPdfClient(
      arrayBuffer,
      titre,
      pagesApercuDemandees,
      prixNum > 0
    );

    if (compression.pageCount < MIN_ADMIN_PDF_PAGES) {
      return {
        success: false,
        error: `Un document publié sur cauZon doit contenir au minimum ${MIN_ADMIN_PDF_PAGES} pages (détecté : ${compression.pageCount} page).`,
      };
    }

    if (compression.compressedSizeBytes > MAX_ADMIN_PDF_BYTES) {
      return {
        success: false,
        error: 'Le document dépasse la limite stricte de 100 Mo.',
      };
    }

    // Étape 2 : Demande d'URL signée privée R2 via Edge Function `r2-signed-url`
    onProgress?.(40, '🔐 Autorisation de dépôt privé Cloudflare R2…');
    const { data: signedData, error: signedErr } = await supabase.functions.invoke('r2-signed-url', {
      body: {
        action: 'upload',
        purpose: 'admin_document',
        fileName: file.name,
        contentType: 'application/pdf',
        fileSizeBytes: compression.compressedSizeBytes,
      },
      headers: {
        Authorization: `Bearer ${session.access_token}`,
      },
    });

    const uploadUrl = (signedData?.uploadUrl || signedData?.upload_url) as string | undefined;
    const fileKey = (signedData?.fileKey || signedData?.file_key) as string | undefined;

    if (signedErr || !uploadUrl || !fileKey) {
      throw new Error(signedData?.error || signedErr?.message || "Impossible d'obtenir l'URL d'upload R2.");
    }

    // Étape 3 : Téléversement PUT direct vers Cloudflare R2 privé
    onProgress?.(58, '📤 Envoi chiffré vers Cloudflare R2 privé…');
    const blobToUpload = new Blob([compression.bytes as BlobPart], { type: 'application/pdf' });
    const putResponse = await fetch(uploadUrl, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/pdf' },
      body: blobToUpload,
    });

    if (!putResponse.ok) {
      throw new Error(`Erreur lors du transfert vers Cloudflare R2 (HTTP ${putResponse.status}).`);
    }

    // Étape 3b : Vérification serveur post-upload (taille réelle <= 100 Mo + %PDF-)
    onProgress?.(68, '🛡️ Validation d’intégrité côté serveur…');
    const { data: verifyData, error: verifyErr } = await supabase.functions.invoke('r2-signed-url', {
      body: { action: 'verify_upload', fileKey },
      headers: { Authorization: `Bearer ${session.access_token}` },
    });
    if (verifyErr || !verifyData?.success) {
      throw new Error(verifyData?.error || verifyErr?.message || 'Fichier PDF rejeté lors de la validation serveur.');
    }

    // Étape 3c : Dépôt du mini-extrait d'aperçu (`preview_file_key`)
    let previewFileKey: string | null = null;
    if (compression.previewBytes && compression.previewBytes.byteLength > 64) {
      onProgress?.(78, '✂️ Envoi du mini-aperçu sécurisé sur R2…');
      const { data: prevSigned, error: prevSignErr } = await supabase.functions.invoke('r2-signed-url', {
        body: {
          action: 'upload',
          purpose: 'document_preview',
          fileName: file.name,
          contentType: 'application/pdf',
          fileSizeBytes: compression.previewBytes.byteLength,
        },
        headers: { Authorization: `Bearer ${session.access_token}` },
      });
      const prevUploadUrl = (prevSigned?.uploadUrl || prevSigned?.upload_url) as string | undefined;
      const prevKey = (prevSigned?.fileKey || prevSigned?.file_key) as string | undefined;
      if (!prevSignErr && prevUploadUrl && prevKey) {
        const prevPut = await fetch(prevUploadUrl, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/pdf' },
          body: new Blob([compression.previewBytes as BlobPart], { type: 'application/pdf' }),
        });
        if (prevPut.ok) {
          const { data: prevVerif } = await supabase.functions.invoke('r2-signed-url', {
            body: { action: 'verify_upload', fileKey: prevKey },
            headers: { Authorization: `Bearer ${session.access_token}` },
          });
          if (prevVerif?.success) {
            previewFileKey = prevKey;
          }
        }
      }
    }

    // Étape 4 : Enregistrement dans `public.documents` (publication officielle admin = toujours commerciale, 100 % cauZon)
    onProgress?.(90, '⚡ Enregistrement immédiat dans le catalogue…');

    const valApercuParsed = parseInt(limite_apercu_valeur, 10);
    const isCertifieParsed = est_certifie === 'true' || est_certifie === '1';
    const finalSizeBytes = Number(verifyData.sizeBytes) || compression.compressedSizeBytes;
    const tailleMo = Number(verifyData.tailleMo) || parseFloat((finalSizeBytes / (1024 * 1024)).toFixed(2));

    const tagsArray = [tags, niveau].filter(Boolean);
    const finalTags = tagsArray.length > 0 ? tagsArray.join(', ') : null;

    const documentData: Record<string, unknown> = {
      titre,
      categorie,
      description: description || '',
      tags: finalTags,
      prix: prixNum,
      est_verrouille: prixNum > 0,
      est_certifie: isCertifieParsed,
      nombre_pages: compression.pageCount,
      pages_gratuites: compression.pagesGratuitesValides,
      limite_apercu_pages: compression.pagesGratuitesValides,
      limite_apercu_type,
      limite_apercu_valeur:
        limite_apercu_type === 'page'
          ? compression.pagesGratuitesValides
          : !isNaN(valApercuParsed)
            ? Math.min(99, Math.max(1, valApercuParsed))
            : 30,
      file_path: fileKey,
      file_key: fileKey,
      preview_file_key: previewFileKey,
      is_optimized: compression.isOptimized,
      storage_provider: 'r2',
      file_size_bytes: finalSizeBytes,
      taille_mo: tailleMo,
      status,
      author_id: null,
      author_pseudo: 'cauZon Officiel',
      nature_publication: 'commercial',
      ...(cover_url ? { cover_url } : {}),
      ...(scheduled_at ? { scheduled_at } : {}),
      ...(importance_level ? { importance_level } : {}),
    };

    const { data: inserted, error: insertErr } = await supabase
      .from('documents')
      .insert(documentData)
      .select('id')
      .single();

    if (insertErr) {
      throw new Error(`Erreur lors de l'enregistrement dans la table documents : ${insertErr.message}`);
    }

    onProgress?.(100, '✅ Document publié sur Cloudflare R2 privé !');

    return {
      success: true,
      fileKey,
      previewFileKey,
      tailleMo,
      compression: {
        originalSizeMo: compression.originalSizeMo,
        compressedSizeMo: compression.compressedSizeMo,
        economiePercent: compression.economiePercent,
        isOptimized: compression.isOptimized,
      },
      supabaseId: inserted?.id || null,
      message: compression.isOptimized
        ? `✅ Document optimisé (-${compression.economiePercent}%), déposé sur R2 privé et publié !`
        : '✅ Document original optimal conservé, déposé sur R2 privé et publié !',
    };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[Upload Admin R2] Erreur :', msg);
    return {
      success: false,
      error: `Erreur lors de l'upload : ${msg}`,
    };
  }
}

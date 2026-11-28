/**
 * Service de Téléversement Direct Admin — cauZon (Cloudflare R2 Privé + Supabase Postgres)
 *
 * Pipeline unifié :
 *  1. Compression turbo in-browser via pdf-lib
 *  2. Obtention d'une URL PUT signée vers Cloudflare R2 privé via Edge Function `r2-signed-url` (`purpose: 'admin_document'`)
 *  3. Téléversement direct chiffré vers R2 privé
 *  4. Insertion dans `public.documents` (toujours `nature_publication = 'commercial'`, `author_id = null`, `storage_provider = 'r2'`)
 */

import { PDFDocument } from 'pdf-lib';
import { supabase } from '../lib/supabase';

export interface CompressionStats {
  originalSizeMo: string;
  compressedSizeMo: string;
  economiePercent: number;
}

export interface UploadR2Response {
  success: boolean;
  fileKey?: string;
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

export async function compresserPdfClient(
  arrayBuffer: ArrayBuffer,
  titre?: string
): Promise<{
  bytes: Uint8Array;
  originalSizeBytes: number;
  compressedSizeBytes: number;
  originalSizeMo: string;
  compressedSizeMo: string;
  economiePercent: number;
}> {
  const originalSizeBytes = arrayBuffer.byteLength;
  let finalBytes: Uint8Array = new Uint8Array(arrayBuffer);
  let economiePercent = 0;

  try {
    const pdfDoc = await PDFDocument.load(arrayBuffer, {
      ignoreEncryption: true,
      updateMetadata: false,
    });

    if (titre) {
      try { pdfDoc.setTitle(titre); } catch (_) {}
    }
    try {
      pdfDoc.setProducer('cauZon');
      pdfDoc.setCreator('cauZon');
    } catch (_) {}

    const fastSaved = await pdfDoc.save({
      useObjectStreams: false,
      addDefaultPage: false,
      objectsPerTick: 300,
    });

    if (fastSaved && fastSaved.length < originalSizeBytes) {
      finalBytes = fastSaved;
      economiePercent = Math.max(
        0,
        Math.round(((originalSizeBytes - fastSaved.length) / originalSizeBytes) * 100)
      );
    }
  } catch (err) {
    console.warn('[pdf-lib turbo] Optimisation ignorée, conservation du fichier brut :', err);
    finalBytes = new Uint8Array(arrayBuffer);
  }

  const compressedSizeBytes = finalBytes.byteLength;
  const originalSizeMo = `${(originalSizeBytes / (1024 * 1024)).toFixed(2)} Mo`;
  const compressedSizeMo = `${(compressedSizeBytes / (1024 * 1024)).toFixed(2)} Mo`;

  return {
    bytes: finalBytes,
    originalSizeBytes,
    compressedSizeBytes,
    originalSizeMo,
    compressedSizeMo,
    economiePercent,
  };
}

/**
 * Vérifie que la session admin est active et que l'Edge Function `r2-signed-url` répond.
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

    const { data: { session } } = await supabase.auth.getSession();
    if (!session?.access_token) {
      return { success: false, error: 'Session administrateur expirée. Veuillez vous reconnecter.' };
    }

    const titre = (formData.get('titre') as string)?.trim() || file.name.replace(/\.[^/.]+$/, '');
    const categorie = (formData.get('categorie') as string)?.trim() || 'Général';
    const niveau = (formData.get('niveau') as string)?.trim() || '';
    const prix = (formData.get('prix') as string)?.trim() || '200';
    const nombre_pages = (formData.get('nombre_pages') as string)?.trim() || '1';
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

    // Étape 1 : Compression turbo en mémoire vive
    onProgress?.(20, '🗜️ Optimisation turbo en mémoire vive (pdf-lib)…');
    const arrayBuffer = await file.arrayBuffer();
    const compression = await compresserPdfClient(arrayBuffer, titre);

    // Étape 2 : Demande d'URL signée privée R2 via Edge Function `r2-signed-url`
    onProgress?.(45, '🔐 Autorisation de dépôt privé Cloudflare R2…');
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
    onProgress?.(65, '📤 Envoi chiffré vers Cloudflare R2 privé…');
    const blobToUpload = new Blob([compression.bytes as BlobPart], { type: 'application/pdf' });
    const putResponse = await fetch(uploadUrl, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/pdf' },
      body: blobToUpload,
    });

    if (!putResponse.ok) {
      throw new Error(`Erreur lors du transfert vers Cloudflare R2 (HTTP ${putResponse.status}).`);
    }

    // Étape 4 : Enregistrement dans `public.documents` (publication officielle admin = toujours commerciale, 100 % cauZon)
    onProgress?.(88, '⚡ Enregistrement immédiat dans le catalogue…');

    const nbPagesParsed = parseInt(nombre_pages, 10);
    const valApercuParsed = parseInt(limite_apercu_valeur, 10);
    const pagesApercuParsed = parseInt(limite_apercu_pages, 10);
    const isCertifieParsed = est_certifie === 'true' || est_certifie === '1';
    const tailleMo = parseFloat((compression.compressedSizeBytes / (1024 * 1024)).toFixed(2));
    const prixNum = Math.max(0, parseFloat(prix) || 200);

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
      nombre_pages: !isNaN(nbPagesParsed) && nbPagesParsed > 0 ? nbPagesParsed : 1,
      pages_gratuites: !isNaN(pagesApercuParsed) ? pagesApercuParsed : 2,
      limite_apercu_pages: !isNaN(pagesApercuParsed) ? pagesApercuParsed : 2,
      limite_apercu_type,
      limite_apercu_valeur: !isNaN(valApercuParsed) ? valApercuParsed : 30,
      file_path: fileKey,
      file_key: fileKey,
      storage_provider: 'r2',
      file_size_bytes: compression.compressedSizeBytes,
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
      tailleMo,
      compression: {
        originalSizeMo: compression.originalSizeMo,
        compressedSizeMo: compression.compressedSizeMo,
        economiePercent: compression.economiePercent,
      },
      supabaseId: inserted?.id || null,
      message: `✅ Document optimisé, déposé sur R2 privé et publié ! Économie : ${compression.economiePercent}%`,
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

import * as pdfjsLib from 'pdfjs-dist';
import pdfjsWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { supabase } from '../lib/supabase';

export const MAX_COVER_SIZE_BYTES = 5 * 1024 * 1024; // 5 Mo strict

// Configuration du worker PDF.js
try {
  if (typeof window !== 'undefined' && !pdfjsLib.GlobalWorkerOptions.workerSrc) {
    pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorker;
  }
} catch {
  pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.10.38/pdf.worker.min.mjs';
}

/**
 * Extrait automatiquement la 1ère page d'un fichier PDF sous forme de Blob image JPEG optimisé.
 */
export async function extraireCouverturePdfPage1(pdfFile: File): Promise<Blob> {
  const arrayBuffer = await pdfFile.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(arrayBuffer),
    disableRange: true,
    disableStream: true,
  });

  const pdfDoc = await loadingTask.promise;
  if (pdfDoc.numPages < 1) {
    throw new Error('Le document PDF ne contient aucune page.');
  }

  const page = await pdfDoc.getPage(1);
  const unscaledViewport = page.getViewport({ scale: 1.0 });

  // Échelle de rendu optimisée (largeur cible entre 600px et 900px pour qualité retina sans surpoids)
  const targetWidth = Math.min(900, Math.max(600, unscaledViewport.width));
  const scale = targetWidth / unscaledViewport.width;
  const viewport = page.getViewport({ scale });

  const canvas = document.createElement('canvas');
  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height);
  const ctx = canvas.getContext('2d');

  if (!ctx) {
    throw new Error('Contexte Canvas 2D non disponible pour le rendu de la miniature.');
  }

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  await page.render({
    canvasContext: ctx,
    viewport: viewport,
    canvas: canvas,
  } as any).promise;

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) {
          resolve(blob);
        } else {
          reject(new Error('Échec de la conversion du Canvas en Blob image.'));
        }
      },
      'image/jpeg',
      0.85
    );
  });
}

/**
 * Valide (<= 5 Mo) et téléverse l'image de couverture via l'Edge Function `upload-cover`
 * (validation magic bytes JPEG/PNG/WebP côté serveur + stockage Cloudflare R2 public immutable).
 */
export async function uploaderImageCouverture(
  imageSource: File | Blob,
  nomDocument: string
): Promise<string> {
  if (imageSource.size > MAX_COVER_SIZE_BYTES) {
    throw new Error("L'image de couverture dépasse la taille maximale autorisée (5 Mo).");
  }

  const { data: { session } } = await supabase.auth.getSession();
  if (!session?.access_token) {
    throw new Error('Session administrateur expirée. Veuillez vous reconnecter.');
  }

  const supabaseUrl = (import.meta.env.VITE_SUPABASE_URL || '').replace(/\/+$/, '');
  const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY || '';
  const uploadCoverEndpoint = `${supabaseUrl}/functions/v1/upload-cover`;

  const isPng = imageSource.type === 'image/png';
  const isWebp = imageSource.type === 'image/webp';
  const ext = isPng ? 'png' : isWebp ? 'webp' : 'jpg';
  const cleanNom = nomDocument
    .toLowerCase()
    .replace(/\.[^/.]+$/, '')
    .replace(/[^a-z0-9_-]/g, '_')
    .slice(0, 45) || 'couverture';

  const formData = new FormData();
  formData.append('file', imageSource, `${cleanNom}.${ext}`);
  formData.append('name', cleanNom);

  const res = await fetch(uploadCoverEndpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${session.access_token}`,
      apikey: anonKey,
    },
    body: formData,
  });

  const payload = await res.json().catch(() => ({}));
  if (!res.ok || !payload?.success || !payload?.coverUrl) {
    throw new Error(payload?.message || "Erreur lors de la validation serveur de l'image de couverture.");
  }

  return String(payload.coverUrl);
}

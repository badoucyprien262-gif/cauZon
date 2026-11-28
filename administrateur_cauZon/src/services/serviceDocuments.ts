import { supabase } from '../lib/supabase';
import type { DocumentRow } from '../types';
import { PDFDocument } from 'pdf-lib';
import { sendRemotePushNotification } from './servicePushNotifications';

export const BUCKET_DOCS = 'cours-documents';

export const extraireNombrePagesPdf = async (file: File): Promise<number> => {
  try {
    const arrayBuffer = await file.arrayBuffer();
    const pdfDoc = await PDFDocument.load(arrayBuffer, { ignoreEncryption: true });
    return pdfDoc.getPageCount();
  } catch {
    return 1;
  }
};

export const fetchDocuments = async (): Promise<DocumentRow[]> => {
  const { data, error } = await supabase
    .from('documents')
    .select('*')
    .is('deleted_at', null)
    .order('created_at', { ascending: false });

  if (error) {
    console.error('Erreur chargement documents Supabase :', error);
    throw error;
  }
  return (data ?? []) as DocumentRow[];
};

/**
 * Demande une URL signée d'upload privé vers Cloudflare R2 via Edge Function `r2-signed-url`.
 */
async function demanderUrlUploadR2Admin(fileName: string, fileSizeBytes: number): Promise<{ uploadUrl: string; fileKey: string }> {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session?.access_token) {
    throw new Error('Session administrateur expirée. Veuillez vous reconnecter.');
  }

  const { data, error } = await supabase.functions.invoke('r2-signed-url', {
    body: {
      action: 'upload',
      purpose: 'admin_document',
      fileName,
      contentType: 'application/pdf',
      fileSizeBytes,
    },
    headers: {
      Authorization: `Bearer ${session.access_token}`,
    },
  });

  const uploadUrl = (data?.uploadUrl || data?.upload_url) as string | undefined;
  const fileKey = (data?.fileKey || data?.file_key) as string | undefined;

  if (error || !uploadUrl || !fileKey) {
    throw new Error(data?.error || error?.message || "Impossible d'obtenir l'URL d'upload privé R2.");
  }

  return { uploadUrl, fileKey };
}

/**
 * Publication directe admin :
 * - PDF envoyé sur Cloudflare R2 privé (`storage_provider = 'r2'`)
 * - Couverture sur bucket public dédié `cours-documents/covers/...`
 * - Publications admin TOUJOURS commerciales (`nature_publication = 'commercial'`, `author_id = null`, 100 % cauZon)
 */
export const publishDocument = async (
  wizardData: {
    titre: string; description: string; categorie: string; tags: string;
    prix: string; estCertifie: boolean; nombre_pages: string; taille_mo: string;
    limiteApercuType: string; limiteApercuValeur: string;
    status: string; scheduled_at: string; importance_level: string;
  },
  pdfFile: File | null,
  coverFile: File | null
): Promise<void> => {
  if (!pdfFile) throw new Error('Fichier PDF manquant.');

  // 1. Upload du PDF vers Cloudflare R2 privé
  const { uploadUrl, fileKey } = await demanderUrlUploadR2Admin(pdfFile.name, pdfFile.size);
  const putRes = await fetch(uploadUrl, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/pdf' },
    body: pdfFile,
  });
  if (!putRes.ok) {
    throw new Error(`Erreur upload PDF privé R2 (HTTP ${putRes.status}).`);
  }

  // 2. Upload de la couverture sur bucket public
  let finalCoverUrl: string | null = null;
  if (coverFile) {
    const cleanCoverName = `covers/${Date.now()}_${coverFile.name.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
    const { error: coverErr } = await supabase.storage.from(BUCKET_DOCS).upload(cleanCoverName, coverFile, { upsert: false });
    if (!coverErr) {
      const { data: urlData } = supabase.storage.from(BUCKET_DOCS).getPublicUrl(cleanCoverName);
      finalCoverUrl = urlData?.publicUrl ?? null;
    }
  }

  let pagesCount = parseInt(wizardData.nombre_pages);
  if (!pagesCount || isNaN(pagesCount) || pagesCount <= 0) {
    pagesCount = await extraireNombrePagesPdf(pdfFile);
  }

  const pagesGratuites = wizardData.limiteApercuType === 'page'
    ? Math.max(0, parseInt(wizardData.limiteApercuValeur) || 1)
    : Math.max(1, Math.round(pagesCount * ((parseInt(wizardData.limiteApercuValeur) || 30) / 100)));

  const payload = {
    titre: wizardData.titre,
    description: wizardData.description,
    categorie: wizardData.categorie,
    tags: wizardData.tags?.trim() || null,
    prix: parseInt(wizardData.prix) || 200,
    est_certifie: wizardData.estCertifie,
    est_verrouille: true,
    nombre_pages: pagesCount,
    pages_gratuites: pagesGratuites,
    limite_apercu_pages: pagesGratuites,
    limite_apercu_type: wizardData.limiteApercuType,
    limite_apercu_valeur: parseInt(wizardData.limiteApercuValeur) || 30,
    taille_mo: parseFloat(wizardData.taille_mo) || parseFloat((pdfFile.size / (1024 * 1024)).toFixed(2)),
    file_size_bytes: pdfFile.size,
    file_path: fileKey,
    file_key: fileKey,
    storage_provider: 'r2',
    author_id: null,
    author_pseudo: 'cauZon Officiel',
    nature_publication: 'commercial',
    cover_url: finalCoverUrl,
    scheduled_at: wizardData.status === 'scheduled' && wizardData.scheduled_at
      ? new Date(wizardData.scheduled_at).toISOString() : null,
    importance_level: wizardData.importance_level,
    status: wizardData.status
  };

  const { error: insertErr } = await supabase.from('documents').insert([payload]);
  if (insertErr) throw insertErr;

  if (payload.status === 'published') {
    sendRemotePushNotification({
      title: `📚 Nouveau document disponible !`,
      body: `"${wizardData.titre}" vient d'être mis en ligne dans la catégorie ${wizardData.categorie || 'Général'}.`,
      data: { type: 'document', id: wizardData.titre }
    }).catch(() => {});
  }
};

export const updateDocumentPaywall = async (
  docId: string,
  type: 'page' | 'pourcentage' | 'fluide',
  valeur: number
): Promise<void> => {
  const roundedVal = Math.round(valeur);
  const { error } = await supabase.from('documents').update({
    limite_apercu_type: type,
    limite_apercu_valeur: roundedVal,
    limite_apercu_pages: type === 'page' ? roundedVal : 1,
    pages_gratuites: type === 'page' ? roundedVal : 1,
  }).eq('id', docId);
  if (error) throw error;
};

export const toggleDocumentStatus = async (docId: string, currentStatus: string | null): Promise<void> => {
  const newStatus = currentStatus === 'published' ? 'inactif' : 'published';
  const { error } = await supabase.from('documents').update({ status: newStatus }).eq('id', docId);
  if (error) throw error;
};

export const toggleDocumentCertified = async (docId: string, current: boolean | null): Promise<void> => {
  const { error } = await supabase.from('documents').update({ est_certifie: !current }).eq('id', docId);
  if (error) throw error;
};

/**
 * Soft-delete officiel conforme à la règle d'immunité 4.3 via RPC `supprimer_document_catalogue`.
 * Le document disparaît immédiatement du catalogue public mais reste lisible pour tous les utilisateurs
 * qui le possèdent déjà dans leur bibliothèque (`user_library_items`).
 */
export const deleteDocument = async (doc: DocumentRow): Promise<{ active_library_holders: number; message: string }> => {
  const { data, error } = await supabase.rpc('supprimer_document_catalogue', {
    p_document_id: doc.id,
  });

  if (error) throw new Error(error.message || 'Erreur lors du retrait du document.');
  const res = (data || {}) as { success?: boolean; message?: string; active_library_holders?: number };
  if (res.success === false) {
    throw new Error(res.message || 'Impossible de retirer ce document.');
  }

  return {
    active_library_holders: Number(res.active_library_holders ?? 0),
    message: res.message || 'Document retiré du catalogue public (immunité bibliothèque préservée).',
  };
};

export const getDocumentPublicUrl = (filePath: string): string => {
  const cleanPath = filePath.trim().replace(/[\r\n]+/g, '');
  const { data } = supabase.storage.from(BUCKET_DOCS).getPublicUrl(cleanPath);
  return data.publicUrl;
};

/**
 * Résout l'URL de prévisualisation d'un document dans le dashboard admin :
 * - Si stocké sur R2 privé (`storage_provider === 'r2'` ou `file_key`), demande une URL signée courte via `r2-signed-url`.
 * - Sinon, fallback sur le bucket Supabase Storage public.
 */
export const getDocumentPreviewUrl = async (doc: DocumentRow): Promise<string> => {
  if (doc.storage_provider === 'r2' || doc.file_key) {
    const { data: { session } } = await supabase.auth.getSession();
    if (session?.access_token) {
      const { data, error } = await supabase.functions.invoke('r2-signed-url', {
        body: { action: 'read', documentId: doc.id },
        headers: { Authorization: `Bearer ${session.access_token}` },
      });
      const previewSignedUrl = (data?.signedUrl || data?.signed_url) as string | undefined;
      if (!error && previewSignedUrl) {
        return previewSignedUrl;
      }
    }
  }
  return getDocumentPublicUrl(doc.file_path ?? '');
};

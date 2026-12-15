/**
 * Adaptateur transfert / export fichiers Web / PWA (PC, Android PWA, iOS Safari).
 * - Gère spécifiquement iOS Safari / PWA standalone (`navigator.share({ files })` → repli `window.open`).
 * - Révocation différée 60 s de l'URL `blob:` pour ne jamais couper le gestionnaire de téléchargements.
 * - Zéro import natif (`expo-file-system`, `expo-sharing`).
 */
import type { ResultatExportPdf } from './fileTransfer';

export type { ResultatExportPdf };

export function estEnvironnementWebTransfert(): boolean {
  return true;
}

export async function enregistrerPdfDansAppareilPlateforme(
  pdfBytes: Uint8Array,
  fileName: string
): Promise<ResultatExportPdf> {
  const blob = new Blob([pdfBytes as any], { type: 'application/pdf' });
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  const isIosWeb =
    /iPad|iPhone|iPod/i.test(ua) ||
    (typeof navigator !== 'undefined' &&
      navigator.platform === 'MacIntel' &&
      (navigator.maxTouchPoints || 0) > 1);

  if (isIosWeb && typeof navigator !== 'undefined' && typeof (navigator as any).share === 'function') {
    try {
      const pdfFile = new File([blob], fileName, { type: 'application/pdf' });
      const canShareFiles =
        typeof (navigator as any).canShare === 'function'
          ? (navigator as any).canShare({ files: [pdfFile] })
          : true;
      if (canShareFiles) {
        await (navigator as any).share({
          files: [pdfFile],
          title: fileName,
        });
        return {
          success: true,
          fileName,
          message: `PDF "${fileName}" prêt à être enregistré dans Fichiers.`,
        };
      }
    } catch (shareErr: any) {
      if (shareErr?.name === 'AbortError') {
        return {
          success: false,
          fileName,
          message: 'Enregistrement annulé. Vous pouvez relancer le téléchargement.',
        };
      }
    }
  }

  const url = URL.createObjectURL(blob);
  if (isIosWeb) {
    const opened = typeof window !== 'undefined' ? window.open(url, '_blank') : null;
    if (!opened) {
      const link = document.createElement('a');
      link.href = url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.download = fileName;
      link.style.display = 'none';
      document.body.appendChild(link);
      link.click();
      setTimeout(() => {
        try {
          document.body.removeChild(link);
        } catch (_) {}
      }, 2000);
    }
    setTimeout(() => {
      try {
        URL.revokeObjectURL(url);
      } catch (_) {}
    }, 60000);
    return {
      success: true,
      fileName,
      message: `PDF "${fileName}" ouvert. Touchez Partager → Enregistrer dans Fichiers.`,
    };
  }

  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  setTimeout(() => {
    try {
      document.body.removeChild(link);
    } catch (_) {}
  }, 2000);
  setTimeout(() => {
    try {
      URL.revokeObjectURL(url);
    } catch (_) {}
  }, 60000);

  return {
    success: true,
    fileName,
    message: `PDF "${fileName}" enregistré dans vos Téléchargements.`,
  };
}

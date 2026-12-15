/**
 * Contrat commun de transfert / enregistrement de fichiers PDF (export Résultats + upload R2).
 * Metro résout automatiquement `fileTransfer.web.ts` sur Web/PWA et `fileTransfer.native.ts` sur APK/iOS.
 */
export interface ResultatExportPdf {
  success: boolean;
  fileName: string;
  message: string;
}

export function estEnvironnementWebTransfert(): boolean {
  return typeof window !== 'undefined' && typeof document !== 'undefined';
}

export async function enregistrerPdfDansAppareilPlateforme(
  _pdfBytes: Uint8Array,
  fileName: string
): Promise<ResultatExportPdf> {
  return {
    success: false,
    fileName,
    message: "L'enregistrement de fichier n'est pas disponible sur cet environnement.",
  };
}

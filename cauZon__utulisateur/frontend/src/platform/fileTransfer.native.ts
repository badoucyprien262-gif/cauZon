/**
 * Adaptateur transfert / export fichiers Mobile Natif (APK Android / iOS).
 * Conserve intégralement Android StorageAccessFramework (SAF) + repli `expo-sharing`.
 */
import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import type { ResultatExportPdf } from './fileTransfer';

export type { ResultatExportPdf };

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function estEnvironnementWebTransfert(): boolean {
  return false;
}

export async function enregistrerPdfDansAppareilPlateforme(
  pdfBytes: Uint8Array,
  fileName: string
): Promise<ResultatExportPdf> {
  const base64 = uint8ToBase64(pdfBytes);

  if (Platform.OS === 'android' && FileSystem.StorageAccessFramework) {
    try {
      const permissions = await FileSystem.StorageAccessFramework.requestDirectoryPermissionsAsync();
      if (permissions.granted && permissions.directoryUri) {
        const destUri = await FileSystem.StorageAccessFramework.createFileAsync(
          permissions.directoryUri,
          fileName,
          'application/pdf'
        );
        await FileSystem.writeAsStringAsync(destUri, base64, {
          encoding: FileSystem.EncodingType.Base64,
        });
        return {
          success: true,
          fileName,
          message: `PDF "${fileName}" enregistré dans l'explorateur de fichiers de votre téléphone.`,
        };
      }
    } catch (_) {
      // Repli propre sur la feuille système de partage / enregistrement
    }
  }

  const tempPath = `${FileSystem.cacheDirectory || FileSystem.documentDirectory}${fileName}`;
  await FileSystem.writeAsStringAsync(tempPath, base64, {
    encoding: FileSystem.EncodingType.Base64,
  });

  if (await Sharing.isAvailableAsync()) {
    await Sharing.shareAsync(tempPath, {
      mimeType: 'application/pdf',
      dialogTitle: `Enregistrer ${fileName}`,
      UTI: 'com.adobe.pdf',
    });
  }

  setTimeout(() => {
    void FileSystem.deleteAsync(tempPath, { idempotent: true }).catch(() => {});
  }, 5000);

  return {
    success: true,
    fileName,
    message: `PDF "${fileName}" prêt à être enregistré dans les fichiers de votre appareil.`,
  };
}

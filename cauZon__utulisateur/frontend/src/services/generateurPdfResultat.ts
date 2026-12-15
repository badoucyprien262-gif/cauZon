// ==============================================================================
// 📄 cauZon — Générateur de Relevé / Résultat PDF d'une Seule Page (A4)
// Fichier : src/services/generateurPdfResultat.ts
//
// - Génère un PDF strictement sur 1 page A4 (595 × 842 pt) via `pdf-lib`
// - Charte académique bicolore cauZon (#FAF6EB / #FFFFFF / #6B1124)
// - Intègre la photo candidat (JPEG/PNG) ou un médaillon silhouette sobre
// - Enregistre directement le PDF dans l'explorateur de fichiers du téléphone
//   (Android SAF / iOS Fichiers / Web Téléchargements), jamais dans la bibliothèque app
// ==============================================================================

import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import type { ResultatExamenDebloque } from '../types/resultatsExamens';

async function chargerPdfLib(): Promise<{ PDFDocument: any; StandardFonts: any; rgb: any }> {
  // Sur Web, réutiliser en priorité le bundle global différé `/pdf-lib.min.js` s'il est chargé
  const globalPdfLib =
    Platform.OS === 'web' && typeof globalThis !== 'undefined' ? (globalThis as any).PDFLib : null;
  if (globalPdfLib?.PDFDocument && globalPdfLib?.StandardFonts && globalPdfLib?.rgb) {
    return globalPdfLib;
  }
  const mod: any = await import('pdf-lib');
  const resolved = mod?.PDFDocument ? mod : mod?.default || mod;
  if (!resolved?.PDFDocument) {
    throw new Error('Moteur PDF indisponible sur cet appareil.');
  }
  return resolved;
}

/**
 * Convertit le texte UTF-8 vers WinAnsi (supporté par StandardFonts Helvetica)
 * afin d'éviter toute exception `pdf-lib` sur les caractères spéciaux rares.
 */
function nettoyerTextePdf(input: string): string {
  return String(input || '')
    .replace(/\u2019|\u2018/g, "'")
    .replace(/\u2013|\u2014/g, '-')
    .replace(/\u00A0|\u202F/g, ' ')
    .replace(/\u2022/g, '-')
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, '');
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function tronquerTexteLargeur(text: string, font: any, fontSize: number, maxWidth: number): string {
  const clean = nettoyerTextePdf(text);
  if (font.widthOfTextAtSize(clean, fontSize) <= maxWidth) return clean;
  let cut = clean;
  while (cut.length > 3 && font.widthOfTextAtSize(`${cut}...`, fontSize) > maxWidth) {
    cut = cut.slice(0, -1);
  }
  return `${cut}...`;
}

async function chargerBytesPhoto(url?: string | null): Promise<{ bytes: Uint8Array; isPng: boolean } | null> {
  if (!url) return null;
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timerId = controller ? setTimeout(() => controller.abort(), 5000) : null;
  try {
    const res = await fetch(url, controller ? { signal: controller.signal } : undefined);
    if (!res.ok) return null;
    const buf = await res.arrayBuffer();
    const bytes = new Uint8Array(buf);
    if (bytes.byteLength < 12) return null;
    const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    const isPng =
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47;
    if (!isJpeg && !isPng) return null;
    return { bytes, isPng };
  } catch (_) {
    return null;
  } finally {
    if (timerId) clearTimeout(timerId);
  }
}

/**
 * Construit le binaire PDF (strictement 1 page A4) pour un résultat débloqué.
 */
export async function genererPdfResultatUnePage(
  resultat: ResultatExamenDebloque
): Promise<Uint8Array> {
  const { PDFDocument, StandardFonts, rgb } = await chargerPdfLib();
  const pdfDoc = await PDFDocument.create();
  const page = pdfDoc.addPage([595.28, 841.89]); // A4 portrait (1 page unique)
  const { width, height } = page.getSize();

  const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  const bordeaux = rgb(107 / 255, 17 / 255, 36 / 255); // #6B1124
  const bordeauxDeep = rgb(59 / 255, 11 / 255, 20 / 255); // #3B0B14
  const creme = rgb(250 / 255, 246 / 255, 235 / 255); // #FAF6EB
  const cremeBord = rgb(232 / 255, 222 / 255, 200 / 255); // #E8DEC8
  const grisTexte = rgb(92 / 255, 73 / 255, 77 / 255);
  const grisSilhouette = rgb(180 / 255, 176 / 255, 174 / 255);
  const blanc = rgb(1, 1, 1);

  const margin = 42;
  const contentW = width - margin * 2;

  // Fond page crème ivoire doux
  page.drawRectangle({ x: 0, y: 0, width, height, color: creme });

  // Bandeau d'en-tête bordeaux
  const headerH = 92;
  page.drawRectangle({
    x: 0,
    y: height - headerH,
    width,
    height: headerH,
    color: bordeaux,
  });

  page.drawText('cauZon', {
    x: margin,
    y: height - 38,
    size: 22,
    font: fontBold,
    color: creme,
  });

  page.drawText(nettoyerTextePdf('RELEVE OFFICIEL DE RESULTAT TEMPORAIRE'), {
    x: margin,
    y: height - 58,
    size: 9.5,
    font: fontBold,
    color: creme,
  });

  const titreHeader = tronquerTexteLargeur(resultat.titre, fontBold, 12.5, contentW - 140);
  page.drawText(titreHeader, {
    x: margin,
    y: height - 78,
    size: 12.5,
    font: fontBold,
    color: blanc,
  });

  const sessionLabel = nettoyerTextePdf(resultat.cleCampagne);
  const sessionW = fontBold.widthOfTextAtSize(sessionLabel, 11);
  page.drawRectangle({
    x: width - margin - sessionW - 22,
    y: height - 56,
    width: sessionW + 22,
    height: 26,
    color: bordeauxDeep,
    borderColor: creme,
    borderWidth: 0.75,
  });
  page.drawText(sessionLabel, {
    x: width - margin - sessionW - 11,
    y: height - 47,
    size: 11,
    font: fontBold,
    color: creme,
  });

  // Carte Identité Candidat (photo + nom + matricule + établissement)
  let cursorY = height - headerH - 24;
  const cardH = 128;
  const cardBottomY = cursorY - cardH;

  page.drawRectangle({
    x: margin,
    y: cardBottomY,
    width: contentW,
    height: cardH,
    color: blanc,
    borderColor: cremeBord,
    borderWidth: 1,
  });

  // Cadre photo 92 × 98 à gauche
  const photoW = 88;
  const photoH = 98;
  const photoX = margin + 16;
  const photoY = cardBottomY + 15;

  page.drawRectangle({
    x: photoX,
    y: photoY,
    width: photoW,
    height: photoH,
    color: creme,
    borderColor: cremeBord,
    borderWidth: 1,
  });

  let photoEmbedded = false;
  const photoData = await chargerBytesPhoto(resultat.photoSignedUrl);
  if (photoData) {
    try {
      const embedded = photoData.isPng
        ? await pdfDoc.embedPng(photoData.bytes)
        : await pdfDoc.embedJpg(photoData.bytes);
      const dims = embedded.scaleToFit(photoW - 4, photoH - 4);
      page.drawImage(embedded, {
        x: photoX + (photoW - dims.width) / 2,
        y: photoY + (photoH - dims.height) / 2,
        width: dims.width,
        height: dims.height,
      });
      photoEmbedded = true;
    } catch (_) {
      photoEmbedded = false;
    }
  }

  if (!photoEmbedded) {
    // Silhouette / tête grisée sobre
    const cx = photoX + photoW / 2;
    page.drawCircle({ x: cx, y: photoY + 62, size: 17, color: grisSilhouette });
    page.drawEllipse({ x: cx, y: photoY + 26, xScale: 26, yScale: 16, color: grisSilhouette });
  }

  // Bloc texte identité à droite de la photo
  const infoX = photoX + photoW + 18;
  const infoMaxW = margin + contentW - infoX - 14;

  page.drawText('CANDIDAT(E)', {
    x: infoX,
    y: cursorY - 24,
    size: 8.5,
    font: fontBold,
    color: bordeaux,
  });

  page.drawText(tronquerTexteLargeur(resultat.nomPrenoms, fontBold, 15.5, infoMaxW), {
    x: infoX,
    y: cursorY - 44,
    size: 15.5,
    font: fontBold,
    color: bordeauxDeep,
  });

  page.drawText(
    tronquerTexteLargeur(`Matricule : ${resultat.matricule}`, fontBold, 10.5, infoMaxW),
    {
      x: infoX,
      y: cursorY - 65,
      size: 10.5,
      font: fontBold,
      color: grisTexte,
    }
  );

  page.drawText(
    tronquerTexteLargeur(`Cle de verification : ${resultat.lookupKey}`, fontRegular, 9.5, infoMaxW),
    {
      x: infoX,
      y: cursorY - 82,
      size: 9.5,
      font: fontRegular,
      color: grisTexte,
    }
  );

  if (resultat.etablissement) {
    page.drawText(
      tronquerTexteLargeur(`Etablissement : ${resultat.etablissement}`, fontRegular, 9.5, infoMaxW),
      {
        x: infoX,
        y: cursorY - 99,
        size: 9.5,
        font: fontRegular,
        color: grisTexte,
      }
    );
  }

  cursorY = cardBottomY - 18;

  // Bloc Synthèse (Moyenne / Statut si renseignés)
  const hasSummary = Boolean(resultat.moyenne || resultat.statut);
  if (hasSummary) {
    const sumH = 62;
    const sumBottomY = cursorY - sumH;
    page.drawRectangle({
      x: margin,
      y: sumBottomY,
      width: contentW,
      height: sumH,
      color: blanc,
      borderColor: bordeaux,
      borderWidth: 1.1,
    });

    if (resultat.moyenne) {
      page.drawText('MOYENNE / SCORE', {
        x: margin + 18,
        y: cursorY - 22,
        size: 8.5,
        font: fontBold,
        color: grisTexte,
      });
      page.drawText(tronquerTexteLargeur(resultat.moyenne, fontBold, 17, contentW / 2 - 24), {
        x: margin + 18,
        y: cursorY - 46,
        size: 17,
        font: fontBold,
        color: bordeaux,
      });
    }

    if (resultat.statut) {
      const statutX = resultat.moyenne ? margin + contentW / 2 + 12 : margin + 18;
      page.drawText('DECISION / STATUT', {
        x: statutX,
        y: cursorY - 22,
        size: 8.5,
        font: fontBold,
        color: grisTexte,
      });
      page.drawText(tronquerTexteLargeur(resultat.statut, fontBold, 16, contentW / 2 - 24), {
        x: statutX,
        y: cursorY - 46,
        size: 16,
        font: fontBold,
        color: bordeauxDeep,
      });
    }

    cursorY = sumBottomY - 18;
  }

  // Bloc Tableau Matières & Notes (auto-adapté pour tenir STRICTEMENT sur 1 page)
  const footerReserve = 74;
  const rows = Array.isArray(resultat.matieresNotes) ? resultat.matieresNotes : [];

  if (rows.length > 0) {
    page.drawText('DETAIL DES MATIERES ET NOTES', {
      x: margin,
      y: cursorY - 12,
      size: 10,
      font: fontBold,
      color: bordeaux,
    });
    cursorY -= 22;

    const availableH = Math.max(90, cursorY - footerReserve);
    const headerRowH = 24;
    const bodyAvailH = Math.max(40, availableH - headerRowH);

    // Si beaucoup de matières (> 18), basculer automatiquement sur 2 colonnes côte à côte pour rester lisible sur 1 page
    const useTwoCols = rows.length > 18;
    const rowsPerCol = useTwoCols ? Math.ceil(rows.length / 2) : rows.length;
    const rowH = Math.max(15, Math.min(24, Math.floor(bodyAvailH / Math.max(1, rowsPerCol))));
    const fontSize = rowH >= 20 ? 9.5 : rowH >= 17 ? 8.5 : 7.5;

    const drawTableColumn = (
      colRows: typeof rows,
      xStart: number,
      colW: number
    ) => {
      const noteColW = Math.min(92, Math.max(64, colW * 0.28));
      const matColW = colW - noteColW;

      // En-tête de colonne
      page.drawRectangle({
        x: xStart,
        y: cursorY - headerRowH,
        width: colW,
        height: headerRowH,
        color: bordeaux,
      });
      page.drawText('Matiere', {
        x: xStart + 10,
        y: cursorY - 16,
        size: 9,
        font: fontBold,
        color: creme,
      });
      page.drawText('Note', {
        x: xStart + matColW + 10,
        y: cursorY - 16,
        size: 9,
        font: fontBold,
        color: creme,
      });

      let rowY = cursorY - headerRowH;
      colRows.forEach((item, idx) => {
        rowY -= rowH;
        if (rowY < footerReserve) return;
        page.drawRectangle({
          x: xStart,
          y: rowY,
          width: colW,
          height: rowH,
          color: idx % 2 === 0 ? blanc : creme,
          borderColor: cremeBord,
          borderWidth: 0.5,
        });
        const textY = rowY + Math.max(4, (rowH - fontSize) / 2);
        page.drawText(tronquerTexteLargeur(item.matiere, fontRegular, fontSize, matColW - 14), {
          x: xStart + 10,
          y: textY,
          size: fontSize,
          font: fontRegular,
          color: bordeauxDeep,
        });
        page.drawText(tronquerTexteLargeur(item.note, fontBold, fontSize, noteColW - 14), {
          x: xStart + matColW + 10,
          y: textY,
          size: fontSize,
          font: fontBold,
          color: bordeaux,
        });
      });
    };

    if (useTwoCols) {
      const gap = 14;
      const halfW = (contentW - gap) / 2;
      drawTableColumn(rows.slice(0, rowsPerCol), margin, halfW);
      drawTableColumn(rows.slice(rowsPerCol), margin + halfW + gap, halfW);
    } else {
      drawTableColumn(rows, margin, contentW);
    }
  } else if (!hasSummary) {
    // Message sobre si seul le couple Matricule + Nom est renseigné
    page.drawRectangle({
      x: margin,
      y: cursorY - 58,
      width: contentW,
      height: 58,
      color: blanc,
      borderColor: cremeBord,
      borderWidth: 1,
    });
    page.drawText(
      nettoyerTextePdf("Resultat officiel confirme pour ce matricule au titre de la session indiquee."),
      {
        x: margin + 16,
        y: cursorY - 34,
        size: 10.5,
        font: fontRegular,
        color: grisTexte,
      }
    );
  }

  // Pied de page officiel
  const dateGen = new Date().toLocaleDateString('fr-FR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
  page.drawLine({
    start: { x: margin, y: 54 },
    end: { x: width - margin, y: 54 },
    thickness: 0.8,
    color: cremeBord,
  });
  page.drawText(
    nettoyerTextePdf(`Document genere via cauZon (cauzon.ci) le ${dateGen} - Cle : ${resultat.lookupKey}`),
    {
      x: margin,
      y: 38,
      size: 8.2,
      font: fontRegular,
      color: grisTexte,
    }
  );
  page.drawText(
    nettoyerTextePdf('Page 1 / 1 - Conservez ce fichier PDF dans votre telephone (publication temporaire).'),
    {
      x: margin,
      y: 25,
      size: 8,
      font: fontBold,
      color: bordeaux,
    }
  );

  try {
    pdfDoc.setTitle(`Resultat ${resultat.lookupKey}`);
    pdfDoc.setProducer('cauZon Platform');
    pdfDoc.setCreator('cauZon Resultats');
  } catch (_) {}

  return await pdfDoc.save({ useObjectStreams: true });
}

/**
 * Génère puis enregistre le PDF d'une page directement vers l'explorateur de fichiers
 * de l'appareil (Web Téléchargements / Android SAF / iOS Fichiers).
 */
export async function telechargerPdfResultatDansAppareil(
  resultat: ResultatExamenDebloque
): Promise<{ success: boolean; fileName: string; message: string }> {
  const safeKey = resultat.lookupKey.replace(/[^A-Za-z0-9_-]+/g, '_');
  const fileName = `Resultat_${safeKey}.pdf`;

  const pdfBytes = await genererPdfResultatUnePage(resultat);

  // 1. Web / PWA : gestion dédiée iOS Safari / PWA standalone + PC / Android
  if (Platform.OS === 'web') {
    const blob = new Blob([pdfBytes as any], { type: 'application/pdf' });
    const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
    const isIosWeb =
      /iPad|iPhone|iPod/i.test(ua) ||
      (typeof navigator !== 'undefined' &&
        navigator.platform === 'MacIntel' &&
        (navigator.maxTouchPoints || 0) > 1);

    // Sur iPhone/iPad (Safari & PWA standalone), `<a download>` est ignoré après un `await` :
    // on privilégie la feuille de partage native iOS ("Enregistrer dans Fichiers") si disponible.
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
        // Poursuivre vers le fallback ouverture/téléchargement direct ci-dessous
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

  const base64 = uint8ToBase64(pdfBytes);

  // 2. Android natif : StorageAccessFramework vers le dossier choisi (Téléchargements / Documents)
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

  // 3. iOS ou repli Android : écriture en cache temporaire + feuille système "Enregistrer dans Fichiers"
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

  // Supprimer la copie temporaire du cache applicatif après partage/enregistrement
  setTimeout(() => {
    void FileSystem.deleteAsync(tempPath, { idempotent: true }).catch(() => {});
  }, 5000);

  return {
    success: true,
    fileName,
    message: `PDF "${fileName}" prêt à être enregistré dans les fichiers de votre appareil.`,
  };
}

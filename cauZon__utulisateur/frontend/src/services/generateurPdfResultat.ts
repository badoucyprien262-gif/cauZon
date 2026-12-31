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
import { enregistrerPdfDansAppareilPlateforme } from '../platform/fileTransfer';
import { structurerMatieresEnMatricePeriodique } from './detecteurFormatResultats';
import {
  estUrlPhotoCandidatValide,
  recupererPhotoCandidatDataUrl,
  signerPhotoCandidat,
} from './serviceResultatsExamens';
import { classifierErreurPwa, journaliserDiagnosticPwa } from '../utils/diagnosticPwa';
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

function extraireImagePdfDepuisBytes(bytes: Uint8Array): { bytes: Uint8Array; isPng: boolean } | null {
  if (bytes.byteLength < 12) return null;
  const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const isPng =
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47;
  if (!isJpeg && !isPng) return null;
  return { bytes, isPng };
}

function decoderDataUrlImage(dataUrl: string): { bytes: Uint8Array; isPng: boolean } | null {
  try {
    const commaIdx = dataUrl.indexOf(',');
    if (commaIdx < 0) return null;
    const b64 = dataUrl.slice(commaIdx + 1).replace(/\s+/g, '');
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    return extraireImagePdfDepuisBytes(bytes);
  } catch (_) {
    return null;
  }
}

async function fetchImageBytesAvecTimeout(
  targetUrl: string,
  timeoutMs = 7000
): Promise<{ bytes: Uint8Array; isPng: boolean } | null> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timerId = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const res = await fetch(targetUrl, {
      ...(controller ? { signal: controller.signal } : {}),
      ...(Platform.OS === 'web'
        ? { mode: 'cors' as RequestMode, credentials: 'omit' as RequestCredentials, cache: 'no-store' as RequestCache }
        : {}),
    });
    if (!res.ok) {
      journaliserDiagnosticPwa(
        'pdf-resultat-photo',
        classifierErreurPwa(null, res.status),
        `Fetch photo PDF HTTP ${res.status}`,
        { status: res.status, url: targetUrl }
      );
      return null;
    }
    const buf = await res.arrayBuffer();
    const extracted = extraireImagePdfDepuisBytes(new Uint8Array(buf));
    if (!extracted) {
      journaliserDiagnosticPwa(
        'pdf-resultat-photo',
        'IMAGE_LOAD',
        'Format binaire photo non JPEG/PNG pour pdf-lib',
        { bytes: buf.byteLength, url: targetUrl }
      );
    }
    return extracted;
  } catch (err: any) {
    journaliserDiagnosticPwa(
      'pdf-resultat-photo',
      classifierErreurPwa(err),
      err?.message || 'Echec fetch photo pour PDF (CORS/reseau/timeout)',
      { url: targetUrl }
    );
    return null;
  } finally {
    if (timerId) clearTimeout(timerId);
  }
}

async function chargerBytesPhoto(
  url?: string | null,
  entryId?: string | null
): Promise<{ bytes: Uint8Array; isPng: boolean } | null> {
  const urlsEssayees = new Set<string>();

  // 1. Data URL déjà prête
  if (url && /^data:image\//i.test(url.trim())) {
    const decoded = decoderDataUrlImage(url.trim());
    if (decoded) return decoded;
  }

  // 2. URL signée initiale
  if (estUrlPhotoCandidatValide(url) && !/^data:/i.test(String(url).trim())) {
    const cleanUrl = String(url).trim();
    urlsEssayees.add(cleanUrl);
    const direct = await fetchImageBytesAvecTimeout(cleanUrl, 7000);
    if (direct) return direct;
  }

  // 3. Re-signature fraîche (si URL signée expirée 403)
  if (entryId) {
    const resigned = await signerPhotoCandidat(entryId);
    if (resigned && estUrlPhotoCandidatValide(resigned) && !urlsEssayees.has(resigned)) {
      urlsEssayees.add(resigned);
      const retried = await fetchImageBytesAvecTimeout(resigned, 7000);
      if (retried) return retried;
    }

    // 4. Repli serveur-à-serveur `as_data_url` (contourne tout blocage CORS R2 sur PWA)
    const dataUrl = await recupererPhotoCandidatDataUrl(entryId);
    if (dataUrl) {
      return decoderDataUrlImage(dataUrl);
    }
  }

  return null;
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
  const photoData = await chargerBytesPhoto(resultat.photoSignedUrl, resultat.entryId);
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

  // Bloc Synthèse (Moyenne / Statut uniquement si réellement présents et non vides)
  const moyenneAffichee = String(resultat.moyenne || '').trim();
  const statutAffiche = String(resultat.statut || '').trim();
  const hasSummary = Boolean(moyenneAffichee || statutAffiche);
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

    if (moyenneAffichee) {
      page.drawText('MOYENNE / SCORE', {
        x: margin + 18,
        y: cursorY - 22,
        size: 8.5,
        font: fontBold,
        color: grisTexte,
      });
      page.drawText(tronquerTexteLargeur(moyenneAffichee, fontBold, 17, contentW / 2 - 24), {
        x: margin + 18,
        y: cursorY - 46,
        size: 17,
        font: fontBold,
        color: bordeaux,
      });
    }

    if (statutAffiche) {
      const statutX = moyenneAffichee ? margin + contentW / 2 + 12 : margin + 18;
      page.drawText('DECISION / STATUT', {
        x: statutX,
        y: cursorY - 22,
        size: 8.5,
        font: fontBold,
        color: grisTexte,
      });
      page.drawText(tronquerTexteLargeur(statutAffiche, fontBold, 16, contentW / 2 - 24), {
        x: statutX,
        y: cursorY - 46,
        size: 16,
        font: fontBold,
        color: bordeauxDeep,
      });
    }

    cursorY = sumBottomY - 18;
  }

  // Bloc Tableau Matières & Notes (masqué totalement si absent / désactivé)
  const footerReserve = 74;
  const rows =
    resultat.hasMatieresNotes && Array.isArray(resultat.matieresNotes)
      ? resultat.matieresNotes.filter(
          (item) => String(item?.matiere || '').trim().length > 0 && String(item?.note || '').trim().length > 0
        )
      : [];

  if (rows.length > 0) {
    const matrice = structurerMatieresEnMatricePeriodique(rows);

    if (matrice) {
      // Rendu matriciel compact 1 ligne par matière (ex. Matière | T1 | T2 | T3) + ligne Moyenne périodique
      page.drawText('DETAIL DES MATIERES ET NOTES PAR PERIODE', {
        x: margin,
        y: cursorY - 12,
        size: 10,
        font: fontBold,
        color: bordeaux,
      });
      cursorY -= 22;

      const hasPeriodicAvgs = Object.keys(matrice.moyennesParPeriode).length > 0;
      const totalMatrixRows =
        matrice.lignesMatieres.length + (hasPeriodicAvgs ? 1 : 0) + matrice.autresLignes.length;

      const availableH = Math.max(90, cursorY - footerReserve);
      const headerRowH = 23;
      const bodyAvailH = Math.max(40, availableH - headerRowH);
      const rowH = Math.max(13, Math.min(23, Math.floor(bodyAvailH / Math.max(1, totalMatrixRows))));
      const fontSize = rowH >= 19 ? 9.2 : rowH >= 16 ? 8.2 : 7.4;

      const pCount = matrice.periodCodes.length;
      const periodColW = Math.min(68, Math.max(44, Math.floor((contentW * 0.44) / Math.max(1, pCount))));
      const matColW = contentW - periodColW * pCount;

      // En-tête matriciel
      page.drawRectangle({
        x: margin,
        y: cursorY - headerRowH,
        width: contentW,
        height: headerRowH,
        color: bordeaux,
      });
      page.drawText('Matiere', {
        x: margin + 10,
        y: cursorY - 15,
        size: 9,
        font: fontBold,
        color: creme,
      });
      matrice.periodCodes.forEach((pCode, pIdx) => {
        const colX = margin + matColW + pIdx * periodColW;
        const lbl = nettoyerTextePdf(pCode);
        const wLbl = fontBold.widthOfTextAtSize(lbl, 9);
        page.drawText(lbl, {
          x: colX + Math.max(4, (periodColW - wLbl) / 2),
          y: cursorY - 15,
          size: 9,
          font: fontBold,
          color: creme,
        });
      });

      let rowY = cursorY - headerRowH;

      // 1 ligne par matière distincte
      matrice.lignesMatieres.forEach((ligne, idx) => {
        rowY -= rowH;
        if (rowY < footerReserve) return;
        page.drawRectangle({
          x: margin,
          y: rowY,
          width: contentW,
          height: rowH,
          color: idx % 2 === 0 ? blanc : creme,
          borderColor: cremeBord,
          borderWidth: 0.5,
        });
        const textY = rowY + Math.max(3, (rowH - fontSize) / 2);
        page.drawText(tronquerTexteLargeur(ligne.matiere, fontRegular, fontSize, matColW - 14), {
          x: margin + 10,
          y: textY,
          size: fontSize,
          font: fontRegular,
          color: bordeauxDeep,
        });
        matrice.periodCodes.forEach((pCode, pIdx) => {
          const val = ligne.notesParPeriode[pCode] || '-';
          const txt = tronquerTexteLargeur(val, fontBold, fontSize, periodColW - 8);
          const wVal = fontBold.widthOfTextAtSize(txt, fontSize);
          const colX = margin + matColW + pIdx * periodColW;
          page.drawText(txt, {
            x: colX + Math.max(4, (periodColW - wVal) / 2),
            y: textY,
            size: fontSize,
            font: fontBold,
            color: val === '-' ? grisTexte : bordeaux,
          });
        });
      });

      // Lignes éventuelles hors motif périodique (jamais perdues)
      matrice.autresLignes.forEach((extra, idx) => {
        rowY -= rowH;
        if (rowY < footerReserve) return;
        page.drawRectangle({
          x: margin,
          y: rowY,
          width: contentW,
          height: rowH,
          color: (matrice.lignesMatieres.length + idx) % 2 === 0 ? blanc : creme,
          borderColor: cremeBord,
          borderWidth: 0.5,
        });
        const textY = rowY + Math.max(3, (rowH - fontSize) / 2);
        page.drawText(tronquerTexteLargeur(extra.matiere, fontRegular, fontSize, matColW - 14), {
          x: margin + 10,
          y: textY,
          size: fontSize,
          font: fontRegular,
          color: bordeauxDeep,
        });
        const valTxt = tronquerTexteLargeur(extra.note, fontBold, fontSize, periodColW * pCount - 12);
        page.drawText(valTxt, {
          x: margin + matColW + 10,
          y: textY,
          size: fontSize,
          font: fontBold,
          color: bordeaux,
        });
      });

      // Ligne récapitulative dédiée aux moyennes périodiques (MOY_GEN_T1..T3)
      if (hasPeriodicAvgs) {
        rowY -= rowH;
        if (rowY >= footerReserve) {
          page.drawRectangle({
            x: margin,
            y: rowY,
            width: contentW,
            height: rowH,
            color: creme,
            borderColor: bordeaux,
            borderWidth: 0.9,
          });
          const textY = rowY + Math.max(3, (rowH - fontSize) / 2);
          page.drawText('Moyenne par periode', {
            x: margin + 10,
            y: textY,
            size: fontSize,
            font: fontBold,
            color: bordeaux,
          });
          matrice.periodCodes.forEach((pCode, pIdx) => {
            const val = matrice.moyennesParPeriode[pCode] || '-';
            const txt = tronquerTexteLargeur(val, fontBold, fontSize, periodColW - 8);
            const wVal = fontBold.widthOfTextAtSize(txt, fontSize);
            const colX = margin + matColW + pIdx * periodColW;
            page.drawText(txt, {
              x: colX + Math.max(4, (periodColW - wVal) / 2),
              y: textY,
              size: fontSize,
              font: fontBold,
              color: bordeauxDeep,
            });
          });
        }
      }
    } else {
      // Rendu classique 100 % rétrocompatible (1 période ou liste standard Matière | Note)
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
  return enregistrerPdfDansAppareilPlateforme(pdfBytes, fileName);
}

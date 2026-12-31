/**
 * ==============================================================================
 * 🚀 cauZon — Gestionnaire de Stockage Persistant des PDFs (Offline-First Sécurisé)
 * Fichier : src/services/gestionnaireCachePdf.ts
 * ==============================================================================
 *
 * 1. Persistance binaire locale intégrale (IndexedDB sur Web), strictement
 *    cloisonnée par identifiant utilisateur : `pdf_blob_${userId}_${docId}`.
 * 2. Zéro duplication dans le Cache Storage du Service Worker (évite toute
 *    fuite inter-comptes sur un même navigateur).
 * 3. Déduplication des téléchargements en cours (`telechargementsEnCours`)
 *    pour éviter les doubles consommations R2.
 * 4. Purge ciblée par utilisateur (`purgerCachePdfUtilisateur`) sur déconnexion,
 *    changement de compte, révocation d'appareil ou bannissement.
 * 5. Garde anti-recul d'horloge (`enregistrerHorodatageServeurFiable` /
 *    `verifierIntegriteHorlogeHorsLigne`) contre le contournement d'expiration VIP.
 */

import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

const DB_NAME = 'cauzon_pdf_storage_db';
const DB_VERSION = 1;
const STORE_NAME = 'pdf_blobs';
const LEGACY_SW_CACHE_NAME = 'cauzon-pdf-documents-v1';
const TRUSTED_TS_STORAGE_KEY = '@cauzon_last_trusted_ts';
const CLOCK_SKEW_TOLERANCE_MS = 5 * 60 * 1000; // 5 minutes de tolérance

// Cache mémoire des ObjectURLs créées durant la session courante
const objectUrlsMemoire = new Map<string, string>();
// Verrou anti-téléchargements parallèles redondants pour un même (userId, docId)
const telechargementsEnCours = new Map<string, Promise<string | null>>();
let dernierHorodatageFiableMemoire = 0;

function sanitizeSegment(value: string): string {
  return String(value || '')
    .trim()
    .replace(/[^a-zA-Z0-9._-]/g, '_');
}

/**
 * Enregistre le plus grand horodatage fiable observé (serveur ou session en ligne).
 * Empêche un recul manuel de l'horloge système de prolonger un accès VIP hors-ligne.
 */
export async function enregistrerHorodatageServeurFiable(isoOrMs: string | number): Promise<void> {
  try {
    const ts = typeof isoOrMs === 'number' ? isoOrMs : new Date(isoOrMs).getTime();
    if (!Number.isFinite(ts) || ts <= 0) return;

    let currentMax = dernierHorodatageFiableMemoire;
    if (currentMax === 0) {
      const saved = await AsyncStorage.getItem(TRUSTED_TS_STORAGE_KEY).catch(() => null);
      const parsed = saved ? Number(saved) : 0;
      if (Number.isFinite(parsed) && parsed > currentMax) currentMax = parsed;
    }

    if (ts > currentMax) {
      dernierHorodatageFiableMemoire = ts;
      await AsyncStorage.setItem(TRUSTED_TS_STORAGE_KEY, String(ts)).catch(() => {});
    }
  } catch (_) {}
}

/**
 * Vérifie que l'horloge locale n'a pas été reculée pour contourner une expiration VIP.
 */
export async function verifierIntegriteHorlogeHorsLigne(): Promise<{
  ok: boolean;
  clockRolledBack: boolean;
  trustedNowMs: number;
}> {
  const localNow = Date.now();
  let lastTrusted = dernierHorodatageFiableMemoire;

  try {
    const saved = await AsyncStorage.getItem(TRUSTED_TS_STORAGE_KEY).catch(() => null);
    const parsed = saved ? Number(saved) : 0;
    if (Number.isFinite(parsed) && parsed > lastTrusted) {
      lastTrusted = parsed;
      dernierHorodatageFiableMemoire = parsed;
    }
  } catch (_) {}

  const clockRolledBack = lastTrusted > 0 && localNow + CLOCK_SKEW_TOLERANCE_MS < lastTrusted;
  return {
    ok: !clockRolledBack,
    clockRolledBack,
    trustedNowMs: Math.max(localNow, lastTrusted),
  };
}

/**
 * Initialise ou ouvre la base IndexedDB dédiée au stockage des binaires PDF
 * avec garde `onblocked` et timeout strict (2,5 s) pour ne jamais geler la PWA.
 */
function ouvrirBaseIndexedDB(): Promise<IDBDatabase | null> {
  if (Platform.OS !== 'web' || typeof window === 'undefined' || typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }

  return new Promise((resolve) => {
    let settled = false;
    const finish = (db: IDBDatabase | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(db);
    };

    const timer = setTimeout(() => finish(null), 2500);

    try {
      const request = indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = (event: any) => {
        const db = event.target?.result as IDBDatabase;
        if (db && !db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'key' });
        }
      };

      request.onsuccess = () => finish(request.result);
      request.onerror = () => finish(null);
      request.onblocked = () => finish(null);
    } catch (_) {
      finish(null);
    }
  });
}

/**
 * Normalise la clé de stockage du PDF cloisonnée par utilisateur (`userId`).
 */
export function normaliserClePdf(docId: string, userId?: string | null): string {
  const cleanId = sanitizeSegment(String(docId || '').replace(/^pdf_blob_/, ''));
  const cleanUser = sanitizeSegment(userId || '');
  if (!cleanUser) {
    return `pdf_blob_${cleanId || 'inconnu'}`;
  }
  return `pdf_blob_${cleanUser}__${cleanId || 'inconnu'}`;
}

/**
 * Enregistre un document PDF (Blob ou ArrayBuffer) dans IndexedDB, strictement cloisonné par `userId`.
 */
export async function enregistrerPdfLocal(
  docId: string,
  data: Blob | ArrayBuffer | Uint8Array,
  titre?: string,
  userId?: string | null
): Promise<boolean> {
  if (Platform.OS !== 'web' || !docId || !userId) return false;

  try {
    const db = await ouvrirBaseIndexedDB();
    if (!db) return false;

    const cle = normaliserClePdf(docId, userId);
    const blobAEnregistrer =
      data instanceof Blob ? data : new Blob([data as any], { type: 'application/pdf' });

    return new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);

      const item = {
        key: cle,
        userId: sanitizeSegment(userId),
        docId,
        blob: blobAEnregistrer,
        size: blobAEnregistrer.size,
        titre: titre || '',
        updatedAt: Date.now(),
      };

      const putReq = store.put(item);

      putReq.onsuccess = () => {
        const ancienneUrl = objectUrlsMemoire.get(cle);
        if (ancienneUrl && ancienneUrl.startsWith('blob:')) {
          URL.revokeObjectURL(ancienneUrl);
        }
        const nouvelleUrl = URL.createObjectURL(blobAEnregistrer);
        objectUrlsMemoire.set(cle, nouvelleUrl);
        resolve(true);
      };

      putReq.onerror = () => resolve(false);
    });
  } catch (_) {
    return false;
  }
}

/**
 * Récupère le Blob PDF depuis IndexedDB pour l'utilisateur spécifié uniquement.
 */
export async function recupererPdfLocal(docId: string, userId?: string | null): Promise<Blob | null> {
  if (Platform.OS !== 'web' || !docId || !userId) return null;

  try {
    const db = await ouvrirBaseIndexedDB();
    if (!db) return null;

    const cle = normaliserClePdf(docId, userId);

    return new Promise((resolve) => {
      let settled = false;
      const finish = (val: Blob | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(val);
      };
      const timer = setTimeout(() => finish(null), 3000);

      try {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const getReq = store.get(cle);

        getReq.onsuccess = () => {
          const resultat = getReq.result;
          if (resultat && resultat.blob && resultat.userId === sanitizeSegment(userId)) {
            finish(resultat.blob as Blob);
          } else {
            finish(null);
          }
        };

        getReq.onerror = () => finish(null);
        tx.onabort = () => finish(null);
        tx.onerror = () => finish(null);
      } catch (_) {
        finish(null);
      }
    });
  } catch (_) {
    return null;
  }
}

/**
 * Vérifie si le PDF est physiquement présent dans IndexedDB pour cet utilisateur.
 */
export async function estPdfEnCacheLocal(docId: string, userId?: string | null): Promise<boolean> {
  if (Platform.OS !== 'web' || !docId || !userId) return false;
  const blob = await recupererPdfLocal(docId, userId);
  return Boolean(blob && blob.size > 0);
}

/**
 * Récupère l'ensemble des IDs de documents présents dans IndexedDB pour `userId`.
 */
export async function obtenirIdsPdfsEnCache(userId?: string | null): Promise<Set<string>> {
  if (Platform.OS !== 'web' || typeof window === 'undefined' || typeof indexedDB === 'undefined' || !userId) {
    return new Set<string>();
  }

  try {
    const db = await ouvrirBaseIndexedDB();
    if (!db) return new Set<string>();
    const prefix = `pdf_blob_${sanitizeSegment(userId)}__`;

    return new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAllKeys();

      req.onsuccess = () => {
        const setIds = new Set<string>();
        const keys = req.result || [];
        for (const k of keys) {
          const str = String(k);
          if (str.startsWith(prefix)) {
            setIds.add(str.slice(prefix.length));
          }
        }
        resolve(setIds);
      };

      req.onerror = () => resolve(new Set<string>());
    });
  } catch (_) {
    return new Set<string>();
  }
}

/**
 * Récupère une URL Blob locale cloisonnée par `userId`.
 */
export async function recupererUrlBlobPdf(docId: string, userId?: string | null): Promise<string | null> {
  if (Platform.OS !== 'web' || !docId || !userId) return null;

  const cle = normaliserClePdf(docId, userId);
  const urlMemoire = objectUrlsMemoire.get(cle);
  if (urlMemoire) return urlMemoire;

  const blob = await recupererPdfLocal(docId, userId);
  if (blob && blob.size >= 64) {
    const urlLocale = URL.createObjectURL(blob);
    objectUrlsMemoire.set(cle, urlLocale);
    return urlLocale;
  }

  return null;
}

/**
 * Révoque proprement l'ObjectURL en mémoire au démontage du lecteur PDF
 * sans effacer le binaire stocké dans IndexedDB (libère la RAM du navigateur).
 */
export function libererUrlBlobSession(docId: string, userId?: string | null): void {
  if (Platform.OS !== 'web' || !docId || !userId) return;
  try {
    const cle = normaliserClePdf(docId, userId);
    const urlMemoire = objectUrlsMemoire.get(cle);
    if (urlMemoire && urlMemoire.startsWith('blob:')) {
      URL.revokeObjectURL(urlMemoire);
      objectUrlsMemoire.delete(cle);
    }
  } catch (_) {}
}

/**
 * Télécharge et persiste les octets du PDF dans IndexedDB (cloisonné `userId`,
 * dédupliqué contre les doubles requêtes parallèles, sans duplication Service Worker).
 */
export async function telechargerEtMettreEnCachePdf(
  docId: string,
  urlFichier: string,
  titre?: string,
  userId?: string | null
): Promise<string | null> {
  if (Platform.OS !== 'web' || !docId || !urlFichier || !userId) return null;

  const cle = normaliserClePdf(docId, userId);
  const enCours = telechargementsEnCours.get(cle);
  if (enCours) return enCours;

  const promesse = (async (): Promise<string | null> => {
    try {
      if (urlFichier.startsWith('blob:') || urlFichier.startsWith('data:')) {
        const res = await fetch(urlFichier);
        if (res.ok) {
          const b = await res.blob();
          await enregistrerPdfLocal(docId, b, titre, userId);
          return urlFichier;
        }
      }

      const existant = await recupererUrlBlobPdf(docId, userId);
      if (existant) return existant;

      // Timeout strict (20 s) pour ne jamais saturer un slot HTTP/2 navigateur sur connexion instable
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timerId = controller ? setTimeout(() => controller.abort(), 20000) : null;
      let reponse: Response;
      try {
        reponse = await fetch(urlFichier, controller ? { signal: controller.signal } : undefined);
      } finally {
        if (timerId) clearTimeout(timerId);
      }
      if (!reponse.ok) throw new Error(`HTTP ${reponse.status}`);

      const expectedLenHeader = reponse.headers.get('content-length');
      const expectedLen = expectedLenHeader ? parseInt(expectedLenHeader, 10) : 0;

      const arrayBuffer = await reponse.arrayBuffer();
      if (!arrayBuffer || arrayBuffer.byteLength < 64) {
        throw new Error('Fichier incomplet');
      }
      if (expectedLen > 0 && arrayBuffer.byteLength < expectedLen) {
        throw new Error('Téléchargement interrompu (copie partielle)');
      }

      const headBytes = new Uint8Array(arrayBuffer.slice(0, 8));
      const headStr = String.fromCharCode(...headBytes);
      if (!headStr.startsWith('%PDF-')) {
        throw new Error('Contenu PDF invalide');
      }

      const blob = new Blob([arrayBuffer], { type: 'application/pdf' });
      const saved = await enregistrerPdfLocal(docId, blob, titre, userId);
      if (!saved) {
        await supprimerPdfLocal(docId, userId).catch(() => {});
        return null;
      }

      return objectUrlsMemoire.get(cle) || URL.createObjectURL(blob);
    } catch (_) {
      await supprimerPdfLocal(docId, userId).catch(() => {});
      return null;
    } finally {
      telechargementsEnCours.delete(cle);
    }
  })();

  telechargementsEnCours.set(cle, promesse);
  return promesse;
}

/**
 * Supprime un PDF du cache persistant local (scopé `userId` ou legacy non scopé).
 */
export async function supprimerPdfLocal(docId: string, userId?: string | null): Promise<boolean> {
  if (Platform.OS !== 'web' || !docId) return false;

  const keysToDelete = [normaliserClePdf(docId, userId), normaliserClePdf(docId, null)];
  for (const cle of keysToDelete) {
    const urlMemoire = objectUrlsMemoire.get(cle);
    if (urlMemoire && urlMemoire.startsWith('blob:')) {
      URL.revokeObjectURL(urlMemoire);
      objectUrlsMemoire.delete(cle);
    }
  }

  try {
    const db = await ouvrirBaseIndexedDB();
    if (!db) return false;

    return new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      for (const cle of keysToDelete) {
        store.delete(cle);
      }
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    });
  } catch (_) {
    return false;
  }
}

/**
 * Purge l'intégralité du cache PDF Web pour un utilisateur donné (ou tous les
 * utilisateurs si `userId` est omis), ainsi que l'ancien cache Service Worker.
 */
export async function purgerCachePdfUtilisateur(userId?: string | null): Promise<void> {
  if (Platform.OS !== 'web') return;

  const targetPrefix = userId ? `pdf_blob_${sanitizeSegment(userId)}__` : null;

  for (const [k, url] of Array.from(objectUrlsMemoire.entries())) {
    if (!targetPrefix || k.startsWith(targetPrefix) || !k.includes('__')) {
      if (url && url.startsWith('blob:')) {
        try {
          URL.revokeObjectURL(url);
        } catch (_) {}
      }
      objectUrlsMemoire.delete(k);
    }
  }

  // Nettoyer tout éventuel ancien cache Service Worker partagé
  if (typeof caches !== 'undefined') {
    try {
      await caches.delete(LEGACY_SW_CACHE_NAME);
    } catch (_) {}
  }

  try {
    const db = await ouvrirBaseIndexedDB();
    if (!db) return;

    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);

      if (!targetPrefix) {
        store.clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        return;
      }

      const req = store.getAllKeys();
      req.onsuccess = () => {
        const keys = req.result || [];
        for (const k of keys) {
          const str = String(k);
          // Supprimer les entrées de cet utilisateur ET toute entrée legacy non scopée
          if (str.startsWith(targetPrefix) || !str.includes('__')) {
            store.delete(k);
          }
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch (_) {}
}

/**
 * ==============================================================================
 * 🖼️ cauZon — Gestionnaire de Cache Persistant des Couvertures (Parité Web & APK)
 * Fichier : src/services/gestionnaireCacheCouvertures.ts
 * ==============================================================================
 *
 * Règles d'architecture :
 *  1. STRICTEMENT réservé aux images de couverture publiques (jamais de PDFs).
 *  2. Sur mobile natif (APK Android / iOS) : dossier dédié `cauzon_covers_cache/`
 *     dans `FileSystem.cacheDirectory`, totalement séparé du coffre privé PDF
 *     (`cauzon_vault/<userId>/`), avec déduplication et purge LRU (> 150 fichiers).
 *  3. Sur Web / PWA : mémoire de session synchrone + cache HTTP navigateur +
 *     Service Worker `cauzon-public-covers-v2` (Cache-First sans fuite PDF/Supabase).
 *  4. Permet l'affichage instantané (0 flash, 0 double téléchargement) lors du
 *     passage entre l'Accueil, la Bibliothèque et l'Espace Posteur.
 */

import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';

const COVER_CACHE_DIR_NAME = 'cauzon_covers_cache';
const MAX_CACHED_COVERS_NATIVE = 150;
const TRIM_BATCH_SIZE = 30;
const DOWNLOAD_TIMEOUT_MS = 12000;
const MIN_VALID_IMAGE_BYTES = 64;

// Registre mémoire synchrone partagé entre tous les écrans (Accueil, Espace Posteur, etc.)
const couverturesChargeesMemoire = new Set<string>();
const couverturesLocalesMemoire = new Map<string, string>();
const telechargementsEnCours = new Map<string, Promise<string | null>>();

let dossierCachePromise: Promise<string | null> | null = null;
let purgeLruEnCours = false;

export function normaliserUrlCouverture(url?: string | null): string {
  const clean = (url || '').trim();
  if (!clean) return '';
  if (
    clean.startsWith('https://') ||
    clean.startsWith('http://') ||
    clean.startsWith('data:image/') ||
    clean.startsWith('file:')
  ) {
    return clean;
  }
  return '';
}

export function estCouvertureValide(url?: string | null): boolean {
  return Boolean(normaliserUrlCouverture(url));
}

export function estCouvertureDejaChargeeSync(url?: string | null): boolean {
  const clean = normaliserUrlCouverture(url);
  if (!clean) return false;
  return couverturesChargeesMemoire.has(clean) || couverturesLocalesMemoire.has(clean);
}

export function obtenirUriCouvertureCacheSync(url?: string | null): string | null {
  const clean = normaliserUrlCouverture(url);
  if (!clean) return null;
  return couverturesLocalesMemoire.get(clean) || null;
}

export function marquerCouvertureChargee(url?: string | null, localUri?: string): void {
  const clean = normaliserUrlCouverture(url);
  if (!clean) return;
  couverturesChargeesMemoire.add(clean);
  if (localUri && localUri.startsWith('file:')) {
    couverturesLocalesMemoire.set(clean, localUri);
  }
}

/**
 * Hash 64-bit déterministe (double FNV-1a) pour nommer les fichiers de couverture sans collision.
 */
function hashUrlStable(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= ch + ((i & 0xff) << 1);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

function extraireExtensionImage(url: string): string {
  const sansQuery = url.split('?')[0].split('#')[0].toLowerCase();
  if (sansQuery.endsWith('.png')) return '.png';
  if (sansQuery.endsWith('.webp')) return '.webp';
  if (sansQuery.endsWith('.jpeg')) return '.jpeg';
  return '.jpg';
}

function obtenirDossierCacheNatif(): string | null {
  if (Platform.OS === 'web') return null;
  const base = FileSystem.cacheDirectory || FileSystem.documentDirectory;
  if (!base) return null;
  const normalizedBase = base.endsWith('/') ? base : `${base}/`;
  return `${normalizedBase}${COVER_CACHE_DIR_NAME}/`;
}

async function assurerDossierCouvertures(): Promise<string | null> {
  const dir = obtenirDossierCacheNatif();
  if (!dir) return null;
  if (!dossierCachePromise) {
    dossierCachePromise = (async () => {
      try {
        const info = await FileSystem.getInfoAsync(dir);
        if (!info.exists) {
          await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
        }
        return dir;
      } catch (_) {
        dossierCachePromise = null;
        return null;
      }
    })();
  }
  return dossierCachePromise;
}

async function nettoyerCacheCouverturesSiNecessaire(dir: string): Promise<void> {
  if (purgeLruEnCours) return;
  purgeLruEnCours = true;
  try {
    const files = await FileSystem.readDirectoryAsync(dir);
    if (!files || files.length <= MAX_CACHED_COVERS_NATIVE) return;

    const entries = await Promise.all(
      files.map(async (name) => {
        const fullPath = `${dir}${name}`;
        try {
          const info = await FileSystem.getInfoAsync(fullPath);
          const mtime = (info as any)?.modificationTime || 0;
          return { fullPath, mtime };
        } catch (_) {
          return { fullPath, mtime: 0 };
        }
      })
    );

    entries.sort((a, b) => a.mtime - b.mtime);
    const excessCount = Math.max(TRIM_BATCH_SIZE, entries.length - MAX_CACHED_COVERS_NATIVE);
    const toDelete = entries.slice(0, excessCount);

    for (const item of toDelete) {
      await FileSystem.deleteAsync(item.fullPath, { idempotent: true }).catch(() => {});
      // Retirer aussi du cache mémoire si présent
      for (const [k, v] of couverturesLocalesMemoire.entries()) {
        if (v === item.fullPath) {
          couverturesLocalesMemoire.delete(k);
        }
      }
    }
  } catch (_) {
    // Non bloquant
  } finally {
    purgeLruEnCours = false;
  }
}

/**
 * Supprime un fichier de couverture corrompu du cache disque natif afin de forcer
 * un nouveau chargement propre depuis l'URL distante.
 */
export async function invaliderCouvertureLocaleSiCorrompue(url?: string | null): Promise<void> {
  const clean = normaliserUrlCouverture(url);
  if (!clean) return;
  couverturesChargeesMemoire.delete(clean);
  const localPath = couverturesLocalesMemoire.get(clean);
  couverturesLocalesMemoire.delete(clean);
  if (Platform.OS !== 'web' && localPath && localPath.startsWith('file:')) {
    await FileSystem.deleteAsync(localPath, { idempotent: true }).catch(() => {});
  }
}

/**
 * Résout une couverture de manière persistante :
 * - Sur Web/PWA : renvoie l'URL canonique (le cache HTTP + SW `cauzon-public-covers-v2` persistent sur disque).
 * - Sur APK Android / iOS : renvoie une URI locale `file://...` depuis `cauzon_covers_cache/`
 *   (téléchargée une seule fois, dédupliquée et persistée entre sessions).
 */
export async function resoudreCouverturePersistante(url?: string | null): Promise<string | null> {
  const clean = normaliserUrlCouverture(url);
  if (!clean) return null;

  // Déjà locale ou inline data URL
  if (clean.startsWith('data:image/') || clean.startsWith('file:')) {
    couverturesChargeesMemoire.add(clean);
    return clean;
  }

  // Sur Web/PWA, la persistance disque est gérée par le cache HTTP + Service Worker `cauzon-public-covers-v2`
  if (Platform.OS === 'web') {
    return clean;
  }

  // Hit mémoire synchrone sur natif
  const memUri = couverturesLocalesMemoire.get(clean);
  if (memUri) {
    return memUri;
  }

  // Déduplication des téléchargements parallèles pour la même couverture
  const inFlight = telechargementsEnCours.get(clean);
  if (inFlight) {
    return inFlight;
  }

  const task = (async (): Promise<string | null> => {
    try {
      const dir = await assurerDossierCouvertures();
      if (!dir) return null;

      const fileName = `${hashUrlStable(clean)}${extraireExtensionImage(clean)}`;
      const targetPath = `${dir}${fileName}`;

      // 1. Hit disque persistant ?
      const existing = await FileSystem.getInfoAsync(targetPath).catch(() => null);
      if (existing?.exists && ((existing as any).size ?? 0) >= MIN_VALID_IMAGE_BYTES) {
        couverturesLocalesMemoire.set(clean, targetPath);
        couverturesChargeesMemoire.add(clean);
        return targetPath;
      }

      // 2. Téléchargement unique dans un fichier temporaire (atomique) avec timeout
      const tempPath = `${dir}.tmp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}_${fileName}`;
      const downloadPromise = FileSystem.downloadAsync(clean, tempPath);
      const timeoutPromise = new Promise<null>((resolve) =>
        setTimeout(() => resolve(null), DOWNLOAD_TIMEOUT_MS)
      );

      const result = await Promise.race([downloadPromise, timeoutPromise]);
      if (!result || result.status < 200 || result.status >= 300) {
        await FileSystem.deleteAsync(tempPath, { idempotent: true }).catch(() => {});
        return null;
      }

      const downloadedInfo = await FileSystem.getInfoAsync(tempPath).catch(() => null);
      if (!downloadedInfo?.exists || ((downloadedInfo as any).size ?? 0) < MIN_VALID_IMAGE_BYTES) {
        await FileSystem.deleteAsync(tempPath, { idempotent: true }).catch(() => {});
        return null;
      }

      // Remplacer proprement la cible finale
      await FileSystem.deleteAsync(targetPath, { idempotent: true }).catch(() => {});
      await FileSystem.moveAsync({ from: tempPath, to: targetPath });

      couverturesLocalesMemoire.set(clean, targetPath);
      couverturesChargeesMemoire.add(clean);

      // Purge LRU asynchrone non bloquante
      void nettoyerCacheCouverturesSiNecessaire(dir);

      return targetPath;
    } catch (_) {
      return null;
    } finally {
      telechargementsEnCours.delete(clean);
    }
  })();

  telechargementsEnCours.set(clean, task);
  return task;
}

/**
 * Pré-chauffe immédiatement une couverture en cache (ex. juste après publication d'un document)
 * pour un affichage instantané dans l'Espace Posteur et le Fil d'actualité.
 */
export function prechaufferCouverture(url?: string | null): void {
  const clean = normaliserUrlCouverture(url);
  if (!clean || clean.startsWith('data:image/') || clean.startsWith('file:')) return;

  if (Platform.OS === 'web') {
    try {
      if (typeof window !== 'undefined' && typeof window.Image === 'function') {
        const img = new window.Image();
        img.referrerPolicy = 'no-referrer';
        img.decoding = 'async';
        img.onload = () => {
          marquerCouvertureChargee(clean);
        };
        img.src = clean;
      }
    } catch (_) {}
    return;
  }

  void resoudreCouverturePersistante(clean);
}

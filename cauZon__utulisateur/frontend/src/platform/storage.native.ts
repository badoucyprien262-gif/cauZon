/**
 * Adaptateur stockage Mobile Natif (APK Android / iOS).
 * - Empreinte stable via `Application.getAndroidId()` / `getIosIdForVendorAsync()`.
 * - Coffre PDF privé cloisonné par `userId` (`cauzon_vault/<userId>/<docId>.czv`).
 */
import { Platform } from 'react-native';
import * as Application from 'expo-application';
import * as FileSystem from 'expo-file-system/legacy';
import AsyncStorage from '@react-native-async-storage/async-storage';

const BASE_DOC_DIR = FileSystem.documentDirectory || '';
const DOSSIER_VAULT_NATIF = BASE_DOC_DIR ? `${BASE_DOC_DIR}cauzon_vault/` : '';

function normaliserSegmentUser(userId?: string | null): string {
  const clean = (userId || '').replace(/[^a-zA-Z0-9_-]/g, '');
  return clean || 'anon';
}

function getDossierVault(userId?: string | null): string {
  if (!DOSSIER_VAULT_NATIF) return '';
  return `${DOSSIER_VAULT_NATIF}${normaliserSegmentUser(userId)}/`;
}

export async function obtenirEmpreinteAppareilPlateforme(): Promise<string> {
  try {
    if (Platform.OS === 'android') {
      const androidId = Application.getAndroidId();
      if (androidId) return androidId;
    } else if (Platform.OS === 'ios') {
      const iosId = await Application.getIosIdForVendorAsync();
      if (iosId) return iosId;
    }
  } catch (_) {}

  try {
    const cachedId = await AsyncStorage.getItem('@cauzon_device_id_fallback');
    if (cachedId) return cachedId;
    const nouveauId = `device_${Date.now()}_${Math.random().toString(36).substring(2, 12)}`;
    await AsyncStorage.setItem('@cauzon_device_id_fallback', nouveauId);
    return nouveauId;
  } catch (_) {
    return 'cauzon-generic-device';
  }
}

export function lireCleLocaleSync(_key: string): string | null {
  return null;
}

export function ecrireCleLocaleSync(_key: string, _value: string): void {}

export function supprimerCleLocaleSync(_key: string): void {}

export async function recupererPdfLocalPlateforme(
  docId: string,
  userId: string
): Promise<string | null> {
  if (!docId || !userId || !DOSSIER_VAULT_NATIF) return null;
  const cleanDocId = docId.replace(/\.pdf$/i, '').replace(/[^a-zA-Z0-9._-]/g, '_');
  const vaultFileCzv = `${getDossierVault(userId)}${cleanDocId}.czv`;
  try {
    const info = await FileSystem.getInfoAsync(vaultFileCzv);
    if (info.exists && !info.isDirectory && (info.size ?? 0) > 64) {
      return vaultFileCzv;
    }
  } catch (_) {}
  return null;
}

export async function supprimerPdfLocalPlateforme(
  docId: string,
  userId?: string | null
): Promise<boolean> {
  if (!docId || !DOSSIER_VAULT_NATIF) return false;
  const cleanDocId = docId.replace(/\.pdf$/i, '').replace(/[^a-zA-Z0-9._-]/g, '_');
  let supprime = false;
  if (userId) {
    try {
      await FileSystem.deleteAsync(`${getDossierVault(userId)}${cleanDocId}.czv`, { idempotent: true });
      supprime = true;
    } catch (_) {}
  }
  return supprime;
}

export async function purgerPdfsLocauxPlateforme(userId?: string | null): Promise<void> {
  if (!DOSSIER_VAULT_NATIF) return;
  try {
    if (userId) {
      await FileSystem.deleteAsync(getDossierVault(userId), { idempotent: true });
    } else {
      await FileSystem.deleteAsync(DOSSIER_VAULT_NATIF, { idempotent: true });
    }
  } catch (_) {}
}

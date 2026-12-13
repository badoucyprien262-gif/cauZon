// ==============================================================================
// 🚀 cauZon — Service de Mise à Jour Automatique (EAS Update OTA + APK Android)
// Fichier : src/services/serviceMiseAJour.ts
//
// 1. Volet OTA (`expo-updates`) : vérifie et télécharge automatiquement en
//    arrière-plan toutes les évolutions JS/UI/logique sans retélécharger d'APK.
// 2. Volet APK natif (`https://cauzon.ci/version.json`) : détecte les rares
//    mises à jour natives (nouvelle permission/module natif), télécharge le
//    nouvel APK avec progression et lance l'installateur Android intégré.
// 3. Strictement inactif sur Web / PWA (géré par le Service Worker versionné).
// ==============================================================================

import { Platform, Linking } from 'react-native';
import * as Application from 'expo-application';
import * as FileSystem from 'expo-file-system/legacy';

export const VERSION_MANIFEST_URL = 'https://cauzon.ci/version.json';

export interface InfoMiseAJourApk {
  updateAvailable: boolean;
  mandatory: boolean;
  currentVersion: string;
  currentVersionCode: number;
  latestVersion: string;
  latestVersionCode: number;
  apkUrl: string;
  releaseNotes: string;
}

export interface ResultatCheckOta {
  readyToReload: boolean;
}

/**
 * Vérifie et pré-télécharge silencieusement une mise à jour OTA (EAS Update).
 * Ne tourne que dans les builds natifs production/preview où expo-updates est actif.
 */
export async function verifierEtTelechargerMiseAJourOta(): Promise<ResultatCheckOta> {
  if (Platform.OS === 'web' || __DEV__) {
    return { readyToReload: false };
  }
  try {
    const Updates: any = await import('expo-updates');
    if (!Updates?.isEnabled || typeof Updates.checkForUpdateAsync !== 'function') {
      return { readyToReload: false };
    }
    const check = await Updates.checkForUpdateAsync();
    if (!check?.isAvailable) {
      return { readyToReload: false };
    }
    const fetchRes = await Updates.fetchUpdateAsync();
    return { readyToReload: Boolean(fetchRes?.isNew) };
  } catch (err) {
    console.warn('[OTA] Vérification silencieuse ignorée :', err);
    return { readyToReload: false };
  }
}

export async function appliquerMiseAJourOtaMaintenant(): Promise<void> {
  if (Platform.OS === 'web' || __DEV__) return;
  try {
    const Updates: any = await import('expo-updates');
    if (typeof Updates?.reloadAsync === 'function') {
      await Updates.reloadAsync();
    }
  } catch (err) {
    console.warn('[OTA] Impossible de recharger immédiatement :', err);
  }
}

/**
 * Interroge `https://cauzon.ci/version.json` sur Android pour détecter
 * si un nouvel APK natif (versionCode supérieur) est disponible.
 */
export async function verifierVersionApkDistante(): Promise<InfoMiseAJourApk | null> {
  if (Platform.OS !== 'android') return null;

  const currentVersion = Application.nativeApplicationVersion || '1.0.0';
  const currentVersionCode = Number(Application.nativeBuildVersion) || 1;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const res = await fetch(`${VERSION_MANIFEST_URL}?t=${Date.now()}`, {
      method: 'GET',
      cache: 'no-store',
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    const androidCfg = data?.android;
    if (!androidCfg) return null;

    const latestVersionCode = Number(androidCfg.latestVersionCode || 0);
    const minSupportedVersionCode = Number(androidCfg.minSupportedVersionCode || 0);
    const latestVersion = String(androidCfg.latestVersion || currentVersion).trim();
    const apkUrl = String(androidCfg.apkUrl || '').trim();
    const releaseNotes = String(
      androidCfg.releaseNotes || 'Nouvelles fonctionnalités et améliorations de stabilité.'
    ).trim();

    if (!apkUrl.startsWith('https://') || latestVersionCode <= currentVersionCode) {
      return null;
    }

    return {
      updateAvailable: true,
      mandatory: minSupportedVersionCode > currentVersionCode,
      currentVersion,
      currentVersionCode,
      latestVersion,
      latestVersionCode,
      apkUrl,
      releaseNotes,
    };
  } catch (_) {
    // Hors-ligne ou latence : totalement silencieux
    return null;
  }
}

/**
 * Télécharge le nouvel APK dans le cache applicatif puis ouvre l'installateur
 * système Android (`REQUEST_INSTALL_PACKAGES` + `expo-intent-launcher`).
 */
export async function telechargerEtInstallerApk(
  apkUrl: string,
  onProgress?: (pct: number) => void
): Promise<{ success: boolean; fallbackBrowser?: boolean; message: string }> {
  if (Platform.OS !== 'android') {
    return { success: false, message: 'Installation APK disponible uniquement sur Android.' };
  }

  const destPath = `${FileSystem.cacheDirectory || FileSystem.documentDirectory}cauzon-update.apk`;

  try {
    await FileSystem.deleteAsync(destPath, { idempotent: true }).catch(() => {});

    const downloadResumable = FileSystem.createDownloadResumable(
      apkUrl,
      destPath,
      {},
      (progress) => {
        if (progress.totalBytesExpectedToWrite > 0) {
          const pct = Math.min(
            100,
            Math.max(1, Math.round((progress.totalBytesWritten / progress.totalBytesExpectedToWrite) * 100))
          );
          onProgress?.(pct);
        }
      }
    );

    const downloadRes = await downloadResumable.downloadAsync();
    if (!downloadRes || downloadRes.status < 200 || downloadRes.status >= 300) {
      throw new Error('Échec du téléchargement du fichier APK.');
    }

    onProgress?.(100);

    const contentUri = await FileSystem.getContentUriAsync(downloadRes.uri);
    const IntentLauncher: any = await import('expo-intent-launcher');

    // FLAG_GRANT_READ_URI_PERMISSION (1) | FLAG_ACTIVITY_NEW_TASK (268435456)
    await IntentLauncher.startActivityAsync('android.intent.action.VIEW', {
      data: contentUri,
      flags: 1 | 268435456,
      type: 'application/vnd.android.package-archive',
    });

    return {
      success: true,
      message: "Installateur Android ouvert. Validez la mise à jour pour finaliser.",
    };
  } catch (err) {
    console.warn('[APK Update] Repli vers ouverture navigateur :', err);
    try {
      await Linking.openURL(apkUrl);
      return {
        success: true,
        fallbackBrowser: true,
        message: 'Téléchargement ouvert dans votre navigateur Android.',
      };
    } catch (_) {
      return {
        success: false,
        message: 'Impossible de lancer le téléchargement. Vérifiez votre connexion ou téléchargez depuis cauzon.ci.',
      };
    }
  }
}

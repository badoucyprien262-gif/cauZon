import React, { useEffect } from 'react';
import { StyleSheet, Text, View, ActivityIndicator, SafeAreaView, Platform, TouchableOpacity } from 'react-native';
import { useNavigation, useRoute, RouteProp } from '@react-navigation/native';
import { Ionicons } from '../components/AppIcon';
import { useApp } from '../store/ContexteApp';
import { resoudreLienPartageDocument, mapperDbDocVersDocument } from '../services/serviceDocument';
import type { RootStackParamList } from '../navigation/NavigateurApp';

type ShareRouteProp = RouteProp<RootStackParamList, 'ShareDocument' | 'ShortShareDocument'>;

/**
 * Écran de résolution des liens de partage courts (`/c/:code`) et legacy (`/share/:token`).
 *
 * - Isolation stricte : résout uniquement les métadonnées publiques via `resoudre_lien_partage`,
 *   attend la vérification de la session réelle de l'appareil courant (`sessionVerifiee`),
 *   puis ouvre `DocumentViewer` sans jamais transmettre de privilège d'accès issu du partage.
 * - Lien expiré, remplacé ou invalide : redirection automatique et directe vers le catalogue
 *   (`MainTabs`) avec un toast discret — zéro écran bloquant.
 */
export default function EcranLienPartage() {
  const navigation = useNavigation<any>();
  const route = useRoute<ShareRouteProp>();
  const { couleurs, sessionVerifiee, afficherToast } = useApp();
  const styles = getStyles(couleurs);

  const params = (route.params || {}) as { code?: string; token?: string };
  const token = (params.code || params.token || '').trim();
  const isShortCode = Boolean(params.code);

  const estAndroidWeb =
    Platform.OS === 'web' &&
    typeof navigator !== 'undefined' &&
    /Android/i.test(navigator.userAgent || '');

  const ouvrirDansApkAndroid = () => {
    if (!estAndroidWeb || !token || typeof window === 'undefined') return;
    const path = isShortCode ? `c/${encodeURIComponent(token)}` : `share/${encodeURIComponent(token)}`;
    const fallbackUrl = encodeURIComponent(`https://app.cauzon.ci/${path}`);
    window.location.href = `intent://cauzon.ci/${path}#Intent;scheme=https;package=com.cauzon.app;S.browser_fallback_url=${fallbackUrl};end`;
  };

  useEffect(() => {
    if (!sessionVerifiee) return;
    let mounted = true;

    const redirigerVersCatalogue = (message?: string) => {
      if (Platform.OS === 'web' && typeof window !== 'undefined' && window.history?.replaceState) {
        try {
          window.history.replaceState({}, '', '/');
        } catch (_) {}
      }
      if (message) {
        afficherToast(message, 'cauZon', 'info', 3500);
      }
      navigation.reset({
        index: 0,
        routes: [{ name: 'MainTabs' }],
      });
    };

    if (!token) {
      redirigerVersCatalogue("Ce lien de partage n'est plus actif. Vous voici sur le catalogue cauZon.");
      return;
    }

    (async () => {
      const res = await resoudreLienPartageDocument(token);
      if (!mounted) return;

      if (res.success && res.document) {
        const mapped = mapperDbDocVersDocument(res.document);
        // Nettoyage défensif : un lien partagé ne porte JAMAIS de statut VIP/acquis/importé
        const docPublicSanitize = {
          ...mapped,
          estVerrouille: true,
          is_vip_consultation: false,
          library_type: undefined,
          source_type: undefined,
          library_item_id: undefined,
          expires_at: null,
          estImporte: false,
        };
        if (Platform.OS === 'web' && typeof document !== 'undefined' && docPublicSanitize.titre) {
          document.title = `${docPublicSanitize.titre} — cauZon`;
        }
        navigation.replace('DocumentViewer', {
          document: docPublicSanitize,
          depuisLienPartage: true,
        });
      } else {
        redirigerVersCatalogue(
          res.code === 'TOKEN_REVOKED'
            ? "Ce lien a été remplacé par un lien plus récent. Vous voici sur le catalogue cauZon."
            : "Ce lien de partage n'est plus actif. Vous voici sur le catalogue cauZon."
        );
      }
    })();

    return () => {
      mounted = false;
    };
  }, [token, navigation, sessionVerifiee, afficherToast]);

  return (
    <SafeAreaView style={styles.container}>
      <View style={styles.card}>
        <ActivityIndicator size="large" color={couleurs.primaire} />
        <Text style={styles.title}>Ouverture du document cauZon…</Text>
        <Text style={styles.desc}>Vérification rapide du lien partagé en cours.</Text>
        {estAndroidWeb && token ? (
          <TouchableOpacity style={styles.apkBtn} onPress={ouvrirDansApkAndroid} activeOpacity={0.85}>
            <Ionicons name="phone-portrait-outline" size={16} color={couleurs.primaire} />
            <Text style={styles.apkBtnTxt}>Ouvrir dans l'application Android</Text>
          </TouchableOpacity>
        ) : null}
      </View>
    </SafeAreaView>
  );
}

const getStyles = (c: any) =>
  StyleSheet.create({
    container: { flex: 1, backgroundColor: c.fond, justifyContent: 'center', alignItems: 'center', padding: 24 },
    card: {
      width: '100%',
      maxWidth: 420,
      backgroundColor: c.fondCarte,
      borderRadius: 24,
      padding: 24,
      alignItems: 'center',
      gap: 12,
      borderWidth: 1,
      borderColor: c.bordure,
    },
    title: { fontSize: 17.5, fontWeight: '900', color: c.texte, textAlign: 'center' },
    desc: { fontSize: 13.5, color: c.texteSecondaire, textAlign: 'center', lineHeight: 20 },
    apkBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
      paddingHorizontal: 16,
      paddingVertical: 10,
      borderRadius: 12,
      borderWidth: 1.5,
      borderColor: c.primaire,
      backgroundColor: c.fond,
      marginTop: 6,
    },
    apkBtnTxt: { color: c.primaire, fontSize: 13, fontWeight: '800' },
  });

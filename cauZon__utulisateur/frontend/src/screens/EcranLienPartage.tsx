import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, View, ActivityIndicator, TouchableOpacity, SafeAreaView, Platform } from 'react-native';
import { useNavigation, useRoute, RouteProp } from '@react-navigation/native';
import { Ionicons } from '../components/AppIcon';
import { useApp } from '../store/ContexteApp';
import { resoudreLienPartageDocument, mapperDbDocVersDocument } from '../services/serviceDocument';
import type { RootStackParamList } from '../navigation/NavigateurApp';

type ShareRouteProp = RouteProp<RootStackParamList, 'ShareDocument' | 'ShortShareDocument'>;

/**
 * Écran de résolution des liens de partage courts (`/c/:code`) et legacy (`/share/:token`).
 * Isolation stricte : résout uniquement les métadonnées publiques via `resoudre_lien_partage`,
 * attend la vérification de la session réelle de l'appareil courant (`sessionVerifiee`),
 * puis ouvre `DocumentViewer` sans jamais transmettre de privilège d'accès issu du partage.
 */
export default function EcranLienPartage() {
  const navigation = useNavigation<any>();
  const route = useRoute<ShareRouteProp>();
  const { couleurs, sessionVerifiee } = useApp();
  const styles = getStyles(couleurs);

  const params = (route.params || {}) as { code?: string; token?: string };
  const token = (params.code || params.token || '').trim();
  const [chargement, setChargement] = useState(true);
  const [erreur, setErreur] = useState<string | null>(null);

  useEffect(() => {
    if (!sessionVerifiee) return;
    let mounted = true;
    (async () => {
      setChargement(true);
      setErreur(null);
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
        setErreur(
          res.message ||
            "Ce lien de partage n'est plus actif (il a peut-être été remplacé par un nouveau lien ou le document a été retiré du catalogue)."
        );
        setChargement(false);
      }
    })();

    return () => {
      mounted = false;
    };
  }, [token, navigation, sessionVerifiee]);

  return (
    <SafeAreaView style={styles.container}>
      <View style={styles.card}>
        {chargement ? (
          <>
            <ActivityIndicator size="large" color={couleurs.primaire} />
            <Text style={styles.title}>Ouverture du lien partagé…</Text>
            <Text style={styles.desc}>Vérification de la validité du lien sur cauZon.</Text>
          </>
        ) : (
          <>
            <View style={styles.iconCircle}>
              <Ionicons name="link-outline" size={38} color="#DC2626" />
            </View>
            <Text style={styles.title}>Lien de partage expiré ou invalide</Text>
            <Text style={styles.desc}>{erreur}</Text>
            <TouchableOpacity style={styles.btn} onPress={() => navigation.replace('MainTabs')}>
              <Ionicons name="compass-outline" size={18} color="#FFFFFF" />
              <Text style={styles.btnTxt}>Retourner au catalogue cauZon</Text>
            </TouchableOpacity>
          </>
        )}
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
    iconCircle: { width: 72, height: 72, borderRadius: 36, backgroundColor: 'rgba(220,38,38,0.12)', alignItems: 'center', justifyContent: 'center' },
    title: { fontSize: 18, fontWeight: '900', color: c.texte, textAlign: 'center' },
    desc: { fontSize: 13.5, color: c.texteSecondaire, textAlign: 'center', lineHeight: 20 },
    btn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, backgroundColor: c.primaire, paddingHorizontal: 18, paddingVertical: 13, borderRadius: 14, marginTop: 8, width: '100%' },
    btnTxt: { color: '#FFFFFF', fontSize: 14, fontWeight: '800' },
  });

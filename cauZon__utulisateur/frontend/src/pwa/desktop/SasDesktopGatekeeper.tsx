// ==============================================================================
// CauZon — Gestionnaire d'état OAuth Web (D5 : accès anonyme autorisé au catalogue
// et aux aperçus /share/:token sur Web ; connexion demandée uniquement sur actions protégées).
// ==============================================================================

import React, { useState, useEffect } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Image,
  Platform,
  ActivityIndicator,
} from 'react-native';
import { useApp } from '../../store/ContexteApp';

export default function SasDesktopGatekeeper() {
  const { chargementAuth, estEnLigne } = useApp();
  const [timeoutDepasse, setTimeoutDepasse] = useState(false);

  useEffect(() => {
    if (!chargementAuth) {
      setTimeoutDepasse(false);
      return;
    }
    const timer = setTimeout(() => setTimeoutDepasse(true), 4000);
    return () => clearTimeout(timer);
  }, [chargementAuth]);

  if (Platform.OS !== 'web') return null;
  if (estEnLigne === false || (typeof navigator !== 'undefined' && !navigator.onLine)) return null;

  // Afficher le spinner uniquement pendant l'échange OAuth actif (retour Google), jamais comme mur bloquant
  if (chargementAuth && !timeoutDepasse) {
    return (
      <View style={styles.spinnerOverlay}>
        <View style={styles.spinnerCard}>
          <View style={styles.spinnerLogoWrapper}>
            <Image
              source={require('../../../assets/icon.png')}
              style={styles.spinnerLogo}
              resizeMode="contain"
            />
          </View>
          <ActivityIndicator size="large" color="#FAF6EB" style={{ marginBottom: 16 }} />
          <Text style={styles.spinnerTitre}>Connexion à votre espace cauZon…</Text>
          <Text style={styles.spinnerSousTitre}>
            Un instant, nous préparons votre espace personnel.
          </Text>
        </View>
      </View>
    );
  }

  return null;
}

const styles = StyleSheet.create({
  spinnerOverlay: {
    position: (Platform.OS === 'web' ? 'fixed' : 'absolute') as any,
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    width: '100%',
    height: '100%',
    zIndex: 999,
    backgroundColor: '#3D0613',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
  },
  spinnerCard: {
    alignItems: 'center',
    maxWidth: 340,
    width: '100%',
  },
  spinnerLogoWrapper: {
    width: 72,
    height: 72,
    borderRadius: 20,
    backgroundColor: 'rgba(250, 246, 235, 0.12)',
    borderWidth: 1,
    borderColor: 'rgba(250, 246, 235, 0.2)',
    padding: 10,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 28,
  },
  spinnerLogo: {
    width: '100%',
    height: '100%',
  },
  spinnerTitre: {
    fontSize: 17,
    fontWeight: '700',
    color: '#FAF6EB',
    textAlign: 'center',
    marginBottom: 8,
  },
  spinnerSousTitre: {
    fontSize: 13,
    color: 'rgba(250, 246, 235, 0.65)',
    textAlign: 'center',
    lineHeight: 19,
  },
});

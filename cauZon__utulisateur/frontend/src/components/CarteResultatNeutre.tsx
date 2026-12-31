import React, { useEffect, useRef, useState } from 'react';
import {
  StyleSheet,
  Text,
  View,
  TouchableOpacity,
  Image,
  Platform,
} from 'react-native';
import { Ionicons } from './AppIcon';
import { useApp } from '../store/ContexteApp';
import {
  estUrlPhotoCandidatValide,
  recupererPhotoCandidatDataUrl,
  resoudreUrlPhotoCandidat,
} from '../services/serviceResultatsExamens';
import { journaliserDiagnosticPwa } from '../utils/diagnosticPwa';
import type { ResultatExamenNeutre } from '../types/resultatsExamens';

interface CarteResultatNeutreProps {
  resultat: ResultatExamenNeutre;
  onPress: () => void;
}

/**
 * Carte neutre affichée suite à une recherche exacte `PREFIXE-ANNEE:MATRICULE`.
 * Règle stricte : affiche UNIQUEMENT la photo candidat (ou silhouette/tête grisée)
 * et l'identification de la session/clé — ne révèle jamais le nom, la réussite/échec ni les notes.
 */
export default function CarteResultatNeutre({ resultat, onPress }: CarteResultatNeutreProps) {
  const { couleurs } = useApp();
  const styles = getStyles(couleurs);

  const [photoUrl, setPhotoUrl] = useState<string | null>(() =>
    estUrlPhotoCandidatValide(resultat.photoSignedUrl)
      ? String(resultat.photoSignedUrl).trim()
      : null
  );
  const [photoPrete, setPhotoPrete] = useState(false);
  const [photoErreur, setPhotoErreur] = useState(false);
  // Cascade bornée anti-boucle : 0 = URL signée initiale, 1 = re-signature, 2 = as_data_url, 3 = silhouette
  const etapeCascadeRef = useRef<0 | 1 | 2 | 3>(0);
  const urlsEchoueesRef = useRef<Set<string>>(new Set());
  const recuperationEnCoursRef = useRef(false);
  const estMonteRef = useRef(true);

  useEffect(() => {
    estMonteRef.current = true;
    return () => {
      estMonteRef.current = false;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    etapeCascadeRef.current = 0;
    urlsEchoueesRef.current = new Set();
    recuperationEnCoursRef.current = false;
    setPhotoPrete(false);
    setPhotoErreur(false);

    if (estUrlPhotoCandidatValide(resultat.photoSignedUrl)) {
      setPhotoUrl(String(resultat.photoSignedUrl).trim());
      return;
    }

    setPhotoUrl(null);
    if ((resultat.hasPhoto || resultat.photoR2Key) && resultat.entryId) {
      resoudreUrlPhotoCandidat({
        entryId: resultat.entryId,
        photoR2Key: resultat.photoR2Key,
      }).then((resolved) => {
        if (cancelled || !estMonteRef.current) return;
        if (resolved && estUrlPhotoCandidatValide(resolved)) {
          setPhotoUrl(resolved);
        }
      });
    }

    return () => {
      cancelled = true;
    };
  }, [resultat.entryId, resultat.photoSignedUrl, resultat.photoR2Key, resultat.hasPhoto]);

  const handlePhotoError = () => {
    if (recuperationEnCoursRef.current) return;

    const failingUrl = photoUrl || '';
    if (failingUrl) {
      urlsEchoueesRef.current.add(failingUrl);
    }
    setPhotoPrete(false);

    if (
      etapeCascadeRef.current >= 2 ||
      !resultat.entryId ||
      (!resultat.hasPhoto && !resultat.photoR2Key)
    ) {
      etapeCascadeRef.current = 3;
      journaliserDiagnosticPwa(
        'carte-resultat-photo',
        'IMAGE_LOAD',
        'Repli final sur silhouette apres echec cascade photo',
        { entryId: resultat.entryId, etape: etapeCascadeRef.current, url: failingUrl }
      );
      setPhotoErreur(true);
      return;
    }

    recuperationEnCoursRef.current = true;

    const executerCascade = async () => {
      try {
        // Étape 1 : re-signature fraîche d'URL signée
        if (etapeCascadeRef.current === 0) {
          etapeCascadeRef.current = 1;
          journaliserDiagnosticPwa(
            'carte-resultat-photo',
            'IMAGE_LOAD',
            'Echec chargement URL signee initiale, tentative re-signature',
            { entryId: resultat.entryId, url: failingUrl }
          );
          const resigned = await resoudreUrlPhotoCandidat({
            entryId: resultat.entryId,
            photoR2Key: resultat.photoR2Key,
            forcerResignature: true,
          });
          if (!estMonteRef.current) return;
          if (resigned && estUrlPhotoCandidatValide(resigned) && !urlsEchoueesRef.current.has(resigned)) {
            setPhotoUrl(resigned);
            return;
          }
        }

        // Étape 2 : repli serveur-à-serveur `as_data_url` (contourne CORS/pare-feu R2 sur PWA)
        if (etapeCascadeRef.current <= 1) {
          etapeCascadeRef.current = 2;
          journaliserDiagnosticPwa(
            'carte-resultat-photo',
            'IMAGE_LOAD',
            'Echec re-signature, tentative repli as_data_url',
            { entryId: resultat.entryId }
          );
          const dataUrl = await recupererPhotoCandidatDataUrl(resultat.entryId);
          if (!estMonteRef.current) return;
          if (dataUrl && estUrlPhotoCandidatValide(dataUrl) && !urlsEchoueesRef.current.has(dataUrl)) {
            setPhotoUrl(dataUrl);
            return;
          }
        }

        // Étape 3 : silhouette par défaut (arrêt définitif anti-boucle)
        etapeCascadeRef.current = 3;
        if (estMonteRef.current) {
          setPhotoErreur(true);
        }
      } finally {
        recuperationEnCoursRef.current = false;
      }
    };

    void executerCascade();
  };

  const photoAffichable = !photoErreur && estUrlPhotoCandidatValide(photoUrl) ? photoUrl : null;

  const badgeInfo = (() => {
    switch (resultat.accessState) {
      case 'gratuit':
        return { label: 'Accès gratuit', icon: 'download-outline' as const, bg: '#10B981' };
      case 'auteur_libre':
        return { label: 'Votre publication', icon: 'book-outline' as const, bg: '#D97706' };
      case 'debloque_pret':
        return {
          label: resultat.wasRedownloadReset ? 'Prêt à re-télécharger' : 'Débloqué · PDF prêt',
          icon: 'cloud-download-outline' as const,
          bg: '#10B981',
        };
      case 'verrouille_vip_dispo':
        return { label: 'Inclus VIP · 1 crédit', icon: 'sparkles' as const, bg: '#6B1124' };
      case 'verrouille_vip_epuise':
        return { label: 'Crédits VIP épuisés · 200 F', icon: 'lock-closed' as const, bg: '#3B0B14' };
      default:
        return { label: 'Verrouillé · 200 FCFA', icon: 'lock-closed' as const, bg: '#1F2937' };
    }
  })();

  const dateExp = (() => {
    try {
      return new Date(resultat.expiresAt).toLocaleDateString('fr-FR', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
      });
    } catch {
      return '';
    }
  })();

  return (
    <TouchableOpacity
      style={[
        styles.card,
        Platform.OS === 'web' && ({ cursor: 'pointer' } as any),
      ]}
      activeOpacity={0.85}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`Consulter le résultat ${resultat.lookupKey}`}
    >
      {/* Zone photo neutre ou silhouette/tête grisée */}
      <View style={styles.photoBox}>
        {/* Silhouette de fond propre affichée pendant le chargement et en cas d'erreur */}
        {(!photoAffichable || !photoPrete) && (
          <View style={styles.silhouetteWrap}>
            <View style={styles.silhouetteHead} />
            <View style={styles.silhouetteShoulders} />
          </View>
        )}

        {photoAffichable &&
          (Platform.OS === 'web' ? (
            React.createElement('img', {
              src: photoAffichable,
              alt: 'Photo candidat',
              decoding: 'async',
              loading: 'eager',
              referrerPolicy: 'no-referrer',
              draggable: false,
              onLoad: () => setPhotoPrete(true),
              onError: handlePhotoError,
              style: {
                position: 'absolute',
                inset: 0,
                width: '100%',
                height: '100%',
                objectFit: 'cover',
                display: 'block',
                opacity: photoPrete ? 1 : 0,
                transition: 'opacity 160ms ease',
              },
            })
          ) : (
            <Image
              source={{ uri: photoAffichable }}
              style={[
                styles.photoImg,
                { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, opacity: photoPrete ? 1 : 0 },
              ]}
              resizeMode="cover"
              onLoad={() => setPhotoPrete(true)}
              onError={handlePhotoError}
            />
          ))}

        <View style={[styles.badgeEtat, { backgroundColor: badgeInfo.bg }]}>
          <Ionicons name={badgeInfo.icon} size={11} color="#FFFFFF" />
          <Text style={styles.badgeEtatTxt}>{badgeInfo.label}</Text>
        </View>
      </View>

      {/* Identification neutre de la session & clé uniquement */}
      <View style={styles.body}>
        <View style={styles.topRow}>
          <View style={styles.chipSession}>
            <Ionicons name="school-outline" size={12} color={couleurs.primaire} />
            <Text style={styles.chipSessionTxt}>{resultat.cleCampagne}</Text>
          </View>
          {dateExp ? <Text style={styles.expTxt}>Valable jusqu'au {dateExp}</Text> : null}
        </View>

        <Text style={styles.titre} numberOfLines={2}>
          {resultat.titre}
        </Text>

        {resultat.etablissement ? (
          <Text style={styles.etab} numberOfLines={1}>
            {resultat.etablissement}
          </Text>
        ) : null}

        <View style={styles.keyBox}>
          <Ionicons name="key-outline" size={14} color={couleurs.primaire} />
          <Text style={styles.keyTxt} numberOfLines={1}>
            {resultat.lookupKey}
          </Text>
        </View>

        <View style={styles.footerRow}>
          <Text style={styles.hintTxt}>
            {resultat.estGratuit || resultat.accessState === 'debloque_pret' || resultat.accessState === 'auteur_libre'
              ? 'Touchez pour ouvrir et télécharger le PDF (1 page)'
              : 'Résultat masqué · Touchez pour débloquer le PDF'}
          </Text>
          <View style={styles.arrowBtn}>
            <Ionicons name="arrow-forward" size={14} color="#FAF6EB" />
          </View>
        </View>
      </View>
    </TouchableOpacity>
  );
}

const getStyles = (c: any) =>
  StyleSheet.create({
    card: {
      backgroundColor: c.fondCarte,
      borderRadius: 20,
      borderWidth: 1.5,
      borderColor: c.bordureElevee || c.bordure,
      overflow: 'hidden',
      shadowColor: '#000',
      shadowOffset: { width: 0, height: 6 },
      shadowOpacity: c.estSombre ? 0.3 : 0.08,
      shadowRadius: 14,
      elevation: 4,
      maxWidth: 420,
      width: '100%',
      alignSelf: 'center',
    },
    photoBox: {
      height: 170,
      backgroundColor: c.estSombre ? '#252528' : '#ECEAE6',
      alignItems: 'center',
      justifyContent: 'center',
      position: 'relative',
      overflow: 'hidden',
    },
    photoImg: {
      width: '100%',
      height: '100%',
    },
    silhouetteWrap: {
      alignItems: 'center',
      justifyContent: 'center',
    },
    silhouetteHead: {
      width: 52,
      height: 52,
      borderRadius: 26,
      backgroundColor: c.estSombre ? '#52525B' : '#BDB9B4',
      marginBottom: 8,
    },
    silhouetteShoulders: {
      width: 96,
      height: 44,
      borderTopLeftRadius: 48,
      borderTopRightRadius: 48,
      backgroundColor: c.estSombre ? '#52525B' : '#BDB9B4',
    },
    badgeEtat: {
      position: 'absolute',
      bottom: 10,
      right: 10,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: 999,
    },
    badgeEtatTxt: {
      color: '#FFFFFF',
      fontSize: 11,
      fontWeight: '800',
    },
    body: {
      padding: 16,
      gap: 8,
    },
    topRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
    },
    chipSession: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      backgroundColor: c.estSombre ? 'rgba(249,168,184,0.12)' : 'rgba(107,17,36,0.08)',
      paddingHorizontal: 9,
      paddingVertical: 4,
      borderRadius: 8,
    },
    chipSessionTxt: {
      fontSize: 11,
      fontWeight: '800',
      color: c.primaire,
    },
    expTxt: {
      fontSize: 10.5,
      color: c.texteSecondaire,
      fontWeight: '600',
    },
    titre: {
      fontSize: 16,
      fontWeight: '800',
      color: c.texte,
      lineHeight: 22,
    },
    etab: {
      fontSize: 12.5,
      color: c.texteSecondaire,
      fontWeight: '600',
    },
    keyBox: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 7,
      paddingHorizontal: 11,
      paddingVertical: 8,
      borderRadius: 10,
      backgroundColor: c.fond,
      borderWidth: 1,
      borderColor: c.bordure,
    },
    keyTxt: {
      fontSize: 13,
      fontWeight: '800',
      color: c.texte,
      letterSpacing: 0.4,
      flex: 1,
    },
    footerRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 10,
      marginTop: 4,
      paddingTop: 10,
      borderTopWidth: 1,
      borderTopColor: c.bordure,
    },
    hintTxt: {
      flex: 1,
      fontSize: 11.5,
      color: c.texteSecondaire,
      fontWeight: '600',
    },
    arrowBtn: {
      width: 30,
      height: 30,
      borderRadius: 15,
      backgroundColor: '#6B1124',
      alignItems: 'center',
      justifyContent: 'center',
    },
  });

import React, { useRef, useState, useEffect, useCallback } from 'react';
import {
  StyleSheet,
  Text,
  View,
  TouchableOpacity,
  Pressable,
  Dimensions,
  Image,
  Animated,
  Platform,
  Vibration,
} from 'react-native';
import { Ionicons } from './AppIcon';
import { useApp } from '../store/ContexteApp';
import { Document } from '../types';
import { getCouleurCategorie } from '../theme/couleurs';
import { ANIMATIONS } from '../theme/animations';

const { width } = Dimensions.get('window');
const LARGEUR_CARTE = (width - 40) / 2;

interface CarteDocumentProps {
  document: Document;
  onPress: () => void;
  largeur?: number;
  onUnlockPress?: () => void;
  onLongPressMenu?: (doc: Document) => void;
  onActiverSelectionDirecte?: (doc: Document) => void;
  onPartagerDirect?: (doc: Document) => void;
  modeSelection?: boolean;
  estSelectionne?: boolean;
  onToggleSelection?: (doc: Document) => void;
}

export default function CarteDocument({
  document,
  onPress,
  largeur,
  onUnlockPress,
  onLongPressMenu,
  onActiverSelectionDirecte,
  onPartagerDirect,
  modeSelection = false,
  estSelectionne = false,
  onToggleSelection,
}: CarteDocumentProps) {
  const {
    couleurs,
    estVip,
    estAbonneVIP,
    creditsAbonnementRestants,
    permanentDocIds,
    vipActiveDocIds,
    utilisateur,
    estEnLigne,
  } = useApp();
  const scaleAnim = useRef(new Animated.Value(1)).current;
  const lastLongPressAtRef = useRef<number>(0);
  const coverRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isReduced = ANIMATIONS.isReducedMotion();

  const rawCoverUrl = (document.coverUrl || (document as any).cover_url || '').trim();
  const hasValidCoverUrl = Boolean(
    rawCoverUrl &&
      (rawCoverUrl.startsWith('https://') ||
        rawCoverUrl.startsWith('http://') ||
        rawCoverUrl.startsWith('data:image/') ||
        rawCoverUrl.startsWith('file:'))
  );
  const [coverAttempt, setCoverAttempt] = useState(0);
  const [coverLoaded, setCoverLoaded] = useState(false);
  const [coverFailed, setCoverFailed] = useState(false);

  useEffect(() => {
    if (coverRetryTimerRef.current) {
      clearTimeout(coverRetryTimerRef.current);
      coverRetryTimerRef.current = null;
    }
    coverAttemptRef.current = 0;
    setCoverAttempt(0);
    setCoverLoaded(false);
    setCoverFailed(false);
  }, [rawCoverUrl]);

  // Réessayer automatiquement dès que la connexion revient si la miniature avait échoué hors-ligne
  useEffect(() => {
    if (estEnLigne && coverFailed && hasValidCoverUrl) {
      setCoverFailed(false);
      coverAttemptRef.current += 1;
      setCoverAttempt(coverAttemptRef.current);
    }
  }, [estEnLigne, coverFailed, hasValidCoverUrl]);

  useEffect(() => {
    return () => {
      if (coverRetryTimerRef.current) {
        clearTimeout(coverRetryTimerRef.current);
      }
    };
  }, []);

  const coverUriEffective = (() => {
    if (!hasValidCoverUrl) return '';
    if (coverAttempt === 0 || rawCoverUrl.startsWith('data:') || rawCoverUrl.startsWith('file:')) {
      return rawCoverUrl;
    }
    const sep = rawCoverUrl.includes('?') ? '&' : '?';
    return `${rawCoverUrl}${sep}_r=${coverAttempt}`;
  })();

  const coverAttemptRef = useRef(0);
  const estEnLigneRef = useRef(estEnLigne);
  const rawCoverUrlRef = useRef(rawCoverUrl);
  estEnLigneRef.current = estEnLigne;
  rawCoverUrlRef.current = rawCoverUrl;

  const handleCoverLoad = useCallback(() => {
    setCoverLoaded(true);
    setCoverFailed(false);
  }, []);

  const handleCoverError = useCallback(() => {
    if (coverRetryTimerRef.current) {
      clearTimeout(coverRetryTimerRef.current);
      coverRetryTimerRef.current = null;
    }
    const online =
      estEnLigneRef.current !== false &&
      (Platform.OS !== 'web' || typeof navigator === 'undefined' || navigator.onLine !== false);
    const currentAttempt = coverAttemptRef.current;
    if (online && currentAttempt < 2) {
      const delayMs = currentAttempt === 0 ? 1500 : 4000;
      coverRetryTimerRef.current = setTimeout(() => {
        coverAttemptRef.current = currentAttempt + 1;
        setCoverAttempt(currentAttempt + 1);
      }, delayMs);
    } else {
      if (Platform.OS === 'web' && rawCoverUrlRef.current) {
        console.warn('[CarteDocument] Échec chargement couverture :', rawCoverUrlRef.current);
      }
      setCoverFailed(true);
    }
  }, []);

  const isVipUser = estVip || estAbonneVIP;
  const aCreditsVip = isVipUser && creditsAbonnementRestants > 0;

  const authorId = document.author_id || (document as any).authorId || null;
  const authorPseudo = document.authorPseudo || (document as any).author_pseudo || (document as any).authorName;
  const authorAvatar = document.authorAvatarUrl || (document as any).author_avatar_url;

  // Un document officiel cauZon a author_id = null (même si author_pseudo = 'cauZon Officiel')
  const estPublieParPosteur = Boolean(authorId);
  const estMaPublication = Boolean(utilisateur?.id && authorId && authorId === utilisateur.id);
  const estAcquis = permanentDocIds.includes(document.id) || vipActiveDocIds.includes(document.id);

  const handlePressIn = () => {
    if (isReduced) return;
    Animated.timing(scaleAnim, {
      toValue: 0.975,
      duration: 75,
      easing: ANIMATIONS.easing.naturel,
      useNativeDriver: Platform.OS !== 'web',
    }).start();
  };

  const handlePressOut = () => {
    if (isReduced) return;
    Animated.spring(scaleAnim, {
      toValue: 1,
      friction: 7,
      tension: 150,
      useNativeDriver: Platform.OS !== 'web',
    }).start();
  };

  const estWebTactile =
    Platform.OS === 'web' &&
    typeof navigator !== 'undefined' &&
    (/iPhone|iPad|iPod|Android/i.test(navigator.userAgent || '') ||
      (typeof navigator.maxTouchPoints === 'number' && navigator.maxTouchPoints > 0 && typeof window !== 'undefined' && window.innerWidth < 1024));

  const handleCardPress = () => {
    // Empêche l'ouverture accidentelle du document juste après un appui long
    if (Date.now() - lastLongPressAtRef.current < 500) {
      return;
    }
    if (modeSelection && onToggleSelection) {
      onToggleSelection(document);
      return;
    }
    onPress();
  };

  const handleCardLongPress = () => {
    lastLongPressAtRef.current = Date.now();
    if (Platform.OS !== 'web') {
      try {
        Vibration.vibrate(25);
      } catch (_) {}
    }
    if (modeSelection && onToggleSelection) {
      onToggleSelection(document);
      return;
    }
    if ((Platform.OS !== 'web' || estWebTactile) && onActiverSelectionDirecte) {
      onActiverSelectionDirecte(document);
      return;
    }
    if (onLongPressMenu) {
      onLongPressMenu(document);
    } else if (onActiverSelectionDirecte) {
      onActiverSelectionDirecte(document);
    }
  };

  const nbPagesReel =
    (document as any).total_pages ||
    (document as any).page_count ||
    document.nombrePages ||
    (document as any).nombre_pages ||
    (document as any).pages ||
    (document as any).pageCount ||
    (document as any).nb_pages ||
    0;

  const categorieColor = getCouleurCategorie(document.categorie);
  const styles = getStyles(couleurs, categorieColor);

  return (
    <Animated.View
      style={[
        styles.carteContainer,
        largeur ? { width: largeur } : null,
        { transform: [{ scale: scaleAnim }] },
        Platform.OS === 'web' && ({
          willChange: 'transform, opacity',
        } as any),
      ]}
    >
      <Pressable
        style={[
          styles.carteInner,
          estSelectionne && styles.carteInnerSelectionnee,
          Platform.OS === 'web' && ({
            touchAction: 'manipulation',
            cursor: 'pointer',
            WebkitTapHighlightColor: 'transparent',
            WebkitTouchCallout: 'none',
            WebkitUserSelect: 'none',
            userSelect: 'none',
          } as any),
        ]}
        delayLongPress={500}
        onPressIn={handlePressIn}
        onPressOut={handlePressOut}
        onPress={handleCardPress}
        onLongPress={handleCardLongPress}
      >
        {/* En-tête : Catégorie + Provenance */}
        <View style={styles.enteteCarte}>
          <View style={styles.badgeCategorie}>
            <View style={styles.dotCategorie} />
            <Text style={styles.texteBadgeCategorie} numberOfLines={1} ellipsizeMode="tail">
              {document.categorie || 'Général'}
            </Text>
          </View>

          {estMaPublication ? (
            <View style={styles.badgeMaPublication}>
              <Ionicons name="star" size={10} color="#B45309" />
              <Text style={styles.texteBadgeMaPublication}>Ma publication</Text>
            </View>
          ) : estPublieParPosteur ? (
            <View style={styles.badgePosteurAuteur}>
              {authorAvatar && (authorAvatar.startsWith('http://') || authorAvatar.startsWith('https://')) ? (
                <Image source={{ uri: authorAvatar }} style={styles.avatarAuteurMini} resizeMode="cover" />
              ) : (
                <View style={[styles.avatarAuteurMini, styles.avatarAuteurVide]}>
                  <Text style={styles.initialeAuteur}>
                    {(authorPseudo || 'P').charAt(0).toUpperCase()}
                  </Text>
                </View>
              )}
              <Text style={styles.texteNomAuteur} numberOfLines={1} ellipsizeMode="tail">
                {authorPseudo || 'Créateur'}
              </Text>
            </View>
          ) : (
            <View style={styles.badgeCertifie}>
              <Ionicons name="ribbon-outline" size={10} color="#10B981" />
              <Text style={styles.texteBadgeCertifie}>
                {document.estCertifie ? 'cauZon · Certifié' : 'cauZon'}
              </Text>
            </View>
          )}
        </View>

        {/* Zone Visuel / Miniature */}
        <View style={styles.conteneurMiniature}>
          {(!hasValidCoverUrl || coverFailed || !coverLoaded) && (
            <View style={styles.placeholderMiniature}>
              <View style={styles.iconCircle}>
                <Ionicons name="newspaper-outline" size={26} color={couleurs.primaire} />
              </View>
              <Text style={styles.placeholderLabel}>cauZon Reader</Text>
            </View>
          )}
          {hasValidCoverUrl && !coverFailed && coverUriEffective ? (
            Platform.OS === 'web' ? (
              React.createElement('img', {
                key: `${rawCoverUrl}_${coverAttempt}`,
                src: coverUriEffective,
                alt: document.titre || 'Couverture',
                loading: 'eager',
                decoding: 'async',
                referrerPolicy: 'no-referrer',
                draggable: false,
                onLoad: handleCoverLoad,
                onError: handleCoverError,
                style: {
                  position: 'absolute',
                  inset: 0,
                  width: '100%',
                  height: '100%',
                  objectFit: 'cover',
                  display: 'block',
                  opacity: coverLoaded ? 1 : 0,
                  transition: 'opacity 140ms ease-out',
                },
              })
            ) : (
              <Image
                key={`${rawCoverUrl}_${coverAttempt}`}
                source={{ uri: coverUriEffective }}
                style={[
                  styles.imageMiniature,
                  !coverLoaded && { position: 'absolute', opacity: 0 },
                ]}
                resizeMode="cover"
                onLoad={handleCoverLoad}
                onError={handleCoverError}
              />
            )
          ) : null}

          {/* Coche de sélection multiple */}
          {modeSelection && (
            <View style={[styles.selectionCheckbox, estSelectionne && styles.selectionCheckboxActive]}>
              {estSelectionne && <Ionicons name="checkmark" size={14} color="#FFFFFF" />}
            </View>
          )}

          {/* Bouton discret d'actions (Partager / Sélectionner) sur Web/Desktop */}
          {!modeSelection && Platform.OS === 'web' && (onPartagerDirect || onLongPressMenu) && (
            <View style={styles.webQuickActions}>
              {onPartagerDirect && !document.estImporte && (
                <TouchableOpacity
                  style={styles.webQuickBtn}
                  onPress={(e) => {
                    e.stopPropagation();
                    onPartagerDirect(document);
                  }}
                  accessibilityLabel="Partager ce document"
                >
                  <Ionicons name="share-social-outline" size={13} color="#FFFFFF" />
                </TouchableOpacity>
              )}
              {onLongPressMenu && (
                <TouchableOpacity
                  style={styles.webQuickBtn}
                  onPress={(e) => {
                    e.stopPropagation();
                    onLongPressMenu(document);
                  }}
                  accessibilityLabel="Options du document"
                >
                  <Ionicons name="ellipsis-horizontal" size={13} color="#FFFFFF" />
                </TouchableOpacity>
              )}
            </View>
          )}

          {/* Badge État */}
          {estMaPublication ? (
            <View style={[styles.badgeStatut, styles.badgeStatutAuteur]}>
              <Ionicons name="book-outline" size={10} color="#FFFFFF" />
              <Text style={styles.texteStatutAcquis}>Accès libre</Text>
            </View>
          ) : estAcquis ? (
            <View style={[styles.badgeStatut, styles.badgeStatutAcquis]}>
              <View style={styles.pulseDotAcquis} />
              <Text style={styles.texteStatutAcquis}>Débloqué</Text>
            </View>
          ) : aCreditsVip ? (
            <View style={[styles.badgeStatut, styles.badgeStatutVip]}>
              <Ionicons name="sparkles" size={10} color="#FAF6EB" />
              <Text style={styles.texteStatutVip}>Inclus VIP</Text>
            </View>
          ) : isVipUser ? (
            <View style={[styles.badgeStatut, styles.badgeStatutVip]}>
              <Ionicons name="eye-outline" size={10} color="#FAF6EB" />
              <Text style={styles.texteStatutVip}>Lecture libre</Text>
            </View>
          ) : (
            <View style={[styles.badgeStatut, styles.badgeStatutVerrouille]}>
              <Ionicons name="lock-closed" size={10} color="#FFFFFF" />
              <Text style={styles.texteStatutVerrouille}>Verrouillé</Text>
            </View>
          )}
        </View>

        {/* Corps de la carte */}
        <View style={styles.contenuCarte}>
          <Text style={styles.titreDocument} numberOfLines={2}>
            {document.titre}
          </Text>

          <View style={styles.ligneMeta}>
            <View style={styles.metaChip}>
              <Ionicons name="document-text-outline" size={11} color={couleurs.texteSecondaire} />
              <Text style={styles.metaDocument}>
                {nbPagesReel > 0 ? `${nbPagesReel} p.` : '1 p.'}
              </Text>
            </View>

            <View style={styles.metaChip}>
              <Ionicons name="cloud-outline" size={11} color={couleurs.texteSecondaire} />
              <Text style={styles.metaDocument}>
                {document.tailleMo ? `${document.tailleMo} Mo` : '1.5 Mo'}
              </Text>
            </View>
          </View>

          {document.description ? (
            <Text style={styles.descriptionDocument} numberOfLines={2}>
              {document.description}
            </Text>
          ) : null}
        </View>

        {/* Pied de carte */}
        <View style={styles.piedCarte}>
          <View style={styles.blocPrix}>
            {estMaPublication ? (
              <View style={styles.prixAcquisTag}>
                <Ionicons name="checkmark-circle" size={13} color="#D97706" />
                <Text style={[styles.textePrixAcquis, { color: '#D97706' }]}>Votre cours</Text>
              </View>
            ) : estAcquis ? (
              <View style={styles.prixAcquisTag}>
                <Ionicons name="checkmark-done" size={13} color="#2ECC71" />
                <Text style={styles.textePrixAcquis}>Disponible</Text>
              </View>
            ) : aCreditsVip ? (
              <View style={styles.prixVipTag}>
                <Ionicons name="sparkles" size={12} color={couleurs.primaire} />
                <Text style={styles.textePrixVip}>0 FCFA (VIP)</Text>
              </View>
            ) : (
              <View style={styles.prixVerrouilleTag}>
                <Text style={styles.texteMontantPrix}>{document.prix}</Text>
                <Text style={styles.texteDevise}>FCFA</Text>
              </View>
            )}
          </View>

          {estMaPublication ? (
            <View style={[styles.boutonAction, { backgroundColor: '#D97706' }]}>
              <Ionicons name="book-outline" size={14} color="#FFFFFF" />
            </View>
          ) : estAcquis ? (
            <View style={[styles.boutonAction, styles.boutonActionAcquis]}>
              <Ionicons name="book-outline" size={14} color="#FFFFFF" />
            </View>
          ) : aCreditsVip ? (
            <TouchableOpacity
              style={[styles.boutonAction, styles.boutonActionVip]}
              delayPressIn={0}
              onPress={(e) => {
                e.stopPropagation();
                if (modeSelection && onToggleSelection) {
                  onToggleSelection(document);
                } else if (onUnlockPress) {
                  onUnlockPress();
                }
              }}
              activeOpacity={0.7}
            >
              <Ionicons name="sparkles-outline" size={14} color="#FAF6EB" />
            </TouchableOpacity>
          ) : onUnlockPress ? (
            <TouchableOpacity
              style={styles.boutonAction}
              delayPressIn={0}
              onPress={(e) => {
                e.stopPropagation();
                if (modeSelection && onToggleSelection) {
                  onToggleSelection(document);
                } else {
                  onUnlockPress();
                }
              }}
              activeOpacity={0.7}
            >
              <Ionicons name="key-outline" size={13} color="#FFFFFF" />
            </TouchableOpacity>
          ) : (
            <View style={styles.boutonAction}>
              <Ionicons name="arrow-forward" size={13} color="#FFFFFF" />
            </View>
          )}
        </View>
      </Pressable>
    </Animated.View>
  );
}

const getStyles = (couleurs: any, categorieColor: string) =>
  StyleSheet.create({
    carteContainer: {
      width: LARGEUR_CARTE,
      marginBottom: 16,
    },
    carteInner: {
      backgroundColor: couleurs.fondCarte,
      borderRadius: 18,
      padding: 12,
      borderWidth: 1,
      borderColor: couleurs.bordure,
      shadowColor: '#000000',
      shadowOffset: { width: 0, height: 6 },
      shadowOpacity: couleurs.estSombre ? 0.25 : 0.06,
      shadowRadius: 12,
      elevation: 3,
      justifyContent: 'space-between',
    },
    carteInnerSelectionnee: {
      borderWidth: 2.2,
      borderColor: couleurs.primaire,
      backgroundColor: couleurs.estSombre ? 'rgba(127, 1, 31, 0.16)' : 'rgba(127, 1, 31, 0.04)',
    },
    enteteCarte: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      width: '100%',
      overflow: 'hidden',
      marginBottom: 10,
      gap: 4,
    },
    badgeCategorie: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: couleurs.estSombre
        ? 'rgba(255, 255, 255, 0.07)'
        : 'rgba(127, 1, 31, 0.06)',
      paddingHorizontal: 7,
      paddingVertical: 3,
      borderRadius: 6,
      maxWidth: '58%',
      flexShrink: 1,
    },
    dotCategorie: {
      width: 5,
      height: 5,
      borderRadius: 2.5,
      backgroundColor: categorieColor,
      marginRight: 5,
      flexShrink: 0,
    },
    texteBadgeCategorie: {
      fontSize: 9.5,
      fontWeight: '700',
      color: couleurs.texte,
      textTransform: 'uppercase',
      letterSpacing: 0.3,
      flexShrink: 1,
    },
    badgeCertifie: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: 5,
      paddingVertical: 2.5,
      borderRadius: 6,
      backgroundColor: 'rgba(16, 185, 129, 0.12)',
      borderWidth: 0.5,
      borderColor: 'rgba(16, 185, 129, 0.3)',
      gap: 3,
      flexShrink: 0,
    },
    texteBadgeCertifie: {
      fontSize: 9,
      fontWeight: '800',
      color: '#10B981',
      flexShrink: 0,
    },
    badgeMaPublication: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: 6,
      paddingVertical: 2.5,
      borderRadius: 6,
      backgroundColor: 'rgba(245, 158, 11, 0.16)',
      borderWidth: 0.6,
      borderColor: 'rgba(245, 158, 11, 0.45)',
      gap: 3,
      flexShrink: 0,
    },
    texteBadgeMaPublication: {
      fontSize: 8.5,
      fontWeight: '800',
      color: '#B45309',
    },
    badgePosteurAuteur: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: 6,
      paddingVertical: 2,
      borderRadius: 12,
      backgroundColor: couleurs.estSombre
        ? 'rgba(255, 255, 255, 0.08)'
        : 'rgba(127, 1, 31, 0.06)',
      borderWidth: 0.5,
      borderColor: couleurs.estSombre ? 'rgba(255, 255, 255, 0.15)' : 'rgba(127, 1, 31, 0.15)',
      gap: 4,
      maxWidth: '48%',
      flexShrink: 0,
    },
    avatarAuteurMini: {
      width: 14,
      height: 14,
      borderRadius: 7,
    },
    avatarAuteurVide: {
      backgroundColor: couleurs.primaire,
      alignItems: 'center',
      justifyContent: 'center',
    },
    initialeAuteur: {
      fontSize: 8,
      fontWeight: '800',
      color: '#FFFFFF',
      lineHeight: 10,
    },
    texteNomAuteur: {
      fontSize: 9,
      fontWeight: '800',
      color: couleurs.texte,
      flexShrink: 1,
    },
    conteneurMiniature: {
      height: 84,
      borderRadius: 14,
      overflow: 'hidden',
      backgroundColor: couleurs.estSombre
        ? 'rgba(255, 255, 255, 0.03)'
        : 'rgba(127, 1, 31, 0.03)',
      marginBottom: 10,
      position: 'relative',
      justifyContent: 'center',
      alignItems: 'center',
      borderWidth: 0.5,
      borderColor: couleurs.bordure,
    },
    imageMiniature: {
      width: '100%',
      height: '100%',
    },
    placeholderMiniature: {
      alignItems: 'center',
      justifyContent: 'center',
      gap: 4,
    },
    iconCircle: {
      width: 44,
      height: 44,
      borderRadius: 22,
      backgroundColor: couleurs.estSombre
        ? 'rgba(255, 255, 255, 0.08)'
        : 'rgba(127, 1, 31, 0.08)',
      justifyContent: 'center',
      alignItems: 'center',
    },
    placeholderLabel: {
      fontSize: 8.5,
      fontWeight: '700',
      color: couleurs.texteSecondaire,
      letterSpacing: 0.5,
      textTransform: 'uppercase',
    },
    selectionCheckbox: {
      position: 'absolute',
      top: 6,
      left: 6,
      width: 24,
      height: 24,
      borderRadius: 12,
      borderWidth: 2,
      borderColor: '#FFFFFF',
      backgroundColor: 'rgba(0,0,0,0.45)',
      justifyContent: 'center',
      alignItems: 'center',
    },
    selectionCheckboxActive: {
      backgroundColor: couleurs.primaire,
      borderColor: '#FFFFFF',
    },
    webQuickActions: {
      position: 'absolute',
      top: 6,
      right: 6,
      flexDirection: 'row',
      gap: 4,
    },
    webQuickBtn: {
      width: 24,
      height: 24,
      borderRadius: 12,
      backgroundColor: 'rgba(0,0,0,0.55)',
      justifyContent: 'center',
      alignItems: 'center',
    },
    badgeStatut: {
      position: 'absolute',
      bottom: 6,
      right: 6,
      paddingHorizontal: 6,
      paddingVertical: 3,
      borderRadius: 6,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
    },
    badgeStatutAuteur: {
      backgroundColor: 'rgba(217, 119, 6, 0.92)',
    },
    badgeStatutAcquis: {
      backgroundColor: 'rgba(46, 204, 113, 0.92)',
    },
    badgeStatutVip: {
      backgroundColor: '#6B1124',
      borderWidth: 1,
      borderColor: '#8B0000',
    },
    texteStatutVip: {
      fontSize: 8.5,
      color: '#FAF6EB',
      fontWeight: '800',
    },
    pulseDotAcquis: {
      width: 5,
      height: 5,
      borderRadius: 2.5,
      backgroundColor: '#FFFFFF',
    },
    texteStatutAcquis: {
      fontSize: 8.5,
      color: '#FFFFFF',
      fontWeight: '800',
    },
    badgeStatutVerrouille: {
      backgroundColor: 'rgba(20, 20, 20, 0.85)',
    },
    texteStatutVerrouille: {
      fontSize: 8.5,
      color: '#FFFFFF',
      fontWeight: '700',
    },
    contenuCarte: {
      marginBottom: 10,
    },
    titreDocument: {
      fontSize: 13,
      fontWeight: '800',
      color: couleurs.texte,
      lineHeight: 18,
      marginBottom: 6,
      minHeight: 36,
    },
    ligneMeta: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      marginBottom: 6,
    },
    metaChip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 3,
    },
    metaDocument: {
      fontSize: 10.5,
      color: couleurs.texteSecondaire,
      fontWeight: '600',
    },
    descriptionDocument: {
      fontSize: 10,
      color: couleurs.texteSecondaire,
      lineHeight: 14,
    },
    piedCarte: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      borderTopWidth: 1,
      borderTopColor: couleurs.bordure,
      paddingTop: 8,
      marginTop: 2,
    },
    blocPrix: {
      flexDirection: 'row',
      alignItems: 'center',
    },
    prixAcquisTag: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 3,
    },
    textePrixAcquis: {
      fontSize: 11.5,
      fontWeight: '800',
      color: '#2ECC71',
    },
    prixVipTag: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      backgroundColor: couleurs.estSombre
        ? 'rgba(249, 168, 184, 0.12)'
        : 'rgba(107, 17, 36, 0.12)',
      paddingHorizontal: 6,
      paddingVertical: 2,
      borderRadius: 6,
    },
    textePrixVip: {
      fontSize: 11,
      fontWeight: '800',
      color: couleurs.primaire,
    },
    prixVerrouilleTag: {
      flexDirection: 'row',
      alignItems: 'baseline',
      gap: 2,
    },
    texteMontantPrix: {
      fontSize: 13.5,
      fontWeight: '900',
      color: couleurs.primaire,
    },
    texteDevise: {
      fontSize: 9.5,
      fontWeight: '700',
      color: couleurs.primaire,
    },
    boutonAction: {
      width: 28,
      height: 28,
      borderRadius: 14,
      backgroundColor: couleurs.primaire,
      justifyContent: 'center',
      alignItems: 'center',
      shadowColor: couleurs.primaire,
      shadowOffset: { width: 0, height: 2 },
      shadowOpacity: 0.3,
      shadowRadius: 4,
      elevation: 2,
    },
    boutonActionAcquis: {
      backgroundColor: '#2ECC71',
      shadowColor: '#2ECC71',
    },
    boutonActionVip: {
      backgroundColor: '#6B1124',
      shadowColor: '#6B1124',
    },
  });

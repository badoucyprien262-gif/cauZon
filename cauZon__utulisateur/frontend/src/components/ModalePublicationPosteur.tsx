import React, { useState, useEffect, useRef } from 'react';
import {
  StyleSheet,
  Text,
  View,
  Modal,
  TouchableOpacity,
  TextInput,
  ScrollView,
  Platform,
  ActivityIndicator,
  Image,
} from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import { Ionicons } from './AppIcon';
import ConteneurClavierAdaptatif from './ConteneurClavierAdaptatif';
import { useApp } from '../store/ContexteApp';
import {
  publierDocumentPosteur,
  detecterNombrePagesPdf,
  ParametresPublicationPosteur,
} from '../services/servicePublicationPosteur';
import {
  TAILLE_MAX_PDF_MO,
  TAILLE_MAX_COUVERTURE_MO,
  MIN_PAGES_PDF,
  GAIN_PAR_ACQUISITION_FCFA,
  SEUIL_RETRAIT_FCFA,
  type NaturePublication,
} from '../services/serviceEspacePosteur';

interface ModalePublicationPosteurProps {
  visible: boolean;
  onClose: () => void;
  onSuccess: () => void;
  quotaActuelMo: number;
  espaceUtiliseMo: number;
  authorPseudo: string;
  authorAvatarUrl?: string | null;
  onDemanderExtension: () => void;
}

const CATEGORIES_SUGGESTEES = [
  'Droit',
  'Médecine & Santé',
  'Économie & Gestion',
  'Informatique & Tech',
  'Mathématiques',
  'Sciences Physiques',
  'Lettres & Langues',
  'Sciences Humaines',
  'Concours & Examens',
  'Général',
];

export default function ModalePublicationPosteur({
  visible,
  onClose,
  onSuccess,
  quotaActuelMo,
  espaceUtiliseMo,
  authorPseudo,
  authorAvatarUrl,
  onDemanderExtension,
}: ModalePublicationPosteurProps) {
  const { couleurs, utilisateur, photoProfil, nomUtilisateur, afficherToast } = useApp();
  const styles = getStyles(couleurs);

  const [fileUri, setFileUri] = useState<string | null>(null);
  const [fileName, setFileName] = useState<string>('');
  const [fileSizeBytes, setFileSizeBytes] = useState<number>(0);

  const [naturePublication, setNaturePublication] = useState<NaturePublication | null>(null);
  const [titre, setTitre] = useState('');
  const [categorie, setCategorie] = useState('Droit');
  const [categoriePersonnalisee, setCategoriePersonnalisee] = useState('');
  const [tags, setTags] = useState('');
  const [description, setDescription] = useState('');
  const [coverUri, setCoverUri] = useState<string | null>(null);
  const [coverFileSizeBytes, setCoverFileSizeBytes] = useState<number | null>(null);

  // Étape finale : pages gratuites en aperçu
  const [pagesGratuites, setPagesGratuites] = useState<number>(1);
  const [totalDetectedPages, setTotalDetectedPages] = useState<number | null>(null);
  const [pagesConfirmees, setPagesConfirmees] = useState<boolean>(false);
  const [analysePdfEnCours, setAnalysePdfEnCours] = useState<boolean>(false);

  const [enCours, setEnCours] = useState(false);
  const [progression, setProgression] = useState(0);
  const [libelleProgression, setLibelleProgression] = useState('');
  const createdCoverObjectUrlRef = useRef<string | null>(null);

  const revoquerCoverObjectUrl = () => {
    if (Platform.OS === 'web' && createdCoverObjectUrlRef.current && typeof URL !== 'undefined') {
      try {
        URL.revokeObjectURL(createdCoverObjectUrlRef.current);
      } catch (_) {}
      createdCoverObjectUrlRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      revoquerCoverObjectUrl();
    };
  }, []);

  useEffect(() => {
    if (visible) {
      revoquerCoverObjectUrl();
      setFileUri(null);
      setFileName('');
      setFileSizeBytes(0);
      setNaturePublication(null);
      setTitre('');
      setCategorie('Droit');
      setCategoriePersonnalisee('');
      setTags('');
      setDescription('');
      setCoverUri(null);
      setCoverFileSizeBytes(null);
      setPagesGratuites(1);
      setTotalDetectedPages(null);
      setPagesConfirmees(false);
      setAnalysePdfEnCours(false);
      setEnCours(false);
      setProgression(0);
      setLibelleProgression('');
    }
  }, [visible]);

  const tailleFichierMo = fileSizeBytes > 0 ? fileSizeBytes / (1024 * 1024) : 0;
  const espaceRestantMo = Math.max(0, quotaActuelMo - espaceUtiliseMo);
  const tailleTropGrande = tailleFichierMo > TAILLE_MAX_PDF_MO;
  const quotaDepasse = tailleFichierMo > 0 && tailleFichierMo > espaceRestantMo;
  const pagesInsuffisantes =
    pagesConfirmees && totalDetectedPages !== null && totalDetectedPages < MIN_PAGES_PDF;
  const maxPagesGratuites =
    totalDetectedPages !== null && totalDetectedPages >= MIN_PAGES_PDF
      ? totalDetectedPages - 1
      : 10;

  const choisirFichierPdf = async () => {
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: ['application/pdf'],
        copyToCacheDirectory: true,
      });

      if (!result.canceled && result.assets?.[0]) {
        const file = result.assets[0];
        setFileUri(file.uri);
        setFileName(file.name);
        setFileSizeBytes(file.size || 0);
        setTotalDetectedPages(null);
        setPagesConfirmees(false);
        setAnalysePdfEnCours(true);

        if (!titre.trim()) {
          setTitre(file.name.replace(/\.pdf$/i, '').replace(/[_-]+/g, ' ').trim());
        }

        detecterNombrePagesPdf(file.uri, file.size)
          .then((res) => {
            if (res.sizeBytes && res.sizeBytes > 0 && (!file.size || file.size <= 0)) {
              setFileSizeBytes(res.sizeBytes);
            }
            setTotalDetectedPages(res.pages);
            setPagesConfirmees(res.confirmed);

            if (res.confirmed && res.pages !== null && res.pages < MIN_PAGES_PDF) {
              afficherToast(
                `Un document publié doit contenir au minimum ${MIN_PAGES_PDF} pages (fichier détecté : ${res.pages} page).`,
                'Document trop court',
                'erreur'
              );
              setPagesGratuites(1);
            } else if (res.pages !== null && res.pages >= MIN_PAGES_PDF) {
              setPagesGratuites((prev) => Math.min(Math.max(1, prev), res.pages! - 1));
            }
          })
          .finally(() => {
            setAnalysePdfEnCours(false);
          });
      }
    } catch (_) {
      setAnalysePdfEnCours(false);
      afficherToast('Impossible de sélectionner le document PDF.', 'Erreur', 'erreur');
    }
  };

  /**
   * Sur Web/PWA, redimensionne et compresse proprement la couverture en JPEG
   * (max 1200 px de large, ~80-200 Ko) afin d'assurer un affichage instantané
   * dans le catalogue ET dans les aperçus WhatsApp (plafond recommandé <= 300 Ko).
   */
  const compresserCouvertureWebSiNecessaire = async (
    uri: string,
    originalSize: number | null
  ): Promise<{ uri: string; sizeBytes: number | null }> => {
    if (Platform.OS !== 'web' || typeof window === 'undefined' || typeof document === 'undefined') {
      return { uri, sizeBytes: originalSize };
    }
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new window.Image();
        el.crossOrigin = 'anonymous';
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('image_load_failed'));
        el.src = uri;
      });

      const maxWidth = 1200;
      const maxHeight = 675;
      let targetW = img.naturalWidth || img.width || maxWidth;
      let targetH = img.naturalHeight || img.height || maxHeight;

      if (targetW > maxWidth || targetH > maxHeight) {
        const ratio = Math.min(maxWidth / targetW, maxHeight / targetH);
        targetW = Math.max(1, Math.round(targetW * ratio));
        targetH = Math.max(1, Math.round(targetH * ratio));
      }

      const canvas = document.createElement('canvas');
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext('2d');
      if (!ctx) return { uri, sizeBytes: originalSize };

      ctx.fillStyle = '#6B1124';
      ctx.fillRect(0, 0, targetW, targetH);
      ctx.drawImage(img, 0, 0, targetW, targetH);

      let blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.78)
      );
      if (!blob || blob.size <= 0) return { uri, sizeBytes: originalSize };

      // 2e passe douce si la miniature dépasse encore 300 Ko (optimise l'envoi et l'affichage sur connexion mobile moyenne)
      if (blob.size > 300 * 1024) {
        const pass2 = await new Promise<Blob | null>((resolve) =>
          canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.65)
        );
        if (pass2 && pass2.size > 0 && pass2.size < blob.size) {
          blob = pass2;
        }
      }

      if (originalSize && blob.size >= originalSize && originalSize <= 250 * 1024) {
        return { uri, sizeBytes: originalSize };
      }

      revoquerCoverObjectUrl();
      const optimizedUri = URL.createObjectURL(blob);
      createdCoverObjectUrlRef.current = optimizedUri;
      return { uri: optimizedUri, sizeBytes: blob.size };
    } catch (_) {
      return { uri, sizeBytes: originalSize };
    }
  };

  const choisirCouverture = async () => {
    try {
      if (Platform.OS !== 'web') {
        const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
        if (status === 'denied') {
          afficherToast("Activez l'accès aux photos dans vos réglages.", 'Galerie', 'erreur');
          return;
        }
      }
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
        allowsEditing: true,
        aspect: [16, 9],
        quality: 0.72,
      });
      if (!result.canceled && result.assets?.[0]?.uri) {
        const asset = result.assets[0];
        const maxCoverBytes = TAILLE_MAX_COUVERTURE_MO * 1024 * 1024;
        const rawSizeBytes = asset.fileSize || (asset as any).file?.size || null;
        if (rawSizeBytes && rawSizeBytes > maxCoverBytes) {
          afficherToast(
            `L'image choisie dépasse ${TAILLE_MAX_COUVERTURE_MO} Mo (${(rawSizeBytes / (1024 * 1024)).toFixed(1)} Mo). Choisissez une image plus légère.`,
            'Couverture trop lourde',
            'erreur'
          );
          return;
        }
        const optimized = await compresserCouvertureWebSiNecessaire(asset.uri, rawSizeBytes);
        setCoverUri(optimized.uri);
        setCoverFileSizeBytes(optimized.sizeBytes);
      }
    } catch (_) {
      afficherToast("Impossible de sélectionner l'image.", 'Erreur', 'erreur');
    }
  };

  const handlePublier = async () => {
    if (!utilisateur?.id) {
      afficherToast('Vous devez être connecté pour publier.', 'Erreur', 'erreur');
      return;
    }
    if (!naturePublication) {
      afficherToast('Veuillez choisir la nature du document : Commercial ou Bénévole.', 'Choix obligatoire', 'erreur');
      return;
    }
    if (!fileUri) {
      afficherToast('Veuillez sélectionner un fichier PDF.', 'Fichier requis', 'erreur');
      return;
    }
    if (tailleTropGrande) {
      afficherToast(`Le fichier dépasse ${TAILLE_MAX_PDF_MO} Mo (${tailleFichierMo.toFixed(1)} Mo).`, 'Fichier trop lourd', 'erreur');
      return;
    }
    if (pagesInsuffisantes) {
      afficherToast(`Un document publié doit contenir au minimum ${MIN_PAGES_PDF} pages.`, 'Nombre de pages insuffisant', 'erreur');
      return;
    }
    if (quotaDepasse) {
      afficherToast('Votre quota posteur est insuffisant pour ce fichier.', 'Quota insuffisant', 'erreur');
      return;
    }
    if (!titre.trim() || titre.trim().length < 3) {
      afficherToast('Veuillez renseigner un titre explicite (au moins 3 caractères).', 'Titre requis', 'erreur');
      return;
    }
    if (!description.trim() || description.trim().length < 20) {
      afficherToast('Veuillez rédiger une description plus complète (au moins 20 caractères).', 'Description détaillée', 'erreur');
      return;
    }

    const categorieFinale =
      categorie === 'Autre' && categoriePersonnalisee.trim() ? categoriePersonnalisee.trim() : categorie;

    setEnCours(true);
    setProgression(10);
    setLibelleProgression('Initialisation de la publication…');

    const params: ParametresPublicationPosteur = {
      userId: utilisateur.id,
      authorPseudo: authorPseudo || nomUtilisateur,
      authorAvatarUrl: authorAvatarUrl || photoProfil || null,
      fileUri,
      fileName: fileName || 'cours.pdf',
      fileSizeBytes,
      titre: titre.trim(),
      categorie: categorieFinale,
      tags: tags.trim(),
      description: description.trim(),
      naturePublication,
      coverImageUri: coverUri,
      coverFileSizeBytes,
      pagesGratuites: Math.min(Math.max(1, pagesGratuites), maxPagesGratuites),
      quotaActuelMo,
      espaceUtiliseMo,
      onProgress: (p, label) => {
        setProgression(p);
        setLibelleProgression(label);
      },
    };

    const res = await publierDocumentPosteur(params);
    setEnCours(false);

    if (res.success) {
      afficherToast(res.message, 'Publication Réussie 🎓', 'succes');
      onSuccess();
      onClose();
    } else {
      afficherToast(res.message, 'Échec de publication', 'erreur');
    }
  };

  const avatarCreateur = authorAvatarUrl || photoProfil;
  const elementsManquants: string[] = [];
  if (!naturePublication) elementsManquants.push('choisir Commercial ou Bénévole');
  if (!fileUri) elementsManquants.push('sélectionner un PDF');
  if (tailleTropGrande) elementsManquants.push(`PDF ≤ ${TAILLE_MAX_PDF_MO} Mo`);
  if (pagesInsuffisantes) elementsManquants.push(`au moins ${MIN_PAGES_PDF} pages`);
  if (quotaDepasse) elementsManquants.push('quota d’espace insuffisant');
  if (titre.trim().length < 3) elementsManquants.push('titre (3 car. min)');
  if (description.trim().length < 20) elementsManquants.push('description (20 car. min)');

  const pretAPublier = elementsManquants.length === 0 && !enCours;

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <ConteneurClavierAdaptatif style={styles.overlay}>
        <View style={styles.modalConteneur}>
          <View style={styles.entete}>
            <View>
              <Text style={styles.titreModal}>Publier un document</Text>
              <Text style={styles.sousTitreModal}>
                Tarif public unique : 200 FCFA (ou inclus VIP)
              </Text>
            </View>
            <TouchableOpacity onPress={onClose} style={styles.boutonFermer} disabled={enCours}>
              <Ionicons name="close" size={24} color={couleurs.texte} />
            </TouchableOpacity>
          </View>

          <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
            {/* 1. CHOIX OBLIGATOIRE : COMMERCIAL VS BÉNÉVOLE */}
            <Text style={styles.labelSection}>1. Nature de la publication (obligatoire) *</Text>
            <View style={styles.natureGrid}>
              <TouchableOpacity
                style={[
                  styles.natureCard,
                  naturePublication === 'commercial' && styles.natureCardCommercial,
                ]}
                onPress={() => setNaturePublication('commercial')}
                disabled={enCours}
                activeOpacity={0.85}
              >
                <View style={styles.natureTop}>
                  <Ionicons
                    name="cash-outline"
                    size={20}
                    color={naturePublication === 'commercial' ? '#10B981' : couleurs.texteSecondaire}
                  />
                  <Text style={styles.natureTitle}>Commercial</Text>
                </View>
                <Text style={styles.natureDesc}>
                  Vous gagnez <Text style={{ fontWeight: '800', color: '#10B981' }}>+{GAIN_PAR_ACQUISITION_FCFA} FCFA</Text> à chaque achat ou acquisition VIP. Retrait dès {SEUIL_RETRAIT_FCFA.toLocaleString('fr-FR')} FCFA.
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[
                  styles.natureCard,
                  naturePublication === 'benevole' && styles.natureCardBenevole,
                ]}
                onPress={() => setNaturePublication('benevole')}
                disabled={enCours}
                activeOpacity={0.85}
              >
                <View style={styles.natureTop}>
                  <Ionicons
                    name="heart-outline"
                    size={20}
                    color={naturePublication === 'benevole' ? '#3B82F6' : couleurs.texteSecondaire}
                  />
                  <Text style={styles.natureTitle}>Bénévole</Text>
                </View>
                <Text style={styles.natureDesc}>
                  Contribution solidaire : <Text style={{ fontWeight: '800', color: '#3B82F6' }}>0 FCFA</Text> de rémunération posteur (100 % des recettes reversées au fonctionnement de cauZon).
                </Text>
              </TouchableOpacity>
            </View>

            {/* 2. FICHIER PDF */}
            <Text style={styles.labelSection}>2. Fichier PDF du cours (100 Mo max · ≥ 2 pages) *</Text>
            {fileUri ? (
              <View style={[styles.carteFichier, (tailleTropGrande || pagesInsuffisantes) && styles.carteFichierErreur]}>
                <View style={styles.iconeFichierWrap}>
                  <Ionicons name="document-text" size={28} color={couleurs.primaire} />
                </View>
                <View style={{ flex: 1, marginRight: 8 }}>
                  <Text style={styles.nomFichierTxt} numberOfLines={1}>
                    {fileName}
                  </Text>
                  <Text style={styles.metaFichierTxt}>
                    {tailleFichierMo > 0 ? `${tailleFichierMo.toFixed(1)} Mo` : 'PDF sélectionné'}
                    {analysePdfEnCours
                      ? ' · Analyse des pages…'
                      : totalDetectedPages !== null && totalDetectedPages > 0
                        ? ` · ${totalDetectedPages} page${totalDetectedPages > 1 ? 's' : ''}`
                        : ''}{' '}
                    ·{' '}
                    {tailleTropGrande
                      ? 'Dépasse 100 Mo ❌'
                      : pagesInsuffisantes
                        ? 'Minimum 2 pages requis ❌'
                        : 'Valide ✓'}
                  </Text>
                </View>
                <TouchableOpacity onPress={choisirFichierPdf} style={styles.boutonChangerFichier} disabled={enCours}>
                  <Text style={styles.boutonChangerFichierTxt}>Modifier</Text>
                </TouchableOpacity>
              </View>
            ) : (
              <TouchableOpacity onPress={choisirFichierPdf} style={styles.zoneDrop} activeOpacity={0.8} disabled={enCours}>
                <Ionicons name="cloud-upload-outline" size={38} color={couleurs.primaire} />
                <Text style={styles.zoneDropTitre}>Sélectionner un fichier PDF</Text>
                <Text style={styles.zoneDropTexte}>Espace sécurisé cauZon · 100 Mo max · Minimum 2 pages</Text>
              </TouchableOpacity>
            )}

            {quotaDepasse && (
              <View style={styles.alerteQuota}>
                <Ionicons name="alert-circle" size={20} color="#EF4444" />
                <View style={{ flex: 1 }}>
                  <Text style={styles.alerteQuotaTitre}>Espace posteur insuffisant</Text>
                  <Text style={styles.alerteQuotaTexte}>
                    Ce fichier ({tailleFichierMo.toFixed(1)} Mo) dépasse vos {espaceRestantMo.toFixed(1)} Mo restants.
                  </Text>
                  <TouchableOpacity
                    style={styles.boutonExtensionDirect}
                    onPress={() => {
                      onClose();
                      setTimeout(onDemanderExtension, 300);
                    }}
                  >
                    <Text style={styles.boutonExtensionDirectTxt}>+400 Mo pour 1 500 FCFA</Text>
                  </TouchableOpacity>
                </View>
              </View>
            )}

            {/* 3. TITRE */}
            <Text style={styles.labelSection}>3. Titre complet du cours *</Text>
            <TextInput
              style={styles.input}
              value={titre}
              onChangeText={setTitre}
              placeholder="Ex: Droit des Obligations — Cours & Cas pratiques L2"
              placeholderTextColor={couleurs.texteSecondaire}
              maxLength={120}
              editable={!enCours}
            />

            {/* 4. CATÉGORIE */}
            <Text style={styles.labelSection}>4. Domaine / Catégorie universitaire *</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.pillsContainer}>
              {CATEGORIES_SUGGESTEES.map((cat) => {
                const estSelectionne = categorie === cat;
                return (
                  <TouchableOpacity
                    key={cat}
                    style={[styles.pill, estSelectionne && styles.pillActive]}
                    onPress={() => setCategorie(cat)}
                    disabled={enCours}
                  >
                    <Text style={[styles.pillTxt, estSelectionne && styles.pillActiveTxt]}>{cat}</Text>
                  </TouchableOpacity>
                );
              })}
              <TouchableOpacity
                style={[styles.pill, categorie === 'Autre' && styles.pillActive]}
                onPress={() => setCategorie('Autre')}
                disabled={enCours}
              >
                <Text style={[styles.pillTxt, categorie === 'Autre' && styles.pillActiveTxt]}>Autre</Text>
              </TouchableOpacity>
            </ScrollView>

            {categorie === 'Autre' && (
              <TextInput
                style={[styles.input, { marginTop: 8 }]}
                value={categoriePersonnalisee}
                onChangeText={setCategoriePersonnalisee}
                placeholder="Précisez votre domaine (ex: Génie Civil, Agronomie…)"
                placeholderTextColor={couleurs.texteSecondaire}
                maxLength={50}
                editable={!enCours}
              />
            )}

            {/* 5. HASHTAGS & DESCRIPTION */}
            <Text style={styles.labelSection}>5. Hashtags & Description détaillée *</Text>
            <TextInput
              style={styles.input}
              value={tags}
              onChangeText={setTags}
              placeholder="#droit #licence2 #semestre1 #cours #td"
              placeholderTextColor={couleurs.texteSecondaire}
              maxLength={100}
              editable={!enCours}
            />
            <TextInput
              style={[styles.input, styles.textArea]}
              value={description}
              onChangeText={setDescription}
              placeholder="Décrivez précisément le contenu, les chapitres abordés, l'université ou l'école et les notions clés…"
              placeholderTextColor={couleurs.texteSecondaire}
              multiline
              numberOfLines={5}
              textAlignVertical="top"
              maxLength={1000}
              editable={!enCours}
            />
            <Text style={[styles.compteurTxt, description.trim().length < 20 && { color: '#D97706' }]}>
              {description.length} / 1000 caractères{description.trim().length < 20 ? ' (20 minimum)' : ''}
            </Text>

            {/* 6. IDENTITÉ CRÉATEUR & COUVERTURE */}
            <Text style={styles.labelSection}>6. Identité créateur & Miniature (optionnel)</Text>
            <View style={styles.carteApercuIdentite}>
              <View style={styles.badgePosteurApercu}>
                {avatarCreateur ? (
                  <Image source={{ uri: avatarCreateur }} style={styles.avatarMini} resizeMode="cover" />
                ) : (
                  <View style={[styles.avatarMini, styles.avatarVide]}>
                    <Text style={styles.initialeTxt}>{(authorPseudo || 'P').charAt(0).toUpperCase()}</Text>
                  </View>
                )}
                <Text style={styles.pseudoApercuTxt}>{authorPseudo || nomUtilisateur}</Text>
              </View>
              {coverUri ? (
                <View style={styles.coverPreviewContainer}>
                  <Image source={{ uri: coverUri }} style={styles.coverPreviewImage} resizeMode="cover" />
                  <TouchableOpacity onPress={() => { setCoverUri(null); setCoverFileSizeBytes(null); }} style={styles.boutonSupprCover}>
                    <Ionicons name="trash-outline" size={16} color="#FFFFFF" />
                  </TouchableOpacity>
                </View>
              ) : (
                <TouchableOpacity onPress={choisirCouverture} style={styles.boutonAjoutCover} disabled={enCours}>
                  <Ionicons name="image-outline" size={18} color={couleurs.primaire} />
                  <Text style={styles.boutonAjoutCoverTxt}>+ Ajouter une miniature de couverture (5 Mo max)</Text>
                </TouchableOpacity>
              )}
            </View>

            {/* 7. ÉTAPE FINALE : NOMBRE DE PAGES GRATUITES EN APERÇU */}
            <Text style={styles.labelSection}>7. Étape finale — Pages gratuites en aperçu *</Text>
            <Text style={styles.aideSection}>
              Définissez combien de premières pages les étudiants peuvent lire gratuitement avant le verrouillage (achat 200 FCFA ou VIP).
              {totalDetectedPages !== null && totalDetectedPages > 0
                ? ` Document détecté : ${totalDetectedPages} page${totalDetectedPages > 1 ? 's' : ''}.`
                : ''}
            </Text>
            <View style={styles.cartePagesGratuites}>
              <View style={styles.stepperLigne}>
                <TouchableOpacity
                  style={[styles.stepperBouton, pagesGratuites <= 1 && styles.stepperBoutonDesactive]}
                  onPress={() => setPagesGratuites((p) => Math.max(1, p - 1))}
                  disabled={pagesGratuites <= 1 || enCours}
                >
                  <Ionicons name="remove" size={20} color={pagesGratuites <= 1 ? couleurs.texteSecondaire : couleurs.texte} />
                </TouchableOpacity>

                <View style={styles.stepperValeurWrap}>
                  <Text style={styles.stepperValeurTxt}>
                    {pagesGratuites} {pagesGratuites > 1 ? 'pages' : 'page'}
                  </Text>
                  <Text style={styles.stepperSousTxt}>
                    {pagesGratuites === 1 ? '1ère page en aperçu libre' : `${pagesGratuites} premières pages gratuites`}
                  </Text>
                </View>

                <TouchableOpacity
                  style={[styles.stepperBouton, pagesGratuites >= maxPagesGratuites && styles.stepperBoutonDesactive]}
                  onPress={() => setPagesGratuites((p) => Math.min(maxPagesGratuites, p + 1))}
                  disabled={pagesGratuites >= maxPagesGratuites || enCours}
                >
                  <Ionicons
                    name="add"
                    size={20}
                    color={pagesGratuites >= maxPagesGratuites ? couleurs.texteSecondaire : couleurs.texte}
                  />
                </TouchableOpacity>
              </View>
            </View>

            {enCours && (
              <View style={styles.blocProgression}>
                <View style={styles.ligneProgression}>
                  <Text style={styles.labelProgression}>{libelleProgression}</Text>
                  <Text style={styles.pctProgression}>{progression}%</Text>
                </View>
                <View style={styles.barreFond}>
                  <View style={[styles.barreRemplie, { width: `${progression}%` }]} />
                </View>
                <ActivityIndicator color={couleurs.primaire} style={{ marginTop: 8 }} />
              </View>
            )}

            {!enCours && elementsManquants.length > 0 && (
              <View style={styles.bandeauManquants}>
                <Ionicons name="information-circle-outline" size={16} color="#B45309" />
                <Text style={styles.bandeauManquantsTxt}>
                  À compléter pour publier : {elementsManquants.join(' · ')}
                </Text>
              </View>
            )}

            <TouchableOpacity
              style={[styles.boutonPublier, !pretAPublier && styles.boutonDesactive]}
              onPress={handlePublier}
              activeOpacity={0.85}
              disabled={enCours}
            >
              <Ionicons name="paper-plane" size={18} color="#FFFFFF" style={{ marginRight: 8 }} />
              <Text style={styles.boutonPublierTxt}>
                {enCours ? 'Publication en cours…' : 'Publier le document sur cauZon'}
              </Text>
            </TouchableOpacity>
          </ScrollView>
        </View>
      </ConteneurClavierAdaptatif>
    </Modal>
  );
}

const getStyles = (c: any) =>
  StyleSheet.create({
    overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'flex-end' },
    modalConteneur: { backgroundColor: c.fond, borderTopLeftRadius: 28, borderTopRightRadius: 28, maxHeight: '94%', paddingBottom: Platform.OS === 'ios' ? 34 : 20 },
    entete: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 20, paddingVertical: 16, borderBottomWidth: 1, borderBottomColor: c.bordure },
    titreModal: { fontSize: 18, fontWeight: '900', color: c.texte },
    sousTitreModal: { fontSize: 12, fontWeight: '700', color: c.texteSecondaire, marginTop: 2 },
    boutonFermer: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
    scrollContent: { padding: 20, gap: 10 },
    labelSection: { fontSize: 13, fontWeight: '800', color: c.texte, marginTop: 8 },
    aideSection: { fontSize: 12, color: c.texteSecondaire, lineHeight: 16 },
    natureGrid: { flexDirection: 'row', gap: 10 },
    natureCard: { flex: 1, borderWidth: 1.5, borderColor: c.bordure, borderRadius: 16, padding: 12, backgroundColor: c.fondCarte, gap: 6 },
    natureCardCommercial: { borderColor: '#10B981', backgroundColor: 'rgba(16,185,129,0.08)' },
    natureCardBenevole: { borderColor: '#3B82F6', backgroundColor: 'rgba(59,130,246,0.08)' },
    natureTop: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    natureTitle: { fontSize: 14, fontWeight: '900', color: c.texte },
    natureDesc: { fontSize: 11.5, color: c.texteSecondaire, lineHeight: 16 },
    zoneDrop: { borderWidth: 2, borderStyle: 'dashed', borderColor: c.primaire, borderRadius: 18, padding: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: c.estSombre ? 'rgba(255,255,255,0.03)' : 'rgba(127,1,31,0.03)', gap: 6 },
    zoneDropTitre: { fontSize: 15, fontWeight: '800', color: c.texte },
    zoneDropTexte: { fontSize: 12, color: c.texteSecondaire },
    carteFichier: { flexDirection: 'row', alignItems: 'center', backgroundColor: c.fondCarte, borderRadius: 16, padding: 12, borderWidth: 1, borderColor: c.bordure },
    carteFichierErreur: { borderColor: '#EF4444', backgroundColor: 'rgba(239,68,68,0.05)' },
    iconeFichierWrap: { width: 44, height: 44, borderRadius: 12, backgroundColor: 'rgba(127,1,31,0.08)', alignItems: 'center', justifyContent: 'center', marginRight: 10 },
    nomFichierTxt: { fontSize: 13, fontWeight: '800', color: c.texte },
    metaFichierTxt: { fontSize: 11, color: c.texteSecondaire, marginTop: 2 },
    boutonChangerFichier: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 8, borderWidth: 1, borderColor: c.bordure },
    boutonChangerFichierTxt: { fontSize: 11.5, fontWeight: '700', color: c.texte },
    alerteQuota: { flexDirection: 'row', backgroundColor: 'rgba(239,68,68,0.1)', borderWidth: 1, borderColor: '#EF4444', borderRadius: 14, padding: 12, gap: 10 },
    alerteQuotaTitre: { fontSize: 13, fontWeight: '800', color: '#EF4444' },
    alerteQuotaTexte: { fontSize: 12, color: c.texte, marginTop: 2 },
    boutonExtensionDirect: { backgroundColor: '#EF4444', borderRadius: 8, paddingVertical: 6, paddingHorizontal: 10, marginTop: 6, alignSelf: 'flex-start' },
    boutonExtensionDirectTxt: { color: '#FFFFFF', fontSize: 11.5, fontWeight: '800' },
    input: { borderWidth: 1.5, borderColor: c.bordure, borderRadius: 14, paddingHorizontal: 14, paddingVertical: Platform.OS === 'ios' ? 12 : 9, fontSize: 13.5, color: c.texte, backgroundColor: c.fondCarte },
    pillsContainer: { gap: 8, paddingVertical: 4 },
    pill: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 20, borderWidth: 1, borderColor: c.bordure, backgroundColor: c.fondCarte },
    pillActive: { backgroundColor: c.primaire, borderColor: c.primaire },
    pillTxt: { fontSize: 12, fontWeight: '700', color: c.texte },
    pillActiveTxt: { color: '#FFFFFF' },
    textArea: { height: 110, lineHeight: 20 },
    compteurTxt: { fontSize: 11, color: c.texteSecondaire, textAlign: 'right', marginTop: -4 },
    carteApercuIdentite: { backgroundColor: c.fondCarte, borderRadius: 14, padding: 12, borderWidth: 1, borderColor: c.bordure, gap: 10 },
    badgePosteurApercu: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, paddingVertical: 4, borderRadius: 14, backgroundColor: c.estSombre ? 'rgba(255,255,255,0.08)' : 'rgba(127,1,31,0.06)', alignSelf: 'flex-start', gap: 6 },
    avatarMini: { width: 22, height: 22, borderRadius: 11 },
    avatarVide: { backgroundColor: c.primaire, alignItems: 'center', justifyContent: 'center' },
    initialeTxt: { fontSize: 10, fontWeight: '800', color: '#FFFFFF' },
    pseudoApercuTxt: { fontSize: 12, fontWeight: '800', color: c.texte },
    boutonAjoutCover: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingVertical: 10, borderWidth: 1, borderStyle: 'dashed', borderColor: c.bordure, borderRadius: 12 },
    boutonAjoutCoverTxt: { fontSize: 12, fontWeight: '700', color: c.primaire },
    coverPreviewContainer: { position: 'relative', height: 110, borderRadius: 12, overflow: 'hidden' },
    coverPreviewImage: { width: '100%', height: '100%' },
    boutonSupprCover: { position: 'absolute', top: 6, right: 6, width: 28, height: 28, borderRadius: 14, backgroundColor: 'rgba(0,0,0,0.6)', alignItems: 'center', justifyContent: 'center' },
    cartePagesGratuites: { backgroundColor: c.fondCarte, borderRadius: 14, padding: 14, borderWidth: 1.5, borderColor: c.primaire },
    stepperLigne: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    stepperBouton: { width: 44, height: 44, borderRadius: 12, backgroundColor: c.fond, borderWidth: 1.5, borderColor: c.bordure, alignItems: 'center', justifyContent: 'center' },
    stepperBoutonDesactive: { opacity: 0.35 },
    stepperValeurWrap: { alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16 },
    stepperValeurTxt: { fontSize: 18, fontWeight: '900', color: c.texte },
    stepperSousTxt: { fontSize: 11, color: c.texteSecondaire, marginTop: 2 },
    blocProgression: { backgroundColor: c.fondCarte, borderRadius: 14, padding: 14, borderWidth: 1, borderColor: c.bordure },
    ligneProgression: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 6 },
    labelProgression: { fontSize: 12, fontWeight: '700', color: c.texte },
    pctProgression: { fontSize: 12, fontWeight: '900', color: c.primaire },
    barreFond: { height: 8, borderRadius: 4, backgroundColor: c.bordure, overflow: 'hidden' },
    barreRemplie: { height: 8, borderRadius: 4, backgroundColor: c.primaire },
    bandeauManquants: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingVertical: 9, borderRadius: 12, backgroundColor: 'rgba(245, 158, 11, 0.12)', borderWidth: 1, borderColor: 'rgba(245, 158, 11, 0.4)', marginTop: 4 },
    bandeauManquantsTxt: { flex: 1, fontSize: 11.5, fontWeight: '700', color: '#B45309', lineHeight: 16 },
    boutonPublier: { flexDirection: 'row', backgroundColor: c.primaire, borderRadius: 16, paddingVertical: 14, alignItems: 'center', justifyContent: 'center', marginTop: 8, marginBottom: 20 },
    boutonPublierTxt: { color: '#FFFFFF', fontWeight: '900', fontSize: 14 },
    boutonDesactive: { opacity: 0.45 },
  });

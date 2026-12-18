// ==============================================================================
// ✏️ cauZon — Modale de Rectification d'un Lot de Résultats (Posteur originel)
// Fichier : src/components/ModaleRectificationResultats.tsx
//
// Règles strictes :
// - Accessible UNIQUEMENT au posteur originel du lot actif non expiré.
// - Autorise EXCLUSIVEMENT la rectification :
//     1) des notes / moyennes (par ligne candidat OU par colonne/matière),
//     2) des photos associées (remplacement ou retrait -> silhouette grisée).
// - Identité (matricule, nom/prénoms), tarif, durée et préfixe restent verrouillés.
// - Mise à jour persistante immédiate (DB + R2) : le PDF d'une page généré à la
//   consultation reflète aussitôt les rectifications, sans double paiement.
// ==============================================================================

import React, { useEffect, useState, useMemo, useCallback } from 'react';
import {
  Modal,
  View,
  Text,
  TouchableOpacity,
  TextInput,
  ScrollView,
  ActivityIndicator,
  StyleSheet,
  Platform,
  Image,
} from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { Ionicons } from './AppIcon';
import ConteneurClavierAdaptatif from './ConteneurClavierAdaptatif';
import { useApp } from '../store/ContexteApp';
import {
  chargerEntreesLotPourRectification,
  rectifierLotResultatsPosteur,
  signerPhotoCandidat,
} from '../services/serviceResultatsExamens';
import type {
  EntreeResultatRectifiable,
  LotResultatPosteur,
  MatiereNoteItem,
  RectificationEntreePayload,
} from '../types/resultatsExamens';

interface Props {
  visible: boolean;
  lot: LotResultatPosteur | null;
  onClose: () => void;
  onSuccess: () => void;
}

interface BrouillonLigne {
  moyenne?: string | null;
  matieres_notes?: MatiereNoteItem[];
  photo_base64?: string | null;
  photo_preview_uri?: string | null;
  remove_photo?: boolean;
}

async function lireBase64ImageWeb(uri: string, webFile?: File | null): Promise<string | null> {
  try {
    const blob: Blob = webFile || (await (await fetch(uri)).blob());
    return await new Promise<string | null>((resolve) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        const res = typeof reader.result === 'string' ? reader.result : null;
        if (!res) return resolve(null);
        const commaIdx = res.indexOf(',');
        resolve(commaIdx >= 0 ? res.slice(commaIdx + 1) : res);
      };
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

export default function ModaleRectificationResultats({ visible, lot, onClose, onSuccess }: Props) {
  const { couleurs, afficherToast } = useApp();
  const styles = useMemo(() => getStyles(couleurs), [couleurs]);

  const [modeEdition, setModeEdition] = useState<'ligne' | 'colonne'>('ligne');
  const [chargement, setChargement] = useState(false);
  const [enregistrement, setEnregistrement] = useState(false);
  const [erreurChargement, setErreurChargement] = useState<string | null>(null);
  const [recherche, setRecherche] = useState('');

  const [entrees, setEntrees] = useState<EntreeResultatRectifiable[]>([]);
  const [matieresColonnes, setMatieresColonnes] = useState<string[]>([]);
  const [hasMatieresNotes, setHasMatieresNotes] = useState(false);

  const [entreeActiveId, setEntreeActiveId] = useState<string | null>(null);
  const [photoExistanteUrl, setPhotoExistanteUrl] = useState<string | null>(null);
  const [colonneActive, setColonneActive] = useState<string>('');

  // Brouillons cumulés par `entry_id`
  const [brouillons, setBrouillons] = useState<Record<string, BrouillonLigne>>({});

  const charger = useCallback(
    async (terme = '') => {
      if (!lot?.id) return;
      setChargement(true);
      setErreurChargement(null);
      const res = await chargerEntreesLotPourRectification(lot.id, terme, 250, 0);
      setChargement(false);
      if (!res.success) {
        setErreurChargement(res.message || 'Impossible de charger les candidats.');
        return;
      }
      setEntrees(res.entries);
      setMatieresColonnes(res.matieresColonnes);
      setHasMatieresNotes(res.hasMatieresNotes);
      if (res.matieresColonnes.length > 0 && !colonneActive) {
        setColonneActive(res.matieresColonnes[0]);
      }
    },
    [lot?.id, colonneActive]
  );

  useEffect(() => {
    if (!visible || !lot?.id) {
      setBrouillons({});
      setEntreeActiveId(null);
      setPhotoExistanteUrl(null);
      setRecherche('');
      setModeEdition('ligne');
      return;
    }
    charger('');
  }, [visible, lot?.id]);

  // Charger l'aperçu photo existant lorsqu'une ligne est ouverte
  useEffect(() => {
    let actif = true;
    setPhotoExistanteUrl(null);
    if (!entreeActiveId) return;
    const item = entrees.find((e) => e.id === entreeActiveId);
    if (!item?.has_photo) return;
    signerPhotoCandidat(item.id)
      .then((url) => {
        if (actif && url) setPhotoExistanteUrl(url);
      })
      .catch(() => {});
    return () => {
      actif = false;
    };
  }, [entreeActiveId, entrees]);

  const entreesFiltrees = useMemo(() => {
    const q = recherche.trim().toLowerCase();
    if (!q) return entrees;
    return entrees.filter(
      (e) =>
        e.matricule_raw.toLowerCase().includes(q) ||
        e.nom_prenoms.toLowerCase().includes(q)
    );
  }, [entrees, recherche]);

  const nbModifsEnAttente = Object.keys(brouillons).length;

  const majBrouillon = (entryId: string, updater: (prev: BrouillonLigne, base: EntreeResultatRectifiable) => BrouillonLigne) => {
    const base = entrees.find((e) => e.id === entryId);
    if (!base) return;
    setBrouillons((prev) => ({
      ...prev,
      [entryId]: updater(prev[entryId] || {}, base),
    }));
  };

  const modifierNoteMatiere = (entryId: string, matiere: string, nouvelleNote: string) => {
    majBrouillon(entryId, (prev, base) => {
      const listeBase: MatiereNoteItem[] = prev.matieres_notes
        ? [...prev.matieres_notes]
        : Array.isArray(base.matieres_notes)
          ? base.matieres_notes.map((m) => ({ matiere: m.matiere, note: m.note }))
          : [];
      const idx = listeBase.findIndex((m) => m.matiere.toLowerCase() === matiere.toLowerCase());
      if (idx >= 0) {
        listeBase[idx] = { ...listeBase[idx], note: nouvelleNote };
      } else {
        listeBase.push({ matiere, note: nouvelleNote });
      }
      return { ...prev, matieres_notes: listeBase };
    });
  };

  const choisirNouvellePhoto = async (entryId: string) => {
    try {
      if (Platform.OS !== 'web') {
        const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
        if (perm.status === 'denied') {
          afficherToast("Activez l'accès aux photos dans vos réglages.", 'Galerie', 'erreur');
          return;
        }
      }
      const res = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
        allowsEditing: true,
        aspect: [1, 1],
        quality: 0.78,
        base64: Platform.OS !== 'web',
      });
      if (res.canceled || !res.assets?.[0]?.uri) return;
      const asset = res.assets[0];
      if (asset.fileSize && asset.fileSize > 2 * 1024 * 1024) {
        afficherToast('La photo doit faire moins de 2 Mo.', 'Photo trop lourde', 'erreur');
        return;
      }

      const b64 =
        Platform.OS === 'web'
          ? await lireBase64ImageWeb(asset.uri, (asset as any).file ?? null)
          : asset.base64 || null;

      if (!b64) {
        afficherToast("Impossible de lire l'image sélectionnée.", 'Photo', 'erreur');
        return;
      }

      majBrouillon(entryId, (prev) => ({
        ...prev,
        photo_base64: b64,
        photo_preview_uri: asset.uri,
        remove_photo: false,
      }));
    } catch {
      afficherToast("Impossible d'ouvrir le sélecteur d'images.", 'Photo', 'erreur');
    }
  };

  const sauvegarderRectifications = async () => {
    if (!lot?.id || nbModifsEnAttente === 0 || enregistrement) return;

    const payloads: RectificationEntreePayload[] = [];
    for (const [entryId, draft] of Object.entries(brouillons)) {
      const p: RectificationEntreePayload = { entry_id: entryId };
      let hasChange = false;

      if (draft.moyenne !== undefined) {
        p.moyenne = draft.moyenne;
        hasChange = true;
      }
      if (draft.matieres_notes !== undefined) {
        const clean = draft.matieres_notes.map((m) => ({
          matiere: m.matiere.trim(),
          note: String(m.note ?? '').trim(),
        }));
        const invalide = clean.find((m) => !m.matiere || !m.note);
        if (invalide) {
          afficherToast(
            `Renseignez une note valide pour la matière "${invalide.matiere || 'inconnue'}" avant d'enregistrer.`,
            'Note manquante',
            'erreur'
          );
          return;
        }
        p.matieres_notes = clean;
        hasChange = true;
      }
      if (draft.remove_photo) {
        p.remove_photo = true;
        hasChange = true;
      } else if (draft.photo_base64) {
        p.photo_base64 = draft.photo_base64;
        hasChange = true;
      }

      if (hasChange) payloads.push(p);
    }

    if (payloads.length === 0) return;

    setEnregistrement(true);
    const res = await rectifierLotResultatsPosteur(lot.id, payloads);
    setEnregistrement(false);

    if (!res.success) {
      afficherToast(res.message, 'Rectification impossible', 'erreur');
      return;
    }

    afficherToast(res.message, 'Résultats rectifiés', 'succes');
    setBrouillons({});
    onSuccess();
    onClose();
  };

  if (!lot) return null;

  const entreeActive = entreeActiveId ? entrees.find((e) => e.id === entreeActiveId) || null : null;
  const draftActif = entreeActive ? brouillons[entreeActive.id] || {} : {};

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <ConteneurClavierAdaptatif style={styles.backdrop}>
        <View style={styles.sheet}>
          {/* En-tête */}
          <View style={styles.header}>
            <View style={{ flex: 1 }}>
              <Text style={styles.headerBadge}>RECTIFICATION · {lot.cle_campagne_norm}</Text>
              <Text style={styles.headerTitle} numberOfLines={1}>
                {lot.titre}
              </Text>
            </View>
            <TouchableOpacity style={styles.closeBtn} onPress={onClose} accessibilityLabel="Fermer">
              <Ionicons name="close" size={20} color={couleurs.texte} />
            </TouchableOpacity>
          </View>

          <Text style={styles.infoRule}>
            Seules les <Text style={{ fontWeight: '800', color: couleurs.primaire }}>notes / moyennes</Text> et les{' '}
            <Text style={{ fontWeight: '800', color: couleurs.primaire }}>photos</Text> peuvent être rectifiées. Le PDF d’une page est régénéré automatiquement.
          </Text>

          {/* Sélecteur de mode (Ligne vs Colonne/Matière) */}
          {hasMatieresNotes && matieresColonnes.length > 0 && (
            <View style={styles.modeTabs}>
              <TouchableOpacity
                style={[styles.modeTab, modeEdition === 'ligne' && styles.modeTabActif]}
                onPress={() => setModeEdition('ligne')}
              >
                <Ionicons
                  name="person-outline"
                  size={14}
                  color={modeEdition === 'ligne' ? '#FFFFFF' : couleurs.texteSecondaire}
                />
                <Text style={[styles.modeTabTxt, modeEdition === 'ligne' && styles.modeTabTxtActif]}>
                  Par candidat (ligne)
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.modeTab, modeEdition === 'colonne' && styles.modeTabActif]}
                onPress={() => {
                  setModeEdition('colonne');
                  if (!colonneActive && matieresColonnes[0]) setColonneActive(matieresColonnes[0]);
                }}
              >
                <Ionicons
                  name="grid-outline"
                  size={14}
                  color={modeEdition === 'colonne' ? '#FFFFFF' : couleurs.texteSecondaire}
                />
                <Text style={[styles.modeTabTxt, modeEdition === 'colonne' && styles.modeTabTxtActif]}>
                  Par matière (colonne)
                </Text>
              </TouchableOpacity>
            </View>
          )}

          {/* Barre de recherche */}
          <View style={styles.searchWrap}>
            <Ionicons name="search" size={16} color={couleurs.texteSecondaire} />
            <TextInput
              style={styles.searchInput}
              value={recherche}
              onChangeText={setRecherche}
              placeholder="Rechercher un matricule ou nom…"
              placeholderTextColor={couleurs.texteSecondaire}
            />
            {recherche.length > 0 && (
              <TouchableOpacity onPress={() => setRecherche('')}>
                <Ionicons name="close-circle" size={17} color={couleurs.texteSecondaire} />
              </TouchableOpacity>
            )}
          </View>

          {/* Contenu principal */}
          {chargement ? (
            <View style={styles.centre}>
              <ActivityIndicator size="large" color={couleurs.primaire} />
              <Text style={styles.centreTxt}>Chargement des candidats…</Text>
            </View>
          ) : erreurChargement ? (
            <View style={styles.centre}>
              <Ionicons name="alert-circle-outline" size={40} color="#DC2626" />
              <Text style={[styles.centreTxt, { color: '#DC2626' }]}>{erreurChargement}</Text>
              <TouchableOpacity style={styles.retryBtn} onPress={() => charger(recherche)}>
                <Text style={styles.retryBtnTxt}>Réessayer</Text>
              </TouchableOpacity>
            </View>
          ) : modeEdition === 'colonne' && hasMatieresNotes && matieresColonnes.length > 0 ? (
            <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 20 }} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
              {/* Sélecteur de matière/colonne */}
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={{ gap: 8, paddingVertical: 6 }}
              >
                {matieresColonnes.map((mat) => {
                  const active = mat === colonneActive;
                  return (
                    <TouchableOpacity
                      key={mat}
                      style={[styles.matierePill, active && styles.matierePillActive]}
                      onPress={() => setColonneActive(mat)}
                    >
                      <Text style={[styles.matierePillTxt, active && styles.matierePillTxtActive]}>
                        {mat}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </ScrollView>

              <Text style={styles.colonneHint}>
                Modifiez directement les notes de la matière « {colonneActive} » :
              </Text>

              {entreesFiltrees.map((e) => {
                const draft = brouillons[e.id];
                const listeNotes = draft?.matieres_notes || e.matieres_notes || [];
                const found = listeNotes.find((m) => m.matiere.toLowerCase() === colonneActive.toLowerCase());
                const valNote = found ? String(found.note ?? '') : '';
                const modifie = Boolean(draft?.matieres_notes);
                return (
                  <View key={e.id} style={[styles.colonneRow, modifie && styles.rowModifie]}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.rowMatricule}>{e.matricule_raw}</Text>
                      <Text style={styles.rowNom} numberOfLines={1}>
                        {e.nom_prenoms}
                      </Text>
                    </View>
                    <TextInput
                      style={styles.noteInputSmall}
                      value={valNote}
                      onChangeText={(txt) => modifierNoteMatiere(e.id, colonneActive, txt)}
                      placeholder="Note"
                      placeholderTextColor={couleurs.texteSecondaire}
                    />
                  </View>
                );
              })}
            </ScrollView>
          ) : entreeActive ? (
            /* Édition détaillée d'un candidat (ligne + photo) */
            <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 24, gap: 12 }} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
              <TouchableOpacity
                style={styles.backToListBtn}
                onPress={() => setEntreeActiveId(null)}
              >
                <Ionicons name="arrow-back" size={16} color={couleurs.primaire} />
                <Text style={styles.backToListTxt}>Retour à la liste ({entreesFiltrees.length})</Text>
              </TouchableOpacity>

              <View style={styles.identiteBox}>
                <Text style={styles.identiteMat}>{entreeActive.matricule_raw}</Text>
                <Text style={styles.identiteNom}>{entreeActive.nom_prenoms}</Text>
                <Text style={styles.identiteLock}>Identité verrouillée (non modifiable)</Text>
              </View>

              {/* Photo du candidat */}
              <View style={styles.sectionBox}>
                <Text style={styles.sectionLabel}>Photo du candidat</Text>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14, marginTop: 8 }}>
                  {!draftActif.remove_photo && (draftActif.photo_preview_uri || photoExistanteUrl) ? (
                    <Image
                      source={{ uri: draftActif.photo_preview_uri || photoExistanteUrl! }}
                      style={styles.photoPreview}
                    />
                  ) : (
                    <View style={[styles.photoPreview, styles.photoSilhouette]}>
                      <Ionicons name="person" size={30} color={couleurs.texteSecondaire} />
                    </View>
                  )}
                  <View style={{ flex: 1, gap: 8 }}>
                    <TouchableOpacity
                      style={styles.photoBtnPrimary}
                      onPress={() => choisirNouvellePhoto(entreeActive.id)}
                    >
                      <Ionicons name="camera-outline" size={15} color="#FFFFFF" />
                      <Text style={styles.photoBtnPrimaryTxt}>
                        {entreeActive.has_photo || draftActif.photo_preview_uri
                          ? 'Remplacer la photo'
                          : 'Ajouter une photo'}
                      </Text>
                    </TouchableOpacity>
                    {(entreeActive.has_photo || draftActif.photo_preview_uri) && !draftActif.remove_photo && (
                      <TouchableOpacity
                        style={styles.photoBtnDanger}
                        onPress={() =>
                          majBrouillon(entreeActive.id, (prev) => ({
                            ...prev,
                            photo_base64: null,
                            photo_preview_uri: null,
                            remove_photo: true,
                          }))
                        }
                      >
                        <Ionicons name="trash-outline" size={14} color="#DC2626" />
                        <Text style={styles.photoBtnDangerTxt}>Retirer (silhouette grisée)</Text>
                      </TouchableOpacity>
                    )}
                  </View>
                </View>
              </View>

              {/* Moyenne */}
              <View style={styles.sectionBox}>
                <Text style={styles.sectionLabel}>Moyenne générale</Text>
                <TextInput
                  style={styles.input}
                  value={
                    draftActif.moyenne !== undefined
                      ? String(draftActif.moyenne ?? '')
                      : String(entreeActive.moyenne ?? '')
                  }
                  onChangeText={(txt) =>
                    majBrouillon(entreeActive.id, (prev) => ({ ...prev, moyenne: txt }))
                  }
                  placeholder="Ex. 14,50 / 20"
                  placeholderTextColor={couleurs.texteSecondaire}
                />
              </View>

              {/* Notes par matière */}
              {hasMatieresNotes && (
                <View style={styles.sectionBox}>
                  <Text style={styles.sectionLabel}>Notes par matière</Text>
                  {(draftActif.matieres_notes || entreeActive.matieres_notes || []).map((mn, idx) => (
                    <View key={`${mn.matiere}-${idx}`} style={styles.matiereRow}>
                      <Text style={styles.matiereRowLabel} numberOfLines={2}>
                        {mn.matiere}
                      </Text>
                      <TextInput
                        style={styles.noteInputSmall}
                        value={String(mn.note ?? '')}
                        onChangeText={(txt) => modifierNoteMatiere(entreeActive.id, mn.matiere, txt)}
                        placeholder="Note"
                        placeholderTextColor={couleurs.texteSecondaire}
                      />
                    </View>
                  ))}
                </View>
              )}
            </ScrollView>
          ) : (
            /* Liste des candidats à rectifier */
            <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 20, gap: 8 }} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
              {entreesFiltrees.length === 0 ? (
                <View style={styles.centre}>
                  <Text style={styles.centreTxt}>Aucun candidat trouvé pour cette recherche.</Text>
                </View>
              ) : (
                entreesFiltrees.map((e) => {
                  const draft = brouillons[e.id];
                  const modifie = Boolean(draft);
                  const moyAffichee = draft?.moyenne !== undefined ? draft.moyenne : e.moyenne;
                  return (
                    <TouchableOpacity
                      key={e.id}
                      style={[styles.candidatCard, modifie && styles.rowModifie]}
                      onPress={() => setEntreeActiveId(e.id)}
                      activeOpacity={0.8}
                    >
                      <View style={{ flex: 1 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                          <Text style={styles.rowMatricule}>{e.matricule_raw}</Text>
                          {modifie && (
                            <View style={styles.modifieBadge}>
                              <Text style={styles.modifieBadgeTxt}>Modifié</Text>
                            </View>
                          )}
                        </View>
                        <Text style={styles.rowNom} numberOfLines={1}>
                          {e.nom_prenoms}
                        </Text>
                        <Text style={styles.rowMeta}>
                          {moyAffichee ? `Moyenne : ${moyAffichee}` : 'Moyenne non renseignée'}
                          {' · '}
                          {draft?.remove_photo
                            ? 'Photo retirée'
                            : draft?.photo_base64
                              ? 'Nouvelle photo prête'
                              : e.has_photo
                                ? 'Photo présente'
                                : 'Sans photo'}
                        </Text>
                      </View>
                      <Ionicons name="create-outline" size={18} color={couleurs.primaire} />
                    </TouchableOpacity>
                  );
                })
              )}
            </ScrollView>
          )}

          {/* Pied d'action */}
          <View style={styles.footer}>
            <TouchableOpacity style={styles.btnAnnuler} onPress={onClose} disabled={enregistrement}>
              <Text style={styles.btnAnnulerTxt}>Fermer</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[
                styles.btnSauver,
                (nbModifsEnAttente === 0 || enregistrement) && { opacity: 0.45 },
              ]}
              disabled={nbModifsEnAttente === 0 || enregistrement}
              onPress={sauvegarderRectifications}
            >
              {enregistrement ? (
                <ActivityIndicator size="small" color="#FFFFFF" />
              ) : (
                <>
                  <Ionicons name="checkmark-circle-outline" size={17} color="#FFFFFF" />
                  <Text style={styles.btnSauverTxt}>
                    Enregistrer{nbModifsEnAttente > 0 ? ` (${nbModifsEnAttente})` : ''}
                  </Text>
                </>
              )}
            </TouchableOpacity>
          </View>
        </View>
      </ConteneurClavierAdaptatif>
    </Modal>
  );
}

const getStyles = (c: any) =>
  StyleSheet.create({
    backdrop: {
      flex: 1,
      backgroundColor: 'rgba(0,0,0,0.58)',
      justifyContent: 'flex-end',
      alignItems: 'center',
    },
    sheet: {
      width: '100%',
      maxWidth: 620,
      height: '88%',
      backgroundColor: c.fondCarte,
      borderTopLeftRadius: 22,
      borderTopRightRadius: 22,
      padding: 18,
      gap: 10,
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
    },
    headerBadge: {
      fontSize: 11,
      fontWeight: '800',
      color: c.primaire,
      letterSpacing: 0.4,
    },
    headerTitle: {
      fontSize: 17,
      fontWeight: '800',
      color: c.texte,
      marginTop: 2,
    },
    closeBtn: {
      width: 34,
      height: 34,
      borderRadius: 17,
      backgroundColor: c.fond,
      alignItems: 'center',
      justifyContent: 'center',
    },
    infoRule: {
      fontSize: 12,
      color: c.texteSecondaire,
      lineHeight: 17,
    },
    modeTabs: {
      flexDirection: 'row',
      gap: 8,
    },
    modeTab: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
      paddingVertical: 9,
      borderRadius: 10,
      backgroundColor: c.fond,
      borderWidth: 1,
      borderColor: c.bordure,
    },
    modeTabActif: {
      backgroundColor: c.primaire,
      borderColor: c.primaire,
    },
    modeTabTxt: {
      fontSize: 12.5,
      fontWeight: '700',
      color: c.texteSecondaire,
    },
    modeTabTxtActif: {
      color: '#FFFFFF',
    },
    searchWrap: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      backgroundColor: c.fond,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: c.bordure,
      paddingHorizontal: 12,
      paddingVertical: Platform.OS === 'web' ? 8 : 6,
    },
    searchInput: {
      flex: 1,
      color: c.texte,
      fontSize: 13.5,
      paddingVertical: 2,
    },
    centre: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      gap: 10,
      padding: 20,
    },
    centreTxt: {
      fontSize: 13,
      color: c.texteSecondaire,
      textAlign: 'center',
    },
    retryBtn: {
      paddingHorizontal: 18,
      paddingVertical: 9,
      borderRadius: 10,
      backgroundColor: c.primaire,
    },
    retryBtnTxt: {
      color: '#FFFFFF',
      fontWeight: '700',
      fontSize: 13,
    },
    candidatCard: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      padding: 12,
      borderRadius: 12,
      backgroundColor: c.fond,
      borderWidth: 1,
      borderColor: c.bordure,
    },
    rowModifie: {
      borderColor: c.primaire,
      backgroundColor: 'rgba(107,17,36,0.06)',
    },
    rowMatricule: {
      fontSize: 12,
      fontWeight: '800',
      color: c.primaire,
    },
    rowNom: {
      fontSize: 14,
      fontWeight: '700',
      color: c.texte,
      marginTop: 2,
    },
    rowMeta: {
      fontSize: 11.5,
      color: c.texteSecondaire,
      marginTop: 3,
    },
    modifieBadge: {
      backgroundColor: c.primaire,
      paddingHorizontal: 6,
      paddingVertical: 2,
      borderRadius: 6,
    },
    modifieBadgeTxt: {
      fontSize: 10,
      fontWeight: '800',
      color: '#FFFFFF',
    },
    backToListBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      alignSelf: 'flex-start',
      paddingVertical: 4,
    },
    backToListTxt: {
      fontSize: 13,
      fontWeight: '700',
      color: c.primaire,
    },
    identiteBox: {
      padding: 12,
      borderRadius: 12,
      backgroundColor: c.fond,
      borderWidth: 1,
      borderColor: c.bordure,
    },
    identiteMat: {
      fontSize: 12,
      fontWeight: '800',
      color: c.primaire,
    },
    identiteNom: {
      fontSize: 16,
      fontWeight: '800',
      color: c.texte,
      marginTop: 2,
    },
    identiteLock: {
      fontSize: 11,
      color: c.texteSecondaire,
      marginTop: 4,
    },
    sectionBox: {
      padding: 12,
      borderRadius: 12,
      backgroundColor: c.fond,
      borderWidth: 1,
      borderColor: c.bordure,
      gap: 8,
    },
    sectionLabel: {
      fontSize: 12.5,
      fontWeight: '800',
      color: c.texte,
    },
    photoPreview: {
      width: 68,
      height: 68,
      borderRadius: 34,
      backgroundColor: c.fondCarte,
      borderWidth: 1,
      borderColor: c.bordure,
    },
    photoSilhouette: {
      alignItems: 'center',
      justifyContent: 'center',
    },
    photoBtnPrimary: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
      backgroundColor: c.primaire,
      paddingVertical: 8,
      paddingHorizontal: 12,
      borderRadius: 10,
    },
    photoBtnPrimaryTxt: {
      color: '#FFFFFF',
      fontSize: 12.5,
      fontWeight: '700',
    },
    photoBtnDanger: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
      borderWidth: 1,
      borderColor: 'rgba(220,38,38,0.4)',
      paddingVertical: 7,
      paddingHorizontal: 12,
      borderRadius: 10,
    },
    photoBtnDangerTxt: {
      color: '#DC2626',
      fontSize: 12,
      fontWeight: '700',
    },
    input: {
      backgroundColor: c.fondCarte,
      borderWidth: 1,
      borderColor: c.bordure,
      borderRadius: 10,
      paddingHorizontal: 12,
      paddingVertical: 9,
      color: c.texte,
      fontSize: 14,
      fontWeight: '600',
    },
    matiereRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 10,
      paddingVertical: 6,
      borderBottomWidth: 1,
      borderBottomColor: c.bordure,
    },
    matiereRowLabel: {
      flex: 1,
      fontSize: 13,
      fontWeight: '600',
      color: c.texte,
    },
    noteInputSmall: {
      width: 96,
      textAlign: 'center',
      backgroundColor: c.fondCarte,
      borderWidth: 1,
      borderColor: c.bordure,
      borderRadius: 9,
      paddingHorizontal: 8,
      paddingVertical: 7,
      color: c.texte,
      fontSize: 13.5,
      fontWeight: '700',
    },
    matierePill: {
      paddingHorizontal: 12,
      paddingVertical: 7,
      borderRadius: 999,
      backgroundColor: c.fond,
      borderWidth: 1,
      borderColor: c.bordure,
    },
    matierePillActive: {
      backgroundColor: c.primaire,
      borderColor: c.primaire,
    },
    matierePillTxt: {
      fontSize: 12,
      fontWeight: '700',
      color: c.texteSecondaire,
    },
    matierePillTxtActive: {
      color: '#FFFFFF',
    },
    colonneHint: {
      fontSize: 12,
      color: c.texteSecondaire,
      marginVertical: 8,
    },
    colonneRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      padding: 10,
      borderRadius: 11,
      backgroundColor: c.fond,
      borderWidth: 1,
      borderColor: c.bordure,
      marginBottom: 8,
    },
    footer: {
      flexDirection: 'row',
      gap: 10,
      paddingTop: 8,
      borderTopWidth: 1,
      borderTopColor: c.bordure,
    },
    btnAnnuler: {
      paddingVertical: 12,
      paddingHorizontal: 18,
      borderRadius: 12,
      backgroundColor: c.fond,
      borderWidth: 1,
      borderColor: c.bordure,
      alignItems: 'center',
      justifyContent: 'center',
    },
    btnAnnulerTxt: {
      color: c.texte,
      fontWeight: '700',
      fontSize: 13.5,
    },
    btnSauver: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 7,
      paddingVertical: 12,
      borderRadius: 12,
      backgroundColor: c.primaire,
    },
    btnSauverTxt: {
      color: '#FFFFFF',
      fontWeight: '800',
      fontSize: 13.5,
    },
  });

// Types centraux de l'application cauZon (alignés sur le schéma SQL consolidé)

export type NaturePublication = 'commercial' | 'benevole';
export type LibraryType = 'permanent' | 'vip';
export type LibrarySourceType = 'purchase_200' | 'vip_acquisition' | 'personal_import';
export type TypeOperationPaiement =
  | 'achat_acte'
  | 'achat_lot'
  | 'achat_resultat_examen'
  | 'abonnement_vip'
  | 'extension_lambda'
  | 'extension_posteur';

// Document (UI / camelCase) - utilisé par tous les écrans
export interface Document {
  id: string;
  titre: string;
  categorie: string;
  estCertifie: boolean;
  estPretHorsLigne: boolean;
  prix: number;
  estVerrouille: boolean;
  nombrePages: number;
  tailleMo: number;
  limiteApercuPages: number;
  limiteApercuType: 'page' | 'pourcentage' | 'fluide' | 'neutre';
  limiteApercuValeur: number;
  pagesGratuites?: number;
  description?: string;
  tags?: string;
  coverUrl?: string;
  urlMiniature?: string;
  cheminLocal?: string;
  local_uri?: string;
  cloud_path?: string;
  file_key?: string;
  file_path?: string;
  storage_provider?: 'r2' | 'supabase';
  nature_publication?: NaturePublication;
  downloads_count?: number;
  statut?: string;
  status?: string;
  deleted_at?: string | null;
  author_id?: string | null;
  author_pseudo?: string | null;
  author_avatar_url?: string | null;
  authorPseudo?: string | null;
  authorAvatarUrl?: string | null;
  // Métadonnées issues de user_library_items
  library_item_id?: string;
  library_type?: LibraryType;
  source_type?: LibrarySourceType;
  expires_at?: string | null;
  is_vip_consultation?: boolean;
  estImporte?: boolean;
  dateAjout?: string;
  date_ajout?: string;
}

// DocumentCourse (Supabase / snake_case)
export interface DocumentCourse {
  id: string;
  titre: string;
  categorie: string;
  description: string;
  tags?: string;
  prix: number;
  est_certifie: boolean;
  est_verrouille: boolean;
  nombre_pages: number;
  pages_gratuites?: number;
  limite_apercu_pages: number;
  limite_apercu_type: string;
  limite_apercu_valeur: number;
  taille_mo: number;
  file_path: string;
  file_key?: string;
  storage_provider?: 'r2' | 'supabase';
  nature_publication?: NaturePublication;
  downloads_count?: number;
  status: string;
  deleted_at?: string | null;
  author_id?: string | null;
  author_pseudo?: string | null;
  author_avatar_url?: string | null;
  cover_url?: string | null;
  coverUrl?: string;
  // Champs issus de user_library_items
  library_item_id?: string;
  library_type?: LibraryType;
  source_type?: LibrarySourceType;
  expires_at?: string | null;
  is_vip_consultation?: boolean;
  est_importe?: boolean;
  date_ajout?: string;
  cheminLocal?: string;
  local_uri?: string;
  cloud_path?: string;
  bucket?: string;
}

// Catégorie
export interface Categorie {
  id: string;
  nom: string;
  slug: string;
  icone?: string;
}

// Appareil synchronisé (limite stricte 2 appareils max par compte)
export interface UserDevice {
  id: string;
  device_name: string;
  device_fingerprint?: string;
  platform: 'android' | 'ios' | 'web_desktop' | 'web_mobile' | string;
  is_active?: boolean;
  last_seen_at: string;
  created_at: string;
}

export interface DeviceVerificationResult {
  allowed: boolean;
  code?: 'UNAUTHENTICATED' | 'INVALID_FINGERPRINT' | 'DEVICE_LIMIT_REACHED' | string;
  status?: 'existing_active' | 'registered';
  message?: string;
  device_id?: string;
  active_count?: number;
  max_devices?: number;
  window_days?: number;
  revocations_used_7d?: number;
  revocations_limit_7d?: number;
  revocations_remaining_7d?: number;
  can_revoke_now?: boolean;
  next_revocation_available_at?: string | null;
  active_devices?: UserDevice[];
}

export interface LibraryStatus {
  authenticated: boolean;
  role?: 'lambda' | 'admin';
  library_count: number;
  permanent_count: number;
  vip_items_count: number;
  personal_imports_count: number;
  library_quota_limit: number;
  available_slots?: number;
  near_library_limit: boolean;
  has_active_vip: boolean;
  vip_expires_at: string | null;
  vip_acquisitions_used: number;
  vip_acquisitions_limit: number;
  vip_acquisitions_remaining: number;
}

export interface MouvementFinancierPosteur {
  id: string;
  categorie:
    | 'vente_acte'
    | 'acquisition_vip'
    | 'vente_resultat'
    | 'acquisition_vip_resultat'
    | 'retrait'
    | string;
  montant: number;
  statut: string;
  reference_paiement: string | null;
  details: string | null;
  motif: string | null;
  date_operation: string;
}

export interface HistoriqueFinancierPosteur {
  success: boolean;
  est_posteur_actif: boolean;
  solde_retirable: number;
  seuil_retrait: number;
  seuil_solde_minimum?: number;
  couleur_solde: 'vert' | 'rouge';
  retrait_autorise: boolean;
  manque_pour_retrait: number;
  cumul_gains_historique: number;
  total_acquisitions_recues: number;
  quota_stockage_mo: number;
  espace_utilise_mo: number;
  seuil_alerte_stockage_mo: number;
  alerte_stockage_proche: boolean;
  historique: MouvementFinancierPosteur[];
}

export interface ShareLinkResult {
  success: boolean;
  code?: string;
  short_code?: string;
  message?: string;
  token?: string;
  share_path?: string;
  share_url?: string;
  rotated_previous?: boolean;
}

export interface ResolvedShareLink {
  success: boolean;
  code?: 'INVALID_TOKEN' | 'LINK_REVOKED' | 'DOCUMENT_UNAVAILABLE' | string;
  message?: string;
  document?: DocumentCourse;
}

// AnnonceBanniere
export interface AnnonceBanniere {
  id: string;
  titre_bande: string;
  contenu_detaille: string;
  type_importance: 'urgent' | 'promo' | 'info';
  date_expiration?: string | null;
  date_debut?: string | null;
  date_fin?: string | null;
  document_id_associe?: string | null;
  document_id?: string | null;
  ciblage_role?: 'tous' | 'non_abonnes' | 'abonnes' | null;
  statut?: 'actif' | 'inactif' | string | null;
  est_active?: boolean;
  created_at?: string;
}

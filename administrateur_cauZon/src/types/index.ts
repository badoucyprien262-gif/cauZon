// cauZon Admin — Types centralisés (alignés schéma consolidé)

export type NaturePublication = 'commercial' | 'benevole';

export interface DocumentRow {
  id: string;
  titre: string | null;
  categorie: string | null;
  description: string | null;
  tags?: string | null;
  prix: number | null;
  est_certifie: boolean | null;
  est_verrouille: boolean | null;
  nombre_pages: number | null;
  pages_gratuites?: number | null;
  limite_apercu_pages: number | null;
  limite_apercu_type: string | null;
  limite_apercu_valeur: number | null;
  taille_mo: number | null;
  file_size_bytes?: number | null;
  file_path: string | null;
  file_key?: string | null;
  preview_file_key?: string | null;
  is_optimized?: boolean | null;
  storage_provider?: 'r2' | 'supabase' | string | null;
  cover_url: string | null;
  scheduled_at: string | null;
  importance_level: string | null;
  status: string | null;
  author_id?: string | null;
  author_pseudo?: string | null;
  author_avatar_url?: string | null;
  nature_publication?: NaturePublication | null;
  downloads_count?: number | null;
  deleted_at?: string | null;
  created_at?: string | null;
}

export interface ProfileRow {
  id: string;
  username: string | null;
  nom_complet?: string | null;
  email?: string | null;
  avatar_url: string | null;
  role?: 'lambda' | 'admin' | string;
  library_quota_limit?: number | null;
  active_devices_count?: number;
  is_banned?: boolean | null;
  banned_until?: string | null;
  ban_reason?: string | null;
  has_vip_pass?: boolean | null;
  vip_expiration_date?: string | null;
  est_posteur_actif?: boolean;
  est_posteur_bloque?: boolean;
  motif_blocage_posteur?: string | null;
  solde_retirable?: number;
  est_actif?: boolean | null;
  desactive_le?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface FeedbackRow {
  id: string;
  device_id: string;
  user_id?: string | null;
  username: string;
  message: string;
  reponse_admin: string | null;
  reponse_vue: boolean;
  pdf_attached_url?: string | null;
  created_at: string;
  updated_at?: string | null;
}

export interface BannerRow {
  id: string;
  titre_bande: string;
  contenu_detaille: string;
  type_importance: 'info' | 'promo' | 'urgent';
  date_debut: string;
  date_fin: string;
  ciblage_role: 'tous' | 'non_abonnes' | 'abonnes';
  document_id_associe: string | null;
  statut: 'actif' | 'inactif';
  created_at?: string;
}

export interface TransactionRow {
  date: string;
  id: string;
  userName: string;
  userAvatar?: string | null;
  userEmail?: string | null;
  doc: string;
  price: string;
  partPosteur?: number;
  partCauzon?: number;
  method: string;
  status: string;
  typeOperation?: string;
}

export interface VueComptableCauzon {
  ca_brut_total: number;
  ca_propre_net_cauzon: number;
  ca_achats_acte: number;
  ca_abonnements_vip: number;
  ca_extensions_lambda: number;
  ca_extensions_posteur: number;
  ca_resultats_examens?: number;
  total_parts_posteurs_dues: number;
  total_retraits_verses: number;
  montant_retraits_en_transit?: number;
  solde_restant_du_aux_posteurs: number;
  total_frais_passerelle: number;
}

export interface AdminGlobalStats {
  totalProfiles: number;
  totalRevenue: number;
  netCauzon: number;
  activeVipSubscribers: number;
  totalTransactions: number;
  revenueCours: number;
  revenueVip: number;
  revenueStockage: number;
  revenuePosteur: number;
  partsPosteursDues: number;
  soldeDuPosteurs: number;
}

export interface AdminTransactionDetail {
  id: string;
  transaction_id: string;
  created_at: string;
  type_achat: string;
  montant: number;
  part_posteur?: number;
  part_cauzon?: number;
  devise: string;
  operateur: string;
  statut: string;
  user_id: string | null;
  document_id: string | null;
  document_titre: string | null;
  nom_client: string | null;
  email_client: string | null;
  user_avatar: string | null;
}

export interface PaginatedTransactionsResult {
  data: AdminTransactionDetail[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export interface FinancialStats {
  revenue: number;
  netCauzon: number;
  count: number;
  revenueCours: number;
  revenueVip: number;
  revenueStockage: number;
  revenuePosteur: number;
  partsPosteursDues: number;
  retraitsVerses: number;
  soldeDuPosteurs: number;
  fraisPasserelle: number;
  countCours: number;
  countVip: number;
  countStockage: number;
  countPosteur: number;
  transactions: TransactionRow[];
}

export interface GlobalConfig {
  defaultPrice: number;
  vipPrice: number;
  storageExtensionPrice: number;
  alertBannerText: string;
  bannerImageUrl: string;
  bannerRedirectUrl: string;
}

export type StatutDemandeRetrait = 'en_attente' | 'en_traitement' | 'valide' | 'rejete';

export interface AdminPayoutRequest {
  id: string;
  posteur_id: string;
  posteur_nom: string;
  posteur_email: string | null;
  posteur_avatar: string | null;
  montant: number;
  montant_net: number;
  payout_fee_poster_borne: number;
  payout_fee_platform_borne: number;
  operateur: string;
  statut: StatutDemandeRetrait | string;
  idempotency_key: string;
  reference_feexpay_payout: string | null;
  motif_rejet: string | null;
  traite_par: string | null;
  traite_le: string | null;
  created_at: string;
  updated_at: string;
}

export type ActiveView = 'dashboard' | 'catalog' | 'studio' | 'messaging' | 'settings';
export type BanDuration = '1d' | '3d' | '7d' | '14d' | '30d' | 'permanent';

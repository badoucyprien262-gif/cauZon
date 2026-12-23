export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.15"
  }
  public: {
    Tables: {
      abonnements_etudiants: {
        Row: {
          acquisitions_utilisees: number
          created_at: string
          date_debut: string
          date_fin: string
          documents_consommes: number
          documents_debloques_ids: string[]
          formule: string
          id: string
          mis_a_jour_le: string
          montant_paye: number
          payment_intent_id: string | null
          prix_paye: number
          quota_documents_autorises: number
          quota_documents_inclus: number
          reference_paiement_feexpay: string | null
          statut: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          acquisitions_utilisees?: number
          created_at?: string
          date_debut?: string
          date_fin?: string
          documents_consommes?: number
          documents_debloques_ids?: string[]
          formule?: string
          id?: string
          mis_a_jour_le?: string
          montant_paye?: number
          payment_intent_id?: string | null
          prix_paye?: number
          quota_documents_autorises?: number
          quota_documents_inclus?: number
          reference_paiement_feexpay?: string | null
          statut?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          acquisitions_utilisees?: number
          created_at?: string
          date_debut?: string
          date_fin?: string
          documents_consommes?: number
          documents_debloques_ids?: string[]
          formule?: string
          id?: string
          mis_a_jour_le?: string
          montant_paye?: number
          payment_intent_id?: string | null
          prix_paye?: number
          quota_documents_autorises?: number
          quota_documents_inclus?: number
          reference_paiement_feexpay?: string | null
          statut?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "abonnements_etudiants_payment_intent_id_fkey"
            columns: ["payment_intent_id"]
            isOneToOne: true
            referencedRelation: "payment_intents"
            referencedColumns: ["id"]
          },
        ]
      }
      acquisitions: {
        Row: {
          acquisition_type: string | null
          created_at: string
          device_id: string | null
          document_id: string | null
          id: string
          is_vip_consultation: boolean | null
          montant_paye: number
          updated_at: string | null
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          acquisition_type?: string | null
          created_at?: string
          device_id?: string | null
          document_id?: string | null
          id?: string
          is_vip_consultation?: boolean | null
          montant_paye?: number
          updated_at?: string | null
          user_id?: string | null
        }
        Update: {
          acquisition_type?: string | null
          created_at?: string
          device_id?: string | null
          document_id?: string | null
          id?: string
          is_vip_consultation?: boolean | null
          montant_paye?: number
          updated_at?: string | null
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "acquisitions_document_id_fkey"
            columns: ["document_id"]
            isOneToOne: false
            referencedRelation: "classement_documents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "acquisitions_document_id_fkey"
            columns: ["document_id"]
            isOneToOne: false
            referencedRelation: "documents"
            referencedColumns: ["id"]
          },
        ]
      }
      annonces_bannieres: {
        Row: {
          ciblage_role: string | null
          contenu_detaille: string | null
          created_at: string | null
          date_debut: string | null
          date_fin: string
          document_id_associe: string | null
          id: string
          message: string
          statut: string | null
          title: string
          titre_bande: string | null
          type_importance: string | null
          updated_at: string | null
        }
        ComputedFields: never
        Insert: {
          ciblage_role?: string | null
          contenu_detaille?: string | null
          created_at?: string | null
          date_debut?: string | null
          date_fin: string
          document_id_associe?: string | null
          id?: string
          message: string
          statut?: string | null
          title: string
          titre_bande?: string | null
          type_importance?: string | null
          updated_at?: string | null
        }
        Update: {
          ciblage_role?: string | null
          contenu_detaille?: string | null
          created_at?: string | null
          date_debut?: string | null
          date_fin?: string
          document_id_associe?: string | null
          id?: string
          message?: string
          statut?: string | null
          title?: string
          titre_bande?: string | null
          type_importance?: string | null
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "annonces_bannieres_document_id_associe_fkey"
            columns: ["document_id_associe"]
            isOneToOne: false
            referencedRelation: "classement_documents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "annonces_bannieres_document_id_associe_fkey"
            columns: ["document_id_associe"]
            isOneToOne: false
            referencedRelation: "documents"
            referencedColumns: ["id"]
          },
        ]
      }
      demandes_retrait_posteurs: {
        Row: {
          created_at: string
          id: string
          idempotency_key: string
          montant: number
          montant_net: number | null
          motif_rejet: string | null
          operateur: string
          payout_fee_platform_borne: number
          payout_fee_poster_borne: number
          posteur_id: string
          reference_feexpay_payout: string | null
          statut: string
          traite_le: string | null
          traite_par: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          idempotency_key: string
          montant: number
          montant_net?: number | null
          motif_rejet?: string | null
          operateur: string
          payout_fee_platform_borne?: number
          payout_fee_poster_borne?: number
          posteur_id: string
          reference_feexpay_payout?: string | null
          statut?: string
          traite_le?: string | null
          traite_par?: string | null
          updated_at?: string
        }
        Update: {
          created_at?: string
          id?: string
          idempotency_key?: string
          montant?: number
          montant_net?: number | null
          motif_rejet?: string | null
          operateur?: string
          payout_fee_platform_borne?: number
          payout_fee_poster_borne?: number
          posteur_id?: string
          reference_feexpay_payout?: string | null
          statut?: string
          traite_le?: string | null
          traite_par?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      device_revocation_events: {
        Row: {
          device_id: string | null
          device_name: string | null
          id: string
          revoked_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          device_id?: string | null
          device_name?: string | null
          id?: string
          revoked_at?: string
          user_id: string
        }
        Update: {
          device_id?: string | null
          device_name?: string | null
          id?: string
          revoked_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "device_revocation_events_device_id_fkey"
            columns: ["device_id"]
            isOneToOne: false
            referencedRelation: "user_devices"
            referencedColumns: ["id"]
          },
        ]
      }
      document_share_links: {
        Row: {
          created_at: string
          document_id: string
          id: string
          is_active: boolean
          revoked_at: string | null
          short_code: string | null
          token: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          document_id: string
          id?: string
          is_active?: boolean
          revoked_at?: string | null
          short_code?: string | null
          token: string
          user_id: string
        }
        Update: {
          created_at?: string
          document_id?: string
          id?: string
          is_active?: boolean
          revoked_at?: string | null
          short_code?: string | null
          token?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "document_share_links_document_id_fkey"
            columns: ["document_id"]
            isOneToOne: false
            referencedRelation: "classement_documents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "document_share_links_document_id_fkey"
            columns: ["document_id"]
            isOneToOne: false
            referencedRelation: "documents"
            referencedColumns: ["id"]
          },
        ]
      }
      documents: {
        Row: {
          author_avatar_url: string | null
          author_id: string | null
          author_pseudo: string | null
          categorie: string | null
          cloud_path: string | null
          cover_url: string | null
          created_at: string
          deleted_at: string | null
          deleted_by: string | null
          description: string | null
          downloads_count: number
          est_certifie: boolean | null
          est_verrouille: boolean | null
          file_key: string | null
          file_path: string | null
          file_size_bytes: number
          id: string
          importance_level: string | null
          is_active: boolean | null
          is_optimized: boolean
          limite_apercu_pages: number | null
          limite_apercu_type: string | null
          limite_apercu_valeur: number | null
          nature_publication: string
          nombre_pages: number | null
          pages_gratuites: number
          preview_file_key: string | null
          prix: number | null
          scheduled_at: string | null
          status: string | null
          storage_provider: string
          tags: string | null
          taille_mo: number | null
          titre: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          author_avatar_url?: string | null
          author_id?: string | null
          author_pseudo?: string | null
          categorie?: string | null
          cloud_path?: string | null
          cover_url?: string | null
          created_at?: string
          deleted_at?: string | null
          deleted_by?: string | null
          description?: string | null
          downloads_count?: number
          est_certifie?: boolean | null
          est_verrouille?: boolean | null
          file_key?: string | null
          file_path?: string | null
          file_size_bytes?: number
          id?: string
          importance_level?: string | null
          is_active?: boolean | null
          is_optimized?: boolean
          limite_apercu_pages?: number | null
          limite_apercu_type?: string | null
          limite_apercu_valeur?: number | null
          nature_publication?: string
          nombre_pages?: number | null
          pages_gratuites?: number
          preview_file_key?: string | null
          prix?: number | null
          scheduled_at?: string | null
          status?: string | null
          storage_provider?: string
          tags?: string | null
          taille_mo?: number | null
          titre?: string | null
          updated_at?: string
        }
        Update: {
          author_avatar_url?: string | null
          author_id?: string | null
          author_pseudo?: string | null
          categorie?: string | null
          cloud_path?: string | null
          cover_url?: string | null
          created_at?: string
          deleted_at?: string | null
          deleted_by?: string | null
          description?: string | null
          downloads_count?: number
          est_certifie?: boolean | null
          est_verrouille?: boolean | null
          file_key?: string | null
          file_path?: string | null
          file_size_bytes?: number
          id?: string
          importance_level?: string | null
          is_active?: boolean | null
          is_optimized?: boolean
          limite_apercu_pages?: number | null
          limite_apercu_type?: string | null
          limite_apercu_valeur?: number | null
          nature_publication?: string
          nombre_pages?: number | null
          pages_gratuites?: number
          preview_file_key?: string | null
          prix?: number | null
          scheduled_at?: string | null
          status?: string | null
          storage_provider?: string
          tags?: string | null
          taille_mo?: number | null
          titre?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      exam_result_accesses: {
        Row: {
          access_mode: string
          batch_id: string
          download_count: number
          downloaded_at: string | null
          entry_id: string
          id: string
          payment_intent_id: string | null
          unlocked_at: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          access_mode: string
          batch_id: string
          download_count?: number
          downloaded_at?: string | null
          entry_id: string
          id?: string
          payment_intent_id?: string | null
          unlocked_at?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          access_mode?: string
          batch_id?: string
          download_count?: number
          downloaded_at?: string | null
          entry_id?: string
          id?: string
          payment_intent_id?: string | null
          unlocked_at?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "exam_result_accesses_batch_id_fkey"
            columns: ["batch_id"]
            isOneToOne: false
            referencedRelation: "exam_result_batches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "exam_result_accesses_entry_id_fkey"
            columns: ["entry_id"]
            isOneToOne: false
            referencedRelation: "exam_result_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "exam_result_accesses_payment_intent_id_fkey"
            columns: ["payment_intent_id"]
            isOneToOne: false
            referencedRelation: "payment_intents"
            referencedColumns: ["id"]
          },
        ]
      }
      exam_result_batches: {
        Row: {
          activates_at: string
          annee: number
          author_id: string
          cle_campagne_norm: string
          created_at: string
          downloads_count: number
          duree_jours: number
          est_gratuit: boolean
          etablissement: string | null
          expires_at: string
          has_matieres_notes: boolean
          id: string
          nature_publication: string
          prefixe_norm: string
          prefixe_raw: string
          prix_fcfa: number
          status: string
          titre: string
          total_candidats: number
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          activates_at?: string
          annee: number
          author_id: string
          cle_campagne_norm: string
          created_at?: string
          downloads_count?: number
          duree_jours?: number
          est_gratuit?: boolean
          etablissement?: string | null
          expires_at: string
          has_matieres_notes?: boolean
          id?: string
          nature_publication?: string
          prefixe_norm: string
          prefixe_raw: string
          prix_fcfa?: number
          status?: string
          titre: string
          total_candidats?: number
          updated_at?: string
        }
        Update: {
          activates_at?: string
          annee?: number
          author_id?: string
          cle_campagne_norm?: string
          created_at?: string
          downloads_count?: number
          duree_jours?: number
          est_gratuit?: boolean
          etablissement?: string | null
          expires_at?: string
          has_matieres_notes?: boolean
          id?: string
          nature_publication?: string
          prefixe_norm?: string
          prefixe_raw?: string
          prix_fcfa?: number
          status?: string
          titre?: string
          total_candidats?: number
          updated_at?: string
        }
        Relationships: []
      }
      exam_result_entries: {
        Row: {
          batch_id: string
          created_at: string
          id: string
          lookup_key_norm: string
          matieres_notes: Json | null
          matricule_norm: string
          matricule_raw: string
          moyenne: string | null
          nom_prenoms: string
          photo_r2_key: string | null
          statut: string | null
        }
        ComputedFields: never
        Insert: {
          batch_id: string
          created_at?: string
          id?: string
          lookup_key_norm: string
          matieres_notes?: Json | null
          matricule_norm: string
          matricule_raw: string
          moyenne?: string | null
          nom_prenoms: string
          photo_r2_key?: string | null
          statut?: string | null
        }
        Update: {
          batch_id?: string
          created_at?: string
          id?: string
          lookup_key_norm?: string
          matieres_notes?: Json | null
          matricule_norm?: string
          matricule_raw?: string
          moyenne?: string | null
          nom_prenoms?: string
          photo_r2_key?: string | null
          statut?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "exam_result_entries_batch_id_fkey"
            columns: ["batch_id"]
            isOneToOne: false
            referencedRelation: "exam_result_batches"
            referencedColumns: ["id"]
          },
        ]
      }
      feedbacks: {
        Row: {
          created_at: string | null
          device_id: string
          email: string | null
          fichier_joint: string | null
          id: string
          message: string
          repondu_a: string | null
          reponse: string | null
          statut: string | null
          telephone: string | null
          updated_at: string | null
          user_id: string | null
          username: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string | null
          device_id: string
          email?: string | null
          fichier_joint?: string | null
          id?: string
          message: string
          repondu_a?: string | null
          reponse?: string | null
          statut?: string | null
          telephone?: string | null
          updated_at?: string | null
          user_id?: string | null
          username?: string | null
        }
        Update: {
          created_at?: string | null
          device_id?: string
          email?: string | null
          fichier_joint?: string | null
          id?: string
          message?: string
          repondu_a?: string | null
          reponse?: string | null
          statut?: string | null
          telephone?: string | null
          updated_at?: string | null
          user_id?: string | null
          username?: string | null
        }
        Relationships: []
      }
      ledger_transactions: {
        Row: {
          created_at: string
          document_id: string | null
          frais_passerelle_estimes: number
          id: string
          idempotency_key: string
          metadata: Json | null
          montant_brut: number
          part_cauzon_brute: number
          part_cauzon_nette: number
          part_posteur: number
          payout_fee_platform_borne: number
          payout_fee_poster_borne: number
          posteur_id: string | null
          reference_externe: string | null
          statut: string
          type_operation: string
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          document_id?: string | null
          frais_passerelle_estimes?: number
          id?: string
          idempotency_key: string
          metadata?: Json | null
          montant_brut?: number
          part_cauzon_brute?: number
          part_cauzon_nette?: number
          part_posteur?: number
          payout_fee_platform_borne?: number
          payout_fee_poster_borne?: number
          posteur_id?: string | null
          reference_externe?: string | null
          statut?: string
          type_operation: string
          user_id?: string | null
        }
        Update: {
          created_at?: string
          document_id?: string | null
          frais_passerelle_estimes?: number
          id?: string
          idempotency_key?: string
          metadata?: Json | null
          montant_brut?: number
          part_cauzon_brute?: number
          part_cauzon_nette?: number
          part_posteur?: number
          payout_fee_platform_borne?: number
          payout_fee_poster_borne?: number
          posteur_id?: string | null
          reference_externe?: string | null
          statut?: string
          type_operation?: string
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "ledger_transactions_document_id_fkey"
            columns: ["document_id"]
            isOneToOne: false
            referencedRelation: "classement_documents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "ledger_transactions_document_id_fkey"
            columns: ["document_id"]
            isOneToOne: false
            referencedRelation: "documents"
            referencedColumns: ["id"]
          },
        ]
      }
      payment_intents: {
        Row: {
          created_at: string
          document_id: string | null
          document_ids: string[] | null
          expected_amount: number
          feexpay_reference: string | null
          id: string
          idempotency_key: string
          metadata: NonNullable<Json>
          operateur: string | null
          result_entry_id: string | null
          statut: string
          type_operation: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          document_id?: string | null
          document_ids?: string[] | null
          expected_amount: number
          feexpay_reference?: string | null
          id?: string
          idempotency_key: string
          metadata?: NonNullable<Json>
          operateur?: string | null
          result_entry_id?: string | null
          statut?: string
          type_operation: string
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          document_id?: string | null
          document_ids?: string[] | null
          expected_amount?: number
          feexpay_reference?: string | null
          id?: string
          idempotency_key?: string
          metadata?: NonNullable<Json>
          operateur?: string | null
          result_entry_id?: string | null
          statut?: string
          type_operation?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "payment_intents_document_id_fkey"
            columns: ["document_id"]
            isOneToOne: false
            referencedRelation: "classement_documents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payment_intents_document_id_fkey"
            columns: ["document_id"]
            isOneToOne: false
            referencedRelation: "documents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payment_intents_result_entry_id_fkey"
            columns: ["result_entry_id"]
            isOneToOne: false
            referencedRelation: "exam_result_entries"
            referencedColumns: ["id"]
          },
        ]
      }
      posteurs_wallets: {
        Row: {
          avatar_url: string | null
          bio_createur: string | null
          bloque_le: string | null
          created_at: string | null
          cumul_gains_historique: number | null
          espace_utilise_mo: number | null
          est_bloque: boolean
          est_posteur_actif: boolean | null
          motif_blocage: string | null
          pseudo_createur: string | null
          quota_stockage_mo: number | null
          seuil_alerte_stockage_mo: number
          solde_retirable: number | null
          total_acquisitions_recues: number | null
          updated_at: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          avatar_url?: string | null
          bio_createur?: string | null
          bloque_le?: string | null
          created_at?: string | null
          cumul_gains_historique?: number | null
          espace_utilise_mo?: number | null
          est_bloque?: boolean
          est_posteur_actif?: boolean | null
          motif_blocage?: string | null
          pseudo_createur?: string | null
          quota_stockage_mo?: number | null
          seuil_alerte_stockage_mo?: number
          solde_retirable?: number | null
          total_acquisitions_recues?: number | null
          updated_at?: string | null
          user_id: string
        }
        Update: {
          avatar_url?: string | null
          bio_createur?: string | null
          bloque_le?: string | null
          created_at?: string | null
          cumul_gains_historique?: number | null
          espace_utilise_mo?: number | null
          est_bloque?: boolean
          est_posteur_actif?: boolean | null
          motif_blocage?: string | null
          pseudo_createur?: string | null
          quota_stockage_mo?: number | null
          seuil_alerte_stockage_mo?: number
          solde_retirable?: number | null
          total_acquisitions_recues?: number | null
          updated_at?: string | null
          user_id?: string
        }
        Relationships: []
      }
      profiles: {
        Row: {
          avatar_url: string | null
          ban_reason: string | null
          banned_until: string | null
          created_at: string
          derniere_activite_notif: string | null
          desactive_le: string | null
          email: string | null
          est_actif: boolean
          has_vip_pass: boolean | null
          id: string
          is_banned: boolean | null
          last_device_revocation_at: string | null
          library_quota_limit: number
          nom_complet: string | null
          push_token: string | null
          role: string
          updated_at: string | null
          username: string | null
          vip_expiration_date: string | null
        }
        ComputedFields: never
        Insert: {
          avatar_url?: string | null
          ban_reason?: string | null
          banned_until?: string | null
          created_at?: string
          derniere_activite_notif?: string | null
          desactive_le?: string | null
          email?: string | null
          est_actif?: boolean
          has_vip_pass?: boolean | null
          id: string
          is_banned?: boolean | null
          last_device_revocation_at?: string | null
          library_quota_limit?: number
          nom_complet?: string | null
          push_token?: string | null
          role?: string
          updated_at?: string | null
          username?: string | null
          vip_expiration_date?: string | null
        }
        Update: {
          avatar_url?: string | null
          ban_reason?: string | null
          banned_until?: string | null
          created_at?: string
          derniere_activite_notif?: string | null
          desactive_le?: string | null
          email?: string | null
          est_actif?: boolean
          has_vip_pass?: boolean | null
          id?: string
          is_banned?: boolean | null
          last_device_revocation_at?: string | null
          library_quota_limit?: number
          nom_complet?: string | null
          push_token?: string | null
          role?: string
          updated_at?: string | null
          username?: string | null
          vip_expiration_date?: string | null
        }
        Relationships: []
      }
      push_tokens: {
        Row: {
          created_at: string
          device_id: string
          id: string
          plateforme: string | null
          push_token: string
          updated_at: string
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          device_id: string
          id?: string
          plateforme?: string | null
          push_token: string
          updated_at?: string
          user_id?: string | null
        }
        Update: {
          created_at?: string
          device_id?: string
          id?: string
          plateforme?: string | null
          push_token?: string
          updated_at?: string
          user_id?: string | null
        }
        Relationships: []
      }
      settings: {
        Row: {
          key: string
          value: Json | null
        }
        ComputedFields: never
        Insert: {
          key: string
          value?: Json | null
        }
        Update: {
          key?: string
          value?: Json | null
        }
        Relationships: []
      }
      user_devices: {
        Row: {
          created_at: string
          device_fingerprint: string
          device_name: string
          id: string
          is_active: boolean
          last_seen_at: string
          platform: string
          revoked_at: string | null
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          device_fingerprint: string
          device_name?: string
          id?: string
          is_active?: boolean
          last_seen_at?: string
          platform?: string
          revoked_at?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          device_fingerprint?: string
          device_name?: string
          id?: string
          is_active?: boolean
          last_seen_at?: string
          platform?: string
          revoked_at?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      user_library_documents: {
        Row: {
          bucket: string
          cloud_path: string | null
          created_at: string
          file_path: string
          file_size_bytes: number | null
          folder_name: string
          id: string
          page_count: number | null
          title: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          bucket?: string
          cloud_path?: string | null
          created_at?: string
          file_path: string
          file_size_bytes?: number | null
          folder_name?: string
          id: string
          page_count?: number | null
          title: string
          user_id: string
        }
        Update: {
          bucket?: string
          cloud_path?: string | null
          created_at?: string
          file_path?: string
          file_size_bytes?: number | null
          folder_name?: string
          id?: string
          page_count?: number | null
          title?: string
          user_id?: string
        }
        Relationships: []
      }
      user_library_items: {
        Row: {
          abonnement_id: string | null
          created_at: string
          custom_title: string | null
          document_id: string | null
          expires_at: string | null
          file_size_bytes: number
          folder_name: string
          id: string
          library_type: string
          montant_paye: number
          page_count: number
          personal_file_key: string | null
          source_type: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          abonnement_id?: string | null
          created_at?: string
          custom_title?: string | null
          document_id?: string | null
          expires_at?: string | null
          file_size_bytes?: number
          folder_name?: string
          id?: string
          library_type: string
          montant_paye?: number
          page_count?: number
          personal_file_key?: string | null
          source_type: string
          updated_at?: string
          user_id: string
        }
        Update: {
          abonnement_id?: string | null
          created_at?: string
          custom_title?: string | null
          document_id?: string | null
          expires_at?: string | null
          file_size_bytes?: number
          folder_name?: string
          id?: string
          library_type?: string
          montant_paye?: number
          page_count?: number
          personal_file_key?: string | null
          source_type?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "user_library_items_abonnement_id_fkey"
            columns: ["abonnement_id"]
            isOneToOne: false
            referencedRelation: "abonnements_etudiants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "user_library_items_document_id_fkey"
            columns: ["document_id"]
            isOneToOne: false
            referencedRelation: "classement_documents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "user_library_items_document_id_fkey"
            columns: ["document_id"]
            isOneToOne: false
            referencedRelation: "documents"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      classement_documents: {
        Row: {
          author_id: string | null
          author_pseudo: string | null
          categorie: string | null
          cover_url: string | null
          id: string | null
          nature_publication: string | null
          nombre_telechargements: number | null
          prix: number | null
          status: string | null
          titre: string | null
        }
        ComputedFields: never
        Insert: {
          author_id?: string | null
          author_pseudo?: string | null
          categorie?: string | null
          cover_url?: string | null
          id?: string | null
          nature_publication?: string | null
          nombre_telechargements?: number | null
          prix?: number | null
          status?: string | null
          titre?: string | null
        }
        Update: {
          author_id?: string | null
          author_pseudo?: string | null
          categorie?: string | null
          cover_url?: string | null
          id?: string | null
          nature_publication?: string | null
          nombre_telechargements?: number | null
          prix?: number | null
          status?: string | null
          titre?: string | null
        }
        Relationships: []
      }
      public_posteurs_profiles: {
        Row: {
          avatar_url: string | null
          bio_createur: string | null
          created_at: string | null
          est_posteur_actif: boolean | null
          pseudo_createur: string | null
          total_acquisitions_recues: number | null
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          avatar_url?: string | null
          bio_createur?: string | null
          created_at?: string | null
          est_posteur_actif?: boolean | null
          pseudo_createur?: string | null
          total_acquisitions_recues?: number | null
          user_id?: string | null
        }
        Update: {
          avatar_url?: string | null
          bio_createur?: string | null
          created_at?: string | null
          est_posteur_actif?: boolean | null
          pseudo_createur?: string | null
          total_acquisitions_recues?: number | null
          user_id?: string | null
        }
        Relationships: []
      }
      vue_comptable_cauzon: {
        Row: {
          ca_abonnements_vip: number | null
          ca_achats_acte: number | null
          ca_brut_total: number | null
          ca_extensions_lambda: number | null
          ca_extensions_posteur: number | null
          ca_propre_net_cauzon: number | null
          solde_restant_du_aux_posteurs: number | null
          total_frais_passerelle: number | null
          total_parts_posteurs_dues: number | null
          total_retraits_verses: number | null
          total_transactions_ventes: number | null
        }
        ComputedFields: never
        Relationships: []
      }
    }
    Functions: {
      acquerir_document_vip: { Args: { p_document_id: string }; Returns: Json }
      acquerir_resultat_examen_vip: {
        Args: { p_entry_id: string }
        Returns: Json
      }
      activer_espace_posteur: {
        Args: { p_avatar_url?: string; p_bio?: string; p_pseudo?: string }
        Returns: Json
      }
      admin_set_posteur_lock: {
        Args: {
          p_est_bloque: boolean
          p_motif?: string
          p_target_user_id: string
        }
        Returns: Json
      }
      admin_set_user_ban: {
        Args: {
          p_ban_reason?: string
          p_banned_until?: string
          p_is_banned: boolean
          p_target_user_id: string
        }
        Returns: Json
      }
      confirmer_telechargement_resultat: {
        Args: { p_entry_id: string }
        Returns: Json
      }
      demander_retrait_posteur: {
        Args: {
          p_idempotency_key: string
          p_montant: number
          p_operateur: string
          p_posteur_id: string
        }
        Returns: Json
      }
      demander_retrait_posteur_v2: {
        Args: {
          p_idempotency_key: string
          p_montant_net: number
          p_operateur: string
          p_posteur_id: string
        }
        Returns: Json
      }
      finaliser_retrait_posteur: {
        Args: {
          p_demande_id: string
          p_motif?: string
          p_reference_payout?: string
          p_succes: boolean
          p_traite_par?: string
        }
        Returns: Json
      }
      generer_code_partage_court: {
        Args: { p_length?: number }
        Returns: string
      }
      generer_lien_partage: { Args: { p_document_id: string }; Returns: Json }
      get_device_management_status: {
        Args: Record<PropertyKey, never>
        Returns: Json
      }
      get_historique_financier_posteur: {
        Args: { p_limit?: number }
        Returns: Json
      }
      get_user_feed: {
        Args: {
          p_category?: string
          p_limit?: number
          p_offset?: number
          p_search?: string
        }
        Returns: {
          author_avatar_url: string | null
          author_id: string | null
          author_pseudo: string | null
          categorie: string | null
          cloud_path: string | null
          cover_url: string | null
          created_at: string
          deleted_at: string | null
          deleted_by: string | null
          description: string | null
          downloads_count: number
          est_certifie: boolean | null
          est_verrouille: boolean | null
          file_key: string | null
          file_path: string | null
          file_size_bytes: number
          id: string
          importance_level: string | null
          is_active: boolean | null
          is_optimized: boolean
          limite_apercu_pages: number | null
          limite_apercu_type: string | null
          limite_apercu_valeur: number | null
          nature_publication: string
          nombre_pages: number | null
          pages_gratuites: number
          preview_file_key: string | null
          prix: number | null
          scheduled_at: string | null
          status: string | null
          storage_provider: string
          tags: string | null
          taille_mo: number | null
          titre: string | null
          updated_at: string
        }[]
        SetofOptions: {
          from: "*"
          to: "documents"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      get_user_library_status: {
        Args: Record<PropertyKey, never>
        Returns: Json
      }
      get_vue_comptable_cauzon: {
        Args: Record<PropertyKey, never>
        Returns: Json
      }
      importer_document_personnel: {
        Args: {
          p_file_size_bytes?: number
          p_folder_name?: string
          p_page_count?: number
          p_personal_file_key: string
          p_title: string
        }
        Returns: Json
      }
      is_admin: { Args: Record<PropertyKey, never>; Returns: boolean }
      lister_mes_lots_resultats: {
        Args: Record<PropertyKey, never>
        Returns: Json
      }
      normaliser_segment_resultat: { Args: { p_val: string }; Returns: string }
      obtenir_resultat_examen_debloque: {
        Args: { p_entry_id: string }
        Returns: Json
      }
      purger_resultats_examens_expires: {
        Args: Record<PropertyKey, never>
        Returns: Json
      }
      rechercher_resultat_examen: { Args: { p_query: string }; Returns: Json }
      register_or_verify_device: {
        Args: {
          p_device_fingerprint: string
          p_device_name?: string
          p_platform?: string
        }
        Returns: Json
      }
      resoudre_lien_partage: { Args: { p_token: string }; Returns: Json }
      revoke_user_device: { Args: { p_device_id: string }; Returns: Json }
      supprimer_document_bibliotheque: {
        Args: { p_item_id: string }
        Returns: Json
      }
      supprimer_document_catalogue: {
        Args: { p_document_id: string }
        Returns: Json
      }
      supprimer_documents_bibliotheque_lot: {
        Args: { p_item_ids: string[] }
        Returns: Json
      }
      supprimer_lot_resultats: { Args: { p_batch_id: string }; Returns: Json }
      traiter_paiement_feexpay_valide: {
        Args: {
          p_document_id?: string
          p_feexpay_reference: string
          p_idempotency_key: string
          p_metadata?: Json
          p_montant: number
          p_operateur?: string
          p_type_operation: string
          p_user_id: string
        }
        Returns: Json
      }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {},
  },
} as const

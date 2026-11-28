-- ============================================================================
-- Migration : 20261127_optimisations_perf_advisors.sql
-- Projet    : cauZon (wdipnxewpmhdksrlisix)
-- Objectif  : Corriger l'ensemble des alertes Supabase Security & Performance Advisors :
--   1. Index couvrants sur les 11 cles etrangeres (idempotents)
--   2. Suppression de l'index duplique idx_abonnements_user_id
--   3. Nettoyage handle_new_google_user() + public_posteurs_profiles en security_invoker
--   4. Remplacement de auth.uid() par (select auth.uid()) dans toutes les politiques RLS
--      (avec public.is_admin(), posteur_id sur demandes_retrait_posteurs, user_id sur document_share_links)
--   5. Separation INSERT / UPDATE / DELETE sur settings et annonces_bannieres
--      (suppression du chevauchement SELECT multiple_permissive_policies)
-- ============================================================================

BEGIN;

-- 1. Index couvrants sur cles etrangeres (idempotents)
CREATE INDEX IF NOT EXISTS idx_annonces_bannieres_doc_associe ON public.annonces_bannieres(document_id_associe);
CREATE INDEX IF NOT EXISTS idx_demandes_retrait_traite_par ON public.demandes_retrait_posteurs(traite_par);
CREATE INDEX IF NOT EXISTS idx_document_share_links_doc_id ON public.document_share_links(document_id);
CREATE INDEX IF NOT EXISTS idx_documents_deleted_by ON public.documents(deleted_by);
CREATE INDEX IF NOT EXISTS idx_feedbacks_user_id ON public.feedbacks(user_id);
CREATE INDEX IF NOT EXISTS idx_ledger_document_id ON public.ledger_transactions(document_id);
CREATE INDEX IF NOT EXISTS idx_ledger_posteur_id ON public.ledger_transactions(posteur_id);
CREATE INDEX IF NOT EXISTS idx_ledger_user_id ON public.ledger_transactions(user_id);
CREATE INDEX IF NOT EXISTS idx_payment_intents_document_id ON public.payment_intents(document_id);
CREATE INDEX IF NOT EXISTS idx_push_tokens_user_id ON public.push_tokens(user_id);
CREATE INDEX IF NOT EXISTS idx_user_library_items_abo_id ON public.user_library_items(abonnement_id);

-- 2. Suppression de l'index duplique sur abonnements_etudiants
--    (conserve idx_abonnements_etudiants_user_id)
DROP INDEX IF EXISTS public.idx_abonnements_user_id;

-- 3. Nettoyage de la fonction trigger legacy inutilisee + vue en security_invoker
DROP FUNCTION IF EXISTS public.handle_new_google_user();

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_views
    WHERE schemaname = 'public' AND viewname = 'public_posteurs_profiles'
  ) THEN
    EXECUTE 'ALTER VIEW public.public_posteurs_profiles SET (security_invoker = true)';
  END IF;
END $$;

-- 4. Optimisation RLS (initPlan : (select auth.uid()) + public.is_admin())
--    Suppression explicite des politiques exactes existantes avant recreation

-- profiles
DROP POLICY IF EXISTS profiles_select_own_or_admin ON public.profiles;
CREATE POLICY profiles_select_own_or_admin ON public.profiles
  FOR SELECT TO authenticated
  USING (((select auth.uid()) = id) OR public.is_admin());

DROP POLICY IF EXISTS profiles_update_own ON public.profiles;
DROP POLICY IF EXISTS profiles_update_own_safe ON public.profiles;
CREATE POLICY profiles_update_own ON public.profiles
  FOR UPDATE TO authenticated
  USING ((select auth.uid()) = id)
  WITH CHECK ((select auth.uid()) = id);

-- user_devices
DROP POLICY IF EXISTS user_devices_select_own_or_admin ON public.user_devices;
DROP POLICY IF EXISTS user_devices_select_own ON public.user_devices;
CREATE POLICY user_devices_select_own_or_admin ON public.user_devices
  FOR SELECT TO authenticated
  USING (((select auth.uid()) = user_id) OR public.is_admin());

-- documents
DROP POLICY IF EXISTS documents_select_catalog_or_owner_or_library ON public.documents;
DROP POLICY IF EXISTS documents_select_catalog_or_owned ON public.documents;
CREATE POLICY documents_select_catalog_or_owner_or_library ON public.documents
  FOR SELECT TO anon, authenticated
  USING (
    ((status = 'published'::text) AND (deleted_at IS NULL))
    OR (((select auth.uid()) IS NOT NULL) AND (author_id = (select auth.uid())))
    OR (((select auth.uid()) IS NOT NULL) AND public.is_admin())
    OR (
      ((select auth.uid()) IS NOT NULL)
      AND EXISTS (
        SELECT 1
        FROM public.user_library_items uli
        WHERE uli.user_id = (select auth.uid())
          AND uli.document_id = documents.id
      )
    )
  );

DROP POLICY IF EXISTS documents_insert_posteur_or_admin ON public.documents;
DROP POLICY IF EXISTS documents_insert_poster_or_admin ON public.documents;
CREATE POLICY documents_insert_posteur_or_admin ON public.documents
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_admin()
    OR (
      author_id = (select auth.uid())
      AND EXISTS (
        SELECT 1
        FROM public.posteurs_wallets pw
        WHERE pw.user_id = (select auth.uid())
          AND pw.est_posteur_actif = true
      )
    )
  );

DROP POLICY IF EXISTS documents_update_owner_or_admin ON public.documents;
CREATE POLICY documents_update_owner_or_admin ON public.documents
  FOR UPDATE TO authenticated
  USING (public.is_admin() OR ((author_id = (select auth.uid())) AND (deleted_at IS NULL)))
  WITH CHECK (public.is_admin() OR ((author_id = (select auth.uid())) AND (deleted_at IS NULL)));

-- user_library_items
DROP POLICY IF EXISTS user_library_select_own_or_admin ON public.user_library_items;
DROP POLICY IF EXISTS uli_select_own ON public.user_library_items;
CREATE POLICY user_library_select_own_or_admin ON public.user_library_items
  FOR SELECT TO authenticated
  USING (((select auth.uid()) = user_id) OR public.is_admin());

-- abonnements_etudiants
DROP POLICY IF EXISTS abonnements_select_own_or_admin ON public.abonnements_etudiants;
DROP POLICY IF EXISTS abonnements_select_own ON public.abonnements_etudiants;
CREATE POLICY abonnements_select_own_or_admin ON public.abonnements_etudiants
  FOR SELECT TO authenticated
  USING (((select auth.uid()) = user_id) OR public.is_admin());

-- posteurs_wallets
DROP POLICY IF EXISTS posteurs_wallets_select_own_or_admin ON public.posteurs_wallets;
DROP POLICY IF EXISTS wallets_select_own ON public.posteurs_wallets;
CREATE POLICY posteurs_wallets_select_own_or_admin ON public.posteurs_wallets
  FOR SELECT TO authenticated
  USING (((select auth.uid()) = user_id) OR public.is_admin());

DROP POLICY IF EXISTS posteurs_wallets_update_own_identity ON public.posteurs_wallets;
CREATE POLICY posteurs_wallets_update_own_identity ON public.posteurs_wallets
  FOR UPDATE TO authenticated
  USING ((select auth.uid()) = user_id)
  WITH CHECK ((select auth.uid()) = user_id);

-- demandes_retrait_posteurs (colonne : posteur_id)
DROP POLICY IF EXISTS retraits_select_own_or_admin ON public.demandes_retrait_posteurs;
DROP POLICY IF EXISTS retraits_select_own ON public.demandes_retrait_posteurs;
CREATE POLICY retraits_select_own_or_admin ON public.demandes_retrait_posteurs
  FOR SELECT TO authenticated
  USING (((select auth.uid()) = posteur_id) OR public.is_admin());

-- payment_intents
DROP POLICY IF EXISTS payment_intents_select_own_or_admin ON public.payment_intents;
DROP POLICY IF EXISTS payment_intents_select_own ON public.payment_intents;
CREATE POLICY payment_intents_select_own_or_admin ON public.payment_intents
  FOR SELECT TO authenticated
  USING (((select auth.uid()) = user_id) OR public.is_admin());

-- ledger_transactions
DROP POLICY IF EXISTS ledger_select_concerned_or_admin ON public.ledger_transactions;
DROP POLICY IF EXISTS ledger_select_own_or_admin ON public.ledger_transactions;
CREATE POLICY ledger_select_concerned_or_admin ON public.ledger_transactions
  FOR SELECT TO authenticated
  USING (
    ((select auth.uid()) = user_id)
    OR ((select auth.uid()) = posteur_id)
    OR public.is_admin()
  );

-- document_share_links (colonne : user_id)
DROP POLICY IF EXISTS share_links_select_own_or_admin ON public.document_share_links;
DROP POLICY IF EXISTS share_links_select_own ON public.document_share_links;
CREATE POLICY share_links_select_own_or_admin ON public.document_share_links
  FOR SELECT TO authenticated
  USING (((select auth.uid()) = user_id) OR public.is_admin());

-- feedbacks
DROP POLICY IF EXISTS feedbacks_select_own_or_admin ON public.feedbacks;
CREATE POLICY feedbacks_select_own_or_admin ON public.feedbacks
  FOR SELECT TO authenticated
  USING (((select auth.uid()) = user_id) OR public.is_admin());

DROP POLICY IF EXISTS feedbacks_insert_own ON public.feedbacks;
DROP POLICY IF EXISTS feedbacks_insert_auth ON public.feedbacks;
CREATE POLICY feedbacks_insert_own ON public.feedbacks
  FOR INSERT TO authenticated
  WITH CHECK ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS feedbacks_admin_update ON public.feedbacks;
CREATE POLICY feedbacks_admin_update ON public.feedbacks
  FOR UPDATE TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS feedbacks_admin_delete ON public.feedbacks;
CREATE POLICY feedbacks_admin_delete ON public.feedbacks
  FOR DELETE TO authenticated
  USING (public.is_admin());

-- push_tokens
DROP POLICY IF EXISTS push_tokens_own_all ON public.push_tokens;
DROP POLICY IF EXISTS push_tokens_manage_own ON public.push_tokens;
CREATE POLICY push_tokens_own_all ON public.push_tokens
  FOR ALL TO authenticated
  USING ((select auth.uid()) = user_id)
  WITH CHECK ((select auth.uid()) = user_id);

-- Tables legacy conservees en lecture seule (acquisitions, user_library_documents)
DROP POLICY IF EXISTS acquisitions_legacy_select_own ON public.acquisitions;
CREATE POLICY acquisitions_legacy_select_own ON public.acquisitions
  FOR SELECT TO authenticated
  USING (((select auth.uid()) = user_id) OR public.is_admin());

DROP POLICY IF EXISTS user_library_docs_legacy_select_own ON public.user_library_documents;
CREATE POLICY user_library_docs_legacy_select_own ON public.user_library_documents
  FOR SELECT TO authenticated
  USING (((select auth.uid()) = user_id) OR public.is_admin());

-- 5. Separation stricte SELECT vs INSERT/UPDATE/DELETE sur settings et annonces_bannieres
--    (supprime les 2 alertes multiple_permissive_policies sur SELECT)
DROP POLICY IF EXISTS settings_admin_write ON public.settings;
DROP POLICY IF EXISTS settings_admin_insert ON public.settings;
DROP POLICY IF EXISTS settings_admin_update ON public.settings;
DROP POLICY IF EXISTS settings_admin_delete ON public.settings;

CREATE POLICY settings_admin_insert ON public.settings
  FOR INSERT TO authenticated
  WITH CHECK (public.is_admin());

CREATE POLICY settings_admin_update ON public.settings
  FOR UPDATE TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

CREATE POLICY settings_admin_delete ON public.settings
  FOR DELETE TO authenticated
  USING (public.is_admin());

DROP POLICY IF EXISTS annonces_admin_write ON public.annonces_bannieres;
DROP POLICY IF EXISTS annonces_admin_insert ON public.annonces_bannieres;
DROP POLICY IF EXISTS annonces_admin_update ON public.annonces_bannieres;
DROP POLICY IF EXISTS annonces_admin_delete ON public.annonces_bannieres;

CREATE POLICY annonces_admin_insert ON public.annonces_bannieres
  FOR INSERT TO authenticated
  WITH CHECK (public.is_admin());

CREATE POLICY annonces_admin_update ON public.annonces_bannieres
  FOR UPDATE TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

CREATE POLICY annonces_admin_delete ON public.annonces_bannieres
  FOR DELETE TO authenticated
  USING (public.is_admin());

COMMIT;

NOTIFY pgrst, 'reload schema';

-- ============================================================================
-- cauZon — Finalisation SQL destructive & remplacement des anciennes policies RLS
-- Projet Supabase : wdipnxewpmhdksrlisix
-- 100 % aligné sur 20261127_consolidation_regles_metier_cauzon.sql
-- À exécuter UNE SEULE FOIS dans le SQL Editor de Supabase (contient DROP / DELETE)
-- ============================================================================

-- 1. Suppression définitive des tables, colonnes, vues et RPC obsolètes
DROP VIEW IF EXISTS public.vue_chiffre_affaires_global CASCADE;
DROP VIEW IF EXISTS public.classement_documents CASCADE;

DROP TABLE IF EXISTS public.appareils_historique_bienvenue CASCADE;
DROP TABLE IF EXISTS public.transactions_fedapay CASCADE;

ALTER TABLE IF EXISTS public.acquisitions
  DROP COLUMN IF EXISTS is_welcome_offer;

ALTER TABLE IF EXISTS public.profiles
  DROP COLUMN IF EXISTS phone_number,
  DROP COLUMN IF EXISTS telephone_facturation_temporaire,
  DROP COLUMN IF EXISTS has_extended_storage,
  DROP COLUMN IF EXISTS storage_limit,
  DROP COLUMN IF EXISTS quota_documents_lambda,
  DROP COLUMN IF EXISTS documents_acquis_count,
  DROP COLUMN IF EXISTS device_id;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'posteurs_wallets' AND column_name = 'gains_cumules'
  ) THEN
    UPDATE public.posteurs_wallets
    SET cumul_gains_historique = GREATEST(COALESCE(cumul_gains_historique, 0), COALESCE(gains_cumules, 0));
    ALTER TABLE public.posteurs_wallets DROP COLUMN gains_cumules;
  END IF;
END $$;

DO $$
DECLARE
  fn RECORD;
BEGIN
  FOR fn IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN (
        'verifier_eligibilite_offre_bienvenue',
        'debloquer_offre_bienvenue_securisee',
        'supprimer_mon_compte_et_archiver_device',
        'activer_abonnement_etudiant',
        'debloquer_document_via_abonnement',
        'incrementer_solde_posteur',
        'fusionner_acquisitions_appareil',
        'get_admin_financial_summary',
        'trg_lock_posteur_doc_price_on_insert',
        'trg_lock_posteur_doc_price_on_update',
        'trg_sync_doc_author_info'
      )
  LOOP
    EXECUTE format('DROP FUNCTION IF EXISTS %s CASCADE', fn.sig);
  END LOOP;
END $$;

-- 2. Nettoyage intégral des anciennes policies permissives (USING true)
DO $$
DECLARE
  pol RECORD;
BEGIN
  FOR pol IN
    SELECT tablename, policyname
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename IN (
        'profiles',
        'posteurs_wallets',
        'documents',
        'abonnements_etudiants',
        'ledger_transactions',
        'push_tokens',
        'settings',
        'annonces_bannieres',
        'feedbacks',
        'acquisitions',
        'user_library_documents'
      )
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', pol.policyname, pol.tablename);
  END LOOP;
END $$;

-- 3. Recréation des policies RLS strictes (alignées 100 % sur la migration consolidée)

-- 3.1 profiles
CREATE POLICY "profiles_select_own_or_admin"
  ON public.profiles FOR SELECT TO authenticated
  USING (auth.uid() = id OR public.is_admin());

CREATE POLICY "profiles_update_own"
  ON public.profiles FOR UPDATE TO authenticated
  USING (auth.uid() = id)
  WITH CHECK (auth.uid() = id);

CREATE POLICY "profiles_service_all"
  ON public.profiles FOR ALL TO service_role
  USING (true) WITH CHECK (true);

-- 3.2 posteurs_wallets
CREATE POLICY "posteurs_wallets_select_own_or_admin"
  ON public.posteurs_wallets FOR SELECT TO authenticated
  USING (auth.uid() = user_id OR public.is_admin());

CREATE POLICY "posteurs_wallets_update_own_identity"
  ON public.posteurs_wallets FOR UPDATE TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "posteurs_wallets_service_all"
  ON public.posteurs_wallets FOR ALL TO service_role
  USING (true) WITH CHECK (true);

-- 3.3 documents (author_id, status = 'published', deleted_at IS NULL + immunité user_library_items)
CREATE POLICY "documents_select_catalog_or_owner_or_library"
  ON public.documents FOR SELECT TO anon, authenticated
  USING (
    (status = 'published' AND deleted_at IS NULL)
    OR (auth.uid() IS NOT NULL AND author_id = auth.uid())
    OR (auth.uid() IS NOT NULL AND public.is_admin())
    OR (
      auth.uid() IS NOT NULL AND EXISTS (
        SELECT 1 FROM public.user_library_items uli
        WHERE uli.user_id = auth.uid() AND uli.document_id = documents.id
      )
    )
  );

CREATE POLICY "documents_insert_posteur_or_admin"
  ON public.documents FOR INSERT TO authenticated
  WITH CHECK (
    public.is_admin()
    OR (
      author_id = auth.uid()
      AND EXISTS (
        SELECT 1 FROM public.posteurs_wallets pw
        WHERE pw.user_id = auth.uid() AND pw.est_posteur_actif = true
      )
    )
  );

CREATE POLICY "documents_update_owner_or_admin"
  ON public.documents FOR UPDATE TO authenticated
  USING (
    public.is_admin()
    OR (author_id = auth.uid() AND deleted_at IS NULL)
  )
  WITH CHECK (
    public.is_admin()
    OR (author_id = auth.uid() AND deleted_at IS NULL)
  );

CREATE POLICY "documents_service_all"
  ON public.documents FOR ALL TO service_role
  USING (true) WITH CHECK (true);

-- 3.4 abonnements_etudiants (lecture propre ; écriture 100 % serveur)
CREATE POLICY "abonnements_select_own_or_admin"
  ON public.abonnements_etudiants FOR SELECT TO authenticated
  USING (auth.uid() = user_id OR public.is_admin());

CREATE POLICY "abonnements_service_all"
  ON public.abonnements_etudiants FOR ALL TO service_role
  USING (true) WITH CHECK (true);

-- 3.5 ledger_transactions (immuable côté client)
CREATE POLICY "ledger_select_concerned_or_admin"
  ON public.ledger_transactions FOR SELECT TO authenticated
  USING (auth.uid() = user_id OR auth.uid() = posteur_id OR public.is_admin());

CREATE POLICY "ledger_service_all"
  ON public.ledger_transactions FOR ALL TO service_role
  USING (true) WITH CHECK (true);

-- 3.6 push_tokens
CREATE POLICY "push_tokens_own_all"
  ON public.push_tokens FOR ALL TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "push_tokens_service_all"
  ON public.push_tokens FOR ALL TO service_role
  USING (true) WITH CHECK (true);

-- 3.7 settings
CREATE POLICY "settings_select_public"
  ON public.settings FOR SELECT TO anon, authenticated
  USING (true);

CREATE POLICY "settings_admin_write"
  ON public.settings FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

CREATE POLICY "settings_service_all"
  ON public.settings FOR ALL TO service_role
  USING (true) WITH CHECK (true);

-- 3.8 annonces_bannieres
CREATE POLICY "annonces_select_public"
  ON public.annonces_bannieres FOR SELECT TO anon, authenticated
  USING (true);

CREATE POLICY "annonces_admin_write"
  ON public.annonces_bannieres FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

CREATE POLICY "annonces_service_all"
  ON public.annonces_bannieres FOR ALL TO service_role
  USING (true) WITH CHECK (true);

-- 3.9 feedbacks
CREATE POLICY "feedbacks_select_own_or_admin"
  ON public.feedbacks FOR SELECT TO authenticated
  USING (auth.uid() = user_id OR public.is_admin());

CREATE POLICY "feedbacks_insert_own"
  ON public.feedbacks FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "feedbacks_admin_update"
  ON public.feedbacks FOR UPDATE TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

CREATE POLICY "feedbacks_admin_delete"
  ON public.feedbacks FOR DELETE TO authenticated
  USING (public.is_admin());

CREATE POLICY "feedbacks_service_all"
  ON public.feedbacks FOR ALL TO service_role
  USING (true) WITH CHECK (true);

-- 3.10 Tables legacy conservées en lecture seule propriétaire jusqu'à suppression post-Phase 3
CREATE POLICY "acquisitions_legacy_select_own"
  ON public.acquisitions FOR SELECT TO authenticated
  USING (auth.uid() = user_id OR public.is_admin());

CREATE POLICY "acquisitions_legacy_service_all"
  ON public.acquisitions FOR ALL TO service_role
  USING (true) WITH CHECK (true);

CREATE POLICY "user_library_docs_legacy_select_own"
  ON public.user_library_documents FOR SELECT TO authenticated
  USING (auth.uid() = user_id OR public.is_admin());

CREATE POLICY "user_library_docs_legacy_service_all"
  ON public.user_library_documents FOR ALL TO service_role
  USING (true) WITH CHECK (true);

-- 4. RPC supprimer_document_bibliotheque (version complète : Conditions 1 & 2 du cycle de vie)
CREATE OR REPLACE FUNCTION public.supprimer_document_bibliotheque(
  p_item_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_item RECORD;
  v_still_in_catalog BOOLEAN := false;
  v_remaining_refs INT := 0;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'UNAUTHENTICATED', 'message', 'Connexion requise.');
  END IF;

  SELECT * INTO v_item
  FROM public.user_library_items
  WHERE id = p_item_id AND user_id = v_uid
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'ITEM_NOT_FOUND', 'message', 'Document introuvable dans votre bibliothèque.');
  END IF;

  DELETE FROM public.user_library_items WHERE id = p_item_id;

  IF v_item.document_id IS NOT NULL THEN
    -- Condition 1 vs Condition 2 : le document est-il toujours présent et actif dans le catalogue central ?
    SELECT EXISTS (
      SELECT 1 FROM public.documents
      WHERE id = v_item.document_id
        AND status = 'published'
        AND deleted_at IS NULL
    ) INTO v_still_in_catalog;

    SELECT COUNT(*) INTO v_remaining_refs
    FROM public.user_library_items
    WHERE document_id = v_item.document_id;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'source_type', v_item.source_type,
    'document_id', v_item.document_id,
    'reappears_in_feed', v_still_in_catalog,
    'personal_file_key', v_item.personal_file_key,
    'orphan_r2_cleanup_eligible', (v_item.document_id IS NOT NULL AND NOT v_still_in_catalog AND v_remaining_refs = 0),
    'message', CASE
      WHEN v_item.source_type = 'personal_import' THEN 'Document personnel supprimé de votre bibliothèque.'
      WHEN v_still_in_catalog THEN 'Document retiré de votre bibliothèque. Il réapparaît désormais dans votre fil d''actualité et la recherche.'
      ELSE 'Document définitivement retiré de votre bibliothèque (ce document n''est plus présent dans le catalogue central).'
    END
  );
END;
$$;

REVOKE ALL ON FUNCTION public.supprimer_document_bibliotheque(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.supprimer_document_bibliotheque(UUID) TO authenticated, service_role;

-- 5. Trigger d'auto-création du profil sur auth.users (nom_complet + role = 'lambda')
CREATE OR REPLACE FUNCTION public.handle_new_auth_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.profiles (id, email, username, nom_complet, avatar_url, role, library_quota_limit)
  VALUES (
    NEW.id,
    NEW.email,
    COALESCE(NEW.raw_user_meta_data ->> 'full_name', NEW.raw_user_meta_data ->> 'name', split_part(COALESCE(NEW.email, ''), '@', 1)),
    COALESCE(NEW.raw_user_meta_data ->> 'full_name', NEW.raw_user_meta_data ->> 'name'),
    COALESCE(NEW.raw_user_meta_data ->> 'avatar_url', NEW.raw_user_meta_data ->> 'picture'),
    'lambda',
    21
  )
  ON CONFLICT (id) DO UPDATE SET
    email = COALESCE(EXCLUDED.email, public.profiles.email),
    updated_at = now();
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.handle_new_auth_user() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_new_auth_user();

-- 6. Vue classement_documents (SECURITY INVOKER, alignée sur author_id / author_pseudo / deleted_at IS NULL)
CREATE OR REPLACE VIEW public.classement_documents
WITH (security_invoker = true) AS
SELECT
  d.id,
  d.titre,
  d.categorie,
  d.prix,
  d.cover_url,
  d.status,
  d.author_id,
  d.author_pseudo,
  d.nature_publication,
  d.downloads_count AS nombre_telechargements
FROM public.documents d
WHERE d.deleted_at IS NULL
ORDER BY d.downloads_count DESC;

REVOKE ALL ON public.classement_documents FROM PUBLIC, anon;
GRANT SELECT ON public.classement_documents TO authenticated, service_role;

-- 7. Nettoyage de la publication Realtime (retirer tables obsolètes si présentes)
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['acquisitions', 'transactions_fedapay']
  LOOP
    IF EXISTS (
      SELECT 1 FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = t
    ) THEN
      EXECUTE format('ALTER PUBLICATION supabase_realtime DROP TABLE public.%I', t);
    END IF;
  END LOOP;
END $$;

NOTIFY pgrst, 'reload schema';

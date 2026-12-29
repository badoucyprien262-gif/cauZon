-- ==============================================================================
-- 🎓 cauZon — Migration Étape 2 : Résultats Multi-Formats / Multi-Périodes & Préférences Posteur
-- Projet Supabase : wdipnxewpmhdksrlisix
-- Date : 2026-12-29
-- 100 % additive & rétrocompatible — ne modifie aucune fonction de paiement FeexPay.
--
-- Contenu :
--   1. Colonne additive `auto_detect_results_enabled` (DEFAULT true) sur `posteurs_wallets`
--      + GRANT UPDATE ciblé uniquement sur cette colonne pour `authenticated`
--      (aucune exposition de `solde_retirable`, `est_bloque` ou `quota_stockage_mo`).
--   2. Table `public.result_period_groups` (+ RLS + index) pour regrouper N périodes.
--   3. Colonnes additives rétrocompatibles sur `exam_result_batches` et `exam_result_entries`.
--   4. Extension rétrocompatible de `rechercher_resultat_examen`,
--      `obtenir_resultat_examen_debloque` et `lister_mes_lots_resultats`
--      (support des nouveaux champs + `free_if_all_sources_unlocked` anti double-facturation).
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. Préférence posteur : détection automatique des résultats (COCHÉ par défaut)
-- ------------------------------------------------------------------------------

ALTER TABLE public.posteurs_wallets
  ADD COLUMN IF NOT EXISTS auto_detect_results_enabled boolean NOT NULL DEFAULT true;

-- Privilège colonne strictement limité : le posteur peut basculer uniquement sa préférence
-- (protégé par la policy RLS existante `posteurs_wallets_update_own_identity` : auth.uid() = user_id)
GRANT UPDATE (auto_detect_results_enabled) ON TABLE public.posteurs_wallets TO authenticated;

-- ------------------------------------------------------------------------------
-- 2. Table de regroupement multi-périodes : public.result_period_groups
-- ------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.result_period_groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  author_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  titre text NOT NULL,
  etablissement text,
  academic_year text NOT NULL,
  period_scheme text NOT NULL DEFAULT 'trimester'
    CHECK (period_scheme IN ('trimester', 'semester', 'monthly', 'daily', 'annual', 'custom')),
  aggregation_rule jsonb NOT NULL DEFAULT '{"method":"weighted_average","weights":{},"round_decimals":2}'::jsonb,
  cle_groupe_norm text NOT NULL,
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'archived', 'deleted')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_result_period_groups_cle_active
  ON public.result_period_groups (cle_groupe_norm)
  WHERE status = 'active';

CREATE INDEX IF NOT EXISTS idx_result_period_groups_author
  ON public.result_period_groups (author_id, created_at DESC)
  WHERE status = 'active';

DROP TRIGGER IF EXISTS trg_result_period_groups_updated_at ON public.result_period_groups;
CREATE TRIGGER trg_result_period_groups_updated_at
  BEFORE UPDATE ON public.result_period_groups
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.result_period_groups ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.result_period_groups FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.result_period_groups TO authenticated;
GRANT ALL ON TABLE public.result_period_groups TO service_role;

DROP POLICY IF EXISTS result_period_groups_select_own_or_admin ON public.result_period_groups;
CREATE POLICY result_period_groups_select_own_or_admin
  ON public.result_period_groups
  FOR SELECT
  TO authenticated
  USING (((SELECT auth.uid()) = author_id) OR public.is_admin());

DROP POLICY IF EXISTS result_period_groups_service_all ON public.result_period_groups;
CREATE POLICY result_period_groups_service_all
  ON public.result_period_groups
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

-- ------------------------------------------------------------------------------
-- 3. Colonnes additives rétrocompatibles sur exam_result_batches & exam_result_entries
-- ------------------------------------------------------------------------------

ALTER TABLE public.exam_result_batches
  ADD COLUMN IF NOT EXISTS result_kind text NOT NULL DEFAULT 'exam_session',
  ADD COLUMN IF NOT EXISTS period_group_id uuid NULL REFERENCES public.result_period_groups(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS period_code text NULL,
  ADD COLUMN IF NOT EXISTS period_label text NULL,
  ADD COLUMN IF NOT EXISTS period_order smallint NULL,
  ADD COLUMN IF NOT EXISTS period_weight numeric(6,3) NOT NULL DEFAULT 1.000,
  ADD COLUMN IF NOT EXISTS source_batch_ids uuid[] NULL,
  ADD COLUMN IF NOT EXISTS schema_config jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS free_if_all_sources_unlocked boolean NOT NULL DEFAULT false;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'chk_exam_result_batches_result_kind'
      AND conrelid = 'public.exam_result_batches'::regclass
  ) THEN
    ALTER TABLE public.exam_result_batches
      ADD CONSTRAINT chk_exam_result_batches_result_kind
      CHECK (result_kind IN ('exam_session', 'course_grade', 'internal_exam', 'official_exam', 'period_summary'));
  END IF;
END;
$$;

CREATE INDEX IF NOT EXISTS idx_exam_batches_period_group
  ON public.exam_result_batches (period_group_id)
  WHERE period_group_id IS NOT NULL;

ALTER TABLE public.exam_result_entries
  ADD COLUMN IF NOT EXISTS evaluation_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS schema_version smallint NOT NULL DEFAULT 1;

-- ------------------------------------------------------------------------------
-- 4. Extension rétrocompatible de rechercher_resultat_examen,
--    obtenir_resultat_examen_debloque et lister_mes_lots_resultats
-- ------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rechercher_resultat_examen(p_query text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
    v_uid UUID := auth.uid();
    v_raw TEXT := trim(COALESCE(p_query, ''));
    v_colon_pos INT;
    v_left TEXT;
    v_right TEXT;
    v_dash_match TEXT[];
    v_prefixe_norm TEXT;
    v_annee_txt TEXT;
    v_matricule_norm TEXT;
    v_lookup_key TEXT;
    v_row RECORD;
    v_access RECORD;
    v_has_access BOOLEAN := false;
    v_unlocked_via_sources BOOLEAN := false;
    v_sources_count INT := 0;
    v_sources_unlocked_count INT := 0;
    v_was_redownload_reset BOOLEAN := false;
    v_abo RECORD;
    v_vip_restants INT := 0;
    v_access_state TEXT := 'verrouille_achat';
BEGIN
    v_colon_pos := position(':' IN v_raw);
    IF v_colon_pos <= 1 OR v_colon_pos >= length(v_raw) THEN
        RETURN jsonb_build_object('found', false, 'invalid_format', true);
    END IF;

    v_left := trim(substring(v_raw FROM 1 FOR v_colon_pos - 1));
    v_right := trim(substring(v_raw FROM v_colon_pos + 1));

    v_dash_match := regexp_match(v_left, '^(.+)-\s*(\d{4})$');
    IF v_dash_match IS NULL THEN
        RETURN jsonb_build_object('found', false, 'invalid_format', true);
    END IF;

    v_prefixe_norm := public.normaliser_segment_resultat(v_dash_match[1]);
    v_annee_txt := v_dash_match[2];
    v_matricule_norm := public.normaliser_segment_resultat(v_right);

    IF length(v_prefixe_norm) < 2 OR length(v_matricule_norm) < 1 THEN
        RETURN jsonb_build_object('found', false, 'invalid_format', true);
    END IF;

    v_lookup_key := v_prefixe_norm || '-' || v_annee_txt || ':' || v_matricule_norm;

    SELECT
        e.id AS entry_id,
        e.batch_id,
        e.matricule_norm,
        e.lookup_key_norm,
        e.photo_r2_key,
        b.author_id,
        b.titre,
        b.etablissement,
        b.cle_campagne_norm,
        b.est_gratuit,
        b.prix_fcfa,
        b.nature_publication,
        b.activates_at,
        b.expires_at,
        b.has_matieres_notes,
        b.result_kind,
        b.period_group_id,
        b.period_code,
        b.period_label,
        b.source_batch_ids,
        b.schema_config,
        b.free_if_all_sources_unlocked
    INTO v_row
    FROM public.exam_result_entries e
    JOIN public.exam_result_batches b ON b.id = e.batch_id
    WHERE e.lookup_key_norm = v_lookup_key
      AND b.status = 'active'
      AND b.expires_at > now()
    LIMIT 1;

    IF NOT FOUND THEN
        RETURN jsonb_build_object(
            'found', false,
            'invalid_format', false,
            'not_yet_active', false,
            'normalized_key', v_lookup_key
        );
    END IF;

    -- Garde stricte de programmation : aucune donnée candidat exposée avant `activates_at`
    IF v_row.activates_at > now() THEN
        RETURN jsonb_build_object(
            'found', false,
            'invalid_format', false,
            'not_yet_active', true,
            'activates_at', v_row.activates_at,
            'normalized_key', v_lookup_key
        );
    END IF;

    IF v_uid IS NOT NULL THEN
        SELECT * INTO v_access
        FROM public.exam_result_accesses
        WHERE user_id = v_uid AND entry_id = v_row.entry_id
        FOR UPDATE;
        v_has_access := FOUND;

        IF v_has_access AND v_access.downloaded_at IS NOT NULL THEN
            UPDATE public.exam_result_accesses
            SET downloaded_at = NULL, updated_at = now()
            WHERE id = v_access.id;
            v_was_redownload_reset := true;
        END IF;

        -- Consolidation incluse : accès gratuit si tous les lots sources sont déjà débloqués par cet utilisateur
        IF NOT v_has_access
           AND COALESCE(v_row.free_if_all_sources_unlocked, false) IS TRUE
           AND COALESCE(array_length(v_row.source_batch_ids, 1), 0) > 0 THEN
            SELECT count(DISTINCT s_id) INTO v_sources_count
            FROM unnest(v_row.source_batch_ids) AS s_id;

            SELECT count(DISTINCT a.batch_id) INTO v_sources_unlocked_count
            FROM public.exam_result_accesses a
            JOIN public.exam_result_entries se ON se.id = a.entry_id
            WHERE a.user_id = v_uid
              AND a.batch_id = ANY(v_row.source_batch_ids)
              AND se.matricule_norm = v_row.matricule_norm;

            IF v_sources_count > 0 AND v_sources_unlocked_count >= v_sources_count THEN
                v_unlocked_via_sources := true;
            END IF;
        END IF;
    END IF;

    IF v_row.est_gratuit THEN
        v_access_state := 'gratuit';
    ELSIF v_uid IS NOT NULL AND v_row.author_id = v_uid THEN
        v_access_state := 'auteur_libre';
    ELSIF v_has_access OR v_unlocked_via_sources THEN
        v_access_state := 'debloque_pret';
    ELSIF v_uid IS NOT NULL THEN
        SELECT * INTO v_abo
        FROM public.abonnements_etudiants
        WHERE user_id = v_uid AND statut = 'actif' AND date_fin > now()
        ORDER BY date_fin DESC
        LIMIT 1;

        IF FOUND THEN
            v_vip_restants := GREATEST(0, COALESCE(v_abo.quota_documents_autorises, 10) - COALESCE(v_abo.acquisitions_utilisees, 0));
            IF v_vip_restants > 0 THEN
                v_access_state := 'verrouille_vip_dispo';
            ELSE
                v_access_state := 'verrouille_vip_epuise';
            END IF;
        ELSE
            v_access_state := 'verrouille_achat';
        END IF;
    ELSE
        v_access_state := 'verrouille_achat';
    END IF;

    RETURN jsonb_build_object(
        'found', true,
        'entry_id', v_row.entry_id,
        'batch_id', v_row.batch_id,
        'author_id', v_row.author_id,
        'titre', v_row.titre,
        'etablissement', v_row.etablissement,
        'cle_campagne', v_row.cle_campagne_norm,
        'lookup_key', v_row.lookup_key_norm,
        'est_gratuit', v_row.est_gratuit,
        'prix_fcfa', v_row.prix_fcfa,
        'activates_at', v_row.activates_at,
        'expires_at', v_row.expires_at,
        'has_photo', (v_row.photo_r2_key IS NOT NULL AND length(trim(v_row.photo_r2_key)) > 0),
        'photo_r2_key', v_row.photo_r2_key,
        'access_state', v_access_state,
        'vip_credits_restants', v_vip_restants,
        'was_redownload_reset', v_was_redownload_reset,
        'result_kind', COALESCE(v_row.result_kind, 'exam_session'),
        'period_group_id', v_row.period_group_id,
        'period_code', v_row.period_code,
        'period_label', v_row.period_label,
        'schema_config', COALESCE(v_row.schema_config, '{}'::jsonb),
        'free_if_all_sources_unlocked', COALESCE(v_row.free_if_all_sources_unlocked, false),
        'unlocked_via_sources', v_unlocked_via_sources
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.rechercher_resultat_examen(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rechercher_resultat_examen(text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.obtenir_resultat_examen_debloque(p_entry_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
    v_uid UUID := auth.uid();
    v_row RECORD;
    v_allowed BOOLEAN := false;
    v_sources_count INT := 0;
    v_sources_unlocked_count INT := 0;
BEGIN
    SELECT
        e.id AS entry_id,
        e.batch_id,
        e.matricule_raw,
        e.matricule_norm,
        e.lookup_key_norm,
        e.nom_prenoms,
        e.moyenne,
        e.statut,
        e.matieres_notes,
        e.evaluation_payload,
        e.schema_version,
        e.photo_r2_key,
        b.author_id,
        b.titre,
        b.etablissement,
        b.cle_campagne_norm,
        b.est_gratuit,
        b.prix_fcfa,
        b.has_matieres_notes,
        b.activates_at,
        b.expires_at,
        b.status AS batch_status,
        b.result_kind,
        b.period_group_id,
        b.period_code,
        b.period_label,
        b.source_batch_ids,
        b.schema_config,
        b.free_if_all_sources_unlocked
    INTO v_row
    FROM public.exam_result_entries e
    JOIN public.exam_result_batches b ON b.id = e.batch_id
    WHERE e.id = p_entry_id;

    IF NOT FOUND OR v_row.batch_status <> 'active' OR v_row.expires_at <= now() THEN
        RETURN jsonb_build_object('success', false, 'code', 'RESULT_EXPIRED', 'message', 'Ce résultat a expiré ou n''est plus disponible.');
    END IF;

    IF v_row.activates_at > now() THEN
        RETURN jsonb_build_object(
            'success', false,
            'code', 'RESULT_NOT_YET_ACTIVE',
            'activates_at', v_row.activates_at,
            'message', 'Ce résultat est programmé et n''est pas encore disponible.'
        );
    END IF;

    IF v_row.est_gratuit THEN
        v_allowed := true;
    ELSIF v_uid IS NOT NULL AND v_row.author_id = v_uid THEN
        v_allowed := true;
    ELSIF v_uid IS NOT NULL AND EXISTS (
        SELECT 1 FROM public.exam_result_accesses
        WHERE user_id = v_uid AND entry_id = p_entry_id
    ) THEN
        v_allowed := true;
    ELSIF v_uid IS NOT NULL
       AND COALESCE(v_row.free_if_all_sources_unlocked, false) IS TRUE
       AND COALESCE(array_length(v_row.source_batch_ids, 1), 0) > 0 THEN
        SELECT count(DISTINCT s_id) INTO v_sources_count
        FROM unnest(v_row.source_batch_ids) AS s_id;

        SELECT count(DISTINCT a.batch_id) INTO v_sources_unlocked_count
        FROM public.exam_result_accesses a
        JOIN public.exam_result_entries se ON se.id = a.entry_id
        WHERE a.user_id = v_uid
          AND a.batch_id = ANY(v_row.source_batch_ids)
          AND se.matricule_norm = v_row.matricule_norm;

        IF v_sources_count > 0 AND v_sources_unlocked_count >= v_sources_count THEN
            v_allowed := true;
        END IF;
    END IF;

    IF NOT v_allowed THEN
        RETURN jsonb_build_object('success', false, 'code', 'ACCESS_DENIED', 'message', 'Veuillez d''abord débloquer ce résultat pour accéder au PDF.');
    END IF;

    RETURN jsonb_build_object(
        'success', true,
        'entry_id', v_row.entry_id,
        'batch_id', v_row.batch_id,
        'titre', v_row.titre,
        'etablissement', v_row.etablissement,
        'cle_campagne', v_row.cle_campagne_norm,
        'matricule', v_row.matricule_raw,
        'lookup_key', v_row.lookup_key_norm,
        'nom_prenoms', v_row.nom_prenoms,
        'moyenne', v_row.moyenne,
        'statut', v_row.statut,
        'has_matieres_notes', v_row.has_matieres_notes,
        'matieres_notes', COALESCE(v_row.matieres_notes, '[]'::jsonb),
        'evaluation_payload', COALESCE(v_row.evaluation_payload, '{}'::jsonb),
        'schema_version', COALESCE(v_row.schema_version, 1),
        'result_kind', COALESCE(v_row.result_kind, 'exam_session'),
        'period_group_id', v_row.period_group_id,
        'period_code', v_row.period_code,
        'period_label', v_row.period_label,
        'schema_config', COALESCE(v_row.schema_config, '{}'::jsonb),
        'photo_r2_key', v_row.photo_r2_key,
        'est_gratuit', v_row.est_gratuit,
        'activates_at', v_row.activates_at,
        'expires_at', v_row.expires_at
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.obtenir_resultat_examen_debloque(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.obtenir_resultat_examen_debloque(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.lister_mes_lots_resultats()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
    v_uid UUID := auth.uid();
    v_items JSONB;
BEGIN
    IF v_uid IS NULL THEN
        RETURN jsonb_build_object('success', false, 'lots', '[]'::jsonb);
    END IF;

    SELECT COALESCE(jsonb_agg(row_to_json(t)::jsonb ORDER BY t.created_at DESC), '[]'::jsonb)
    INTO v_items
    FROM (
        SELECT
            b.id,
            b.titre,
            b.etablissement,
            b.prefixe_raw,
            b.prefixe_norm,
            b.annee,
            b.cle_campagne_norm,
            b.est_gratuit,
            b.prix_fcfa,
            b.nature_publication,
            b.duree_jours,
            b.activates_at,
            b.expires_at,
            b.has_matieres_notes,
            b.total_candidats,
            b.downloads_count,
            b.created_at,
            COALESCE(b.result_kind, 'exam_session') AS result_kind,
            b.period_group_id,
            b.period_code,
            b.period_label,
            b.period_order,
            b.period_weight,
            b.source_batch_ids,
            COALESCE(b.schema_config, '{}'::jsonb) AS schema_config,
            COALESCE(b.free_if_all_sources_unlocked, false) AS free_if_all_sources_unlocked,
            (b.activates_at > now()) AS est_programme,
            GREATEST(0, CEIL(EXTRACT(EPOCH FROM (b.activates_at - now())) / 86400.0))::int AS jours_avant_activation,
            CASE
                WHEN b.activates_at > now() THEN b.duree_jours
                ELSE GREATEST(0, CEIL(EXTRACT(EPOCH FROM (b.expires_at - now())) / 86400.0))::int
            END AS jours_restants
        FROM public.exam_result_batches b
        WHERE b.author_id = v_uid
          AND b.status = 'active'
          AND b.expires_at > now()
    ) t;

    RETURN jsonb_build_object('success', true, 'lots', v_items);
END;
$function$;

REVOKE ALL ON FUNCTION public.lister_mes_lots_resultats() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.lister_mes_lots_resultats() TO authenticated, service_role;

-- ==============================================================================
-- 🔐 cauZon — Migration Idempotente : Authentification Obligatoire pour la
--             Recherche de Résultats d'Examens (`rechercher_resultat_examen`)
-- Fichier : 20261215_verrouiller_recherche_resultats_auth.sql
--
-- Objectifs :
--   1. Refuser immédiatement toute recherche si `auth.uid() IS NULL`
--      (retour `found: false, unauthenticated: true` sans aucune donnée).
--   2. Révoquer `EXECUTE` pour `PUBLIC` et `anon`, et n'autoriser que
--      `authenticated` et `service_role`.
--   3. Préserver strictement la garde `activates_at <= now()` (20261214),
--      `expires_at > now()`, la réinitialisation `downloaded_at` pour le
--      re-téléchargement et la carte neutre sans fuite de notes/statut.
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.rechercher_resultat_examen(p_query TEXT)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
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
    v_was_redownload_reset BOOLEAN := false;
    v_abo RECORD;
    v_vip_restants INT := 0;
    v_access_state TEXT := 'verrouille_achat';
BEGIN
    -- Verrou strict : connexion Google authentifiée obligatoire (aucune donnée exposée)
    IF v_uid IS NULL THEN
        RETURN jsonb_build_object(
            'found', false,
            'invalid_format', false,
            'unauthenticated', true,
            'message', 'Connectez-vous avec votre compte Google pour rechercher et consulter un résultat d''examen.'
        );
    END IF;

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
        b.has_matieres_notes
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

    IF v_row.est_gratuit THEN
        v_access_state := 'gratuit';
    ELSIF v_row.author_id = v_uid THEN
        v_access_state := 'auteur_libre';
    ELSIF v_has_access THEN
        v_access_state := 'debloque_pret';
    ELSE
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
        'was_redownload_reset', v_was_redownload_reset
    );
END;
$$;

REVOKE ALL ON FUNCTION public.rechercher_resultat_examen(TEXT) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.rechercher_resultat_examen(TEXT) FROM anon;
GRANT EXECUTE ON FUNCTION public.rechercher_resultat_examen(TEXT) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';

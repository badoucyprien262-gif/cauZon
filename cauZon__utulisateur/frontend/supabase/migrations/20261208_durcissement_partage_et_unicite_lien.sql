-- ==============================================================================
-- cauZon — Migration 20261208 : Renforcement atomique de l'invalidation des
--                               liens de partage courts (APK & Web/PWA)
-- Projet Supabase : wdipnxewpmhdksrlisix
-- Script 100 % idempotent.
-- ==============================================================================

-- 1. Nettoyage préventif d'éventuels doublons actifs anciens pour un même (user_id, document_id)
WITH ranked AS (
    SELECT
        id,
        ROW_NUMBER() OVER (
            PARTITION BY user_id, document_id
            ORDER BY created_at DESC, id DESC
        ) AS rn
    FROM public.document_share_links
    WHERE is_active = true
)
UPDATE public.document_share_links l
SET is_active = false,
    revoked_at = COALESCE(l.revoked_at, now())
FROM ranked r
WHERE l.id = r.id
  AND r.rn > 1;

-- 2. Index unique partiel : garantit mathématiquement au plus 1 lien actif par (compte, document)
CREATE UNIQUE INDEX IF NOT EXISTS uq_document_share_links_one_active_per_user_doc
    ON public.document_share_links(user_id, document_id)
    WHERE is_active = true;

-- 3. Verrou transactionnel anti double-clic dans `generer_lien_partage`
CREATE OR REPLACE FUNCTION public.generer_lien_partage(
    p_document_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_doc_accessible BOOLEAN;
    v_short_code TEXT;
    v_link_id UUID;
    v_revoked_count INT := 0;
    v_attempt INT := 0;
    v_exists BOOLEAN := false;
BEGIN
    IF v_uid IS NULL THEN
        RETURN jsonb_build_object(
            'success', false,
            'code', 'UNAUTHENTICATED',
            'message', 'Connectez-vous à cauZon pour partager un document.'
        );
    END IF;

    -- Verrou consultatif par (compte, document) : évite toute course entre APK et Web ou double-clic
    PERFORM pg_advisory_xact_lock(hashtext(v_uid::text || ':' || p_document_id::text));

    SELECT EXISTS (
        SELECT 1 FROM public.documents
        WHERE id = p_document_id
          AND status = 'published'
          AND deleted_at IS NULL
    ) INTO v_doc_accessible;

    IF NOT v_doc_accessible THEN
        RETURN jsonb_build_object(
            'success', false,
            'code', 'DOCUMENT_UNAVAILABLE',
            'message', 'Ce document n''est plus disponible dans le catalogue public.'
        );
    END IF;

    -- 1. Révoquer tout ancien lien actif de CE même compte pour CE même document (quel que soit l'appareil)
    UPDATE public.document_share_links
    SET is_active = false,
        revoked_at = now()
    WHERE user_id = v_uid
      AND document_id = p_document_id
      AND is_active = true;

    GET DIAGNOSTICS v_revoked_count = ROW_COUNT;

    -- 2. Générer un code court unique de 6 caractères alphanumériques (sans 0/O ni 1/l/I)
    LOOP
        v_attempt := v_attempt + 1;
        v_short_code := public.generer_code_partage_court(6);

        SELECT EXISTS (
            SELECT 1 FROM public.document_share_links
            WHERE upper(short_code) = v_short_code
               OR token = v_short_code
        ) INTO v_exists;

        EXIT WHEN NOT v_exists OR v_attempt >= 12;
    END LOOP;

    IF v_exists THEN
        RETURN jsonb_build_object(
            'success', false,
            'code', 'CODE_GENERATION_FAILED',
            'message', 'Impossible de générer le lien de partage pour le moment. Réessayez.'
        );
    END IF;

    INSERT INTO public.document_share_links (user_id, document_id, token, short_code, is_active)
    VALUES (v_uid, p_document_id, v_short_code, v_short_code, true)
    RETURNING id INTO v_link_id;

    RETURN jsonb_build_object(
        'success', true,
        'link_id', v_link_id,
        'short_code', v_short_code,
        'token', v_short_code,
        'document_id', p_document_id,
        'share_path', '/c/' || v_short_code,
        'rotated_previous', (v_revoked_count > 0),
        'message', CASE
            WHEN v_revoked_count > 0 THEN 'Nouveau lien court prêt ! L''ancien lien de ce document a été désactivé.'
            ELSE 'Lien de partage court généré avec succès.'
        END
    );
END;
$$;

REVOKE ALL ON FUNCTION public.generer_lien_partage(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.generer_lien_partage(UUID) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';

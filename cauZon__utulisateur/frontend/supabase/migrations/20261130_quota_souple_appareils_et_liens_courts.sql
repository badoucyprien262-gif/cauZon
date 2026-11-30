-- ==============================================================================
-- cauZon — Migration 20261130 :
--   1. Appareils : limite stricte à 2 appareils actifs + quota souple de
--      2 dissociations immédiates sur 7 jours glissants (blocage à la 3e tentative)
--   2. Liens de partage courts et rassurants : `https://cauzon.ci/c/<code>`
--      (6 caractères alphanumériques sans caractères ambigus 0/O, 1/l/I) +
--      rétrocompatibilité totale avec les anciens tokens longs `/share/<token>`
-- Projet Supabase : wdipnxewpmhdksrlisix
-- Script 100 % idempotent.
-- ==============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ==============================================================================
-- PARTIE 1 : QUOTA SOUPLE DE DISSOCIATION D'APPAREILS (2 / 7 JOURS GLISSANTS)
-- ==============================================================================

-- 1.1 Journal des dissociations (résistant aux reconnexions d'un même appareil)
CREATE TABLE IF NOT EXISTS public.device_revocation_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    device_id UUID NULL REFERENCES public.user_devices(id) ON DELETE SET NULL,
    device_name TEXT NULL,
    revoked_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_device_revocation_events_user_date
    ON public.device_revocation_events(user_id, revoked_at DESC);

ALTER TABLE public.device_revocation_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.device_revocation_events FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.device_revocation_events TO authenticated;
GRANT ALL ON public.device_revocation_events TO service_role;

DROP POLICY IF EXISTS "device_revocation_events_select_own_or_admin" ON public.device_revocation_events;
CREATE POLICY "device_revocation_events_select_own_or_admin"
    ON public.device_revocation_events FOR SELECT TO authenticated
    USING (((select auth.uid()) = user_id) OR public.is_admin());

DROP POLICY IF EXISTS "device_revocation_events_service_all" ON public.device_revocation_events;
CREATE POLICY "device_revocation_events_service_all"
    ON public.device_revocation_events FOR ALL TO service_role
    USING (true) WITH CHECK (true);

-- Rattrapage idempotent d'une éventuelle dissociation enregistrée dans les 7 derniers jours
INSERT INTO public.device_revocation_events (user_id, revoked_at, device_name)
SELECT p.id, p.last_device_revocation_at, 'Dissociation précédente'
FROM public.profiles p
WHERE p.last_device_revocation_at IS NOT NULL
  AND p.last_device_revocation_at > now() - interval '7 days'
  AND NOT EXISTS (
      SELECT 1 FROM public.device_revocation_events e
      WHERE e.user_id = p.id
        AND e.revoked_at = p.last_device_revocation_at
  );

-- 1.2 RPC : get_device_management_status (source unique de vérité pour l'UI Paramètres)
CREATE OR REPLACE FUNCTION public.get_device_management_status()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_limit_7d INT := 2;
    v_used_7d INT := 0;
    v_remaining_7d INT := 2;
    v_can_revoke BOOLEAN := true;
    v_next_available TIMESTAMPTZ := NULL;
    v_devices JSONB := '[]'::jsonb;
BEGIN
    IF v_uid IS NULL THEN
        RETURN jsonb_build_object('authenticated', false, 'active_devices', '[]'::jsonb);
    END IF;

    SELECT COUNT(*)
    INTO v_used_7d
    FROM public.device_revocation_events
    WHERE user_id = v_uid
      AND revoked_at > now() - interval '7 days';

    v_remaining_7d := GREATEST(0, v_limit_7d - v_used_7d);
    v_can_revoke := (v_used_7d < v_limit_7d);

    IF NOT v_can_revoke THEN
        SELECT (e.revoked_at + interval '7 days')
        INTO v_next_available
        FROM public.device_revocation_events e
        WHERE e.user_id = v_uid
          AND e.revoked_at > now() - interval '7 days'
        ORDER BY e.revoked_at DESC
        OFFSET (v_limit_7d - 1)
        LIMIT 1;
    END IF;

    SELECT COALESCE(
        jsonb_agg(
            jsonb_build_object(
                'id', d.id,
                'device_fingerprint', d.device_fingerprint,
                'device_name', d.device_name,
                'platform', d.platform,
                'is_active', d.is_active,
                'last_seen_at', d.last_seen_at,
                'created_at', d.created_at
            ) ORDER BY d.last_seen_at DESC
        ),
        '[]'::jsonb
    )
    INTO v_devices
    FROM public.user_devices d
    WHERE d.user_id = v_uid
      AND d.is_active = true;

    RETURN jsonb_build_object(
        'authenticated', true,
        'max_devices', 2,
        'window_days', 7,
        'revocations_used_7d', v_used_7d,
        'revocations_limit_7d', v_limit_7d,
        'revocations_remaining_7d', v_remaining_7d,
        'can_revoke_now', v_can_revoke,
        'next_revocation_available_at', v_next_available,
        'active_devices', v_devices
    );
END;
$$;

REVOKE ALL ON FUNCTION public.get_device_management_status() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_device_management_status() TO authenticated, service_role;

-- 1.3 RPC : register_or_verify_device (2 appareils max + quota souple 2 dissociations / 7j)
CREATE OR REPLACE FUNCTION public.register_or_verify_device(
    p_device_fingerprint TEXT,
    p_device_name TEXT DEFAULT 'Appareil cauZon',
    p_platform TEXT DEFAULT 'web_mobile'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_fp TEXT := NULLIF(trim(COALESCE(p_device_fingerprint, '')), '');
    v_plat TEXT := CASE
        WHEN p_platform IN ('android', 'ios', 'web_desktop', 'web_mobile') THEN p_platform
        ELSE 'web_mobile'
    END;
    v_profile RECORD;
    v_existing RECORD;
    v_active_count INT;
    v_device_id UUID;
    v_active_devices JSONB;
    v_limit_7d INT := 2;
    v_used_7d INT := 0;
    v_remaining_7d INT := 2;
    v_next_revocation TIMESTAMPTZ := NULL;
    v_can_revoke BOOLEAN := true;
BEGIN
    IF v_uid IS NULL THEN
        RETURN jsonb_build_object('allowed', false, 'code', 'UNAUTHENTICATED', 'message', 'Authentification requise.');
    END IF;
    IF v_fp IS NULL OR length(v_fp) < 6 THEN
        RETURN jsonb_build_object('allowed', false, 'code', 'INVALID_FINGERPRINT', 'message', 'Empreinte appareil invalide.');
    END IF;

    INSERT INTO public.profiles (id) VALUES (v_uid) ON CONFLICT (id) DO NOTHING;
    SELECT * INTO v_profile FROM public.profiles WHERE id = v_uid FOR UPDATE;

    -- 1. L'appareil est déjà enregistré et actif
    SELECT * INTO v_existing
    FROM public.user_devices
    WHERE user_id = v_uid AND device_fingerprint = v_fp AND is_active = true;

    IF FOUND THEN
        UPDATE public.user_devices
        SET last_seen_at = now(),
            device_name = COALESCE(NULLIF(trim(p_device_name), ''), device_name),
            platform = v_plat,
            updated_at = now()
        WHERE id = v_existing.id;

        SELECT COUNT(*) INTO v_active_count FROM public.user_devices WHERE user_id = v_uid AND is_active = true;

        RETURN jsonb_build_object(
            'allowed', true,
            'status', 'existing_active',
            'device_id', v_existing.id,
            'active_count', v_active_count,
            'max_devices', 2
        );
    END IF;

    -- 2. Compter les appareils actuellement actifs sur ce compte (limite stricte : 2)
    SELECT COUNT(*) INTO v_active_count
    FROM public.user_devices
    WHERE user_id = v_uid AND is_active = true;

    IF v_active_count < 2 THEN
        INSERT INTO public.user_devices (user_id, device_fingerprint, device_name, platform, is_active, last_seen_at, revoked_at)
        VALUES (v_uid, v_fp, COALESCE(NULLIF(trim(p_device_name), ''), 'Appareil cauZon'), v_plat, true, now(), NULL)
        ON CONFLICT (user_id, device_fingerprint) DO UPDATE SET
            is_active = true,
            revoked_at = NULL,
            last_seen_at = now(),
            device_name = EXCLUDED.device_name,
            platform = EXCLUDED.platform,
            updated_at = now()
        RETURNING id INTO v_device_id;

        RETURN jsonb_build_object(
            'allowed', true,
            'status', 'registered',
            'device_id', v_device_id,
            'active_count', v_active_count + 1,
            'max_devices', 2
        );
    END IF;

    -- 3. Blocage du 3e appareil + calcul du quota souple (2 dissociations / 7 jours glissants)
    SELECT COUNT(*)
    INTO v_used_7d
    FROM public.device_revocation_events
    WHERE user_id = v_uid
      AND revoked_at > now() - interval '7 days';

    v_remaining_7d := GREATEST(0, v_limit_7d - v_used_7d);
    v_can_revoke := (v_used_7d < v_limit_7d);

    IF NOT v_can_revoke THEN
        SELECT (e.revoked_at + interval '7 days')
        INTO v_next_revocation
        FROM public.device_revocation_events e
        WHERE e.user_id = v_uid
          AND e.revoked_at > now() - interval '7 days'
        ORDER BY e.revoked_at DESC
        OFFSET (v_limit_7d - 1)
        LIMIT 1;
    END IF;

    SELECT COALESCE(
        jsonb_agg(
            jsonb_build_object(
                'id', d.id,
                'device_name', d.device_name,
                'platform', d.platform,
                'last_seen_at', d.last_seen_at,
                'created_at', d.created_at
            ) ORDER BY d.last_seen_at DESC
        ),
        '[]'::jsonb
    )
    INTO v_active_devices
    FROM public.user_devices d
    WHERE d.user_id = v_uid AND d.is_active = true;

    RETURN jsonb_build_object(
        'allowed', false,
        'code', 'DEVICE_LIMIT_REACHED',
        'message', 'Limite atteinte : ce compte cauZon est déjà connecté sur 2 appareils actifs. Dissociez l''un de vos appareils pour connecter celui-ci.',
        'active_count', v_active_count,
        'max_devices', 2,
        'window_days', 7,
        'revocations_used_7d', v_used_7d,
        'revocations_limit_7d', v_limit_7d,
        'revocations_remaining_7d', v_remaining_7d,
        'can_revoke_now', v_can_revoke,
        'next_revocation_available_at', v_next_revocation,
        'active_devices', v_active_devices
    );
END;
$$;

REVOKE ALL ON FUNCTION public.register_or_verify_device(TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.register_or_verify_device(TEXT, TEXT, TEXT) TO authenticated, service_role;

-- 1.4 RPC : revoke_user_device (libre jusqu'à 2 dissociations / 7 jours ; blocage dès la 3e tentative)
CREATE OR REPLACE FUNCTION public.revoke_user_device(
    p_device_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_profile RECORD;
    v_device RECORD;
    v_limit_7d INT := 2;
    v_used_7d INT := 0;
    v_new_used_7d INT := 0;
    v_new_remaining_7d INT := 0;
    v_next_allowed TIMESTAMPTZ := NULL;
BEGIN
    IF v_uid IS NULL THEN
        RETURN jsonb_build_object('success', false, 'code', 'UNAUTHENTICATED', 'message', 'Authentification requise.');
    END IF;

    SELECT * INTO v_profile FROM public.profiles WHERE id = v_uid FOR UPDATE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'code', 'PROFILE_NOT_FOUND', 'message', 'Profil introuvable.');
    END IF;

    -- Contrôle du quota souple : 2 dissociations immédiates autorisées par fenêtre glissante de 7 jours
    SELECT COUNT(*)
    INTO v_used_7d
    FROM public.device_revocation_events
    WHERE user_id = v_uid
      AND revoked_at > now() - interval '7 days';

    IF v_used_7d >= v_limit_7d THEN
        SELECT (e.revoked_at + interval '7 days')
        INTO v_next_allowed
        FROM public.device_revocation_events e
        WHERE e.user_id = v_uid
          AND e.revoked_at > now() - interval '7 days'
        ORDER BY e.revoked_at DESC
        OFFSET (v_limit_7d - 1)
        LIMIT 1;

        RETURN jsonb_build_object(
            'success', false,
            'code', 'REVOCATION_COOLDOWN_ACTIVE',
            'message', 'Vous avez déjà effectué 2 dissociations au cours des 7 derniers jours. Pour protéger votre compte contre le partage abusif, un délai temporaire s''applique avant votre prochaine dissociation.',
            'window_days', 7,
            'revocations_used_7d', v_used_7d,
            'revocations_limit_7d', v_limit_7d,
            'revocations_remaining_7d', 0,
            'can_revoke_now', false,
            'next_revocation_available_at', v_next_allowed
        );
    END IF;

    SELECT * INTO v_device
    FROM public.user_devices
    WHERE id = p_device_id AND user_id = v_uid AND is_active = true
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'code', 'DEVICE_NOT_FOUND', 'message', 'Appareil actif introuvable pour ce compte.');
    END IF;

    UPDATE public.user_devices
    SET is_active = false,
        revoked_at = now(),
        updated_at = now()
    WHERE id = p_device_id;

    INSERT INTO public.device_revocation_events (user_id, device_id, device_name, revoked_at)
    VALUES (v_uid, p_device_id, v_device.device_name, now());

    UPDATE public.profiles
    SET last_device_revocation_at = now(),
        updated_at = now()
    WHERE id = v_uid;

    v_new_used_7d := v_used_7d + 1;
    v_new_remaining_7d := GREATEST(0, v_limit_7d - v_new_used_7d);

    IF v_new_remaining_7d = 0 THEN
        SELECT (e.revoked_at + interval '7 days')
        INTO v_next_allowed
        FROM public.device_revocation_events e
        WHERE e.user_id = v_uid
          AND e.revoked_at > now() - interval '7 days'
        ORDER BY e.revoked_at DESC
        OFFSET (v_limit_7d - 1)
        LIMIT 1;
    END IF;

    RETURN jsonb_build_object(
        'success', true,
        'message', CASE
            WHEN v_new_remaining_7d > 0 THEN
                format('Appareil dissocié avec succès. Il vous reste %s dissociation immédiate sur les 7 prochains jours.', v_new_remaining_7d)
            ELSE
                'Appareil dissocié avec succès. Vous avez atteint votre quota de 2 dissociations sur 7 jours ; un délai temporaire s''appliquera pour toute nouvelle dissociation.'
        END,
        'revoked_device_id', p_device_id,
        'window_days', 7,
        'revocations_used_7d', v_new_used_7d,
        'revocations_limit_7d', v_limit_7d,
        'revocations_remaining_7d', v_new_remaining_7d,
        'can_revoke_now', (v_new_remaining_7d > 0),
        'next_revocation_available_at', v_next_allowed
    );
END;
$$;

REVOKE ALL ON FUNCTION public.revoke_user_device(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.revoke_user_device(UUID) TO authenticated, service_role;


-- ==============================================================================
-- PARTIE 2 : LIENS DE PARTAGE COURTS & RASSURANTS (`https://cauzon.ci/c/<code>`)
-- ==============================================================================

-- 2.1 Colonne `short_code` indexée sur `public.document_share_links`
ALTER TABLE public.document_share_links
    ADD COLUMN IF NOT EXISTS short_code TEXT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_document_share_links_short_code
    ON public.document_share_links(short_code)
    WHERE short_code IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_document_share_links_short_code_upper_active
    ON public.document_share_links(upper(short_code))
    WHERE is_active = true AND short_code IS NOT NULL;

-- 2.2 Générateur cryptographique de code court (6 caractères, sans 0/O ni 1/l/I)
CREATE OR REPLACE FUNCTION public.generer_code_partage_court(
    p_length INT DEFAULT 6
)
RETURNS TEXT
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    -- 31 caractères alphanumériques lisibles (sans 0, O, 1, I, l)
    v_alphabet CONSTANT TEXT := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    v_alpha_len CONSTANT INT := 31;
    v_max_unbiased CONSTANT INT := 248; -- 31 * 8 (tirage strictement uniforme)
    v_target_len INT := GREATEST(4, LEAST(COALESCE(p_length, 6), 12));
    v_result TEXT := '';
    v_bytes BYTEA;
    v_byte INT;
    v_idx INT;
BEGIN
    WHILE length(v_result) < v_target_len LOOP
        v_bytes := gen_random_bytes(16);
        FOR v_idx IN 0..15 LOOP
            EXIT WHEN length(v_result) >= v_target_len;
            v_byte := get_byte(v_bytes, v_idx);
            IF v_byte < v_max_unbiased THEN
                v_result := v_result || substr(v_alphabet, (v_byte % v_alpha_len) + 1, 1);
            END IF;
        END LOOP;
    END LOOP;
    RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.generer_code_partage_court(INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.generer_code_partage_court(INT) TO service_role;

-- 2.3 RPC : generer_lien_partage (génère un code court 6 chars -> `/c/<code>`)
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

    -- 1. Révoquer uniquement l'ancien lien actif de CE même utilisateur pour CE même document
    UPDATE public.document_share_links
    SET is_active = false,
        revoked_at = now()
    WHERE user_id = v_uid
      AND document_id = p_document_id
      AND is_active = true;

    GET DIAGNOSTICS v_revoked_count = ROW_COUNT;

    -- 2. Générer un code court unique de 6 caractères alphanumériques (sans 0/O/1/l/I)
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

-- 2.4 RPC : resoudre_lien_partage (supporte `/c/<code>` insensible à la casse + anciens `/share/<token>`)
CREATE OR REPLACE FUNCTION public.resoudre_lien_partage(
    p_token TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_token TEXT := NULLIF(trim(COALESCE(p_token, '')), '');
    v_token_upper TEXT;
    v_row RECORD;
    v_reason TEXT;
BEGIN
    IF v_token IS NULL THEN
        RETURN jsonb_build_object(
            'success', false,
            'valid', false,
            'redirect', 'home',
            'code', 'TOKEN_MISSING',
            'reason', 'TOKEN_MISSING',
            'message', 'Lien de partage invalide.'
        );
    END IF;

    v_token_upper := upper(v_token);

    SELECT
        l.id AS link_id,
        l.is_active,
        l.document_id,
        d.titre,
        d.categorie,
        d.description,
        d.tags,
        d.prix,
        d.est_certifie,
        d.est_verrouille,
        d.nombre_pages,
        d.pages_gratuites,
        d.limite_apercu_pages,
        d.limite_apercu_type,
        d.limite_apercu_valeur,
        d.taille_mo,
        d.file_path,
        d.file_key,
        d.storage_provider,
        d.cover_url,
        d.author_id,
        d.author_pseudo,
        d.author_avatar_url,
        d.nature_publication,
        d.downloads_count,
        d.status,
        d.deleted_at
    INTO v_row
    FROM public.document_share_links l
    INNER JOIN public.documents d ON d.id = l.document_id
    WHERE (l.short_code IS NOT NULL AND upper(l.short_code) = v_token_upper)
       OR l.token = v_token
    ORDER BY l.is_active DESC, l.created_at DESC
    LIMIT 1;

    IF NOT FOUND OR v_row.is_active IS NOT TRUE OR v_row.status <> 'published' OR v_row.deleted_at IS NOT NULL THEN
        v_reason := CASE
            WHEN NOT FOUND THEN 'TOKEN_UNKNOWN'
            WHEN v_row.is_active IS NOT TRUE THEN 'TOKEN_REVOKED'
            ELSE 'DOCUMENT_UNAVAILABLE'
        END;

        RETURN jsonb_build_object(
            'success', false,
            'valid', false,
            'redirect', 'home',
            'code', v_reason,
            'reason', v_reason,
            'message', CASE
                WHEN v_reason = 'TOKEN_REVOKED' THEN 'Ce lien de partage a été remplacé par un lien plus récent.'
                WHEN v_reason = 'DOCUMENT_UNAVAILABLE' THEN 'Ce document n''est plus disponible dans le catalogue.'
                ELSE 'Ce lien de partage est introuvable ou expiré.'
            END
        );
    END IF;

    RETURN jsonb_build_object(
        'success', true,
        'valid', true,
        'redirect', 'document',
        'document_id', v_row.document_id,
        'document', jsonb_build_object(
            'id', v_row.document_id,
            'titre', v_row.titre,
            'categorie', v_row.categorie,
            'description', v_row.description,
            'tags', v_row.tags,
            'prix', v_row.prix,
            'est_certifie', v_row.est_certifie,
            'est_verrouille', v_row.est_verrouille,
            'nombre_pages', v_row.nombre_pages,
            'pages_gratuites', v_row.pages_gratuites,
            'limite_apercu_pages', v_row.limite_apercu_pages,
            'limite_apercu_type', v_row.limite_apercu_type,
            'limite_apercu_valeur', v_row.limite_apercu_valeur,
            'taille_mo', v_row.taille_mo,
            'file_path', v_row.file_path,
            'file_key', v_row.file_key,
            'storage_provider', v_row.storage_provider,
            'cover_url', v_row.cover_url,
            'author_id', v_row.author_id,
            'author_pseudo', v_row.author_pseudo,
            'author_avatar_url', v_row.author_avatar_url,
            'nature_publication', v_row.nature_publication,
            'downloads_count', v_row.downloads_count,
            'status', v_row.status
        )
    );
END;
$$;

REVOKE ALL ON FUNCTION public.resoudre_lien_partage(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.resoudre_lien_partage(TEXT) TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';

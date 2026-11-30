-- ==============================================================================
-- cauZon — Migration 20261129 : Correctifs des 3 retours de test (virtual_test)
-- Projet Supabase : wdipnxewpmhdksrlisix
--
-- Contenu (100 % idempotent) :
--   1. Quota VIP (`get_user_library_status` & `acquerir_document_vip`) :
--      Corrige le piège PostgreSQL `v_abo IS NOT NULL` sur une variable RECORD
--      ayant des colonnes NULL (ex. `payment_intent_id IS NULL`), qui retournait
--      `has_active_vip = false` et `vip_acquisitions_remaining = 0` à tort.
--   2. Liens de partage (`generer_lien_partage` & `resoudre_lien_partage`) :
--      - Active `pgcrypto` et ajoute `extensions` au `search_path` (`public, extensions`)
--        pour corriger `function gen_random_bytes(integer) does not exist`.
--      - Renvoie `rotated_previous` dans `generer_lien_partage`.
--      - Aligne `resoudre_lien_partage` (`success` + `valid`, + champs PDF/R2 complets)
--        afin que l'ouverture d'un lien partagé (WhatsApp / navigateur) ouvre directement
--        le document ciblé.
--   3. Achat groupé en sélection multiple (`traiter_paiement_feexpay_valide` / `achat_lot`) :
--      - Attribue une `reference_externe` unique par document du lot
--        (`p_feexpay_reference || ':' || v_doc_id::text`) pour éviter
--        `duplicate key value violates unique constraint "ledger_transactions_reference_externe_key"`.
--      - Conserve le lien complet avec le paiement groupé dans `metadata`
--        (`achat_groupe`, `lot_parent_key`, `lot_reference_externe`, `lot_index`, `lot_total`).
-- ==============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ==============================================================================
-- 1. RPC get_user_library_status : détection fiable de l'abonnement VIP actif
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.get_user_library_status()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_uid UUID := auth.uid();
    v_profile RECORD;
    v_abo RECORD;
    v_has_vip BOOLEAN := false;
    v_total INT := 0;
    v_permanent INT := 0;
    v_vip_items INT := 0;
    v_imports INT := 0;
    v_limit INT := 21;
    v_vip_used INT := 0;
    v_vip_limit INT := 10;
    v_vip_remaining INT := 0;
    v_vip_expires TIMESTAMPTZ := NULL;
BEGIN
    IF v_uid IS NULL THEN
        RETURN jsonb_build_object('authenticated', false);
    END IF;

    SELECT * INTO v_profile FROM public.profiles WHERE id = v_uid;
    v_limit := COALESCE(v_profile.library_quota_limit, 21);

    SELECT * INTO v_abo
    FROM public.abonnements_etudiants
    WHERE user_id = v_uid
      AND statut = 'actif'
      AND date_fin > now()
    ORDER BY date_fin DESC
    LIMIT 1;

    v_has_vip := FOUND;

    IF v_has_vip THEN
        v_vip_expires := v_abo.date_fin;
        v_vip_limit := GREATEST(0, COALESCE(v_abo.quota_documents_autorises, 10));
        v_vip_used := GREATEST(0, COALESCE(v_abo.acquisitions_utilisees, 0));
        v_vip_remaining := GREATEST(0, v_vip_limit - v_vip_used);
    END IF;

    SELECT
        COUNT(*),
        COUNT(*) FILTER (WHERE library_type = 'permanent'),
        COUNT(*) FILTER (WHERE library_type = 'vip'),
        COUNT(*) FILTER (WHERE source_type = 'personal_import')
    INTO v_total, v_permanent, v_vip_items, v_imports
    FROM public.user_library_items
    WHERE user_id = v_uid;

    RETURN jsonb_build_object(
        'authenticated', true,
        'role', COALESCE(v_profile.role, 'lambda'),
        'library_count', v_total,
        'permanent_count', v_permanent,
        'vip_items_count', v_vip_items,
        'personal_imports_count', v_imports,
        'library_quota_limit', v_limit,
        'available_slots', GREATEST(0, v_limit - v_total),
        'near_library_limit', v_total >= (v_limit - 2),
        'has_active_vip', v_has_vip,
        'vip_expires_at', v_vip_expires,
        'vip_acquisitions_used', v_vip_used,
        'vip_acquisitions_limit', v_vip_limit,
        'vip_acquisitions_remaining', v_vip_remaining
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.get_user_library_status() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_user_library_status() TO authenticated, service_role;

-- ==============================================================================
-- 2. RPC acquerir_document_vip : durcissement FOUND (zéro piège RECORD IS NULL)
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.acquerir_document_vip(p_document_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_uid UUID := auth.uid();
    v_profile RECORD;
    v_abo RECORD;
    v_doc RECORD;
    v_existing_item RECORD;
    v_has_existing_item BOOLEAN := false;
    v_library_count INT;
    v_gain_posteur NUMERIC(12,2) := 0.00;
    v_ledger_key TEXT;
    v_deja_paye_posteur BOOLEAN := false;
    v_quota_limit INT;
    v_quota_used INT;
BEGIN
    IF v_uid IS NULL THEN
        RETURN jsonb_build_object('success', false, 'code', 'UNAUTHENTICATED', 'message', 'Connectez-vous pour acquérir ce document.');
    END IF;

    SELECT * INTO v_profile FROM public.profiles WHERE id = v_uid FOR UPDATE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'code', 'PROFILE_NOT_FOUND', 'message', 'Votre profil est introuvable. Reconnectez-vous.');
    END IF;

    SELECT * INTO v_abo FROM public.abonnements_etudiants
    WHERE user_id = v_uid AND statut = 'actif' AND date_fin > now()
    ORDER BY date_fin DESC LIMIT 1 FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'code', 'NO_ACTIVE_VIP', 'message', 'Un Pass VIP actif (1 000 FCFA / mois) est requis.');
    END IF;

    v_quota_limit := GREATEST(0, COALESCE(v_abo.quota_documents_autorises, 10));
    v_quota_used := GREATEST(0, COALESCE(v_abo.acquisitions_utilisees, 0));

    SELECT * INTO v_doc FROM public.documents WHERE id = p_document_id AND status = 'published' AND deleted_at IS NULL;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'code', 'DOCUMENT_NOT_FOUND', 'message', 'Ce document n''est plus disponible dans le catalogue.');
    END IF;

    IF v_doc.author_id IS NOT NULL AND v_doc.author_id = v_uid THEN
        RETURN jsonb_build_object('success', false, 'code', 'SELF_PURCHASE_FORBIDDEN', 'message', 'Vous êtes l''auteur de ce document : sa consultation complète est déjà libre.');
    END IF;

    SELECT * INTO v_existing_item FROM public.user_library_items WHERE user_id = v_uid AND document_id = p_document_id FOR UPDATE;
    v_has_existing_item := FOUND;

    IF v_has_existing_item THEN
        IF v_existing_item.library_type = 'permanent' THEN
            RETURN jsonb_build_object(
                'success', true,
                'already_owned', true,
                'library_type', 'permanent',
                'message', 'Ce document est déjà dans votre bibliothèque permanente.',
                'acquisitions_restantes', GREATEST(0, v_quota_limit - v_quota_used)
            );
        END IF;
        IF v_existing_item.expires_at IS NOT NULL AND v_existing_item.expires_at > now() THEN
            RETURN jsonb_build_object(
                'success', true,
                'already_owned', true,
                'library_type', 'vip',
                'message', 'Ce document est déjà actif dans votre bibliothèque VIP.',
                'acquisitions_restantes', GREATEST(0, v_quota_limit - v_quota_used)
            );
        END IF;
    END IF;

    IF v_quota_used >= v_quota_limit THEN
        RETURN jsonb_build_object(
            'success', false,
            'code', 'VIP_ACQUISITION_LIMIT_REACHED',
            'message', 'Vos 10 acquisitions incluses pour ce mois sont épuisées. Vous pouvez acheter ce document à l''acte (200 FCFA) ou renouveler votre Pass VIP (1 000 FCFA).',
            'acquisitions_restantes', 0
        );
    END IF;

    IF NOT v_has_existing_item THEN
        SELECT COUNT(*) INTO v_library_count FROM public.user_library_items WHERE user_id = v_uid;
        IF v_library_count >= v_profile.library_quota_limit THEN
            RETURN jsonb_build_object(
                'success', false,
                'code', 'LIBRARY_QUOTA_REACHED',
                'message', format('Votre bibliothèque est pleine (%s / %s documents). Étendez votre capacité (+21 documents pour 1 500 FCFA) ou libérez une place.', v_library_count, v_profile.library_quota_limit),
                'library_count', v_library_count,
                'library_quota_limit', v_profile.library_quota_limit,
                'propose_extension', true
            );
        END IF;
    END IF;

    IF NOT v_has_existing_item THEN
        INSERT INTO public.user_library_items (user_id, document_id, library_type, source_type, abonnement_id, expires_at, montant_paye)
        VALUES (v_uid, p_document_id, 'vip', 'vip_acquisition', v_abo.id, v_abo.date_fin, 0.00);
    ELSE
        UPDATE public.user_library_items
        SET abonnement_id = v_abo.id, expires_at = v_abo.date_fin, updated_at = now()
        WHERE id = v_existing_item.id;
    END IF;

    UPDATE public.abonnements_etudiants
    SET acquisitions_utilisees = v_quota_used + 1,
        documents_debloques_ids = CASE
          WHEN NOT (p_document_id = ANY(COALESCE(documents_debloques_ids, '{}'::uuid[])))
          THEN array_append(COALESCE(documents_debloques_ids, '{}'::uuid[]), p_document_id)
          ELSE documents_debloques_ids
        END,
        updated_at = now()
    WHERE id = v_abo.id;

    BEGIN
        PERFORM set_config('cauzon.trusted_rpc', 'on', true);
        UPDATE public.documents SET downloads_count = downloads_count + 1 WHERE id = p_document_id;
        PERFORM set_config('cauzon.trusted_rpc', 'off', true);
    EXCEPTION WHEN OTHERS THEN
        PERFORM set_config('cauzon.trusted_rpc', 'off', true);
        RAISE;
    END;

    -- Rémunération posteur STRICTEMENT UNIQUE (+50 FCFA) par couple (user_id, document_id)
    IF v_doc.author_id IS NOT NULL AND v_doc.nature_publication = 'commercial' THEN
        SELECT EXISTS (
            SELECT 1 FROM public.ledger_transactions
            WHERE user_id = v_uid
              AND document_id = p_document_id
              AND posteur_id = v_doc.author_id
              AND part_posteur > 0
              AND statut = 'complete'
        ) INTO v_deja_paye_posteur;

        IF NOT v_deja_paye_posteur THEN
            v_ledger_key := 'posteur_unique:' || v_uid::text || ':' || p_document_id::text;
            v_gain_posteur := 50.00;
            INSERT INTO public.posteurs_wallets (user_id, est_posteur_actif, solde_retirable, cumul_gains_historique, total_acquisitions_recues)
            VALUES (v_doc.author_id, true, 50.00, 50.00, 1)
            ON CONFLICT (user_id) DO UPDATE SET
                solde_retirable = public.posteurs_wallets.solde_retirable + 50.00,
                cumul_gains_historique = public.posteurs_wallets.cumul_gains_historique + 50.00,
                total_acquisitions_recues = public.posteurs_wallets.total_acquisitions_recues + 1,
                updated_at = now();

            INSERT INTO public.ledger_transactions (
                idempotency_key, type_operation, user_id, posteur_id, document_id,
                montant_brut, part_posteur, part_cauzon_brute, frais_passerelle_estimes, part_cauzon_nette, statut, metadata
            ) VALUES (
                v_ledger_key, 'part_posteur_vip', v_uid, v_doc.author_id, p_document_id,
                0.00, 50.00, 0.00, 0.00, -50.00, 'complete',
                jsonb_build_object('abonnement_id', v_abo.id, 'document_titre', v_doc.titre, 'nature_publication', v_doc.nature_publication)
            )
            ON CONFLICT (idempotency_key) DO NOTHING;
        END IF;
    ELSIF v_doc.author_id IS NOT NULL AND v_doc.nature_publication = 'benevole' AND NOT v_has_existing_item THEN
        UPDATE public.posteurs_wallets SET total_acquisitions_recues = total_acquisitions_recues + 1, updated_at = now() WHERE user_id = v_doc.author_id;
    END IF;

    RETURN jsonb_build_object(
        'success', true,
        'message', 'Document ajouté à votre bibliothèque VIP. Consultable avec ou sans connexion.',
        'library_type', 'vip',
        'expires_at', v_abo.date_fin,
        'acquisitions_restantes', GREATEST(0, v_quota_limit - (v_quota_used + 1)),
        'part_posteur_creditee', v_gain_posteur
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.acquerir_document_vip(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.acquerir_document_vip(UUID) TO authenticated, service_role;

-- ==============================================================================
-- 3. RPC generer_lien_partage : correction pgcrypto (`search_path = public, extensions`)
-- ==============================================================================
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
    v_token TEXT;
    v_link_id UUID;
    v_revoked_count INT := 0;
BEGIN
    IF v_uid IS NULL THEN
        RETURN jsonb_build_object(
            'success', false,
            'code', 'UNAUTHENTICATED',
            'message', 'Vous devez être connecté à cauZon pour partager un document.'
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

    -- 2. Générer un token URL-safe cryptographiquement aléatoire (32 caractères)
    --    `gen_random_bytes` est résolu via `search_path = public, extensions` (pgcrypto)
    v_token := replace(replace(replace(encode(gen_random_bytes(24), 'base64'), '+', '-'), '/', '_'), '=', '');

    INSERT INTO public.document_share_links (user_id, document_id, token, is_active)
    VALUES (v_uid, p_document_id, v_token, true)
    RETURNING id INTO v_link_id;

    RETURN jsonb_build_object(
        'success', true,
        'link_id', v_link_id,
        'token', v_token,
        'document_id', p_document_id,
        'share_path', '/share/' || v_token,
        'rotated_previous', (v_revoked_count > 0),
        'message', CASE
            WHEN v_revoked_count > 0 THEN 'Nouveau lien généré ! L''ancien lien pour ce document a été révoqué.'
            ELSE 'Lien de partage unique généré avec succès.'
        END
    );
END;
$$;

REVOKE ALL ON FUNCTION public.generer_lien_partage(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.generer_lien_partage(UUID) TO authenticated, service_role;

-- ==============================================================================
-- 4. RPC resoudre_lien_partage : payload complet (`success` + `valid` + champs PDF/R2)
-- ==============================================================================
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
    WHERE l.token = v_token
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
                WHEN v_reason = 'TOKEN_REVOKED' THEN 'Ce lien de partage a été remplacé par un nouveau lien.'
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

-- ==============================================================================
-- 5. RPC traiter_paiement_feexpay_valide : `reference_externe` unique par document
--    lors d'un achat groupé (`achat_lot`), tout en conservant le lien parent
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.traiter_paiement_feexpay_valide(
    p_idempotency_key text,
    p_feexpay_reference text,
    p_user_id uuid,
    p_type_operation text,
    p_montant numeric,
    p_document_id uuid DEFAULT NULL::uuid,
    p_operateur text DEFAULT 'MOBILE_MONEY'::text,
    p_metadata jsonb DEFAULT '{}'::jsonb
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_tx_existante RECORD;
    v_doc RECORD;
    v_frais NUMERIC(12,2);
    v_part_posteur NUMERIC(12,2) := 0.00;
    v_deja_paye_posteur BOOLEAN := false;
    v_prev_abo RECORD;
    v_had_prev_abo BOOLEAN := false;
    v_date_fin TIMESTAMPTZ;
    v_abo_id UUID;
    v_nouveau_quota_docs INT;
    v_nouveau_quota_mo NUMERIC(10,2);
    v_existing_item RECORD;
    v_has_existing_item BOOLEAN := false;
    v_doc_ids UUID[];
    v_doc_id UUID;
    v_unit_amount NUMERIC(12,2);
    v_unit_frais NUMERIC(12,2);
    v_purchased_ids UUID[] := '{}';
    v_notifications JSONB := '[]'::jsonb;
    v_lot_count INT := 0;
    v_lot_index INT := 0;
    v_ref_clean TEXT := NULLIF(trim(COALESCE(p_feexpay_reference, '')), '');
    v_doc_ref_externe TEXT;
BEGIN
    IF p_idempotency_key IS NULL OR trim(p_idempotency_key) = '' THEN
        RETURN jsonb_build_object('success', false, 'code', 'INVALID_IDEMPOTENCY_KEY', 'message', 'Référence de paiement invalide.');
    END IF;
    IF p_user_id IS NULL THEN
        RETURN jsonb_build_object('success', false, 'code', 'MISSING_USER', 'message', 'Compte utilisateur manquant.');
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext(p_idempotency_key));

    SELECT * INTO v_tx_existante FROM public.ledger_transactions WHERE idempotency_key = p_idempotency_key;
    IF FOUND AND v_tx_existante.statut = 'complete' THEN
        RETURN jsonb_build_object('success', true, 'already_processed', true, 'ledger_id', v_tx_existante.id, 'message', 'Paiement déjà confirmé.');
    END IF;

    -- Idempotence dédiée à achat_lot (clés préfixées par p_idempotency_key ou v_ref_clean)
    IF p_type_operation = 'achat_lot' AND EXISTS (
        SELECT 1 FROM public.ledger_transactions
        WHERE (
            idempotency_key LIKE (p_idempotency_key || ':%')
            OR (v_ref_clean IS NOT NULL AND reference_externe LIKE (v_ref_clean || ':%'))
        )
          AND statut = 'complete'
    ) THEN
        RETURN jsonb_build_object('success', true, 'already_processed', true, 'type_operation', 'achat_lot', 'message', 'Paiement groupé déjà confirmé.');
    END IF;

    v_frais := ROUND(COALESCE(p_montant, 0) * 0.02, 2);

    UPDATE public.payment_intents
    SET statut = 'succeeded',
        feexpay_reference = COALESCE(v_ref_clean, feexpay_reference),
        operateur = COALESCE(p_operateur, operateur),
        updated_at = now()
    WHERE idempotency_key = p_idempotency_key;

    -- ── A. Achat unique à l'acte (200 FCFA, accès permanent à vie) ────────────
    IF p_type_operation = 'achat_acte' THEN
        IF p_document_id IS NULL THEN
            RETURN jsonb_build_object('success', false, 'code', 'MISSING_DOCUMENT', 'message', 'Document manquant.');
        END IF;

        SELECT * INTO v_doc FROM public.documents WHERE id = p_document_id FOR UPDATE;
        IF NOT FOUND THEN
            RETURN jsonb_build_object('success', false, 'code', 'DOCUMENT_NOT_FOUND', 'message', 'Document introuvable.');
        END IF;

        IF v_doc.author_id IS NOT NULL AND v_doc.author_id = p_user_id THEN
            RETURN jsonb_build_object('success', false, 'code', 'SELF_PURCHASE_FORBIDDEN', 'message', 'Auto-achat interdit.');
        END IF;

        SELECT * INTO v_existing_item
        FROM public.user_library_items
        WHERE user_id = p_user_id AND document_id = p_document_id
        FOR UPDATE;
        v_has_existing_item := FOUND;

        IF NOT v_has_existing_item THEN
            INSERT INTO public.user_library_items (user_id, document_id, library_type, source_type, expires_at, montant_paye)
            VALUES (p_user_id, p_document_id, 'permanent', 'purchase_200', NULL, COALESCE(p_montant, 200));

            BEGIN
                PERFORM set_config('cauzon.trusted_rpc', 'on', true);
                UPDATE public.documents SET downloads_count = downloads_count + 1 WHERE id = p_document_id;
                PERFORM set_config('cauzon.trusted_rpc', 'off', true);
            EXCEPTION WHEN OTHERS THEN
                PERFORM set_config('cauzon.trusted_rpc', 'off', true);
                RAISE;
            END;
        ELSE
            UPDATE public.user_library_items
            SET library_type = 'permanent',
                source_type = 'purchase_200',
                abonnement_id = NULL,
                expires_at = NULL,
                montant_paye = COALESCE(p_montant, 200),
                updated_at = now()
            WHERE id = v_existing_item.id;
        END IF;

        -- Anti-double +50 FCFA : ne jamais rémunérer deux fois le posteur pour le même (user_id, document_id)
        IF v_doc.author_id IS NOT NULL AND v_doc.nature_publication = 'commercial' THEN
            SELECT EXISTS (
                SELECT 1 FROM public.ledger_transactions
                WHERE user_id = p_user_id
                  AND document_id = p_document_id
                  AND posteur_id = v_doc.author_id
                  AND part_posteur > 0
                  AND statut = 'complete'
            ) INTO v_deja_paye_posteur;

            IF NOT v_deja_paye_posteur THEN
                v_part_posteur := 50.00;
                INSERT INTO public.posteurs_wallets (user_id, est_posteur_actif, solde_retirable, cumul_gains_historique, total_acquisitions_recues)
                VALUES (v_doc.author_id, true, 50.00, 50.00, 1)
                ON CONFLICT (user_id) DO UPDATE SET
                    solde_retirable = public.posteurs_wallets.solde_retirable + 50.00,
                    cumul_gains_historique = public.posteurs_wallets.cumul_gains_historique + 50.00,
                    total_acquisitions_recues = public.posteurs_wallets.total_acquisitions_recues + 1,
                    updated_at = now();
            END IF;
        ELSIF v_doc.author_id IS NOT NULL AND v_doc.nature_publication = 'benevole' AND NOT v_has_existing_item THEN
            UPDATE public.posteurs_wallets SET total_acquisitions_recues = total_acquisitions_recues + 1, updated_at = now() WHERE user_id = v_doc.author_id;
        END IF;

        INSERT INTO public.ledger_transactions (
            idempotency_key, reference_externe, type_operation, user_id, posteur_id, document_id,
            montant_brut, part_posteur, part_cauzon_brute, frais_passerelle_estimes, part_cauzon_nette, statut, metadata
        ) VALUES (
            p_idempotency_key, v_ref_clean, 'achat_acte', p_user_id, v_doc.author_id, p_document_id,
            COALESCE(p_montant, 200), v_part_posteur, COALESCE(p_montant, 200) - v_part_posteur, v_frais,
            COALESCE(p_montant, 200) - v_part_posteur - v_frais,
            'complete',
            p_metadata || jsonb_build_object(
                'document_titre', v_doc.titre,
                'nature_publication', v_doc.nature_publication,
                'operateur', p_operateur,
                'posteur_deja_remunere_via_vip', v_deja_paye_posteur
            )
        );

        RETURN jsonb_build_object(
            'success', true,
            'type_operation', 'achat_acte',
            'document_id', p_document_id,
            'posteur_id', v_doc.author_id,
            'nature_publication', v_doc.nature_publication,
            'part_posteur', v_part_posteur,
            'document_titre', v_doc.titre
        );

    -- ── B. Achat groupé à l'acte (N x 200 FCFA, accès permanent à vie) ────────
    ELSIF p_type_operation = 'achat_lot' THEN
        SELECT pi.document_ids INTO v_doc_ids
        FROM public.payment_intents pi
        WHERE pi.idempotency_key = p_idempotency_key
        LIMIT 1;

        IF (v_doc_ids IS NULL OR array_length(v_doc_ids, 1) IS NULL) AND (p_metadata ? 'document_ids') THEN
            SELECT ARRAY(SELECT (elem)::uuid FROM jsonb_array_elements_text(p_metadata -> 'document_ids') AS elem)
            INTO v_doc_ids;
        END IF;

        IF v_doc_ids IS NULL OR array_length(v_doc_ids, 1) IS NULL THEN
            RETURN jsonb_build_object('success', false, 'code', 'MISSING_DOCUMENTS', 'message', 'Aucun document dans le lot.');
        END IF;

        -- Dédupliquer tout en garantissant l'unicité stricte de chaque document dans le lot
        SELECT ARRAY(SELECT DISTINCT unnest(v_doc_ids)) INTO v_doc_ids;
        v_lot_count := GREATEST(1, array_length(v_doc_ids, 1));
        v_unit_amount := ROUND(COALESCE(p_montant, v_lot_count * 200) / v_lot_count, 2);
        v_unit_frais := ROUND(v_unit_amount * 0.02, 2);
        v_lot_index := 0;

        FOREACH v_doc_id IN ARRAY v_doc_ids LOOP
            SELECT * INTO v_doc FROM public.documents WHERE id = v_doc_id FOR UPDATE;
            IF NOT FOUND THEN CONTINUE; END IF;
            IF v_doc.author_id IS NOT NULL AND v_doc.author_id = p_user_id THEN CONTINUE; END IF;

            SELECT * INTO v_existing_item
            FROM public.user_library_items
            WHERE user_id = p_user_id AND document_id = v_doc_id
            FOR UPDATE;
            v_has_existing_item := FOUND;

            IF v_has_existing_item AND v_existing_item.library_type = 'permanent' THEN
                CONTINUE;
            END IF;

            v_lot_index := v_lot_index + 1;

            IF NOT v_has_existing_item THEN
                INSERT INTO public.user_library_items (user_id, document_id, library_type, source_type, expires_at, montant_paye)
                VALUES (p_user_id, v_doc_id, 'permanent', 'purchase_200', NULL, v_unit_amount);

                BEGIN
                    PERFORM set_config('cauzon.trusted_rpc', 'on', true);
                    UPDATE public.documents SET downloads_count = downloads_count + 1 WHERE id = v_doc_id;
                    PERFORM set_config('cauzon.trusted_rpc', 'off', true);
                EXCEPTION WHEN OTHERS THEN
                    PERFORM set_config('cauzon.trusted_rpc', 'off', true);
                    RAISE;
                END;
            ELSE
                UPDATE public.user_library_items
                SET library_type = 'permanent',
                    source_type = 'purchase_200',
                    abonnement_id = NULL,
                    expires_at = NULL,
                    montant_paye = v_unit_amount,
                    updated_at = now()
                WHERE id = v_existing_item.id;
            END IF;

            v_part_posteur := 0.00;
            v_deja_paye_posteur := false;

            IF v_doc.author_id IS NOT NULL AND v_doc.nature_publication = 'commercial' THEN
                SELECT EXISTS (
                    SELECT 1 FROM public.ledger_transactions
                    WHERE user_id = p_user_id
                      AND document_id = v_doc_id
                      AND posteur_id = v_doc.author_id
                      AND part_posteur > 0
                      AND statut = 'complete'
                ) INTO v_deja_paye_posteur;

                IF NOT v_deja_paye_posteur THEN
                    v_part_posteur := 50.00;
                    INSERT INTO public.posteurs_wallets (user_id, est_posteur_actif, solde_retirable, cumul_gains_historique, total_acquisitions_recues)
                    VALUES (v_doc.author_id, true, 50.00, 50.00, 1)
                    ON CONFLICT (user_id) DO UPDATE SET
                        solde_retirable = public.posteurs_wallets.solde_retirable + 50.00,
                        cumul_gains_historique = public.posteurs_wallets.cumul_gains_historique + 50.00,
                        total_acquisitions_recues = public.posteurs_wallets.total_acquisitions_recues + 1,
                        updated_at = now();

                    v_notifications := v_notifications || jsonb_build_array(jsonb_build_object(
                        'posteur_id', v_doc.author_id,
                        'document_id', v_doc_id,
                        'document_titre', v_doc.titre,
                        'part_posteur', v_part_posteur
                    ));
                END IF;
            ELSIF v_doc.author_id IS NOT NULL AND v_doc.nature_publication = 'benevole' AND NOT v_has_existing_item THEN
                UPDATE public.posteurs_wallets SET total_acquisitions_recues = total_acquisitions_recues + 1, updated_at = now() WHERE user_id = v_doc.author_id;
            END IF;

            -- Référence externe strictement unique par document du lot tout en conservant le préfixe parent
            v_doc_ref_externe := CASE
                WHEN v_ref_clean IS NOT NULL THEN v_ref_clean || ':' || v_doc_id::text
                ELSE NULL
            END;

            INSERT INTO public.ledger_transactions (
                idempotency_key, reference_externe, type_operation, user_id, posteur_id, document_id,
                montant_brut, part_posteur, part_cauzon_brute, frais_passerelle_estimes, part_cauzon_nette, statut, metadata
            ) VALUES (
                p_idempotency_key || ':' || v_doc_id::text,
                v_doc_ref_externe,
                'achat_acte',
                p_user_id,
                v_doc.author_id,
                v_doc_id,
                v_unit_amount,
                v_part_posteur,
                v_unit_amount - v_part_posteur,
                v_unit_frais,
                v_unit_amount - v_part_posteur - v_unit_frais,
                'complete',
                p_metadata || jsonb_build_object(
                    'achat_groupe', true,
                    'lot_parent_key', p_idempotency_key,
                    'lot_reference_externe', v_ref_clean,
                    'lot_index', v_lot_index,
                    'lot_total', v_lot_count,
                    'lot_montant_total', COALESCE(p_montant, v_lot_count * 200),
                    'document_titre', v_doc.titre,
                    'nature_publication', v_doc.nature_publication,
                    'operateur', p_operateur,
                    'posteur_deja_remunere_via_vip', v_deja_paye_posteur
                )
            )
            ON CONFLICT (idempotency_key) DO NOTHING;

            v_purchased_ids := array_append(v_purchased_ids, v_doc_id);
        END LOOP;

        RETURN jsonb_build_object(
            'success', true,
            'type_operation', 'achat_lot',
            'lot_reference_externe', v_ref_clean,
            'purchased_count', COALESCE(array_length(v_purchased_ids, 1), 0),
            'purchased_ids', v_purchased_ids,
            'poster_notifications', v_notifications
        );

    -- ── C. Pass VIP (1 000 FCFA / mois · renouvellement cumulatif + prolongation docs VIP) ──
    ELSIF p_type_operation = 'abonnement_vip' THEN
        SELECT * INTO v_prev_abo
        FROM public.abonnements_etudiants
        WHERE user_id = p_user_id AND statut = 'actif' AND date_fin > now()
        ORDER BY date_fin DESC LIMIT 1 FOR UPDATE;
        v_had_prev_abo := FOUND;

        v_date_fin := GREATEST(now(), CASE WHEN v_had_prev_abo THEN v_prev_abo.date_fin ELSE now() END) + interval '30 days';

        UPDATE public.abonnements_etudiants
        SET statut = 'expire', updated_at = now()
        WHERE user_id = p_user_id AND statut = 'actif';

        INSERT INTO public.abonnements_etudiants (
            user_id, formule, montant_paye, date_debut, date_fin,
            quota_documents_autorises, acquisitions_utilisees, documents_debloques_ids, statut, reference_paiement_feexpay
        ) VALUES (
            p_user_id, 'mensuel_1000', COALESCE(p_montant, 1000), now(), v_date_fin,
            10, 0, '{}', 'actif', v_ref_clean
        )
        RETURNING id INTO v_abo_id;

        -- Prolonge automatiquement tous les documents VIP déjà présents dans la bibliothèque VIP
        UPDATE public.user_library_items
        SET abonnement_id = v_abo_id,
            expires_at = v_date_fin,
            updated_at = now()
        WHERE user_id = p_user_id
          AND library_type = 'vip';

        INSERT INTO public.ledger_transactions (
            idempotency_key, reference_externe, type_operation, user_id,
            montant_brut, part_posteur, part_cauzon_brute, frais_passerelle_estimes, part_cauzon_nette, statut, metadata
        ) VALUES (
            p_idempotency_key, v_ref_clean, 'abonnement_vip', p_user_id,
            COALESCE(p_montant, 1000), 0.00, COALESCE(p_montant, 1000), v_frais, COALESCE(p_montant, 1000) - v_frais,
            'complete',
            p_metadata || jsonb_build_object(
                'abonnement_id', v_abo_id,
                'date_fin', v_date_fin,
                'operateur', p_operateur,
                'cumul_jours_restants', v_had_prev_abo
            )
        );

        RETURN jsonb_build_object(
            'success', true,
            'type_operation', 'abonnement_vip',
            'abonnement_id', v_abo_id,
            'date_fin', v_date_fin,
            'quota_acquisitions', 10
        );

    -- ── D. Extension Bibliothèque (+21 documents, 1 500 FCFA) ─────────────────
    ELSIF p_type_operation = 'extension_lambda' THEN
        UPDATE public.profiles
        SET library_quota_limit = library_quota_limit + 21, updated_at = now()
        WHERE id = p_user_id
        RETURNING library_quota_limit INTO v_nouveau_quota_docs;

        INSERT INTO public.ledger_transactions (
            idempotency_key, reference_externe, type_operation, user_id,
            montant_brut, part_posteur, part_cauzon_brute, frais_passerelle_estimes, part_cauzon_nette, statut, metadata
        ) VALUES (
            p_idempotency_key, v_ref_clean, 'extension_lambda', p_user_id,
            COALESCE(p_montant, 1500), 0.00, COALESCE(p_montant, 1500), v_frais, COALESCE(p_montant, 1500) - v_frais,
            'complete',
            p_metadata || jsonb_build_object('nouveau_quota_documents', v_nouveau_quota_docs, 'operateur', p_operateur)
        );

        RETURN jsonb_build_object('success', true, 'type_operation', 'extension_lambda', 'nouveau_quota_documents', v_nouveau_quota_docs);

    -- ── E. Extension Espace Posteur (+400 Mo, 1 500 FCFA, alerte à -20 Mo) ────
    ELSIF p_type_operation = 'extension_posteur' THEN
        UPDATE public.posteurs_wallets
        SET quota_stockage_mo = quota_stockage_mo + 400.00,
            seuil_alerte_stockage_mo = (quota_stockage_mo + 400.00) - 20.00,
            updated_at = now()
        WHERE user_id = p_user_id
        RETURNING quota_stockage_mo INTO v_nouveau_quota_mo;

        IF NOT FOUND THEN
            RETURN jsonb_build_object('success', false, 'code', 'WALLET_NOT_FOUND', 'message', 'Espace posteur introuvable.');
        END IF;

        INSERT INTO public.ledger_transactions (
            idempotency_key, reference_externe, type_operation, user_id, posteur_id,
            montant_brut, part_posteur, part_cauzon_brute, frais_passerelle_estimes, part_cauzon_nette, statut, metadata
        ) VALUES (
            p_idempotency_key, v_ref_clean, 'extension_posteur', p_user_id, p_user_id,
            COALESCE(p_montant, 1500), 0.00, COALESCE(p_montant, 1500), v_frais, COALESCE(p_montant, 1500) - v_frais,
            'complete',
            p_metadata || jsonb_build_object('nouveau_quota_mo', v_nouveau_quota_mo, 'operateur', p_operateur)
        );

        RETURN jsonb_build_object('success', true, 'type_operation', 'extension_posteur', 'nouveau_quota_mo', v_nouveau_quota_mo);
    ELSE
        RETURN jsonb_build_object('success', false, 'code', 'UNKNOWN_OPERATION', 'message', 'Opération non reconnue.');
    END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public.traiter_paiement_feexpay_valide(TEXT, TEXT, UUID, TEXT, NUMERIC, UUID, TEXT, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.traiter_paiement_feexpay_valide(TEXT, TEXT, UUID, TEXT, NUMERIC, UUID, TEXT, JSONB) TO service_role;

NOTIFY pgrst, 'reload schema';

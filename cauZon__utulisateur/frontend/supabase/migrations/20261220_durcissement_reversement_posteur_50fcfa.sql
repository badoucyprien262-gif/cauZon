-- ==============================================================================
-- 💰 cauZon — Durcissement atomique du reversement +50 FCFA au posteur original
-- Projet Supabase : wdipnxewpmhdksrlisix
-- Date : 2026-12-20
--
-- Garanties FinTech consolidées (Cas A Achat direct + Cas B Acquisition VIP) :
--   1. Verrou transactionnel `pg_advisory_xact_lock` par couple (user_id, document_id)
--      et (user_id, result_entry_id) pour supprimer toute condition de course entre
--      `traiter_paiement_feexpay_valide`, `acquerir_document_vip` et `acquerir_resultat_examen_vip`.
--   2. Ordre strict LEDGER AVANT WALLET : insertion `ledger_transactions` avec
--      `ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`, puis crédit +50 FCFA
--      dans `posteurs_wallets` UNIQUEMENT si la ligne ledger a effectivement été insérée.
--   3. Index uniques partiels garants de l'unicité (+50 FCFA exactement une fois par
--      couple (user_id, document_id) ou (user_id, result_entry_id)).
--   4. Alignement comptable VIP : `part_cauzon_brute = -50.00` et `part_cauzon_nette = -50.00`
--      sur `part_posteur_vip` (financé par le pool `abonnement_vip` de 1 000 FCFA).
--   5. Historique financier posteur (`get_historique_financier_posteur`) :
--      - filtre strict `statut = 'complete'` (exclut les anciens crédits tests `valide`),
--      - inclut `achat_acte`, `part_posteur_vip`, `achat_resultat_examen`, `vip_resultat_examen`,
--      - aligne `retrait_autorise` / `couleur_solde` / `manque_pour_retrait` sur le seuil
--        réel 5 000 FCFA net + 1,5 % frais estimés (5 075 FCFA).
-- ==============================================================================

-- 1. Index uniques partiels (garantie base de données contre tout double crédit posteur)
CREATE UNIQUE INDEX IF NOT EXISTS uq_ledger_poster_credit_once_per_user_doc
ON public.ledger_transactions (user_id, document_id)
WHERE document_id IS NOT NULL
  AND part_posteur > 0
  AND statut = 'complete';

CREATE UNIQUE INDEX IF NOT EXISTS uq_ledger_poster_credit_once_per_user_result_entry
ON public.ledger_transactions (user_id, (metadata ->> 'result_entry_id'))
WHERE (metadata ? 'result_entry_id')
  AND part_posteur > 0
  AND statut = 'complete';

-- 2. Cas B : Acquisition VIP Option A (`acquerir_document_vip`) — +50 FCFA atomique & idempotent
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
    v_inserted_ledger_id UUID := NULL;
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
    IF v_profile.is_banned IS TRUE AND (v_profile.banned_until IS NULL OR v_profile.banned_until > now()) THEN
        RETURN jsonb_build_object('success', false, 'code', 'ACCOUNT_BANNED', 'message', 'Votre compte est actuellement suspendu.');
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
                'acquisitions_restantes', GREATEST(0, v_quota_limit - v_quota_used),
                'part_posteur_creditee', 0.00
            );
        END IF;
        IF v_existing_item.expires_at IS NOT NULL AND v_existing_item.expires_at > now() THEN
            RETURN jsonb_build_object(
                'success', true,
                'already_owned', true,
                'library_type', 'vip',
                'message', 'Ce document est déjà actif dans votre bibliothèque VIP.',
                'acquisitions_restantes', GREATEST(0, v_quota_limit - v_quota_used),
                'part_posteur_creditee', 0.00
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
    -- Verrou transactionnel dédié + insertion ledger AVANT crédit portefeuille.
    IF v_doc.author_id IS NOT NULL AND v_doc.nature_publication = 'commercial' THEN
        PERFORM pg_advisory_xact_lock(hashtext('poster_credit:' || v_uid::text || ':' || p_document_id::text));

        SELECT EXISTS (
            SELECT 1 FROM public.ledger_transactions
            WHERE user_id = v_uid
              AND document_id = p_document_id
              AND part_posteur > 0
              AND statut = 'complete'
        ) INTO v_deja_paye_posteur;

        IF NOT v_deja_paye_posteur THEN
            v_ledger_key := 'posteur_unique:' || v_uid::text || ':' || p_document_id::text;

            INSERT INTO public.ledger_transactions (
                idempotency_key, type_operation, user_id, posteur_id, document_id,
                montant_brut, part_posteur, part_cauzon_brute, frais_passerelle_estimes, part_cauzon_nette, statut, metadata
            ) VALUES (
                v_ledger_key, 'part_posteur_vip', v_uid, v_doc.author_id, p_document_id,
                0.00, 50.00, -50.00, 0.00, -50.00, 'complete',
                jsonb_build_object(
                    'abonnement_id', v_abo.id,
                    'document_titre', v_doc.titre,
                    'nature_publication', v_doc.nature_publication,
                    'source_financement', 'abonnement_vip'
                )
            )
            ON CONFLICT (idempotency_key) DO NOTHING
            RETURNING id INTO v_inserted_ledger_id;

            IF v_inserted_ledger_id IS NOT NULL THEN
                v_gain_posteur := 50.00;
                INSERT INTO public.posteurs_wallets (user_id, est_posteur_actif, solde_retirable, cumul_gains_historique, total_acquisitions_recues)
                VALUES (v_doc.author_id, true, 50.00, 50.00, 1)
                ON CONFLICT (user_id) DO UPDATE SET
                    solde_retirable = public.posteurs_wallets.solde_retirable + 50.00,
                    cumul_gains_historique = public.posteurs_wallets.cumul_gains_historique + 50.00,
                    total_acquisitions_recues = public.posteurs_wallets.total_acquisitions_recues + 1,
                    updated_at = now();
            END IF;
        END IF;
    ELSIF v_doc.author_id IS NOT NULL AND v_doc.nature_publication = 'benevole' AND NOT v_has_existing_item THEN
        UPDATE public.posteurs_wallets
        SET total_acquisitions_recues = total_acquisitions_recues + 1, updated_at = now()
        WHERE user_id = v_doc.author_id;
    END IF;

    RETURN jsonb_build_object(
        'success', true,
        'message', 'Document ajouté à votre bibliothèque VIP. Consultable avec ou sans connexion.',
        'library_type', 'vip',
        'expires_at', v_abo.date_fin,
        'acquisitions_restantes', GREATEST(0, v_quota_limit - (v_quota_used + 1)),
        'part_posteur_creditee', v_gain_posteur,
        'posteur_id', v_doc.author_id,
        'document_titre', v_doc.titre,
        'nature_publication', v_doc.nature_publication,
        'ledger_id', v_inserted_ledger_id
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.acquerir_document_vip(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.acquerir_document_vip(uuid) TO authenticated, service_role;


-- 3. Cas B-bis : Acquisition VIP Résultat d'Examen (`acquerir_resultat_examen_vip`) — Ledger-first atomique
CREATE OR REPLACE FUNCTION public.acquerir_resultat_examen_vip(p_entry_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_uid UUID := auth.uid();
    v_profile RECORD;
    v_abo RECORD;
    v_row RECORD;
    v_existing RECORD;
    v_quota_limit INT;
    v_quota_used INT;
    v_part_posteur NUMERIC(12,2) := 0.00;
    v_deja_paye_posteur BOOLEAN := false;
    v_ledger_key TEXT;
    v_inserted_ledger_id UUID := NULL;
BEGIN
    IF v_uid IS NULL THEN
        RETURN jsonb_build_object('success', false, 'code', 'UNAUTHENTICATED', 'message', 'Connectez-vous avec votre compte Google pour acquérir ce résultat.');
    END IF;

    SELECT * INTO v_profile FROM public.profiles WHERE id = v_uid FOR UPDATE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'code', 'PROFILE_NOT_FOUND', 'message', 'Profil introuvable. Reconnectez-vous.');
    END IF;
    IF v_profile.is_banned AND (v_profile.banned_until IS NULL OR v_profile.banned_until > now()) THEN
        RETURN jsonb_build_object('success', false, 'code', 'ACCOUNT_BANNED', 'message', 'Votre compte est actuellement suspendu.');
    END IF;

    SELECT e.*, b.author_id, b.titre, b.est_gratuit, b.prix_fcfa, b.nature_publication, b.status AS batch_status, b.activates_at, b.expires_at
    INTO v_row
    FROM public.exam_result_entries e
    JOIN public.exam_result_batches b ON b.id = e.batch_id
    WHERE e.id = p_entry_id
    FOR UPDATE OF b;

    IF NOT FOUND OR v_row.batch_status <> 'active' OR v_row.expires_at <= now() THEN
        RETURN jsonb_build_object('success', false, 'code', 'RESULT_EXPIRED', 'message', 'Ce résultat temporaire a expiré ou n''est plus disponible.');
    END IF;

    IF v_row.activates_at > now() THEN
        RETURN jsonb_build_object(
            'success', false,
            'code', 'RESULT_NOT_YET_ACTIVE',
            'activates_at', v_row.activates_at,
            'message', 'Ce résultat est programmé et n''est pas encore ouvert à la consultation.'
        );
    END IF;

    IF v_row.est_gratuit OR v_row.author_id = v_uid THEN
        RETURN jsonb_build_object('success', true, 'already_unlocked', true, 'message', 'Ce résultat est accessible librement.');
    END IF;

    SELECT * INTO v_existing
    FROM public.exam_result_accesses
    WHERE user_id = v_uid AND entry_id = p_entry_id
    FOR UPDATE;

    IF FOUND THEN
        UPDATE public.exam_result_accesses SET downloaded_at = NULL, updated_at = now() WHERE id = v_existing.id;
        RETURN jsonb_build_object('success', true, 'already_unlocked', true, 'message', 'Ce résultat est déjà débloqué pour votre compte.');
    END IF;

    SELECT * INTO v_abo
    FROM public.abonnements_etudiants
    WHERE user_id = v_uid AND statut = 'actif' AND date_fin > now()
    ORDER BY date_fin DESC
    LIMIT 1
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'code', 'NO_ACTIVE_VIP', 'message', 'Un Pass VIP actif est requis pour cette acquisition.');
    END IF;

    v_quota_limit := GREATEST(0, COALESCE(v_abo.quota_documents_autorises, 10));
    v_quota_used := GREATEST(0, COALESCE(v_abo.acquisitions_utilisees, 0));

    IF v_quota_used >= v_quota_limit THEN
        RETURN jsonb_build_object(
            'success', false,
            'code', 'VIP_ACQUISITION_LIMIT_REACHED',
            'acquisitions_restantes', 0,
            'message', 'Vos 10 acquisitions VIP du mois sont épuisées. Vous pouvez acheter ce résultat pour 200 FCFA.'
        );
    END IF;

    UPDATE public.abonnements_etudiants
    SET acquisitions_utilisees = v_quota_used + 1,
        updated_at = now()
    WHERE id = v_abo.id;

    INSERT INTO public.exam_result_accesses (user_id, batch_id, entry_id, access_mode)
    VALUES (v_uid, v_row.batch_id, p_entry_id, 'vip');

    PERFORM pg_advisory_xact_lock(hashtext('poster_credit_res:' || v_uid::text || ':' || p_entry_id::text));

    IF v_row.author_id IS NOT NULL AND v_row.author_id <> v_uid AND v_row.nature_publication = 'commercial' THEN
        SELECT EXISTS (
            SELECT 1 FROM public.ledger_transactions
            WHERE user_id = v_uid
              AND (metadata ->> 'result_entry_id') = p_entry_id::text
              AND part_posteur > 0
              AND statut = 'complete'
        ) INTO v_deja_paye_posteur;

        IF NOT v_deja_paye_posteur THEN
            v_part_posteur := 50.00;
        END IF;
    END IF;

    v_ledger_key := 'VIP_RES_' || v_uid::text || '_' || p_entry_id::text;
    INSERT INTO public.ledger_transactions (
        idempotency_key, type_operation, user_id, posteur_id, document_id,
        montant_brut, part_posteur, part_cauzon_brute, frais_passerelle_estimes, part_cauzon_nette, statut, metadata
    ) VALUES (
        v_ledger_key, 'vip_resultat_examen', v_uid, v_row.author_id, NULL,
        0.00, v_part_posteur, -v_part_posteur, 0.00, -v_part_posteur, 'complete',
        jsonb_build_object(
            'result_entry_id', p_entry_id,
            'result_batch_id', v_row.batch_id,
            'document_titre', 'Résultat : ' || v_row.titre,
            'nature_publication', v_row.nature_publication,
            'abonnement_id', v_abo.id,
            'source_financement', 'abonnement_vip'
        )
    )
    ON CONFLICT (idempotency_key) DO NOTHING
    RETURNING id INTO v_inserted_ledger_id;

    IF v_inserted_ledger_id IS NOT NULL AND v_part_posteur > 0 AND v_row.author_id IS NOT NULL THEN
        INSERT INTO public.posteurs_wallets (user_id, est_posteur_actif, solde_retirable, cumul_gains_historique, total_acquisitions_recues)
        VALUES (v_row.author_id, true, 50.00, 50.00, 1)
        ON CONFLICT (user_id) DO UPDATE SET
            solde_retirable = public.posteurs_wallets.solde_retirable + 50.00,
            cumul_gains_historique = public.posteurs_wallets.cumul_gains_historique + 50.00,
            total_acquisitions_recues = public.posteurs_wallets.total_acquisitions_recues + 1,
            updated_at = now();
    ELSIF v_inserted_ledger_id IS NULL THEN
        v_part_posteur := 0.00;
    ELSIF v_row.author_id IS NOT NULL AND v_row.author_id <> v_uid AND v_row.nature_publication = 'benevole' THEN
        UPDATE public.posteurs_wallets
        SET total_acquisitions_recues = total_acquisitions_recues + 1, updated_at = now()
        WHERE user_id = v_row.author_id;
    END IF;

    RETURN jsonb_build_object(
        'success', true,
        'acquisitions_restantes', GREATEST(0, v_quota_limit - (v_quota_used + 1)),
        'part_posteur_creditee', v_part_posteur,
        'message', 'Résultat débloqué via votre Pass VIP. Téléchargement du PDF prêt.'
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.acquerir_resultat_examen_vip(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.acquerir_resultat_examen_vip(uuid) TO authenticated, service_role;


-- 4. Cas A : Paiement direct validé FeexPay (`traiter_paiement_feexpay_valide`) — Verrou couple + Ledger-first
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
    v_inserted_ledger_id UUID := NULL;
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
    v_result_entry_id UUID;
    v_res_row RECORD;
    v_intent_id UUID;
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

    -- ── A. Achat unique à l'acte (200 FCFA, accès permanent à vie) ────────────
    IF p_type_operation = 'achat_acte' THEN
        IF p_document_id IS NULL THEN
            RETURN jsonb_build_object('success', false, 'code', 'MISSING_DOCUMENT', 'message', 'Document manquant.');
        END IF;

        SELECT * INTO v_doc FROM public.documents WHERE id = p_document_id FOR UPDATE;
        IF NOT FOUND THEN
            UPDATE public.payment_intents
            SET statut = 'failed', updated_at = now()
            WHERE idempotency_key = p_idempotency_key;
            RETURN jsonb_build_object('success', false, 'code', 'DOCUMENT_NOT_FOUND', 'message', 'Ce document n''existe plus.');
        END IF;

        IF v_doc.author_id IS NOT NULL AND v_doc.author_id = p_user_id THEN
            UPDATE public.payment_intents
            SET statut = 'failed', updated_at = now()
            WHERE idempotency_key = p_idempotency_key;
            RETURN jsonb_build_object('success', false, 'code', 'SELF_PURCHASE_FORBIDDEN', 'message', 'Auto-achat interdit.');
        END IF;

        SELECT * INTO v_existing_item
        FROM public.user_library_items
        WHERE user_id = p_user_id AND document_id = p_document_id
        FOR UPDATE;
        v_has_existing_item := FOUND;

        IF NOT v_has_existing_item AND (v_doc.status IS DISTINCT FROM 'published' OR v_doc.deleted_at IS NOT NULL) THEN
            UPDATE public.payment_intents
            SET statut = 'failed', updated_at = now()
            WHERE idempotency_key = p_idempotency_key;
            RETURN jsonb_build_object(
                'success', false,
                'code', 'DOCUMENT_UNAVAILABLE',
                'message', 'Ce document a été retiré du catalogue et ne peut plus être acheté.'
            );
        END IF;

        UPDATE public.payment_intents
        SET statut = 'succeeded',
            feexpay_reference = COALESCE(v_ref_clean, feexpay_reference),
            operateur = COALESCE(p_operateur, operateur),
            updated_at = now()
        WHERE idempotency_key = p_idempotency_key;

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

        -- Verrou strict sur (user_id, document_id) + insertion ledger AVANT crédit portefeuille
        PERFORM pg_advisory_xact_lock(hashtext('poster_credit:' || p_user_id::text || ':' || p_document_id::text));

        IF v_doc.author_id IS NOT NULL AND v_doc.nature_publication = 'commercial' THEN
            SELECT EXISTS (
                SELECT 1 FROM public.ledger_transactions
                WHERE user_id = p_user_id
                  AND document_id = p_document_id
                  AND part_posteur > 0
                  AND statut = 'complete'
            ) INTO v_deja_paye_posteur;

            IF NOT v_deja_paye_posteur THEN
                v_part_posteur := 50.00;
            END IF;
        END IF;

        v_inserted_ledger_id := NULL;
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
        )
        ON CONFLICT (idempotency_key) DO NOTHING
        RETURNING id INTO v_inserted_ledger_id;

        IF v_inserted_ledger_id IS NOT NULL AND v_part_posteur > 0 AND v_doc.author_id IS NOT NULL THEN
            INSERT INTO public.posteurs_wallets (user_id, est_posteur_actif, solde_retirable, cumul_gains_historique, total_acquisitions_recues)
            VALUES (v_doc.author_id, true, 50.00, 50.00, 1)
            ON CONFLICT (user_id) DO UPDATE SET
                solde_retirable = public.posteurs_wallets.solde_retirable + 50.00,
                cumul_gains_historique = public.posteurs_wallets.cumul_gains_historique + 50.00,
                total_acquisitions_recues = public.posteurs_wallets.total_acquisitions_recues + 1,
                updated_at = now();
        ELSIF v_inserted_ledger_id IS NULL THEN
            v_part_posteur := 0.00;
        ELSIF v_doc.author_id IS NOT NULL AND v_doc.nature_publication = 'benevole' AND NOT v_has_existing_item THEN
            UPDATE public.posteurs_wallets
            SET total_acquisitions_recues = total_acquisitions_recues + 1, updated_at = now()
            WHERE user_id = v_doc.author_id;
        END IF;

        RETURN jsonb_build_object(
            'success', true,
            'type_operation', 'achat_acte',
            'document_id', p_document_id,
            'posteur_id', v_doc.author_id,
            'nature_publication', v_doc.nature_publication,
            'part_posteur', v_part_posteur,
            'document_titre', v_doc.titre,
            'ledger_id', v_inserted_ledger_id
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

            IF NOT v_has_existing_item AND (v_doc.status IS DISTINCT FROM 'published' OR v_doc.deleted_at IS NOT NULL) THEN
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
            v_inserted_ledger_id := NULL;

            PERFORM pg_advisory_xact_lock(hashtext('poster_credit:' || p_user_id::text || ':' || v_doc_id::text));

            IF v_doc.author_id IS NOT NULL AND v_doc.nature_publication = 'commercial' THEN
                SELECT EXISTS (
                    SELECT 1 FROM public.ledger_transactions
                    WHERE user_id = p_user_id
                      AND document_id = v_doc_id
                      AND part_posteur > 0
                      AND statut = 'complete'
                ) INTO v_deja_paye_posteur;

                IF NOT v_deja_paye_posteur THEN
                    v_part_posteur := 50.00;
                END IF;
            END IF;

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
            ON CONFLICT (idempotency_key) DO NOTHING
            RETURNING id INTO v_inserted_ledger_id;

            IF v_inserted_ledger_id IS NOT NULL AND v_part_posteur > 0 AND v_doc.author_id IS NOT NULL THEN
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
            ELSIF v_inserted_ledger_id IS NOT NULL AND v_doc.author_id IS NOT NULL AND v_doc.nature_publication = 'benevole' AND NOT v_has_existing_item THEN
                UPDATE public.posteurs_wallets
                SET total_acquisitions_recues = total_acquisitions_recues + 1, updated_at = now()
                WHERE user_id = v_doc.author_id;
            END IF;

            v_purchased_ids := array_append(v_purchased_ids, v_doc_id);
        END LOOP;

        IF COALESCE(array_length(v_purchased_ids, 1), 0) = 0 THEN
            UPDATE public.payment_intents
            SET statut = 'failed', updated_at = now()
            WHERE idempotency_key = p_idempotency_key;
            RETURN jsonb_build_object(
                'success', false,
                'code', 'DOCUMENT_UNAVAILABLE',
                'message', 'Les documents de ce lot ont été retirés du catalogue et ne peuvent plus être achetés.'
            );
        END IF;

        UPDATE public.payment_intents
        SET statut = 'succeeded',
            feexpay_reference = COALESCE(v_ref_clean, feexpay_reference),
            operateur = COALESCE(p_operateur, operateur),
            updated_at = now()
        WHERE idempotency_key = p_idempotency_key;

        RETURN jsonb_build_object(
            'success', true,
            'type_operation', 'achat_lot',
            'lot_reference_externe', v_ref_clean,
            'purchased_count', COALESCE(array_length(v_purchased_ids, 1), 0),
            'purchased_ids', v_purchased_ids,
            'poster_notifications', v_notifications
        );

    -- ── C. Pass VIP (1 000 FCFA / mois) ──────────────────────────────────────
    ELSIF p_type_operation = 'abonnement_vip' THEN
        UPDATE public.payment_intents
        SET statut = 'succeeded',
            feexpay_reference = COALESCE(v_ref_clean, feexpay_reference),
            operateur = COALESCE(p_operateur, operateur),
            updated_at = now()
        WHERE idempotency_key = p_idempotency_key;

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
        )
        ON CONFLICT (idempotency_key) DO NOTHING;

        RETURN jsonb_build_object(
            'success', true,
            'type_operation', 'abonnement_vip',
            'abonnement_id', v_abo_id,
            'date_fin', v_date_fin,
            'quota_acquisitions', 10
        );

    -- ── D. Extension Bibliothèque (+21 documents, 1 500 FCFA) ─────────────────
    ELSIF p_type_operation = 'extension_lambda' THEN
        UPDATE public.payment_intents
        SET statut = 'succeeded',
            feexpay_reference = COALESCE(v_ref_clean, feexpay_reference),
            operateur = COALESCE(p_operateur, operateur),
            updated_at = now()
        WHERE idempotency_key = p_idempotency_key;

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
        )
        ON CONFLICT (idempotency_key) DO NOTHING;

        RETURN jsonb_build_object('success', true, 'type_operation', 'extension_lambda', 'nouveau_quota_documents', v_nouveau_quota_docs);

    -- ── E. Extension Espace Posteur (+400 Mo, 1 500 FCFA) ─────────────────────
    ELSIF p_type_operation = 'extension_posteur' THEN
        UPDATE public.posteurs_wallets
        SET quota_stockage_mo = quota_stockage_mo + 400.00,
            seuil_alerte_stockage_mo = (quota_stockage_mo + 400.00) - 20.00,
            updated_at = now()
        WHERE user_id = p_user_id
        RETURNING quota_stockage_mo INTO v_nouveau_quota_mo;

        IF NOT FOUND THEN
            UPDATE public.payment_intents
            SET statut = 'failed', updated_at = now()
            WHERE idempotency_key = p_idempotency_key;
            RETURN jsonb_build_object('success', false, 'code', 'WALLET_NOT_FOUND', 'message', 'Espace posteur introuvable.');
        END IF;

        UPDATE public.payment_intents
        SET statut = 'succeeded',
            feexpay_reference = COALESCE(v_ref_clean, feexpay_reference),
            operateur = COALESCE(p_operateur, operateur),
            updated_at = now()
        WHERE idempotency_key = p_idempotency_key;

        INSERT INTO public.ledger_transactions (
            idempotency_key, reference_externe, type_operation, user_id, posteur_id,
            montant_brut, part_posteur, part_cauzon_brute, frais_passerelle_estimes, part_cauzon_nette, statut, metadata
        ) VALUES (
            p_idempotency_key, v_ref_clean, 'extension_posteur', p_user_id, p_user_id,
            COALESCE(p_montant, 1500), 0.00, COALESCE(p_montant, 1500), v_frais, COALESCE(p_montant, 1500) - v_frais,
            'complete',
            p_metadata || jsonb_build_object('nouveau_quota_mo', v_nouveau_quota_mo, 'operateur', p_operateur)
        )
        ON CONFLICT (idempotency_key) DO NOTHING;

        RETURN jsonb_build_object('success', true, 'type_operation', 'extension_posteur', 'nouveau_quota_mo', v_nouveau_quota_mo);

    -- ── F. Achat Résultat Examen Temporaire (200 FCFA, garde `activates_at`) ──
    ELSIF p_type_operation = 'achat_resultat_examen' THEN
        SELECT pi.id, pi.result_entry_id INTO v_intent_id, v_result_entry_id
        FROM public.payment_intents pi
        WHERE pi.idempotency_key = p_idempotency_key
        LIMIT 1;

        IF v_result_entry_id IS NULL AND (p_metadata ? 'result_entry_id') THEN
            BEGIN
                v_result_entry_id := (p_metadata ->> 'result_entry_id')::uuid;
            EXCEPTION WHEN OTHERS THEN
                v_result_entry_id := NULL;
            END;
        END IF;

        IF v_result_entry_id IS NULL THEN
            UPDATE public.payment_intents SET statut = 'failed', updated_at = now() WHERE idempotency_key = p_idempotency_key;
            RETURN jsonb_build_object('success', false, 'code', 'MISSING_RESULT_ENTRY', 'message', 'Résultat d''examen introuvable.');
        END IF;

        SELECT e.id AS entry_id, e.batch_id, b.author_id, b.titre, b.nature_publication, b.status AS batch_status, b.activates_at, b.expires_at
        INTO v_res_row
        FROM public.exam_result_entries e
        JOIN public.exam_result_batches b ON b.id = e.batch_id
        WHERE e.id = v_result_entry_id
        FOR UPDATE OF b;

        IF NOT FOUND OR v_res_row.batch_status <> 'active' OR v_res_row.expires_at <= now() THEN
            UPDATE public.payment_intents SET statut = 'failed', updated_at = now() WHERE idempotency_key = p_idempotency_key;
            RETURN jsonb_build_object('success', false, 'code', 'RESULT_EXPIRED', 'message', 'Ce résultat temporaire a expiré et ne peut plus être acheté.');
        END IF;

        IF v_res_row.activates_at > now() THEN
            UPDATE public.payment_intents SET statut = 'failed', updated_at = now() WHERE idempotency_key = p_idempotency_key;
            RETURN jsonb_build_object('success', false, 'code', 'RESULT_NOT_YET_ACTIVE', 'message', 'Ce résultat est programmé et ne peut pas encore être acheté.');
        END IF;

        IF v_res_row.author_id IS NOT NULL AND v_res_row.author_id = p_user_id THEN
            UPDATE public.payment_intents SET statut = 'failed', updated_at = now() WHERE idempotency_key = p_idempotency_key;
            RETURN jsonb_build_object('success', false, 'code', 'SELF_PURCHASE_FORBIDDEN', 'message', 'Auto-achat interdit.');
        END IF;

        UPDATE public.payment_intents
        SET statut = 'succeeded',
            feexpay_reference = COALESCE(v_ref_clean, feexpay_reference),
            operateur = COALESCE(p_operateur, operateur),
            updated_at = now()
        WHERE idempotency_key = p_idempotency_key;

        INSERT INTO public.exam_result_accesses (user_id, batch_id, entry_id, access_mode, payment_intent_id, downloaded_at)
        VALUES (p_user_id, v_res_row.batch_id, v_result_entry_id, 'achat', v_intent_id, NULL)
        ON CONFLICT (user_id, entry_id) DO UPDATE SET
            access_mode = 'achat',
            payment_intent_id = COALESCE(EXCLUDED.payment_intent_id, public.exam_result_accesses.payment_intent_id),
            downloaded_at = NULL,
            updated_at = now();

        PERFORM pg_advisory_xact_lock(hashtext('poster_credit_res:' || p_user_id::text || ':' || v_result_entry_id::text));

        IF v_res_row.author_id IS NOT NULL AND v_res_row.nature_publication = 'commercial' THEN
            SELECT EXISTS (
                SELECT 1 FROM public.ledger_transactions
                WHERE user_id = p_user_id
                  AND (metadata ->> 'result_entry_id') = v_result_entry_id::text
                  AND part_posteur > 0
                  AND statut = 'complete'
            ) INTO v_deja_paye_posteur;

            IF NOT v_deja_paye_posteur THEN
                v_part_posteur := 50.00;
            END IF;
        END IF;

        v_inserted_ledger_id := NULL;
        INSERT INTO public.ledger_transactions (
            idempotency_key, reference_externe, type_operation, user_id, posteur_id, document_id,
            montant_brut, part_posteur, part_cauzon_brute, frais_passerelle_estimes, part_cauzon_nette, statut, metadata
        ) VALUES (
            p_idempotency_key, v_ref_clean, 'achat_resultat_examen', p_user_id, v_res_row.author_id, NULL,
            COALESCE(p_montant, 200), v_part_posteur, COALESCE(p_montant, 200) - v_part_posteur, v_frais,
            COALESCE(p_montant, 200) - v_part_posteur - v_frais,
            'complete',
            p_metadata || jsonb_build_object(
                'result_entry_id', v_result_entry_id,
                'result_batch_id', v_res_row.batch_id,
                'document_titre', 'Résultat : ' || v_res_row.titre,
                'nature_publication', v_res_row.nature_publication,
                'operateur', p_operateur
            )
        )
        ON CONFLICT (idempotency_key) DO NOTHING
        RETURNING id INTO v_inserted_ledger_id;

        IF v_inserted_ledger_id IS NOT NULL AND v_part_posteur > 0 AND v_res_row.author_id IS NOT NULL THEN
            INSERT INTO public.posteurs_wallets (user_id, est_posteur_actif, solde_retirable, cumul_gains_historique, total_acquisitions_recues)
            VALUES (v_res_row.author_id, true, 50.00, 50.00, 1)
            ON CONFLICT (user_id) DO UPDATE SET
                solde_retirable = public.posteurs_wallets.solde_retirable + 50.00,
                cumul_gains_historique = public.posteurs_wallets.cumul_gains_historique + 50.00,
                total_acquisitions_recues = public.posteurs_wallets.total_acquisitions_recues + 1,
                updated_at = now();
        ELSIF v_inserted_ledger_id IS NULL THEN
            v_part_posteur := 0.00;
        ELSIF v_res_row.author_id IS NOT NULL AND v_res_row.nature_publication = 'benevole' THEN
            UPDATE public.posteurs_wallets
            SET total_acquisitions_recues = total_acquisitions_recues + 1, updated_at = now()
            WHERE user_id = v_res_row.author_id;
        END IF;

        RETURN jsonb_build_object(
            'success', true,
            'type_operation', 'achat_resultat_examen',
            'result_entry_id', v_result_entry_id,
            'posteur_id', v_res_row.author_id,
            'nature_publication', v_res_row.nature_publication,
            'part_posteur', v_part_posteur,
            'document_titre', 'Résultat : ' || v_res_row.titre,
            'ledger_id', v_inserted_ledger_id
        );
    ELSE
        RETURN jsonb_build_object('success', false, 'code', 'UNKNOWN_OPERATION', 'message', 'Opération non reconnue.');
    END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public.traiter_paiement_feexpay_valide(text, text, uuid, text, numeric, uuid, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.traiter_paiement_feexpay_valide(text, text, uuid, text, numeric, uuid, text, jsonb) TO service_role;


-- 5. Historique financier posteur (`get_historique_financier_posteur`) — Tous crédits +50 FCFA complets + seuil avec frais
CREATE OR REPLACE FUNCTION public.get_historique_financier_posteur(p_limit integer DEFAULT 50)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_uid UUID := auth.uid();
    v_wallet RECORD;
    v_lim INT := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200);
    v_historique JSONB;
    v_seuil_net NUMERIC(12,2) := 5000.00;
    v_seuil_avec_frais NUMERIC(12,2) := 5075.00;
BEGIN
    IF v_uid IS NULL THEN
        RETURN jsonb_build_object('success', false, 'code', 'UNAUTHENTICATED', 'message', 'Authentification requise.');
    END IF;

    SELECT * INTO v_wallet FROM public.posteurs_wallets WHERE user_id = v_uid;
    IF NOT FOUND THEN
        RETURN jsonb_build_object(
            'success', true,
            'est_posteur_actif', false,
            'solde_retirable', 0,
            'seuil_retrait', v_seuil_net,
            'seuil_solde_minimum', v_seuil_avec_frais,
            'couleur_solde', 'rouge',
            'retrait_autorise', false,
            'manque_pour_retrait', v_seuil_avec_frais,
            'historique', '[]'::jsonb
        );
    END IF;

    WITH mouvements AS (
        SELECT
            r.id::text AS id,
            'retrait' AS categorie,
            -r.montant AS montant,
            r.statut AS statut,
            COALESCE(r.reference_feexpay_payout, r.idempotency_key) AS reference_paiement,
            r.operateur AS details,
            r.motif_rejet AS motif,
            r.created_at AS date_operation
        FROM public.demandes_retrait_posteurs r
        WHERE r.posteur_id = v_uid

        UNION ALL

        SELECT
            l.id::text AS id,
            CASE l.type_operation
                WHEN 'achat_acte' THEN 'vente_acte'
                WHEN 'part_posteur_vip' THEN 'acquisition_vip'
                WHEN 'achat_resultat_examen' THEN 'vente_resultat'
                WHEN 'vip_resultat_examen' THEN 'acquisition_vip_resultat'
                ELSE 'acquisition_vip'
            END AS categorie,
            l.part_posteur AS montant,
            l.statut AS statut,
            COALESCE(l.reference_externe, l.idempotency_key) AS reference_paiement,
            COALESCE(l.metadata ->> 'document_titre', d.titre, 'Document commercial') AS details,
            NULL::text AS motif,
            l.created_at AS date_operation
        FROM public.ledger_transactions l
        LEFT JOIN public.documents d ON d.id = l.document_id
        WHERE l.posteur_id = v_uid
          AND l.statut = 'complete'
          AND l.part_posteur > 0
          AND l.type_operation IN ('achat_acte', 'part_posteur_vip', 'achat_resultat_examen', 'vip_resultat_examen')
    )
    SELECT COALESCE(
        jsonb_agg(
            jsonb_build_object(
                'id', m.id,
                'categorie', m.categorie,
                'montant', m.montant,
                'statut', m.statut,
                'reference_paiement', m.reference_paiement,
                'details', m.details,
                'motif', m.motif,
                'date_operation', m.date_operation
            )
            ORDER BY m.date_operation DESC
        ),
        '[]'::jsonb
    ) INTO v_historique
    FROM (SELECT * FROM mouvements ORDER BY date_operation DESC LIMIT v_lim) m;

    RETURN jsonb_build_object(
        'success', true,
        'est_posteur_actif', v_wallet.est_posteur_actif,
        'solde_retirable', v_wallet.solde_retirable,
        'seuil_retrait', v_seuil_net,
        'seuil_solde_minimum', v_seuil_avec_frais,
        'couleur_solde', CASE WHEN v_wallet.solde_retirable >= v_seuil_avec_frais THEN 'vert' ELSE 'rouge' END,
        'retrait_autorise', (v_wallet.solde_retirable >= v_seuil_avec_frais),
        'manque_pour_retrait', GREATEST(0, v_seuil_avec_frais - v_wallet.solde_retirable),
        'cumul_gains_historique', v_wallet.cumul_gains_historique,
        'total_acquisitions_recues', v_wallet.total_acquisitions_recues,
        'quota_stockage_mo', v_wallet.quota_stockage_mo,
        'espace_utilise_mo', v_wallet.espace_utilise_mo,
        'seuil_alerte_stockage_mo', v_wallet.seuil_alerte_stockage_mo,
        'alerte_stockage_proche', (v_wallet.espace_utilise_mo >= v_wallet.seuil_alerte_stockage_mo),
        'historique', v_historique
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.get_historique_financier_posteur(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_historique_financier_posteur(integer) TO authenticated, service_role;

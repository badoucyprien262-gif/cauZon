-- ==============================================================================
-- 🛡️ cauZon — Migration Idempotente : Garde stricte anti-achat sur document supprimé
-- Fichier : 20261209_garde_achat_document_supprime.sql
--
-- Objectifs :
--   1. Verrouiller `traiter_paiement_feexpay_valide` côté base de données pour
--      qu'il soit impossible de finaliser un `achat_acte` ou un item d'`achat_lot`
--      sur un document supprimé (`deleted_at IS NOT NULL`) ou non publié
--      (`status <> 'published'`), même en cas de concurrence temporelle entre
--      l'ouverture du paiement et la suppression par le posteur.
--   2. Préserver intégralement la règle d'immunité : un utilisateur qui possède
--      déjà le document dans `user_library_items` (ex. passage VIP → Permanent)
--      conserve le droit de le convertir en permanent.
--   3. Préserver strictement l'anti-auto-achat, l'anti-double +50 FCFA posteur,
--      le renouvellement cumulatif Pass VIP et les extensions +21 docs / +400 Mo.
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

        -- Garde stricte anti-achat sur document retiré/supprimé (préserve la règle d'immunité si déjà en bibliothèque)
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

            -- Garde anti-achat sur document supprimé/retiré du catalogue (hors détenteur existant)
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

    -- ── C. Pass VIP (1 000 FCFA / mois · renouvellement cumulatif + prolongation docs VIP) ──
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

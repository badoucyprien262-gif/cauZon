-- ==============================================================================
-- cauZon — Migration 20261128 : Câblage métier étanche sous le capot
-- Projet Supabase : wdipnxewpmhdksrlisix
--
-- Contenu :
--   1. Support achat groupé à l'acte (achat_lot : N x 200 FCFA) sur payment_intents
--   2. Garantie anti-double rémunération posteur (+50 FCFA strictement unique par couple
--      (user_id, document_id), même lors d'un passage VIP -> 200 F ou renouvellement VIP)
--   3. Renouvellement VIP anticipé cumulatif : GREATEST(now(), ancienne_date_fin) + 30 jours,
--      remise à 10 crédits, prolongation automatique expires_at des documents VIP en bibliothèque
--   4. RPC supprimer_documents_bibliotheque_lot(uuid[]) pour suppression multiple atomique
--   5. Enrichissement get_user_library_status() avec places_restantes en temps réel
--   6. Bucket public avatars (lecture publique uniquement ; écriture réservée à
--      l'Edge Function upload-avatar qui vérifie les magic bytes & la taille)
-- ==============================================================================

-- 1. Colonnes et contraintes pour achat groupé (achat_lot) sur payment_intents
ALTER TABLE public.payment_intents
  ADD COLUMN IF NOT EXISTS document_ids UUID[] DEFAULT NULL;

ALTER TABLE public.payment_intents
  DROP CONSTRAINT IF EXISTS chk_payment_intents_type;

ALTER TABLE public.payment_intents
  ADD CONSTRAINT chk_payment_intents_type CHECK (
    type_operation = ANY (ARRAY[
      'achat_acte'::text,
      'achat_lot'::text,
      'abonnement_vip'::text,
      'extension_lambda'::text,
      'extension_posteur'::text
    ])
  );

ALTER TABLE public.payment_intents
  DROP CONSTRAINT IF EXISTS chk_payment_intents_amount;

ALTER TABLE public.payment_intents
  ADD CONSTRAINT chk_payment_intents_amount CHECK (
    (type_operation = 'achat_acte' AND expected_amount >= 200)
    OR (type_operation = 'achat_lot' AND expected_amount >= 200 AND mod(expected_amount, 200) = 0)
    OR (type_operation = 'abonnement_vip' AND expected_amount = 1000)
    OR (type_operation IN ('extension_lambda', 'extension_posteur') AND expected_amount = 1500)
  );

-- Index partiel pour vérification instantanée de l'unicité +50 FCFA par (user_id, document_id)
CREATE INDEX IF NOT EXISTS idx_ledger_user_doc_posteur_paid
  ON public.ledger_transactions (user_id, document_id, posteur_id)
  WHERE part_posteur > 0 AND statut = 'complete';

-- 2. RPC acquerir_document_vip : anti-double +50 FCFA par (user_id, document_id) + messages clairs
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
    v_library_count INT;
    v_gain_posteur NUMERIC(12,2) := 0.00;
    v_ledger_key TEXT;
    v_deja_paye_posteur BOOLEAN := false;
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

    SELECT * INTO v_doc FROM public.documents WHERE id = p_document_id AND status = 'published' AND deleted_at IS NULL;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'code', 'DOCUMENT_NOT_FOUND', 'message', 'Ce document n''est plus disponible dans le catalogue.');
    END IF;

    IF v_doc.author_id IS NOT NULL AND v_doc.author_id = v_uid THEN
        RETURN jsonb_build_object('success', false, 'code', 'SELF_PURCHASE_FORBIDDEN', 'message', 'Vous êtes l''auteur de ce document : sa consultation complète est déjà libre.');
    END IF;

    SELECT * INTO v_existing_item FROM public.user_library_items WHERE user_id = v_uid AND document_id = p_document_id FOR UPDATE;
    IF FOUND THEN
        IF v_existing_item.library_type = 'permanent' THEN
            RETURN jsonb_build_object('success', true, 'already_owned', true, 'library_type', 'permanent', 'message', 'Ce document est déjà dans votre bibliothèque permanente.', 'acquisitions_restantes', GREATEST(0, v_abo.quota_documents_autorises - v_abo.acquisitions_utilisees));
        END IF;
        IF v_existing_item.expires_at IS NOT NULL AND v_existing_item.expires_at > now() THEN
            RETURN jsonb_build_object('success', true, 'already_owned', true, 'library_type', 'vip', 'message', 'Ce document est déjà actif dans votre bibliothèque VIP.', 'acquisitions_restantes', GREATEST(0, v_abo.quota_documents_autorises - v_abo.acquisitions_utilisees));
        END IF;
    END IF;

    IF v_abo.acquisitions_utilisees >= v_abo.quota_documents_autorises THEN
        RETURN jsonb_build_object(
            'success', false,
            'code', 'VIP_ACQUISITION_LIMIT_REACHED',
            'message', 'Vos 10 acquisitions incluses pour ce mois sont épuisées. Vous pouvez acheter ce document à l''acte (200 FCFA) ou continuer à consulter librement le catalogue.',
            'acquisitions_restantes', 0
        );
    END IF;

    IF v_existing_item IS NULL THEN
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

    IF v_existing_item IS NULL THEN
        INSERT INTO public.user_library_items (user_id, document_id, library_type, source_type, abonnement_id, expires_at, montant_paye)
        VALUES (v_uid, p_document_id, 'vip', 'vip_acquisition', v_abo.id, v_abo.date_fin, 0.00);
    ELSE
        UPDATE public.user_library_items
        SET abonnement_id = v_abo.id, expires_at = v_abo.date_fin, updated_at = now()
        WHERE id = v_existing_item.id;
    END IF;

    UPDATE public.abonnements_etudiants
    SET acquisitions_utilisees = acquisitions_utilisees + 1,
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
    ELSIF v_doc.author_id IS NOT NULL AND v_doc.nature_publication = 'benevole' AND v_existing_item IS NULL THEN
        UPDATE public.posteurs_wallets SET total_acquisitions_recues = total_acquisitions_recues + 1, updated_at = now() WHERE user_id = v_doc.author_id;
    END IF;

    RETURN jsonb_build_object(
        'success', true,
        'message', 'Document ajouté à votre bibliothèque VIP. Consultable avec ou sans connexion.',
        'library_type', 'vip',
        'expires_at', v_abo.date_fin,
        'acquisitions_restantes', GREATEST(0, v_abo.quota_documents_autorises - (v_abo.acquisitions_utilisees + 1)),
        'part_posteur_creditee', v_gain_posteur
    );
END;
$function$;

-- 3. RPC traiter_paiement_feexpay_valide : anti-double +50 FCFA, achat_lot N x 200 F, VIP cumulatif + prolongation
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
    v_date_fin TIMESTAMPTZ;
    v_abo_id UUID;
    v_nouveau_quota_docs INT;
    v_nouveau_quota_mo NUMERIC(10,2);
    v_existing_item RECORD;
    v_doc_ids UUID[];
    v_doc_id UUID;
    v_unit_amount NUMERIC(12,2);
    v_unit_frais NUMERIC(12,2);
    v_purchased_ids UUID[] := '{}';
    v_notifications JSONB := '[]'::jsonb;
    v_lot_count INT := 0;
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

    -- Vérifier aussi pour achat_lot (idempotency_key préfixée)
    IF p_type_operation = 'achat_lot' AND EXISTS (
        SELECT 1 FROM public.ledger_transactions
        WHERE idempotency_key LIKE (p_idempotency_key || ':%') AND statut = 'complete'
    ) THEN
        RETURN jsonb_build_object('success', true, 'already_processed', true, 'type_operation', 'achat_lot', 'message', 'Paiement groupé déjà confirmé.');
    END IF;

    v_frais := ROUND(COALESCE(p_montant, 0) * 0.02, 2);

    UPDATE public.payment_intents
    SET statut = 'succeeded',
        feexpay_reference = COALESCE(p_feexpay_reference, feexpay_reference),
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

        IF NOT FOUND THEN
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
        ELSIF v_doc.author_id IS NOT NULL AND v_doc.nature_publication = 'benevole' AND v_existing_item IS NULL THEN
            UPDATE public.posteurs_wallets SET total_acquisitions_recues = total_acquisitions_recues + 1, updated_at = now() WHERE user_id = v_doc.author_id;
        END IF;

        INSERT INTO public.ledger_transactions (
            idempotency_key, reference_externe, type_operation, user_id, posteur_id, document_id,
            montant_brut, part_posteur, part_cauzon_brute, frais_passerelle_estimes, part_cauzon_nette, statut, metadata
        ) VALUES (
            p_idempotency_key, p_feexpay_reference, 'achat_acte', p_user_id, v_doc.author_id, p_document_id,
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

        -- Dédupliquer
        SELECT ARRAY(SELECT DISTINCT unnest(v_doc_ids)) INTO v_doc_ids;
        v_lot_count := GREATEST(1, array_length(v_doc_ids, 1));
        v_unit_amount := ROUND(COALESCE(p_montant, v_lot_count * 200) / v_lot_count, 2);
        v_unit_frais := ROUND(v_unit_amount * 0.02, 2);

        FOREACH v_doc_id IN ARRAY v_doc_ids LOOP
            SELECT * INTO v_doc FROM public.documents WHERE id = v_doc_id FOR UPDATE;
            IF NOT FOUND THEN CONTINUE; END IF;
            IF v_doc.author_id IS NOT NULL AND v_doc.author_id = p_user_id THEN CONTINUE; END IF;

            SELECT * INTO v_existing_item
            FROM public.user_library_items
            WHERE user_id = p_user_id AND document_id = v_doc_id
            FOR UPDATE;

            IF FOUND AND v_existing_item.library_type = 'permanent' THEN
                CONTINUE;
            END IF;

            IF NOT FOUND THEN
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
            ELSIF v_doc.author_id IS NOT NULL AND v_doc.nature_publication = 'benevole' AND v_existing_item IS NULL THEN
                UPDATE public.posteurs_wallets SET total_acquisitions_recues = total_acquisitions_recues + 1, updated_at = now() WHERE user_id = v_doc.author_id;
            END IF;

            INSERT INTO public.ledger_transactions (
                idempotency_key, reference_externe, type_operation, user_id, posteur_id, document_id,
                montant_brut, part_posteur, part_cauzon_brute, frais_passerelle_estimes, part_cauzon_nette, statut, metadata
            ) VALUES (
                p_idempotency_key || ':' || v_doc_id::text, p_feexpay_reference, 'achat_acte', p_user_id, v_doc.author_id, v_doc_id,
                v_unit_amount, v_part_posteur, v_unit_amount - v_part_posteur, v_unit_frais,
                v_unit_amount - v_part_posteur - v_unit_frais,
                'complete',
                p_metadata || jsonb_build_object(
                    'lot_parent_key', p_idempotency_key,
                    'document_titre', v_doc.titre,
                    'nature_publication', v_doc.nature_publication,
                    'operateur', p_operateur
                )
            )
            ON CONFLICT (idempotency_key) DO NOTHING;

            v_purchased_ids := array_append(v_purchased_ids, v_doc_id);
        END LOOP;

        RETURN jsonb_build_object(
            'success', true,
            'type_operation', 'achat_lot',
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

        v_date_fin := GREATEST(now(), COALESCE(v_prev_abo.date_fin, now())) + interval '30 days';

        UPDATE public.abonnements_etudiants
        SET statut = 'expire', updated_at = now()
        WHERE user_id = p_user_id AND statut = 'actif';

        INSERT INTO public.abonnements_etudiants (
            user_id, formule, montant_paye, date_debut, date_fin,
            quota_documents_autorises, acquisitions_utilisees, documents_debloques_ids, statut, reference_paiement_feexpay
        ) VALUES (
            p_user_id, 'mensuel_1000', COALESCE(p_montant, 1000), now(), v_date_fin,
            10, 0, '{}', 'actif', p_feexpay_reference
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
            p_idempotency_key, p_feexpay_reference, 'abonnement_vip', p_user_id,
            COALESCE(p_montant, 1000), 0.00, COALESCE(p_montant, 1000), v_frais, COALESCE(p_montant, 1000) - v_frais,
            'complete',
            p_metadata || jsonb_build_object('abonnement_id', v_abo_id, 'date_fin', v_date_fin, 'operateur', p_operateur, 'cumul_jours_restants', (v_prev_abo.id IS NOT NULL))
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
            p_idempotency_key, p_feexpay_reference, 'extension_lambda', p_user_id,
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
            p_idempotency_key, p_feexpay_reference, 'extension_posteur', p_user_id, p_user_id,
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

-- 4. RPC get_user_library_status : ajoute available_slots en temps réel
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
    v_total INT := 0;
    v_permanent INT := 0;
    v_vip_items INT := 0;
    v_imports INT := 0;
    v_limit INT := 21;
BEGIN
    IF v_uid IS NULL THEN RETURN jsonb_build_object('authenticated', false); END IF;
    SELECT * INTO v_profile FROM public.profiles WHERE id = v_uid;
    v_limit := COALESCE(v_profile.library_quota_limit, 21);

    SELECT * INTO v_abo
    FROM public.abonnements_etudiants
    WHERE user_id = v_uid AND statut = 'actif' AND date_fin > now()
    ORDER BY date_fin DESC LIMIT 1;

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
        'has_active_vip', (v_abo IS NOT NULL),
        'vip_expires_at', CASE WHEN v_abo IS NOT NULL THEN v_abo.date_fin ELSE NULL END,
        'vip_acquisitions_used', CASE WHEN v_abo IS NOT NULL THEN v_abo.acquisitions_utilisees ELSE 0 END,
        'vip_acquisitions_limit', CASE WHEN v_abo IS NOT NULL THEN v_abo.quota_documents_autorises ELSE 10 END,
        'vip_acquisitions_remaining', CASE WHEN v_abo IS NOT NULL THEN GREATEST(0, v_abo.quota_documents_autorises - v_abo.acquisitions_utilisees) ELSE 0 END
    );
END;
$function$;

-- 5. RPC supprimer_documents_bibliotheque_lot(p_item_ids uuid[])
CREATE OR REPLACE FUNCTION public.supprimer_documents_bibliotheque_lot(p_item_ids uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_uid UUID := auth.uid();
    v_item RECORD;
    v_deleted_count INT := 0;
    v_reappear_count INT := 0;
    v_permanent_gone_count INT := 0;
    v_still_in_catalog BOOLEAN;
BEGIN
    IF v_uid IS NULL THEN
        RETURN jsonb_build_object('success', false, 'code', 'UNAUTHENTICATED', 'message', 'Connexion requise.');
    END IF;
    IF p_item_ids IS NULL OR array_length(p_item_ids, 1) IS NULL THEN
        RETURN jsonb_build_object('success', false, 'code', 'EMPTY_SELECTION', 'message', 'Aucun document sélectionné.');
    END IF;

    FOR v_item IN
        SELECT * FROM public.user_library_items
        WHERE user_id = v_uid AND id = ANY(p_item_ids)
        FOR UPDATE
    LOOP
        DELETE FROM public.user_library_items WHERE id = v_item.id;
        v_deleted_count := v_deleted_count + 1;

        IF v_item.document_id IS NOT NULL THEN
            SELECT EXISTS (
                SELECT 1 FROM public.documents
                WHERE id = v_item.document_id
                  AND status = 'published'
                  AND deleted_at IS NULL
            ) INTO v_still_in_catalog;

            IF v_still_in_catalog THEN
                v_reappear_count := v_reappear_count + 1;
            ELSE
                v_permanent_gone_count := v_permanent_gone_count + 1;
            END IF;
        ELSE
            v_permanent_gone_count := v_permanent_gone_count + 1;
        END IF;
    END LOOP;

    RETURN jsonb_build_object(
        'success', true,
        'deleted_count', v_deleted_count,
        'reappear_in_catalog_count', v_reappear_count,
        'permanently_removed_count', v_permanent_gone_count,
        'message', format('%s document(s) retiré(s) de votre bibliothèque.', v_deleted_count)
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.supprimer_documents_bibliotheque_lot(uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.supprimer_documents_bibliotheque_lot(uuid[]) TO authenticated;

-- 6. Bucket public `avatars` (lecture publique uniquement ; uploads filtrés par Edge Function upload-avatar)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
    'avatars',
    'avatars',
    true,
    2097152,
    ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/gif']
)
ON CONFLICT (id) DO UPDATE SET
    public = true,
    file_size_limit = 2097152,
    allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

DROP POLICY IF EXISTS "avatars_public_select" ON storage.objects;
CREATE POLICY "avatars_public_select"
  ON storage.objects FOR SELECT
  TO anon, authenticated
  USING (bucket_id = 'avatars');

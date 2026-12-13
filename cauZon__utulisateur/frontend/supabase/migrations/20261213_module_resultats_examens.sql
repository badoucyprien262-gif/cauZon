-- ==============================================================================
-- 🎓 cauZon — Migration Idempotente : Module Isolé Résultats d'Examens / Contrôles
-- Fichier : 20261213_module_resultats_examens.sql
--
-- Principes d'architecture :
--   1. Isolation TOTALE vis-à-vis de `public.documents` et `public.user_library_items` :
--      - Zéro apparition dans le fil d'actualité public (`get_user_feed`).
--      - Zéro apparition dans la bibliothèque utilisateur (`EcranBibliotheque`).
--      - Zéro impact sur le quota de 21 documents ni sur la règle d'immunité.
--   2. Durée maximale 45 jours (`duree_jours BETWEEN 1 AND 45`, `expires_at` borné)
--      avec purge automatique des lots expirés.
--   3. Recherche exacte normalisée `PREFIXE-ANNEE:MATRICULE` retournant au maximum
--      1 carte neutre (photo/silhouette + session/clé, zéro fuite de notes/statut).
--   4. Accès : Gratuit (0 F) ou Payant fixe 200 FCFA (Commercial +50 F / Bénévole 0 F),
--      ou 1 crédit VIP actif (10 crédits/mois) ; bascule sur achat si crédits épuisés.
--   5. Retrait immédiat de l'affichage après téléchargement (`downloaded_at`), mais
--      re-téléchargement possible sans repayer si l'utilisateur refait la recherche
--      exacte avant l'expiration du lot (réinitialisation automatique de `downloaded_at`).
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. Fonction de normalisation déterministe des clés (PREFIXE, MATRICULE)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.normaliser_segment_resultat(p_val TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT regexp_replace(
    upper(
      translate(
        trim(COALESCE(p_val, '')),
        'àáâãäåçèéêëìíîïñòóôõöùúûüýÿÀÁÂÃÄÅÇÈÉÊËÌÍÎÏÑÒÓÔÕÖÙÚÛÜÝ',
        'aaaaaaceeeeiiiinooooouuuuyyAAAAAACEEEEIIIINOOOOOUUUUY'
      )
    ),
    '[^A-Z0-9._/-]+',
    '',
    'g'
  );
$$;

-- ------------------------------------------------------------------------------
-- 2. Tables isolées du module Résultats d'Examens
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.exam_result_batches (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    author_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    titre TEXT NOT NULL,
    etablissement TEXT NULL,
    prefixe_raw TEXT NOT NULL,
    prefixe_norm TEXT NOT NULL,
    annee INT NOT NULL,
    cle_campagne_norm TEXT NOT NULL,
    est_gratuit BOOLEAN NOT NULL DEFAULT true,
    prix_fcfa NUMERIC(10,2) NOT NULL DEFAULT 0.00,
    nature_publication TEXT NOT NULL DEFAULT 'commercial',
    duree_jours INT NOT NULL DEFAULT 30,
    expires_at TIMESTAMPTZ NOT NULL,
    has_matieres_notes BOOLEAN NOT NULL DEFAULT false,
    total_candidats INT NOT NULL DEFAULT 0,
    downloads_count INT NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'active',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_exam_batch_titre CHECK (length(trim(titre)) >= 3),
    CONSTRAINT chk_exam_batch_prefixe CHECK (length(trim(prefixe_norm)) BETWEEN 2 AND 24),
    CONSTRAINT chk_exam_batch_annee CHECK (annee BETWEEN 2000 AND 2100),
    CONSTRAINT chk_exam_batch_prix CHECK (
        (est_gratuit = true AND prix_fcfa = 0.00)
        OR (est_gratuit = false AND prix_fcfa = 200.00)
    ),
    CONSTRAINT chk_exam_batch_nature CHECK (nature_publication IN ('commercial', 'benevole')),
    CONSTRAINT chk_exam_batch_duree CHECK (duree_jours BETWEEN 1 AND 45),
    CONSTRAINT chk_exam_batch_expires_max_45d CHECK (
        expires_at > created_at AND expires_at <= created_at + INTERVAL '45 days' + INTERVAL '1 minute'
    ),
    CONSTRAINT chk_exam_batch_status CHECK (status IN ('active', 'deleted'))
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_exam_batches_cle_active
    ON public.exam_result_batches (cle_campagne_norm)
    WHERE status = 'active';

CREATE INDEX IF NOT EXISTS idx_exam_batches_author
    ON public.exam_result_batches (author_id, created_at DESC)
    WHERE status = 'active';

CREATE INDEX IF NOT EXISTS idx_exam_batches_expires
    ON public.exam_result_batches (expires_at)
    WHERE status = 'active';

CREATE TABLE IF NOT EXISTS public.exam_result_entries (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    batch_id UUID NOT NULL REFERENCES public.exam_result_batches(id) ON DELETE CASCADE,
    matricule_raw TEXT NOT NULL,
    matricule_norm TEXT NOT NULL,
    lookup_key_norm TEXT NOT NULL,
    nom_prenoms TEXT NOT NULL,
    moyenne TEXT NULL,
    statut TEXT NULL,
    matieres_notes JSONB NULL,
    photo_r2_key TEXT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_exam_entry_matricule CHECK (length(trim(matricule_norm)) >= 1),
    CONSTRAINT chk_exam_entry_nom CHECK (length(trim(nom_prenoms)) >= 2),
    CONSTRAINT uq_exam_entry_batch_matricule UNIQUE (batch_id, matricule_norm)
);

CREATE INDEX IF NOT EXISTS idx_exam_entries_lookup_key
    ON public.exam_result_entries (lookup_key_norm);

CREATE INDEX IF NOT EXISTS idx_exam_entries_batch_id
    ON public.exam_result_entries (batch_id);

CREATE TABLE IF NOT EXISTS public.exam_result_accesses (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    batch_id UUID NOT NULL REFERENCES public.exam_result_batches(id) ON DELETE CASCADE,
    entry_id UUID NOT NULL REFERENCES public.exam_result_entries(id) ON DELETE CASCADE,
    access_mode TEXT NOT NULL,
    payment_intent_id UUID NULL REFERENCES public.payment_intents(id) ON DELETE SET NULL,
    unlocked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    downloaded_at TIMESTAMPTZ NULL,
    download_count INT NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_exam_access_mode CHECK (access_mode IN ('gratuit', 'vip', 'achat')),
    CONSTRAINT uq_exam_access_user_entry UNIQUE (user_id, entry_id)
);

CREATE INDEX IF NOT EXISTS idx_exam_accesses_user_entry
    ON public.exam_result_accesses (user_id, entry_id);

-- ------------------------------------------------------------------------------
-- 3. RLS étanche (zéro lecture directe des notes/candidats côté client)
-- ------------------------------------------------------------------------------
ALTER TABLE public.exam_result_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.exam_result_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.exam_result_accesses ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS exam_batches_owner_select ON public.exam_result_batches;
CREATE POLICY exam_batches_owner_select ON public.exam_result_batches
    FOR SELECT
    TO authenticated
    USING (auth.uid() = author_id AND status = 'active' AND expires_at > now());

DROP POLICY IF EXISTS exam_accesses_owner_select ON public.exam_result_accesses;
CREATE POLICY exam_accesses_owner_select ON public.exam_result_accesses
    FOR SELECT
    TO authenticated
    USING (auth.uid() = user_id);

-- Aucune policy SELECT/INSERT/UPDATE/DELETE publique sur exam_result_entries :
-- tout passe obligatoirement par les RPC SECURITY DEFINER et l'Edge Function.

-- ------------------------------------------------------------------------------
-- 4. Extension ciblée de payment_intents pour `achat_resultat_examen` (200 FCFA)
-- ------------------------------------------------------------------------------
ALTER TABLE public.payment_intents
    ADD COLUMN IF NOT EXISTS result_entry_id UUID NULL REFERENCES public.exam_result_entries(id) ON DELETE SET NULL;

ALTER TABLE public.payment_intents
    DROP CONSTRAINT IF EXISTS chk_payment_intents_type;

ALTER TABLE public.payment_intents
    ADD CONSTRAINT chk_payment_intents_type CHECK (
        type_operation = ANY (ARRAY[
            'achat_acte'::text,
            'achat_lot'::text,
            'abonnement_vip'::text,
            'extension_lambda'::text,
            'extension_posteur'::text,
            'achat_resultat_examen'::text
        ])
    );

ALTER TABLE public.payment_intents
    DROP CONSTRAINT IF EXISTS chk_payment_intents_amount;

ALTER TABLE public.payment_intents
    ADD CONSTRAINT chk_payment_intents_amount CHECK (
        (type_operation = 'achat_acte' AND expected_amount >= 200)
        OR (type_operation = 'achat_lot' AND expected_amount >= 200 AND mod(expected_amount, 200) = 0)
        OR (type_operation = 'achat_resultat_examen' AND expected_amount = 200)
        OR (type_operation = 'abonnement_vip' AND expected_amount = 1000)
        OR (type_operation IN ('extension_lambda', 'extension_posteur') AND expected_amount = 1500)
    );

CREATE INDEX IF NOT EXISTS idx_ledger_user_result_entry_paid
    ON public.ledger_transactions (user_id, posteur_id, ((metadata ->> 'result_entry_id')))
    WHERE part_posteur > 0 AND statut = 'complete' AND (metadata ? 'result_entry_id');

-- ------------------------------------------------------------------------------
-- 5. RPC : Purge automatique des lots expirés (<= 45 jours)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.purger_resultats_examens_expires()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
    v_photo_keys TEXT[];
    v_deleted_batches INT := 0;
BEGIN
    SELECT COALESCE(array_agg(e.photo_r2_key) FILTER (WHERE e.photo_r2_key IS NOT NULL), '{}'::text[])
    INTO v_photo_keys
    FROM public.exam_result_entries e
    JOIN public.exam_result_batches b ON b.id = e.batch_id
    WHERE b.expires_at <= now() OR b.status = 'deleted';

    DELETE FROM public.exam_result_batches
    WHERE expires_at <= now() OR status = 'deleted';

    GET DIAGNOSTICS v_deleted_batches = ROW_COUNT;

    RETURN jsonb_build_object(
        'success', true,
        'deleted_batches', v_deleted_batches,
        'photo_keys', v_photo_keys
    );
END;
$$;

REVOKE ALL ON FUNCTION public.purger_resultats_examens_expires() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purger_resultats_examens_expires() TO service_role;

-- ------------------------------------------------------------------------------
-- 6. RPC : Recherche exacte normalisée `PREFIXE-ANNEE:MATRICULE` (carte neutre)
--    Ne révèle JAMAIS nom_prenoms, moyenne, statut ni matieres_notes !
--    Si déjà téléchargé avant expiration : réinitialise `downloaded_at = NULL`
--    pour permettre le re-téléchargement sans repayer.
-- ------------------------------------------------------------------------------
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
    v_colon_pos := position(':' IN v_raw);
    IF v_colon_pos <= 1 OR v_colon_pos >= length(v_raw) THEN
        RETURN jsonb_build_object('found', false, 'invalid_format', true);
    END IF;

    v_left := trim(substring(v_raw FROM 1 FOR v_colon_pos - 1));
    v_right := trim(substring(v_raw FROM v_colon_pos + 1));

    -- Extraire PREFIXE et ANNEE (4 chiffres en fin de partie gauche, séparés par '-')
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
            'normalized_key', v_lookup_key
        );
    END IF;

    IF v_uid IS NOT NULL THEN
        SELECT * INTO v_access
        FROM public.exam_result_accesses
        WHERE user_id = v_uid AND entry_id = v_row.entry_id
        FOR UPDATE;
        v_has_access := FOUND;

        -- Règle métier : si l'utilisateur refait la recherche exacte avant expiration
        -- après avoir perdu son PDF, on réinitialise `downloaded_at` pour autoriser le re-téléchargement.
        IF v_has_access AND v_access.downloaded_at IS NOT NULL THEN
            UPDATE public.exam_result_accesses
            SET downloaded_at = NULL, updated_at = now()
            WHERE id = v_access.id;
            v_was_redownload_reset := true;
        END IF;
    END IF;

    IF v_row.est_gratuit THEN
        v_access_state := 'gratuit';
    ELSIF v_uid IS NOT NULL AND v_row.author_id = v_uid THEN
        v_access_state := 'auteur_libre';
    ELSIF v_has_access THEN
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
GRANT EXECUTE ON FUNCTION public.rechercher_resultat_examen(TEXT) TO anon, authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 7. RPC : Acquisition VIP d'un résultat payant (1 crédit VIP, 0 place bibliothèque)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.acquerir_resultat_examen_vip(p_entry_id UUID)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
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

    SELECT e.*, b.author_id, b.titre, b.est_gratuit, b.prix_fcfa, b.nature_publication, b.status AS batch_status, b.expires_at
    INTO v_row
    FROM public.exam_result_entries e
    JOIN public.exam_result_batches b ON b.id = e.batch_id
    WHERE e.id = p_entry_id
    FOR UPDATE OF b;

    IF NOT FOUND OR v_row.batch_status <> 'active' OR v_row.expires_at <= now() THEN
        RETURN jsonb_build_object('success', false, 'code', 'RESULT_EXPIRED', 'message', 'Ce résultat temporaire a expiré ou n''est plus disponible.');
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

    -- Consommer 1 crédit VIP (aucune insertion dans user_library_items)
    UPDATE public.abonnements_etudiants
    SET acquisitions_utilisees = v_quota_used + 1,
        updated_at = now()
    WHERE id = v_abo.id;

    INSERT INTO public.exam_result_accesses (user_id, batch_id, entry_id, access_mode)
    VALUES (v_uid, v_row.batch_id, p_entry_id, 'vip');

    -- Rémunération posteur (+50 FCFA si commercial, 0 FCFA si bénévole, anti-double)
    IF v_row.author_id IS NOT NULL AND v_row.author_id <> v_uid AND v_row.nature_publication = 'commercial' THEN
        SELECT EXISTS (
            SELECT 1 FROM public.ledger_transactions
            WHERE user_id = v_uid
              AND posteur_id = v_row.author_id
              AND (metadata ->> 'result_entry_id') = p_entry_id::text
              AND part_posteur > 0
              AND statut = 'complete'
        ) INTO v_deja_paye_posteur;

        IF NOT v_deja_paye_posteur THEN
            v_part_posteur := 50.00;
            INSERT INTO public.posteurs_wallets (user_id, est_posteur_actif, solde_retirable, cumul_gains_historique, total_acquisitions_recues)
            VALUES (v_row.author_id, true, 50.00, 50.00, 1)
            ON CONFLICT (user_id) DO UPDATE SET
                solde_retirable = public.posteurs_wallets.solde_retirable + 50.00,
                cumul_gains_historique = public.posteurs_wallets.cumul_gains_historique + 50.00,
                total_acquisitions_recues = public.posteurs_wallets.total_acquisitions_recues + 1,
                updated_at = now();
        END IF;
    ELSIF v_row.author_id IS NOT NULL AND v_row.author_id <> v_uid AND v_row.nature_publication = 'benevole' THEN
        UPDATE public.posteurs_wallets
        SET total_acquisitions_recues = total_acquisitions_recues + 1, updated_at = now()
        WHERE user_id = v_row.author_id;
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
            'abonnement_id', v_abo.id
        )
    )
    ON CONFLICT (idempotency_key) DO NOTHING;

    RETURN jsonb_build_object(
        'success', true,
        'acquisitions_restantes', GREATEST(0, v_quota_limit - (v_quota_used + 1)),
        'message', 'Résultat débloqué via votre Pass VIP. Téléchargement du PDF prêt.'
    );
END;
$$;

REVOKE ALL ON FUNCTION public.acquerir_resultat_examen_vip(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.acquerir_resultat_examen_vip(UUID) TO authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 8. RPC : Récupérer les données complètes d'un résultat débloqué (PDF 1 page)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.obtenir_resultat_examen_debloque(p_entry_id UUID)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_row RECORD;
    v_allowed BOOLEAN := false;
BEGIN
    SELECT
        e.id AS entry_id,
        e.batch_id,
        e.matricule_raw,
        e.lookup_key_norm,
        e.nom_prenoms,
        e.moyenne,
        e.statut,
        e.matieres_notes,
        e.photo_r2_key,
        b.author_id,
        b.titre,
        b.etablissement,
        b.cle_campagne_norm,
        b.est_gratuit,
        b.prix_fcfa,
        b.has_matieres_notes,
        b.expires_at,
        b.status AS batch_status
    INTO v_row
    FROM public.exam_result_entries e
    JOIN public.exam_result_batches b ON b.id = e.batch_id
    WHERE e.id = p_entry_id;

    IF NOT FOUND OR v_row.batch_status <> 'active' OR v_row.expires_at <= now() THEN
        RETURN jsonb_build_object('success', false, 'code', 'RESULT_EXPIRED', 'message', 'Ce résultat a expiré ou n''est plus disponible.');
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
        'photo_r2_key', v_row.photo_r2_key,
        'est_gratuit', v_row.est_gratuit,
        'expires_at', v_row.expires_at
    );
END;
$$;

REVOKE ALL ON FUNCTION public.obtenir_resultat_examen_debloque(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.obtenir_resultat_examen_debloque(UUID) TO anon, authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 9. RPC : Confirmer le téléchargement du PDF (retrait immédiat de l'affichage)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.confirmer_telechargement_resultat(p_entry_id UUID)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_row RECORD;
    v_access RECORD;
    v_first_dl BOOLEAN := false;
BEGIN
    SELECT e.id AS entry_id, e.batch_id, b.est_gratuit, b.author_id, b.status, b.expires_at
    INTO v_row
    FROM public.exam_result_entries e
    JOIN public.exam_result_batches b ON b.id = e.batch_id
    WHERE e.id = p_entry_id;

    IF NOT FOUND OR v_row.status <> 'active' OR v_row.expires_at <= now() THEN
        RETURN jsonb_build_object('success', false, 'code', 'RESULT_EXPIRED', 'message', 'Résultat expiré.');
    END IF;

    IF v_uid IS NOT NULL THEN
        SELECT * INTO v_access
        FROM public.exam_result_accesses
        WHERE user_id = v_uid AND entry_id = p_entry_id
        FOR UPDATE;

        IF FOUND THEN
            v_first_dl := (COALESCE(v_access.download_count, 0) = 0);
            UPDATE public.exam_result_accesses
            SET downloaded_at = now(),
                download_count = COALESCE(download_count, 0) + 1,
                updated_at = now()
            WHERE id = v_access.id;
        ELSIF v_row.est_gratuit OR v_row.author_id = v_uid THEN
            v_first_dl := true;
            INSERT INTO public.exam_result_accesses (user_id, batch_id, entry_id, access_mode, downloaded_at, download_count)
            VALUES (v_uid, v_row.batch_id, p_entry_id, 'gratuit', now(), 1);
        ELSE
            RETURN jsonb_build_object('success', false, 'code', 'ACCESS_DENIED', 'message', 'Accès requis.');
        END IF;

        IF v_first_dl THEN
            UPDATE public.exam_result_batches
            SET downloads_count = downloads_count + 1, updated_at = now()
            WHERE id = v_row.batch_id;
        END IF;
    ELSIF v_row.est_gratuit THEN
        UPDATE public.exam_result_batches
        SET downloads_count = downloads_count + 1, updated_at = now()
        WHERE id = v_row.batch_id;
    END IF;

    RETURN jsonb_build_object('success', true, 'downloaded_at', now());
END;
$$;

REVOKE ALL ON FUNCTION public.confirmer_telechargement_resultat(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.confirmer_telechargement_resultat(UUID) TO anon, authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 10. RPC Posteur : Suivi de ses lots actifs & suppression anticipée
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.lister_mes_lots_resultats()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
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
            b.expires_at,
            b.has_matieres_notes,
            b.total_candidats,
            b.downloads_count,
            b.created_at,
            GREATEST(0, CEIL(EXTRACT(EPOCH FROM (b.expires_at - now())) / 86400.0))::int AS jours_restants
        FROM public.exam_result_batches b
        WHERE b.author_id = v_uid
          AND b.status = 'active'
          AND b.expires_at > now()
    ) t;

    RETURN jsonb_build_object('success', true, 'lots', v_items);
END;
$$;

REVOKE ALL ON FUNCTION public.lister_mes_lots_resultats() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.lister_mes_lots_resultats() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.supprimer_lot_resultats(p_batch_id UUID)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_photo_keys TEXT[];
BEGIN
    IF v_uid IS NULL THEN
        RETURN jsonb_build_object('success', false, 'message', 'Connexion requise.');
    END IF;

    IF NOT EXISTS (SELECT 1 FROM public.exam_result_batches WHERE id = p_batch_id AND author_id = v_uid) THEN
        RETURN jsonb_build_object('success', false, 'message', 'Publication de résultats introuvable ou non autorisée.');
    END IF;

    SELECT COALESCE(array_agg(photo_r2_key) FILTER (WHERE photo_r2_key IS NOT NULL), '{}'::text[])
    INTO v_photo_keys
    FROM public.exam_result_entries
    WHERE batch_id = p_batch_id;

    DELETE FROM public.exam_result_batches WHERE id = p_batch_id AND author_id = v_uid;

    RETURN jsonb_build_object('success', true, 'photo_keys', v_photo_keys, 'message', 'Publication de résultats retirée définitivement.');
END;
$$;

REVOKE ALL ON FUNCTION public.supprimer_lot_resultats(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.supprimer_lot_resultats(UUID) TO authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 11. Extension de `traiter_paiement_feexpay_valide` : ajout branche `achat_resultat_examen`
--     Préserve intégralement les 5 branches existantes (20261209).
-- ------------------------------------------------------------------------------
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
        );

        RETURN jsonb_build_object('success', true, 'type_operation', 'extension_posteur', 'nouveau_quota_mo', v_nouveau_quota_mo);

    -- ── F. Achat Résultat Examen Temporaire (200 FCFA, hors bibliothèque) ─────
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

        SELECT e.id AS entry_id, e.batch_id, b.author_id, b.titre, b.nature_publication, b.status AS batch_status, b.expires_at
        INTO v_res_row
        FROM public.exam_result_entries e
        JOIN public.exam_result_batches b ON b.id = e.batch_id
        WHERE e.id = v_result_entry_id
        FOR UPDATE OF b;

        IF NOT FOUND OR v_res_row.batch_status <> 'active' OR v_res_row.expires_at <= now() THEN
            UPDATE public.payment_intents SET statut = 'failed', updated_at = now() WHERE idempotency_key = p_idempotency_key;
            RETURN jsonb_build_object('success', false, 'code', 'RESULT_EXPIRED', 'message', 'Ce résultat temporaire a expiré et ne peut plus être acheté.');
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

        IF v_res_row.author_id IS NOT NULL AND v_res_row.nature_publication = 'commercial' THEN
            SELECT EXISTS (
                SELECT 1 FROM public.ledger_transactions
                WHERE user_id = p_user_id
                  AND posteur_id = v_res_row.author_id
                  AND (metadata ->> 'result_entry_id') = v_result_entry_id::text
                  AND part_posteur > 0
                  AND statut = 'complete'
            ) INTO v_deja_paye_posteur;

            IF NOT v_deja_paye_posteur THEN
                v_part_posteur := 50.00;
                INSERT INTO public.posteurs_wallets (user_id, est_posteur_actif, solde_retirable, cumul_gains_historique, total_acquisitions_recues)
                VALUES (v_res_row.author_id, true, 50.00, 50.00, 1)
                ON CONFLICT (user_id) DO UPDATE SET
                    solde_retirable = public.posteurs_wallets.solde_retirable + 50.00,
                    cumul_gains_historique = public.posteurs_wallets.cumul_gains_historique + 50.00,
                    total_acquisitions_recues = public.posteurs_wallets.total_acquisitions_recues + 1,
                    updated_at = now();
            END IF;
        ELSIF v_res_row.author_id IS NOT NULL AND v_res_row.nature_publication = 'benevole' THEN
            UPDATE public.posteurs_wallets SET total_acquisitions_recues = total_acquisitions_recues + 1, updated_at = now() WHERE user_id = v_res_row.author_id;
        END IF;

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
        );

        RETURN jsonb_build_object(
            'success', true,
            'type_operation', 'achat_resultat_examen',
            'result_entry_id', v_result_entry_id,
            'posteur_id', v_res_row.author_id,
            'nature_publication', v_res_row.nature_publication,
            'part_posteur', v_part_posteur,
            'document_titre', 'Résultat : ' || v_res_row.titre
        );
    ELSE
        RETURN jsonb_build_object('success', false, 'code', 'UNKNOWN_OPERATION', 'message', 'Opération non reconnue.');
    END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public.traiter_paiement_feexpay_valide(TEXT, TEXT, UUID, TEXT, NUMERIC, UUID, TEXT, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.traiter_paiement_feexpay_valide(TEXT, TEXT, UUID, TEXT, NUMERIC, UUID, TEXT, JSONB) TO service_role;

-- ------------------------------------------------------------------------------
-- 12. Planification quotidienne automatique pg_cron (si disponible sur l'instance)
-- ------------------------------------------------------------------------------
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
        PERFORM cron.unschedule('cauzon_purge_resultats_examens_expires')
        WHERE EXISTS (
            SELECT 1 FROM cron.job WHERE jobname = 'cauzon_purge_resultats_examens_expires'
        );
        PERFORM cron.schedule(
            'cauzon_purge_resultats_examens_expires',
            '15 3 * * *',
            'SELECT public.purger_resultats_examens_expires();'
        );
    END IF;
EXCEPTION WHEN OTHERS THEN
    NULL;
END $$;

NOTIFY pgrst, 'reload schema';

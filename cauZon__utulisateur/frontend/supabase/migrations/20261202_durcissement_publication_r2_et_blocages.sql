-- ==============================================================================
-- cauZon — Migration 20261202 : Durcissement publication, aperçu tronqué R2,
--                               couvertures R2 publiques & blocages posteurs
-- Projet Supabase : wdipnxewpmhdksrlisix
--
-- Contenu (100 % idempotent) :
--   1. Colonnes `preview_file_key` et `is_optimized` sur `public.documents`
--   2. Règles strictes PDF : taille <= 100 Mo, nombre_pages >= 2,
--      pages_gratuites >= 1 et < nombre_pages sur les documents payants
--   3. Blocage granulaire posteur (`est_bloque`, `motif_blocage`, `bloque_le`)
--      sur `public.posteurs_wallets` + RPC `admin_set_posteur_lock`
--   4. Application stricte de `profiles.is_banned` et `posteurs_wallets.est_bloque`
--      dans `trg_validate_document_before_write`, `activer_espace_posteur`
--      et `demander_retrait_posteur` (sans jamais casser l'immunité bibliothèque)
--   5. Préservation des modes paywall admin (`pourcentage` / `fluide` / `page`)
--   6. Purge des anciennes policies permissives sur `storage.objects`
-- ==============================================================================

-- ──────────────────────────────────────────────────────────────────────────────
-- 1. COLONNES & CONTRAINTES STRICTES SUR public.documents
-- ──────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.documents
    ADD COLUMN IF NOT EXISTS preview_file_key TEXT NULL,
    ADD COLUMN IF NOT EXISTS is_optimized BOOLEAN NOT NULL DEFAULT false;

-- Normalisation défensive des lignes historiques avant pose de la contrainte stricte
UPDATE public.documents
SET nombre_pages = 2
WHERE nombre_pages IS NULL OR nombre_pages < 2;

UPDATE public.documents
SET pages_gratuites = CASE
        WHEN COALESCE(prix, 200) > 0 THEN LEAST(GREATEST(COALESCE(pages_gratuites, 1), 1), GREATEST(nombre_pages - 1, 1))
        ELSE LEAST(GREATEST(COALESCE(pages_gratuites, 1), 1), nombre_pages)
    END,
    limite_apercu_pages = CASE
        WHEN COALESCE(prix, 200) > 0 THEN LEAST(GREATEST(COALESCE(pages_gratuites, limite_apercu_pages, 1), 1), GREATEST(nombre_pages - 1, 1))
        ELSE LEAST(GREATEST(COALESCE(pages_gratuites, limite_apercu_pages, 1), 1), nombre_pages)
    END
WHERE pages_gratuites IS NULL
   OR pages_gratuites < 1
   OR (COALESCE(prix, 200) > 0 AND pages_gratuites >= nombre_pages)
   OR (COALESCE(prix, 200) = 0 AND pages_gratuites > nombre_pages);

ALTER TABLE public.documents DROP CONSTRAINT IF EXISTS chk_documents_pages;
ALTER TABLE public.documents
    ADD CONSTRAINT chk_documents_pages CHECK (
        nombre_pages >= 2
        AND pages_gratuites >= 1
        AND (
            (prix = 0 AND pages_gratuites <= nombre_pages)
            OR (prix > 0 AND pages_gratuites < nombre_pages)
        )
    );

ALTER TABLE public.documents DROP CONSTRAINT IF EXISTS chk_documents_max_taille_100mo;
ALTER TABLE public.documents
    ADD CONSTRAINT chk_documents_max_taille_100mo CHECK (taille_mo > 0 AND taille_mo <= 100.00);

CREATE INDEX IF NOT EXISTS idx_documents_preview_file_key
    ON public.documents(preview_file_key)
    WHERE preview_file_key IS NOT NULL;

-- ──────────────────────────────────────────────────────────────────────────────
-- 2. BLOCAGE GRANULAIRE POSTEUR SUR public.posteurs_wallets
-- ──────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.posteurs_wallets
    ADD COLUMN IF NOT EXISTS est_bloque BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS motif_blocage TEXT NULL,
    ADD COLUMN IF NOT EXISTS bloque_le TIMESTAMPTZ NULL;

CREATE INDEX IF NOT EXISTS idx_posteurs_wallets_bloque
    ON public.posteurs_wallets(est_bloque)
    WHERE est_bloque = true;

-- ──────────────────────────────────────────────────────────────────────────────
-- 3. TRIGGER DE VALIDATION DES DOCUMENTS (BANS, BLOCAGE POSTEUR, PAGES >= 2)
-- ──────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.trg_validate_document_before_write()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_wallet RECORD;
    v_profile RECORD;
    v_is_admin BOOLEAN := public.is_admin();
    v_is_trusted BOOLEAN := (auth.role() = 'service_role' OR current_setting('cauzon.trusted_rpc', true) = 'on');
    v_max_free INT;
BEGIN
    -- A. Interdiction absolue pour l'administrateur cauZon de publier un document bénévole
    IF NEW.author_id IS NULL THEN
        NEW.nature_publication := 'commercial';
    ELSIF v_is_admin AND NOT v_is_trusted AND NEW.nature_publication = 'benevole' AND NEW.author_id = auth.uid() THEN
        RAISE EXCEPTION 'L''administrateur cauZon ne publie jamais de document bénévole (toujours commercial, 100 %% recettes cauZon).';
    END IF;

    -- B. Contrôle strict de la taille (<= 100 Mo) et du nombre de pages (>= 2)
    IF COALESCE(NEW.taille_mo, 0) <= 0 OR NEW.taille_mo > 100.00 THEN
        RAISE EXCEPTION 'La taille du document PDF doit être comprise entre 0,01 Mo et 100 Mo maximum.';
    END IF;

    IF COALESCE(NEW.file_size_bytes, 0) > 104857600 THEN
        RAISE EXCEPTION 'Le document PDF dépasse la limite stricte de 100 Mo.';
    END IF;

    IF COALESCE(NEW.nombre_pages, 0) < 2 THEN
        RAISE EXCEPTION 'Un document publié sur cauZon doit contenir au minimum 2 pages.';
    END IF;

    -- C. Règles spécifiques aux publications d'un posteur (hors opérations internes RPC/service_role)
    IF NEW.author_id IS NOT NULL AND NOT v_is_trusted THEN
        IF NOT v_is_admin THEN
            SELECT is_banned, banned_until, ban_reason
            INTO v_profile
            FROM public.profiles
            WHERE id = NEW.author_id;

            IF FOUND AND v_profile.is_banned IS TRUE
               AND (v_profile.banned_until IS NULL OR v_profile.banned_until > now()) THEN
                RAISE EXCEPTION 'Votre compte est actuellement suspendu : publication impossible.';
            END IF;
        END IF;

        IF TG_OP = 'INSERT' THEN
            SELECT * INTO v_wallet
            FROM public.posteurs_wallets
            WHERE user_id = NEW.author_id
            FOR UPDATE;

            IF NOT FOUND OR v_wallet.est_posteur_actif IS NOT TRUE THEN
                IF NOT v_is_admin THEN
                    RAISE EXCEPTION 'Votre Espace Posteur doit être activé avant de publier un document.';
                END IF;
            ELSE
                IF NOT v_is_admin AND v_wallet.est_bloque IS TRUE THEN
                    RAISE EXCEPTION 'Votre espace posteur est actuellement bloqué par l''administration (%).',
                        COALESCE(NULLIF(trim(v_wallet.motif_blocage), ''), 'contactez le support cauZon');
                END IF;

                -- Contrôle strict du quota stockage posteur (400 Mo + extensions)
                IF (v_wallet.espace_utilise_mo + NEW.taille_mo) > v_wallet.quota_stockage_mo THEN
                    RAISE EXCEPTION 'Espace de stockage posteur insuffisant (% Mo utilisés + % Mo > % Mo). Veuillez étendre votre espace (+400 Mo pour 1 500 FCFA).',
                        v_wallet.espace_utilise_mo, NEW.taille_mo, v_wallet.quota_stockage_mo;
                END IF;
            END IF;

            -- Verrouillage absolu du prix public (200 FCFA) et des champs protégés
            IF NOT v_is_admin THEN
                NEW.prix := 200;
                NEW.est_certifie := false;
                NEW.est_verrouille := true;
                NEW.downloads_count := 0;
                NEW.deleted_at := NULL;
                NEW.deleted_by := NULL;
            END IF;

            IF v_wallet IS NOT NULL THEN
                NEW.author_pseudo := COALESCE(v_wallet.pseudo_createur, NEW.author_pseudo);
                NEW.author_avatar_url := COALESCE(v_wallet.avatar_url, NEW.author_avatar_url);
            END IF;

        ELSIF TG_OP = 'UPDATE' THEN
            -- Un posteur ne peut jamais modifier le prix public, les compteurs, la certification ou l'auteur
            IF NOT v_is_admin THEN
                SELECT est_bloque, motif_blocage
                INTO v_wallet
                FROM public.posteurs_wallets
                WHERE user_id = NEW.author_id;

                IF FOUND AND v_wallet.est_bloque IS TRUE THEN
                    RAISE EXCEPTION 'Votre espace posteur est actuellement bloqué : modification impossible.';
                END IF;

                NEW.prix := OLD.prix;
                NEW.author_id := OLD.author_id;
                NEW.est_certifie := OLD.est_certifie;
                NEW.downloads_count := OLD.downloads_count;
                NEW.deleted_at := OLD.deleted_at;
                NEW.deleted_by := OLD.deleted_by;

                -- Empêcher de basculer commercial <-> bénévole après la 1re vente/acquisition
                IF OLD.downloads_count > 0 AND NEW.nature_publication <> OLD.nature_publication THEN
                    RAISE EXCEPTION 'Impossible de modifier le statut commercial/bénévole d''un document déjà téléchargé.';
                END IF;
            END IF;
        END IF;
    END IF;

    -- D. Cohérence pages gratuites : >= 1 et < nombre_pages sur tout document payant
    v_max_free := CASE
        WHEN COALESCE(NEW.prix, 200) > 0 THEN GREATEST(NEW.nombre_pages - 1, 1)
        ELSE NEW.nombre_pages
    END;

    NEW.pages_gratuites := LEAST(GREATEST(COALESCE(NEW.pages_gratuites, NEW.limite_apercu_pages, 1), 1), v_max_free);
    NEW.limite_apercu_pages := NEW.pages_gratuites;

    -- Préserver les modes avancés admin (pourcentage / fluide) tout en verrouillant les posteurs sur 'page'
    IF NOT v_is_admin THEN
        NEW.limite_apercu_type := 'page';
        NEW.limite_apercu_valeur := NEW.pages_gratuites;
    ELSE
        NEW.limite_apercu_type := COALESCE(NULLIF(trim(NEW.limite_apercu_type), ''), 'page');
        IF NEW.limite_apercu_type = 'page' THEN
            NEW.limite_apercu_valeur := NEW.pages_gratuites;
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_validate_document_before_write ON public.documents;
CREATE TRIGGER trg_validate_document_before_write
    BEFORE INSERT OR UPDATE ON public.documents
    FOR EACH ROW
    EXECUTE FUNCTION public.trg_validate_document_before_write();

-- ──────────────────────────────────────────────────────────────────────────────
-- 4. DURCISSEMENT activer_espace_posteur (refus si banni ou posteur bloqué)
-- ──────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.activer_espace_posteur(
    p_pseudo TEXT DEFAULT NULL,
    p_bio TEXT DEFAULT NULL,
    p_avatar_url TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_profile RECORD;
    v_wallet RECORD;
BEGIN
    IF v_uid IS NULL THEN
        RETURN jsonb_build_object('success', false, 'code', 'UNAUTHENTICATED', 'message', 'Authentification requise.');
    END IF;

    SELECT is_banned, banned_until INTO v_profile FROM public.profiles WHERE id = v_uid;
    IF FOUND AND v_profile.is_banned IS TRUE
       AND (v_profile.banned_until IS NULL OR v_profile.banned_until > now()) THEN
        RETURN jsonb_build_object('success', false, 'code', 'ACCOUNT_BANNED', 'message', 'Votre compte est actuellement suspendu.');
    END IF;

    SELECT est_bloque, motif_blocage INTO v_wallet FROM public.posteurs_wallets WHERE user_id = v_uid;
    IF FOUND AND v_wallet.est_bloque IS TRUE THEN
        RETURN jsonb_build_object(
            'success', false,
            'code', 'POSTER_LOCKED',
            'message', COALESCE('Votre espace posteur est bloqué : ' || NULLIF(trim(v_wallet.motif_blocage), ''), 'Votre espace posteur est actuellement bloqué par l''administration.')
        );
    END IF;

    INSERT INTO public.posteurs_wallets (user_id, est_posteur_actif, pseudo_createur, bio_createur, avatar_url)
    VALUES (v_uid, true, NULLIF(trim(p_pseudo), ''), NULLIF(trim(p_bio), ''), p_avatar_url)
    ON CONFLICT (user_id) DO UPDATE SET
        est_posteur_actif = true,
        pseudo_createur = COALESCE(NULLIF(trim(p_pseudo), ''), public.posteurs_wallets.pseudo_createur),
        bio_createur = COALESCE(NULLIF(trim(p_bio), ''), public.posteurs_wallets.bio_createur),
        avatar_url = COALESCE(p_avatar_url, public.posteurs_wallets.avatar_url),
        updated_at = now();

    RETURN jsonb_build_object('success', true, 'message', 'Espace posteur activé.');
END;
$$;

REVOKE ALL ON FUNCTION public.activer_espace_posteur(TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.activer_espace_posteur(TEXT, TEXT, TEXT) TO authenticated, service_role;

-- ──────────────────────────────────────────────────────────────────────────────
-- 5. DURCISSEMENT demander_retrait_posteur (refus si banni ou posteur bloqué)
-- ──────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.demander_retrait_posteur(
    p_posteur_id UUID,
    p_montant NUMERIC,
    p_operateur TEXT,
    p_idempotency_key TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_profile RECORD;
    v_wallet RECORD;
    v_existante RECORD;
    v_id UUID;
    v_montant_entier NUMERIC(12,2);
    v_nouveau_solde NUMERIC(12,2);
BEGIN
    IF p_montant IS NULL OR p_montant < 5000 THEN
        RETURN jsonb_build_object('success', false, 'code', 'SEUIL', 'message', 'Le montant minimum de retrait est de 5 000 FCFA.');
    END IF;
    v_montant_entier := floor(p_montant);

    IF p_idempotency_key IS NULL OR length(trim(p_idempotency_key)) < 8 THEN
        RETURN jsonb_build_object('success', false, 'code', 'IDEMPOTENCE', 'message', 'Clé d''idempotence invalide.');
    END IF;

    -- Contrôle bannissement compte
    SELECT is_banned, banned_until INTO v_profile FROM public.profiles WHERE id = p_posteur_id;
    IF FOUND AND v_profile.is_banned IS TRUE
       AND (v_profile.banned_until IS NULL OR v_profile.banned_until > now()) THEN
        RETURN jsonb_build_object('success', false, 'code', 'ACCOUNT_BANNED', 'message', 'Votre compte est actuellement suspendu : retrait impossible.');
    END IF;

    -- Idempotence : même clé => même résultat, zéro double débit
    SELECT * INTO v_existante FROM public.demandes_retrait_posteurs WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN
        IF v_existante.posteur_id <> p_posteur_id THEN
            RETURN jsonb_build_object('success', false, 'code', 'IDEMPOTENCE', 'message', 'Clé d''idempotence déjà utilisée.');
        END IF;
        RETURN jsonb_build_object(
            'success', true,
            'deja_traite', true,
            'demande_id', v_existante.id,
            'statut', v_existante.statut,
            'montant', v_existante.montant
        );
    END IF;

    -- Verrou exclusif de la ligne portefeuille (anti retraits concurrents)
    SELECT * INTO v_wallet FROM public.posteurs_wallets WHERE user_id = p_posteur_id FOR UPDATE;
    IF NOT FOUND OR v_wallet.est_posteur_actif IS NOT TRUE THEN
        RETURN jsonb_build_object('success', false, 'code', 'STATUT', 'message', 'Espace Posteur non activé.');
    END IF;
    IF v_wallet.est_bloque IS TRUE THEN
        RETURN jsonb_build_object(
            'success', false,
            'code', 'POSTER_LOCKED',
            'message', COALESCE('Votre espace posteur est bloqué : ' || NULLIF(trim(v_wallet.motif_blocage), ''), 'Retrait temporairement bloqué par l''administration cauZon.')
        );
    END IF;
    IF v_wallet.solde_retirable < 5000 THEN
        RETURN jsonb_build_object('success', false, 'code', 'SEUIL', 'message', 'Votre solde disponible n''a pas encore atteint le seuil minimum de 5 000 FCFA.');
    END IF;
    IF v_montant_entier > v_wallet.solde_retirable THEN
        RETURN jsonb_build_object(
            'success', false,
            'code', 'SOLDE_INSUFFISANT',
            'message', format('Montant demandé (%s FCFA) supérieur à votre solde disponible (%s FCFA).', v_montant_entier, v_wallet.solde_retirable),
            'solde_disponible', v_wallet.solde_retirable
        );
    END IF;

    -- Déduction immédiate du montant demandé (partiel ou total)
    UPDATE public.posteurs_wallets
    SET solde_retirable = solde_retirable - v_montant_entier,
        updated_at = now()
    WHERE user_id = p_posteur_id
    RETURNING solde_retirable INTO v_nouveau_solde;

    INSERT INTO public.demandes_retrait_posteurs (posteur_id, montant, operateur, statut, idempotency_key)
    VALUES (p_posteur_id, v_montant_entier, p_operateur, 'en_traitement', p_idempotency_key)
    RETURNING id INTO v_id;

    RETURN jsonb_build_object(
        'success', true,
        'demande_id', v_id,
        'statut', 'en_traitement',
        'montant_retire', v_montant_entier,
        'nouveau_solde_retirable', v_nouveau_solde
    );
END;
$$;

REVOKE ALL ON FUNCTION public.demander_retrait_posteur(UUID, NUMERIC, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.demander_retrait_posteur(UUID, NUMERIC, TEXT, TEXT) TO service_role;

-- ──────────────────────────────────────────────────────────────────────────────
-- 6. RPC ADMIN : admin_set_posteur_lock (Blocage/Déblocage granulaire posteur)
--    Ne touche jamais à user_library_items (immunité bibliothèque préservée).
-- ──────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.admin_set_posteur_lock(
    p_target_user_id UUID,
    p_est_bloque BOOLEAN,
    p_motif TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_lock BOOLEAN := COALESCE(p_est_bloque, false);
    v_clean_motif TEXT := NULLIF(trim(COALESCE(p_motif, '')), '');
BEGIN
    IF NOT public.is_admin() THEN
        RETURN jsonb_build_object('success', false, 'code', 'FORBIDDEN', 'message', 'Action réservée à l''administrateur cauZon.');
    END IF;

    IF p_target_user_id IS NULL THEN
        RETURN jsonb_build_object('success', false, 'code', 'INVALID_USER', 'message', 'Identifiant utilisateur manquant.');
    END IF;

    IF v_lock AND v_clean_motif IS NULL THEN
        v_clean_motif := 'Blocage administratif de l''espace posteur.';
    END IF;

    INSERT INTO public.posteurs_wallets (user_id, est_posteur_actif, est_bloque, motif_blocage, bloque_le)
    VALUES (
        p_target_user_id,
        false,
        v_lock,
        CASE WHEN v_lock THEN v_clean_motif ELSE NULL END,
        CASE WHEN v_lock THEN now() ELSE NULL END
    )
    ON CONFLICT (user_id) DO UPDATE SET
        est_bloque = v_lock,
        motif_blocage = CASE WHEN v_lock THEN v_clean_motif ELSE NULL END,
        bloque_le = CASE WHEN v_lock THEN now() ELSE NULL END,
        updated_at = now();

    RETURN jsonb_build_object(
        'success', true,
        'user_id', p_target_user_id,
        'est_bloque', v_lock,
        'motif_blocage', CASE WHEN v_lock THEN v_clean_motif ELSE NULL END,
        'message', CASE
            WHEN v_lock THEN 'Espace posteur bloqué (publications et retraits gelés, bibliothèque étudiante intacte).'
            ELSE 'Espace posteur débloqué avec succès.'
        END
    );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_set_posteur_lock(UUID, BOOLEAN, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_set_posteur_lock(UUID, BOOLEAN, TEXT) TO authenticated, service_role;

-- ──────────────────────────────────────────────────────────────────────────────
-- 7. PURGE DES ANCIENNES POLICIES STORAGE PERMISSIVES & PLAFOND 5 MO LEGACY
-- ──────────────────────────────────────────────────────────────────────────────
DROP POLICY IF EXISTS "Allow storage insert for all" ON storage.objects;
DROP POLICY IF EXISTS "Allow storage update for all" ON storage.objects;

UPDATE storage.buckets
SET file_size_limit = 5242880,
    allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp', 'application/pdf']
WHERE id = 'cours-documents';

NOTIFY pgrst, 'reload schema';

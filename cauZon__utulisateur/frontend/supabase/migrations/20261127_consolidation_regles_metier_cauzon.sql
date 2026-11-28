-- ==============================================================================
-- cauZon — MIGRATION CONSOLIDÉE : RÈGLES MÉTIER, SÉCURITÉ RLS & RPC ATOMIQUES
-- Projet Supabase cible : wdipnxewpmhdksrlisix
-- Fichier : cauZon__utulisateur/frontend/supabase/migrations/20261127_consolidation_regles_metier_cauzon.sql
--
-- Architecture cible validée :
--   - 100 % Supabase (Auth + Postgres + Edge Functions + Realtime)
--   - Cloudflare R2 privé (r2-signed-url) pour tous les PDF (catalogue + imports)
--   - Couvertures et avatars en accès public dédié
--   - Suppression définitive de l'offre de bienvenue, FedaPay et bypass client
--   - Limite stricte à 2 appareils actifs par compte + cooldown 7 jours sur dissociation
--   - Documents Commerciaux (+50 FCFA posteur) vs Bénévoles (0 FCFA posteur, 100 % cauZon)
--   - Bibliothèques Permanente (200 F / import perso VIP) vs VIP (1 000 F / 30j / 10 docs)
--   - Règle d'immunité de la bibliothèque (soft-delete catalogue + ON DELETE RESTRICT)
--   - Quotas : 21 docs lambda (+21 à 1 500 F) ; 400 Mo posteur (alerte ~380 Mo, +400 Mo à 1 500 F)
--   - Liens de partage uniques et rotatifs par couple (user_id, document_id)
--   - Retraits posteur partiels ou totaux >= 5 000 FCFA avec verrou FOR UPDATE & ledger
--
-- Script 100 % idempotent — à relire et valider avant exécution dans Supabase SQL Editor.
-- ==============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ==============================================================================
-- SECTION 1 : NETTOYAGE DÉFINITIF DES ANCIENNES RÈGLES, VUES & RPC DANGEREUSES
-- ==============================================================================

-- 1.1 Vues legacy à reconstruire proprement en fin de migration
DROP VIEW IF EXISTS public.classement_documents CASCADE;
DROP VIEW IF EXISTS public.vue_comptable_cauzon CASCADE;
DROP VIEW IF EXISTS public.public_posteurs_profiles CASCADE;

-- 1.2 Suppression définitive des anciennes RPC (bienvenue & activation client non sécurisée)
DROP FUNCTION IF EXISTS public.verifier_eligibilite_offre_bienvenue(TEXT) CASCADE;
DROP FUNCTION IF EXISTS public.verifier_eligibilite_offre_bienvenue CASCADE;
DROP FUNCTION IF EXISTS public.debloquer_offre_bienvenue_securisee(TEXT, TEXT) CASCADE;
DROP FUNCTION IF EXISTS public.debloquer_offre_bienvenue_securisee(UUID, TEXT) CASCADE;
DROP FUNCTION IF EXISTS public.debloquer_offre_bienvenue_securisee CASCADE;
DROP FUNCTION IF EXISTS public.supprimer_mon_compte_et_archiver_device(TEXT) CASCADE;
DROP FUNCTION IF EXISTS public.supprimer_mon_compte_et_archiver_device CASCADE;
DROP FUNCTION IF EXISTS public.activer_abonnement_etudiant(NUMERIC, TEXT, TEXT) CASCADE;
DROP FUNCTION IF EXISTS public.activer_abonnement_etudiant CASCADE;
DROP FUNCTION IF EXISTS public.debloquer_document_via_abonnement(UUID, TEXT) CASCADE;
DROP FUNCTION IF EXISTS public.debloquer_document_via_abonnement(TEXT, TEXT) CASCADE;
DROP FUNCTION IF EXISTS public.debloquer_document_via_abonnement CASCADE;
DROP FUNCTION IF EXISTS public.incrementer_solde_posteur(UUID, NUMERIC) CASCADE;
DROP FUNCTION IF EXISTS public.incrementer_solde_posteur CASCADE;

-- 1.3 Suppression définitive des tables legacy (offre de bienvenue & FedaPay)
DROP TABLE IF EXISTS public.appareils_historique_bienvenue CASCADE;
DROP TABLE IF EXISTS public.transactions_fedapay CASCADE;

-- ==============================================================================
-- SECTION 2 : FONCTIONS UTILITAIRES DE BASE (UPDATED_AT & RÔLE ADMIN)
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    NEW.updated_at := now();
    RETURN NEW;
END;
$$;

-- ==============================================================================
-- SECTION 3 : TABLES CONSOLIDÉES & CONTRAINTES STRICTES
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 3.1 TABLE public.profiles (Lambda + Rôle Admin + Quota 21 docs + Cooldown 7j)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.profiles (
    id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    email TEXT,
    username TEXT,
    nom_complet TEXT,
    avatar_url TEXT,
    role TEXT NOT NULL DEFAULT 'lambda',
    library_quota_limit INT NOT NULL DEFAULT 21,
    last_device_revocation_at TIMESTAMPTZ NULL,
    est_actif BOOLEAN NOT NULL DEFAULT true,
    desactive_le TIMESTAMPTZ NULL,
    is_banned BOOLEAN NOT NULL DEFAULT false,
    banned_until TIMESTAMPTZ NULL,
    ban_reason TEXT NULL,
    push_token TEXT NULL,
    derniere_activite_notif TIMESTAMPTZ NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.profiles
    ADD COLUMN IF NOT EXISTS email TEXT,
    ADD COLUMN IF NOT EXISTS username TEXT,
    ADD COLUMN IF NOT EXISTS nom_complet TEXT,
    ADD COLUMN IF NOT EXISTS avatar_url TEXT,
    ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'lambda',
    ADD COLUMN IF NOT EXISTS library_quota_limit INT NOT NULL DEFAULT 21,
    ADD COLUMN IF NOT EXISTS last_device_revocation_at TIMESTAMPTZ NULL,
    ADD COLUMN IF NOT EXISTS est_actif BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS desactive_le TIMESTAMPTZ NULL,
    ADD COLUMN IF NOT EXISTS is_banned BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS banned_until TIMESTAMPTZ NULL,
    ADD COLUMN IF NOT EXISTS ban_reason TEXT NULL,
    ADD COLUMN IF NOT EXISTS push_token TEXT NULL,
    ADD COLUMN IF NOT EXISTS derniere_activite_notif TIMESTAMPTZ NULL,
    ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

-- Rattrapage propre des anciens quotas (75 / 125 / 250 / NULL -> 21 ou multiples de 21 valides)
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name = 'quota_documents_lambda'
    ) THEN
        UPDATE public.profiles
        SET library_quota_limit = CASE
            WHEN quota_documents_lambda IS NOT NULL AND quota_documents_lambda >= 21 AND quota_documents_lambda NOT IN (75, 125, 250)
                THEN quota_documents_lambda
            ELSE 21
        END
        WHERE library_quota_limit IS NULL OR library_quota_limit < 21 OR library_quota_limit IN (75, 125, 250);
    ELSE
        UPDATE public.profiles
        SET library_quota_limit = 21
        WHERE library_quota_limit IS NULL OR library_quota_limit < 21 OR library_quota_limit IN (75, 125, 250);
    END IF;
END $$;

-- Rétro-remplissage des emails depuis auth.users si manquants
UPDATE public.profiles p
SET email = u.email
FROM auth.users u
WHERE p.id = u.id AND (p.email IS NULL OR trim(p.email) = '');

-- Suppression des anciennes colonnes ambiguës/obsolètes sur profiles
ALTER TABLE public.profiles
    DROP COLUMN IF EXISTS phone_number,
    DROP COLUMN IF EXISTS telephone_facturation_temporaire,
    DROP COLUMN IF EXISTS has_extended_storage,
    DROP COLUMN IF EXISTS storage_limit,
    DROP COLUMN IF EXISTS quota_documents_lambda,
    DROP COLUMN IF EXISTS documents_acquis_count,
    DROP COLUMN IF EXISTS device_id;

ALTER TABLE public.profiles DROP CONSTRAINT IF EXISTS chk_profiles_role;
ALTER TABLE public.profiles
    ADD CONSTRAINT chk_profiles_role CHECK (role IN ('lambda', 'admin'));

ALTER TABLE public.profiles DROP CONSTRAINT IF EXISTS chk_profiles_library_quota;
ALTER TABLE public.profiles
    ADD CONSTRAINT chk_profiles_library_quota CHECK (library_quota_limit >= 21);

CREATE INDEX IF NOT EXISTS idx_profiles_email ON public.profiles(email);
CREATE INDEX IF NOT EXISTS idx_profiles_role ON public.profiles(role);

-- Helper SECURITY DEFINER anti-récursion RLS pour vérifier le statut administrateur
CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT (
        COALESCE((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin', false)
        OR EXISTS (
            SELECT 1
            FROM public.profiles p
            WHERE p.id = auth.uid()
              AND p.role = 'admin'
              AND p.est_actif = true
              AND p.is_banned = false
        )
    );
$$;

REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_admin() TO authenticated, service_role;

-- Trigger d'auto-création du profil à l'inscription dans auth.users
CREATE OR REPLACE FUNCTION public.handle_new_auth_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    INSERT INTO public.profiles (id, email, username, nom_complet, avatar_url, role, library_quota_limit)
    VALUES (
        NEW.id,
        NEW.email,
        COALESCE(NEW.raw_user_meta_data ->> 'full_name', NEW.raw_user_meta_data ->> 'name', split_part(COALESCE(NEW.email, ''), '@', 1)),
        COALESCE(NEW.raw_user_meta_data ->> 'full_name', NEW.raw_user_meta_data ->> 'name'),
        COALESCE(NEW.raw_user_meta_data ->> 'avatar_url', NEW.raw_user_meta_data ->> 'picture'),
        'lambda',
        21
    )
    ON CONFLICT (id) DO UPDATE SET
        email = COALESCE(EXCLUDED.email, public.profiles.email),
        updated_at = now();
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
    AFTER INSERT ON auth.users
    FOR EACH ROW
    EXECUTE FUNCTION public.handle_new_auth_user();

-- ------------------------------------------------------------------------------
-- 3.2 TABLE public.user_devices (Limite stricte à 2 appareils actifs max)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.user_devices (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    device_fingerprint TEXT NOT NULL,
    device_name TEXT NOT NULL DEFAULT 'Appareil cauZon',
    platform TEXT NOT NULL DEFAULT 'web_mobile',
    is_active BOOLEAN NOT NULL DEFAULT true,
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    revoked_at TIMESTAMPTZ NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_user_devices_platform CHECK (platform IN ('android', 'ios', 'web_desktop', 'web_mobile')),
    CONSTRAINT uq_user_devices_user_fp UNIQUE (user_id, device_fingerprint)
);

CREATE INDEX IF NOT EXISTS idx_user_devices_user_active
    ON public.user_devices(user_id)
    WHERE is_active = true;

-- ------------------------------------------------------------------------------
-- 3.3 TABLE public.posteurs_wallets (Quota 400 Mo, Alerte 380 Mo, Solde Live)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.posteurs_wallets (
    user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    est_posteur_actif BOOLEAN NOT NULL DEFAULT false,
    pseudo_createur TEXT NULL,
    bio_createur TEXT NULL,
    avatar_url TEXT NULL,
    quota_stockage_mo NUMERIC(10,2) NOT NULL DEFAULT 400.00,
    seuil_alerte_stockage_mo NUMERIC(10,2) NOT NULL DEFAULT 380.00,
    espace_utilise_mo NUMERIC(10,2) NOT NULL DEFAULT 0.00,
    solde_retirable NUMERIC(12,2) NOT NULL DEFAULT 0.00,
    cumul_gains_historique NUMERIC(12,2) NOT NULL DEFAULT 0.00,
    total_acquisitions_recues INT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.posteurs_wallets
    ADD COLUMN IF NOT EXISTS est_posteur_actif BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS pseudo_createur TEXT NULL,
    ADD COLUMN IF NOT EXISTS bio_createur TEXT NULL,
    ADD COLUMN IF NOT EXISTS avatar_url TEXT NULL,
    ADD COLUMN IF NOT EXISTS quota_stockage_mo NUMERIC(10,2) NOT NULL DEFAULT 400.00,
    ADD COLUMN IF NOT EXISTS seuil_alerte_stockage_mo NUMERIC(10,2) NOT NULL DEFAULT 380.00,
    ADD COLUMN IF NOT EXISTS espace_utilise_mo NUMERIC(10,2) NOT NULL DEFAULT 0.00,
    ADD COLUMN IF NOT EXISTS solde_retirable NUMERIC(12,2) NOT NULL DEFAULT 0.00,
    ADD COLUMN IF NOT EXISTS cumul_gains_historique NUMERIC(12,2) NOT NULL DEFAULT 0.00,
    ADD COLUMN IF NOT EXISTS total_acquisitions_recues INT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

-- Fusionner l'ancienne colonne doublon gains_cumules si présente, puis la supprimer
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'posteurs_wallets' AND column_name = 'gains_cumules'
    ) THEN
        UPDATE public.posteurs_wallets
        SET cumul_gains_historique = GREATEST(COALESCE(cumul_gains_historique, 0), COALESCE(gains_cumules, 0));
        ALTER TABLE public.posteurs_wallets DROP COLUMN gains_cumules;
    END IF;
END $$;

UPDATE public.posteurs_wallets
SET quota_stockage_mo = GREATEST(COALESCE(quota_stockage_mo, 400.00), 400.00),
    seuil_alerte_stockage_mo = GREATEST(COALESCE(quota_stockage_mo, 400.00) - 20.00, 380.00),
    espace_utilise_mo = GREATEST(COALESCE(espace_utilise_mo, 0.00), 0.00),
    solde_retirable = GREATEST(COALESCE(solde_retirable, 0.00), 0.00),
    cumul_gains_historique = GREATEST(COALESCE(cumul_gains_historique, 0.00), 0.00);

ALTER TABLE public.posteurs_wallets DROP CONSTRAINT IF EXISTS chk_solde_positif;
ALTER TABLE public.posteurs_wallets DROP CONSTRAINT IF EXISTS chk_espace_positif;
ALTER TABLE public.posteurs_wallets DROP CONSTRAINT IF EXISTS chk_quota_posteur_min;
ALTER TABLE public.posteurs_wallets
    ADD CONSTRAINT chk_solde_positif CHECK (solde_retirable >= 0),
    ADD CONSTRAINT chk_espace_positif CHECK (espace_utilise_mo >= 0),
    ADD CONSTRAINT chk_quota_posteur_min CHECK (quota_stockage_mo >= 400.00);

CREATE INDEX IF NOT EXISTS idx_posteurs_wallets_actif ON public.posteurs_wallets(est_posteur_actif);

-- Vue publique vitrine (style TikTok) — n'expose JAMAIS le solde financier privé
CREATE OR REPLACE VIEW public.public_posteurs_profiles AS
SELECT
    pw.user_id,
    pw.est_posteur_actif,
    pw.pseudo_createur,
    pw.bio_createur,
    pw.avatar_url,
    pw.total_acquisitions_recues,
    pw.created_at
FROM public.posteurs_wallets pw
WHERE pw.est_posteur_actif = true;

GRANT SELECT ON public.public_posteurs_profiles TO anon, authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 3.4 TABLE public.documents (Commercial vs Bénévole, Prix 200 F, Soft-Delete)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.documents (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    author_id UUID NULL REFERENCES auth.users(id) ON DELETE SET NULL,
    author_pseudo TEXT NULL,
    author_avatar_url TEXT NULL,
    titre TEXT NOT NULL,
    categorie TEXT NOT NULL DEFAULT 'Général',
    tags TEXT NULL,
    description TEXT NOT NULL DEFAULT '',
    cover_url TEXT NULL,
    file_path TEXT NOT NULL,
    file_key TEXT NULL,
    storage_provider TEXT NOT NULL DEFAULT 'r2',
    nombre_pages INT NOT NULL DEFAULT 1,
    pages_gratuites INT NOT NULL DEFAULT 2,
    limite_apercu_pages INT NOT NULL DEFAULT 2,
    limite_apercu_type TEXT NOT NULL DEFAULT 'page',
    limite_apercu_valeur INT NOT NULL DEFAULT 2,
    taille_mo NUMERIC(8,2) NOT NULL DEFAULT 1.00,
    file_size_bytes BIGINT NOT NULL DEFAULT 0,
    prix INT NOT NULL DEFAULT 200,
    nature_publication TEXT NOT NULL DEFAULT 'commercial',
    est_certifie BOOLEAN NOT NULL DEFAULT false,
    est_verrouille BOOLEAN NOT NULL DEFAULT true,
    downloads_count INT NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'published',
    scheduled_at TIMESTAMPTZ NULL,
    importance_level TEXT NULL DEFAULT 'normal',
    deleted_at TIMESTAMPTZ NULL,
    deleted_by UUID NULL REFERENCES auth.users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.documents
    ADD COLUMN IF NOT EXISTS author_id UUID NULL REFERENCES auth.users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS author_pseudo TEXT NULL,
    ADD COLUMN IF NOT EXISTS author_avatar_url TEXT NULL,
    ADD COLUMN IF NOT EXISTS tags TEXT NULL,
    ADD COLUMN IF NOT EXISTS file_key TEXT NULL,
    ADD COLUMN IF NOT EXISTS storage_provider TEXT NOT NULL DEFAULT 'r2',
    ADD COLUMN IF NOT EXISTS nombre_pages INT NOT NULL DEFAULT 1,
    ADD COLUMN IF NOT EXISTS pages_gratuites INT NOT NULL DEFAULT 2,
    ADD COLUMN IF NOT EXISTS limite_apercu_pages INT NOT NULL DEFAULT 2,
    ADD COLUMN IF NOT EXISTS limite_apercu_type TEXT NOT NULL DEFAULT 'page',
    ADD COLUMN IF NOT EXISTS limite_apercu_valeur INT NOT NULL DEFAULT 2,
    ADD COLUMN IF NOT EXISTS taille_mo NUMERIC(8,2) NOT NULL DEFAULT 1.00,
    ADD COLUMN IF NOT EXISTS file_size_bytes BIGINT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS est_certifie BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS est_verrouille BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS scheduled_at TIMESTAMPTZ NULL,
    ADD COLUMN IF NOT EXISTS importance_level TEXT NULL DEFAULT 'normal',
    ADD COLUMN IF NOT EXISTS nature_publication TEXT NOT NULL DEFAULT 'commercial',
    ADD COLUMN IF NOT EXISTS downloads_count INT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ NULL,
    ADD COLUMN IF NOT EXISTS deleted_by UUID NULL REFERENCES auth.users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

ALTER TABLE public.documents ALTER COLUMN prix SET DEFAULT 200;

-- Normalisation des données existantes avant pose des contraintes CHECK
UPDATE public.documents
SET nature_publication = 'commercial'
WHERE nature_publication IS NULL OR author_id IS NULL;

UPDATE public.documents
SET prix = 200
WHERE prix IS NULL OR prix <= 0 OR author_id IS NOT NULL;

UPDATE public.documents
SET nombre_pages = GREATEST(COALESCE(nombre_pages, 1), 1),
    pages_gratuites = LEAST(GREATEST(COALESCE(pages_gratuites, limite_apercu_pages, 1), 1), GREATEST(COALESCE(nombre_pages, 1), 1)),
    taille_mo = LEAST(GREATEST(COALESCE(taille_mo, 0.10), 0.01), 100.00),
    downloads_count = GREATEST(COALESCE(downloads_count, 0), 0),
    status = CASE
        WHEN status IN ('published', 'scheduled', 'inactif', 'deleted') THEN status
        ELSE 'published'
    END;

ALTER TABLE public.documents DROP CONSTRAINT IF EXISTS chk_documents_max_taille_100mo;
ALTER TABLE public.documents DROP CONSTRAINT IF EXISTS chk_documents_nature_publication;
ALTER TABLE public.documents DROP CONSTRAINT IF EXISTS chk_documents_admin_jamais_benevole;
ALTER TABLE public.documents DROP CONSTRAINT IF EXISTS chk_documents_status;
ALTER TABLE public.documents DROP CONSTRAINT IF EXISTS chk_documents_storage_provider;
ALTER TABLE public.documents DROP CONSTRAINT IF EXISTS chk_documents_pages;
ALTER TABLE public.documents DROP CONSTRAINT IF EXISTS chk_documents_prix_positif;

ALTER TABLE public.documents
    ADD CONSTRAINT chk_documents_max_taille_100mo CHECK (taille_mo > 0 AND taille_mo <= 100.00),
    ADD CONSTRAINT chk_documents_nature_publication CHECK (nature_publication IN ('commercial', 'benevole')),
    ADD CONSTRAINT chk_documents_admin_jamais_benevole CHECK (author_id IS NOT NULL OR nature_publication = 'commercial'),
    ADD CONSTRAINT chk_documents_status CHECK (status IN ('published', 'scheduled', 'inactif', 'deleted')),
    ADD CONSTRAINT chk_documents_storage_provider CHECK (storage_provider IN ('r2', 'supabase')),
    ADD CONSTRAINT chk_documents_pages CHECK (nombre_pages >= 1 AND pages_gratuites >= 1 AND pages_gratuites <= nombre_pages),
    ADD CONSTRAINT chk_documents_prix_positif CHECK (prix >= 0);

CREATE INDEX IF NOT EXISTS idx_documents_author_id ON public.documents(author_id);
CREATE INDEX IF NOT EXISTS idx_documents_catalogue_actif ON public.documents(created_at DESC) WHERE status = 'published' AND deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_documents_categorie ON public.documents(categorie) WHERE status = 'published' AND deleted_at IS NULL;

-- ------------------------------------------------------------------------------
-- 3.5 TABLE public.payment_intents (Intents FeexPay créés côté serveur)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.payment_intents (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    type_operation TEXT NOT NULL,
    document_id UUID NULL REFERENCES public.documents(id) ON DELETE SET NULL,
    expected_amount NUMERIC(10,2) NOT NULL,
    idempotency_key TEXT UNIQUE NOT NULL,
    feexpay_reference TEXT UNIQUE NULL,
    operateur TEXT NULL,
    statut TEXT NOT NULL DEFAULT 'pending',
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_payment_intents_type CHECK (type_operation IN ('achat_acte', 'abonnement_vip', 'extension_lambda', 'extension_posteur')),
    CONSTRAINT chk_payment_intents_amount CHECK (expected_amount IN (200, 1000, 1500)),
    CONSTRAINT chk_payment_intents_statut CHECK (statut IN ('pending', 'succeeded', 'failed', 'cancelled'))
);

CREATE INDEX IF NOT EXISTS idx_payment_intents_user_id ON public.payment_intents(user_id);
CREATE INDEX IF NOT EXISTS idx_payment_intents_statut ON public.payment_intents(statut, created_at DESC);

-- ------------------------------------------------------------------------------
-- 3.6 TABLE public.abonnements_etudiants (1 000 FCFA / 30 jours / 10 acquisitions)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.abonnements_etudiants (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    formule TEXT NOT NULL DEFAULT 'mensuel_1000',
    montant_paye NUMERIC(10,2) NOT NULL DEFAULT 1000.00,
    date_debut TIMESTAMPTZ NOT NULL DEFAULT now(),
    date_fin TIMESTAMPTZ NOT NULL,
    quota_documents_autorises INT NOT NULL DEFAULT 10,
    acquisitions_utilisees INT NOT NULL DEFAULT 0,
    documents_debloques_ids UUID[] NOT NULL DEFAULT '{}',
    statut TEXT NOT NULL DEFAULT 'actif',
    reference_paiement_feexpay TEXT UNIQUE NULL,
    payment_intent_id UUID UNIQUE NULL REFERENCES public.payment_intents(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.abonnements_etudiants
    ADD COLUMN IF NOT EXISTS formule TEXT NOT NULL DEFAULT 'mensuel_1000',
    ADD COLUMN IF NOT EXISTS montant_paye NUMERIC(10,2) NOT NULL DEFAULT 1000.00,
    ADD COLUMN IF NOT EXISTS reference_paiement_feexpay TEXT UNIQUE NULL,
    ADD COLUMN IF NOT EXISTS quota_documents_autorises INT NOT NULL DEFAULT 10,
    ADD COLUMN IF NOT EXISTS documents_debloques_ids UUID[] NOT NULL DEFAULT '{}',
    ADD COLUMN IF NOT EXISTS acquisitions_utilisees INT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS payment_intent_id UUID UNIQUE NULL REFERENCES public.payment_intents(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

UPDATE public.abonnements_etudiants
SET acquisitions_utilisees = GREATEST(COALESCE(acquisitions_utilisees, 0), COALESCE(cardinality(documents_debloques_ids), 0));

ALTER TABLE public.abonnements_etudiants DROP CONSTRAINT IF EXISTS chk_quota_autorises;
ALTER TABLE public.abonnements_etudiants DROP CONSTRAINT IF EXISTS chk_abonnements_statut;
ALTER TABLE public.abonnements_etudiants
    ADD CONSTRAINT chk_quota_autorises CHECK (quota_documents_autorises >= 0 AND acquisitions_utilisees >= 0 AND acquisitions_utilisees <= quota_documents_autorises),
    ADD CONSTRAINT chk_abonnements_statut CHECK (statut IN ('actif', 'expire', 'resilie'));

CREATE INDEX IF NOT EXISTS idx_abonnements_user_actif ON public.abonnements_etudiants(user_id, date_fin DESC) WHERE statut = 'actif';

-- ------------------------------------------------------------------------------
-- 3.7 TABLE public.user_library_items (Permanente vs VIP vs Import Perso + Immunité)
--     ON DELETE RESTRICT sur document_id => un document déjà en bibliothèque ne
--     peut JAMAIS être supprimé en cascade depuis le catalogue central !
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.user_library_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    document_id UUID NULL REFERENCES public.documents(id) ON DELETE RESTRICT,
    library_type TEXT NOT NULL,
    source_type TEXT NOT NULL,
    abonnement_id UUID NULL REFERENCES public.abonnements_etudiants(id) ON DELETE SET NULL,
    expires_at TIMESTAMPTZ NULL,
    montant_paye NUMERIC(10,2) NOT NULL DEFAULT 0.00,
    -- Champs dédiés aux imports PDF personnels (uniquement si VIP actif)
    custom_title TEXT NULL,
    folder_name TEXT NOT NULL DEFAULT 'Documents Personnels',
    personal_file_key TEXT NULL,
    file_size_bytes BIGINT NOT NULL DEFAULT 0,
    page_count INT NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_user_library_type CHECK (library_type IN ('permanent', 'vip')),
    CONSTRAINT chk_user_library_source CHECK (source_type IN ('purchase_200', 'vip_acquisition', 'personal_import')),
    CONSTRAINT chk_user_library_coherence CHECK (
        (source_type = 'purchase_200' AND document_id IS NOT NULL AND library_type = 'permanent' AND expires_at IS NULL)
        OR
        (source_type = 'vip_acquisition' AND document_id IS NOT NULL AND library_type = 'vip' AND expires_at IS NOT NULL)
        OR
        (source_type = 'personal_import' AND document_id IS NULL AND library_type = 'permanent' AND expires_at IS NULL AND personal_file_key IS NOT NULL)
    )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_user_library_user_doc
    ON public.user_library_items(user_id, document_id)
    WHERE document_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_user_library_user_id ON public.user_library_items(user_id, library_type);
CREATE INDEX IF NOT EXISTS idx_user_library_doc_id ON public.user_library_items(document_id) WHERE document_id IS NOT NULL;

-- Migration idempotente des données légitimes depuis les anciennes tables (hors offre de bienvenue)
DO $$
BEGIN
    -- A. Migrer les acquisitions payantes / VIP existantes (user_id et document_id valides)
    IF EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = 'acquisitions'
    ) THEN
        ALTER TABLE public.acquisitions
            ADD COLUMN IF NOT EXISTS is_vip_consultation BOOLEAN DEFAULT false,
            ADD COLUMN IF NOT EXISTS montant_paye NUMERIC DEFAULT 0,
            ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT now();

        IF EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'acquisitions' AND column_name = 'is_welcome_offer'
        ) THEN
            INSERT INTO public.user_library_items (
                user_id, document_id, library_type, source_type, expires_at, montant_paye, created_at
            )
            SELECT
                a.user_id,
                a.document_id,
                CASE WHEN COALESCE(a.is_vip_consultation, false) THEN 'vip' ELSE 'permanent' END,
                CASE WHEN COALESCE(a.is_vip_consultation, false) THEN 'vip_acquisition' ELSE 'purchase_200' END,
                CASE WHEN COALESCE(a.is_vip_consultation, false) THEN COALESCE(a.created_at, now()) + interval '30 days' ELSE NULL END,
                COALESCE(a.montant_paye, CASE WHEN COALESCE(a.is_vip_consultation, false) THEN 0 ELSE 200 END),
                COALESCE(a.created_at, now())
            FROM public.acquisitions a
            INNER JOIN auth.users u ON u.id = a.user_id
            INNER JOIN public.documents d ON d.id = a.document_id
            WHERE COALESCE(a.is_welcome_offer, false) = false
            ON CONFLICT (user_id, document_id) WHERE document_id IS NOT NULL DO NOTHING;

            -- Suppression définitive de la colonne is_welcome_offer
            ALTER TABLE public.acquisitions DROP COLUMN is_welcome_offer;
        END IF;
    END IF;

    -- B. Migrer les documents personnels importés depuis user_library_documents si existante
    IF EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = 'user_library_documents'
    ) THEN
        INSERT INTO public.user_library_items (
            user_id, document_id, library_type, source_type,
            custom_title, folder_name, personal_file_key, file_size_bytes, page_count, created_at
        )
        SELECT
            uld.user_id,
            NULL,
            'permanent',
            'personal_import',
            uld.title,
            COALESCE(uld.folder_name, 'Documents Personnels'),
            uld.file_path,
            COALESCE(uld.file_size_bytes, 0),
            GREATEST(COALESCE(uld.page_count, 1), 1),
            COALESCE(uld.created_at, now())
        FROM public.user_library_documents uld
        INNER JOIN auth.users u ON u.id = uld.user_id
        WHERE NOT EXISTS (
            SELECT 1 FROM public.user_library_items x
            WHERE x.user_id = uld.user_id
              AND x.source_type = 'personal_import'
              AND x.personal_file_key = uld.file_path
        );
    END IF;
END $$;

-- Recalcul initial du compteur unifié Téléchargements sur documents
UPDATE public.documents d
SET downloads_count = GREATEST(
    d.downloads_count,
    COALESCE((SELECT COUNT(*) FROM public.user_library_items uli WHERE uli.document_id = d.id), 0)
);

-- ------------------------------------------------------------------------------
-- 3.8 TABLE public.document_share_links (Liens uniques & rotatifs par couple)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.document_share_links (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    document_id UUID NOT NULL REFERENCES public.documents(id) ON DELETE CASCADE,
    token TEXT UNIQUE NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    revoked_at TIMESTAMPTZ NULL
);

-- Index unique partiel : 1 seul lien actif à la fois pour un couple (user_id, document_id)
-- Indépendance absolue entre utilisateurs différents ET entre documents différents.
CREATE UNIQUE INDEX IF NOT EXISTS uq_active_share_link_per_user_doc
    ON public.document_share_links(user_id, document_id)
    WHERE is_active = true;

CREATE INDEX IF NOT EXISTS idx_share_links_token_active
    ON public.document_share_links(token)
    WHERE is_active = true;

-- ------------------------------------------------------------------------------
-- 3.9 TABLE public.ledger_transactions (Grand Livre Financier Immuable)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.ledger_transactions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    idempotency_key TEXT UNIQUE NOT NULL,
    reference_externe TEXT UNIQUE NULL,
    type_operation TEXT NOT NULL,
    user_id UUID NULL REFERENCES auth.users(id) ON DELETE SET NULL,
    posteur_id UUID NULL REFERENCES auth.users(id) ON DELETE SET NULL,
    document_id UUID NULL REFERENCES public.documents(id) ON DELETE SET NULL,
    montant_brut NUMERIC(12,2) NOT NULL DEFAULT 0.00,
    part_posteur NUMERIC(12,2) NOT NULL DEFAULT 0.00,
    part_cauzon_brute NUMERIC(12,2) NOT NULL DEFAULT 0.00,
    frais_passerelle_estimes NUMERIC(12,2) NOT NULL DEFAULT 0.00,
    part_cauzon_nette NUMERIC(12,2) NOT NULL DEFAULT 0.00,
    statut TEXT NOT NULL DEFAULT 'complete',
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ledger_user_id ON public.ledger_transactions(user_id);
CREATE INDEX IF NOT EXISTS idx_ledger_posteur_id ON public.ledger_transactions(posteur_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ledger_type ON public.ledger_transactions(type_operation);
CREATE INDEX IF NOT EXISTS idx_ledger_created_at ON public.ledger_transactions(created_at DESC);

-- ------------------------------------------------------------------------------
-- 3.10 TABLE public.demandes_retrait_posteurs (Seuil >= 5 000 F, zéro téléphone stocké)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.demandes_retrait_posteurs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    posteur_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    montant NUMERIC(12,2) NOT NULL,
    operateur TEXT NOT NULL,
    statut TEXT NOT NULL DEFAULT 'en_attente',
    idempotency_key TEXT UNIQUE NOT NULL,
    reference_feexpay_payout TEXT UNIQUE NULL,
    motif_rejet TEXT NULL,
    traite_par UUID NULL REFERENCES auth.users(id) ON DELETE SET NULL,
    traite_le TIMESTAMPTZ NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_seuil_minimum_retrait CHECK (montant >= 5000),
    CONSTRAINT chk_demandes_retrait_statut CHECK (statut IN ('en_attente', 'en_traitement', 'valide', 'rejete'))
);

CREATE INDEX IF NOT EXISTS idx_demandes_retrait_posteur ON public.demandes_retrait_posteurs(posteur_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_demandes_retrait_statut ON public.demandes_retrait_posteurs(statut);

-- ==============================================================================
-- SECTION 4 : TRIGGERS D'INTÉGRITÉ MÉTIER & ANTI-FRAUDE
-- ==============================================================================

-- 4.1 Triggers updated_at
DROP TRIGGER IF EXISTS trg_profiles_updated_at ON public.profiles;
CREATE TRIGGER trg_profiles_updated_at BEFORE UPDATE ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_user_devices_updated_at ON public.user_devices;
CREATE TRIGGER trg_user_devices_updated_at BEFORE UPDATE ON public.user_devices FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_posteurs_wallets_updated_at ON public.posteurs_wallets;
CREATE TRIGGER trg_posteurs_wallets_updated_at BEFORE UPDATE ON public.posteurs_wallets FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_documents_updated_at ON public.documents;
CREATE TRIGGER trg_documents_updated_at BEFORE UPDATE ON public.documents FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_payment_intents_updated_at ON public.payment_intents;
CREATE TRIGGER trg_payment_intents_updated_at BEFORE UPDATE ON public.payment_intents FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_abonnements_updated_at ON public.abonnements_etudiants;
CREATE TRIGGER trg_abonnements_updated_at BEFORE UPDATE ON public.abonnements_etudiants FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_user_library_updated_at ON public.user_library_items;
CREATE TRIGGER trg_user_library_updated_at BEFORE UPDATE ON public.user_library_items FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_demandes_retrait_updated_at ON public.demandes_retrait_posteurs;
CREATE TRIGGER trg_demandes_retrait_updated_at BEFORE UPDATE ON public.demandes_retrait_posteurs FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 4.2 Validation stricte des documents (verrouillage prix, admin != bénévole, quota posteur, sync profil)
CREATE OR REPLACE FUNCTION public.trg_validate_document_before_write()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_wallet RECORD;
    v_is_admin BOOLEAN := public.is_admin();
    v_is_trusted BOOLEAN := (auth.role() = 'service_role' OR current_setting('cauzon.trusted_rpc', true) = 'on');
BEGIN
    -- A. Interdiction absolue pour l'administrateur cauZon de publier un document bénévole
    IF NEW.author_id IS NULL THEN
        NEW.nature_publication := 'commercial';
    ELSIF v_is_admin AND NOT v_is_trusted AND NEW.nature_publication = 'benevole' AND NEW.author_id = auth.uid() THEN
        RAISE EXCEPTION 'L''administrateur cauZon ne publie jamais de document bénévole (toujours commercial, 100 %% recettes cauZon).';
    END IF;

    -- B. Cohérence pages gratuites <= nombre_pages
    NEW.nombre_pages := GREATEST(COALESCE(NEW.nombre_pages, 1), 1);
    NEW.pages_gratuites := LEAST(GREATEST(COALESCE(NEW.pages_gratuites, 1), 1), NEW.nombre_pages);
    NEW.limite_apercu_pages := NEW.pages_gratuites;
    NEW.limite_apercu_type := 'page';
    NEW.limite_apercu_valeur := NEW.pages_gratuites;

    -- C. Règles spécifiques aux publications d'un posteur (hors opérations internes RPC/service_role)
    IF NEW.author_id IS NOT NULL AND NOT v_is_trusted THEN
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

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_lock_doc_price_insert ON public.documents;
DROP TRIGGER IF EXISTS trg_lock_doc_price_update ON public.documents;
DROP TRIGGER IF EXISTS trg_sync_document_author ON public.documents;
DROP TRIGGER IF EXISTS trg_validate_document_before_write ON public.documents;
CREATE TRIGGER trg_validate_document_before_write
    BEFORE INSERT OR UPDATE ON public.documents
    FOR EACH ROW
    EXECUTE FUNCTION public.trg_validate_document_before_write();

-- 4.3 Recalcul serveur automatique de l'espace stockage posteur (en Mo)
CREATE OR REPLACE FUNCTION public.trg_recompute_poster_storage()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_author UUID;
    v_total_mo NUMERIC(10,2);
BEGIN
    v_author := COALESCE(NEW.author_id, OLD.author_id);
    IF v_author IS NOT NULL THEN
        SELECT COALESCE(SUM(taille_mo), 0.00) INTO v_total_mo
        FROM public.documents
        WHERE author_id = v_author
          AND deleted_at IS NULL
          AND status <> 'deleted';

        UPDATE public.posteurs_wallets
        SET espace_utilise_mo = v_total_mo,
            updated_at = now()
        WHERE user_id = v_author;
    END IF;
    RETURN COALESCE(NEW, OLD);
END;
$$;

DROP TRIGGER IF EXISTS trg_recompute_poster_storage ON public.documents;
CREATE TRIGGER trg_recompute_poster_storage
    AFTER INSERT OR UPDATE OF taille_mo, deleted_at, status OR DELETE ON public.documents
    FOR EACH ROW
    EXECUTE FUNCTION public.trg_recompute_poster_storage();

-- 4.4 Synchronisation profil posteur -> documents
CREATE OR REPLACE FUNCTION public.trg_sync_posteur_wallets_to_docs()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    UPDATE public.documents
    SET author_pseudo = NEW.pseudo_createur,
        author_avatar_url = NEW.avatar_url
    WHERE author_id = NEW.user_id;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_wallet_to_docs ON public.posteurs_wallets;
CREATE TRIGGER trg_sync_wallet_to_docs
    AFTER UPDATE OF pseudo_createur, avatar_url ON public.posteurs_wallets
    FOR EACH ROW
    EXECUTE FUNCTION public.trg_sync_posteur_wallets_to_docs();

-- 4.5 Garde Anti-Auto-Achat absolue sur user_library_items
CREATE OR REPLACE FUNCTION public.trg_guard_anti_auto_achat_library()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_author_id UUID;
BEGIN
    IF NEW.document_id IS NOT NULL THEN
        SELECT author_id INTO v_author_id FROM public.documents WHERE id = NEW.document_id;
        IF v_author_id IS NOT NULL AND v_author_id = NEW.user_id THEN
            RAISE EXCEPTION 'Opération interdite : un posteur ne peut jamais acheter ni acquérir son propre document.';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_anti_auto_achat_library ON public.user_library_items;
CREATE TRIGGER trg_guard_anti_auto_achat_library
    BEFORE INSERT OR UPDATE OF document_id, user_id ON public.user_library_items
    FOR EACH ROW
    EXECUTE FUNCTION public.trg_guard_anti_auto_achat_library();

-- ==============================================================================
-- SECTION 5 : POLITIQUES RLS STRICTES (ZÉRO USING(true) EN ÉCRITURE CLIENT)
-- ==============================================================================

-- Fonction utilitaire interne pour purger proprement toutes les anciennes policies d'une table
DO $$
DECLARE
    r RECORD;
BEGIN
    FOR r IN
        SELECT schemaname, tablename, policyname
        FROM pg_policies
        WHERE schemaname = 'public'
          AND tablename IN (
              'profiles', 'user_devices', 'posteurs_wallets', 'documents',
              'abonnements_etudiants', 'user_library_items', 'document_share_links',
              'payment_intents', 'ledger_transactions', 'demandes_retrait_posteurs',
              'acquisitions', 'user_library_documents', 'push_tokens',
              'settings', 'annonces_bannieres', 'feedbacks'
          )
    LOOP
        EXECUTE format('DROP POLICY IF EXISTS %I ON %I.%I;', r.policyname, r.schemaname, r.tablename);
    END LOOP;
END $$;

-- 5.1 profiles
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.profiles FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.profiles TO authenticated;
GRANT UPDATE (username, nom_complet, avatar_url, push_token, derniere_activite_notif, updated_at) ON public.profiles TO authenticated;
GRANT ALL ON public.profiles TO service_role;

CREATE POLICY "profiles_select_own_or_admin"
    ON public.profiles FOR SELECT TO authenticated
    USING (auth.uid() = id OR public.is_admin());

CREATE POLICY "profiles_update_own"
    ON public.profiles FOR UPDATE TO authenticated
    USING (auth.uid() = id)
    WITH CHECK (auth.uid() = id);

CREATE POLICY "profiles_service_all"
    ON public.profiles FOR ALL TO service_role
    USING (true) WITH CHECK (true);

-- 5.2 user_devices (écritures 100 % via RPC register_or_verify_device / revoke_user_device)
ALTER TABLE public.user_devices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.user_devices FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.user_devices TO authenticated;
GRANT ALL ON public.user_devices TO service_role;

CREATE POLICY "user_devices_select_own_or_admin"
    ON public.user_devices FOR SELECT TO authenticated
    USING (auth.uid() = user_id OR public.is_admin());

CREATE POLICY "user_devices_service_all"
    ON public.user_devices FOR ALL TO service_role
    USING (true) WITH CHECK (true);

-- 5.3 posteurs_wallets (solde privé ; profil public via vue public_posteurs_profiles)
ALTER TABLE public.posteurs_wallets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.posteurs_wallets FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.posteurs_wallets TO authenticated;
GRANT UPDATE (pseudo_createur, bio_createur, avatar_url) ON public.posteurs_wallets TO authenticated;
GRANT ALL ON public.posteurs_wallets TO service_role;

CREATE POLICY "posteurs_wallets_select_own_or_admin"
    ON public.posteurs_wallets FOR SELECT TO authenticated
    USING (auth.uid() = user_id OR public.is_admin());

CREATE POLICY "posteurs_wallets_update_own_identity"
    ON public.posteurs_wallets FOR UPDATE TO authenticated
    USING (auth.uid() = user_id)
    WITH CHECK (auth.uid() = user_id);

CREATE POLICY "posteurs_wallets_service_all"
    ON public.posteurs_wallets FOR ALL TO service_role
    USING (true) WITH CHECK (true);

-- 5.4 documents (catalogue actif + immunité bibliothèque + posteur propriétaire + admin)
ALTER TABLE public.documents ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.documents FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.documents TO anon, authenticated;
GRANT INSERT, UPDATE ON public.documents TO authenticated;
GRANT ALL ON public.documents TO service_role;

CREATE POLICY "documents_select_catalog_or_owner_or_library"
    ON public.documents FOR SELECT TO anon, authenticated
    USING (
        (status = 'published' AND deleted_at IS NULL)
        OR (auth.uid() IS NOT NULL AND author_id = auth.uid())
        OR (auth.uid() IS NOT NULL AND public.is_admin())
        OR (
            auth.uid() IS NOT NULL AND EXISTS (
                SELECT 1 FROM public.user_library_items uli
                WHERE uli.user_id = auth.uid() AND uli.document_id = documents.id
            )
        )
    );

CREATE POLICY "documents_insert_posteur_or_admin"
    ON public.documents FOR INSERT TO authenticated
    WITH CHECK (
        public.is_admin()
        OR (
            author_id = auth.uid()
            AND EXISTS (
                SELECT 1 FROM public.posteurs_wallets pw
                WHERE pw.user_id = auth.uid() AND pw.est_posteur_actif = true
            )
        )
    );

CREATE POLICY "documents_update_owner_or_admin"
    ON public.documents FOR UPDATE TO authenticated
    USING (
        public.is_admin()
        OR (author_id = auth.uid() AND deleted_at IS NULL)
    )
    WITH CHECK (
        public.is_admin()
        OR (author_id = auth.uid() AND deleted_at IS NULL)
    );

CREATE POLICY "documents_service_all"
    ON public.documents FOR ALL TO service_role
    USING (true) WITH CHECK (true);

-- 5.5 abonnements_etudiants (lecture propre ; écriture 100 % serveur)
ALTER TABLE public.abonnements_etudiants ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.abonnements_etudiants FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.abonnements_etudiants TO authenticated;
GRANT ALL ON public.abonnements_etudiants TO service_role;

CREATE POLICY "abonnements_select_own_or_admin"
    ON public.abonnements_etudiants FOR SELECT TO authenticated
    USING (auth.uid() = user_id OR public.is_admin());

CREATE POLICY "abonnements_service_all"
    ON public.abonnements_etudiants FOR ALL TO service_role
    USING (true) WITH CHECK (true);

-- 5.6 user_library_items (lecture propre ; écriture/suppression 100 % via RPC/webhook)
ALTER TABLE public.user_library_items ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.user_library_items FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.user_library_items TO authenticated;
GRANT ALL ON public.user_library_items TO service_role;

CREATE POLICY "user_library_select_own_or_admin"
    ON public.user_library_items FOR SELECT TO authenticated
    USING (auth.uid() = user_id OR public.is_admin());

CREATE POLICY "user_library_service_all"
    ON public.user_library_items FOR ALL TO service_role
    USING (true) WITH CHECK (true);

-- 5.7 document_share_links (lecture propre ; rotation 100 % via RPC)
ALTER TABLE public.document_share_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.document_share_links FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.document_share_links TO authenticated;
GRANT ALL ON public.document_share_links TO service_role;

CREATE POLICY "share_links_select_own_or_admin"
    ON public.document_share_links FOR SELECT TO authenticated
    USING (auth.uid() = user_id OR public.is_admin());

CREATE POLICY "share_links_service_all"
    ON public.document_share_links FOR ALL TO service_role
    USING (true) WITH CHECK (true);

-- 5.8 payment_intents (lecture propre ; écriture 100 % serveur)
ALTER TABLE public.payment_intents ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.payment_intents FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.payment_intents TO authenticated;
GRANT ALL ON public.payment_intents TO service_role;

CREATE POLICY "payment_intents_select_own_or_admin"
    ON public.payment_intents FOR SELECT TO authenticated
    USING (auth.uid() = user_id OR public.is_admin());

CREATE POLICY "payment_intents_service_all"
    ON public.payment_intents FOR ALL TO service_role
    USING (true) WITH CHECK (true);

-- 5.9 ledger_transactions (immuable côté client)
ALTER TABLE public.ledger_transactions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ledger_transactions FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.ledger_transactions TO authenticated;
GRANT ALL ON public.ledger_transactions TO service_role;

CREATE POLICY "ledger_select_concerned_or_admin"
    ON public.ledger_transactions FOR SELECT TO authenticated
    USING (auth.uid() = user_id OR auth.uid() = posteur_id OR public.is_admin());

CREATE POLICY "ledger_service_all"
    ON public.ledger_transactions FOR ALL TO service_role
    USING (true) WITH CHECK (true);

-- 5.10 demandes_retrait_posteurs (lecture propre ; écriture 100 % via feexpay-payout)
ALTER TABLE public.demandes_retrait_posteurs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.demandes_retrait_posteurs FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.demandes_retrait_posteurs TO authenticated;
GRANT ALL ON public.demandes_retrait_posteurs TO service_role;

CREATE POLICY "retraits_select_own_or_admin"
    ON public.demandes_retrait_posteurs FOR SELECT TO authenticated
    USING (auth.uid() = posteur_id OR public.is_admin());

CREATE POLICY "retraits_service_all"
    ON public.demandes_retrait_posteurs FOR ALL TO service_role
    USING (true) WITH CHECK (true);

-- 5.11 Durcissement des tables annexes existantes (zéro écriture client permissive)
DO $$
BEGIN
    -- push_tokens
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'push_tokens') THEN
        ALTER TABLE public.push_tokens ENABLE ROW LEVEL SECURITY;
        REVOKE ALL ON public.push_tokens FROM PUBLIC, anon, authenticated;
        GRANT SELECT, INSERT, UPDATE, DELETE ON public.push_tokens TO authenticated;
        GRANT ALL ON public.push_tokens TO service_role;
        CREATE POLICY "push_tokens_own_all" ON public.push_tokens FOR ALL TO authenticated
            USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
        CREATE POLICY "push_tokens_service_all" ON public.push_tokens FOR ALL TO service_role
            USING (true) WITH CHECK (true);
    END IF;

    -- settings
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'settings') THEN
        ALTER TABLE public.settings ENABLE ROW LEVEL SECURITY;
        REVOKE ALL ON public.settings FROM PUBLIC, anon, authenticated;
        GRANT SELECT ON public.settings TO anon, authenticated;
        GRANT INSERT, UPDATE, DELETE ON public.settings TO authenticated;
        GRANT ALL ON public.settings TO service_role;
        CREATE POLICY "settings_select_public" ON public.settings FOR SELECT TO anon, authenticated USING (true);
        CREATE POLICY "settings_admin_write" ON public.settings FOR ALL TO authenticated
            USING (public.is_admin()) WITH CHECK (public.is_admin());
        CREATE POLICY "settings_service_all" ON public.settings FOR ALL TO service_role
            USING (true) WITH CHECK (true);
    END IF;

    -- annonces_bannieres
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'annonces_bannieres') THEN
        ALTER TABLE public.annonces_bannieres ENABLE ROW LEVEL SECURITY;
        REVOKE ALL ON public.annonces_bannieres FROM PUBLIC, anon, authenticated;
        GRANT SELECT ON public.annonces_bannieres TO anon, authenticated;
        GRANT INSERT, UPDATE, DELETE ON public.annonces_bannieres TO authenticated;
        GRANT ALL ON public.annonces_bannieres TO service_role;
        CREATE POLICY "annonces_select_public" ON public.annonces_bannieres FOR SELECT TO anon, authenticated USING (true);
        CREATE POLICY "annonces_admin_write" ON public.annonces_bannieres FOR ALL TO authenticated
            USING (public.is_admin()) WITH CHECK (public.is_admin());
        CREATE POLICY "annonces_service_all" ON public.annonces_bannieres FOR ALL TO service_role
            USING (true) WITH CHECK (true);
    END IF;

    -- feedbacks
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'feedbacks') THEN
        ALTER TABLE public.feedbacks ENABLE ROW LEVEL SECURITY;
        REVOKE ALL ON public.feedbacks FROM PUBLIC, anon, authenticated;
        GRANT SELECT, INSERT ON public.feedbacks TO authenticated;
        GRANT UPDATE, DELETE ON public.feedbacks TO authenticated;
        GRANT ALL ON public.feedbacks TO service_role;
        CREATE POLICY "feedbacks_select_own_or_admin" ON public.feedbacks FOR SELECT TO authenticated
            USING (auth.uid() = user_id OR public.is_admin());
        CREATE POLICY "feedbacks_insert_own" ON public.feedbacks FOR INSERT TO authenticated
            WITH CHECK (auth.uid() = user_id);
        CREATE POLICY "feedbacks_admin_update_delete" ON public.feedbacks FOR UPDATE TO authenticated
            USING (public.is_admin()) WITH CHECK (public.is_admin());
        CREATE POLICY "feedbacks_service_all" ON public.feedbacks FOR ALL TO service_role
            USING (true) WITH CHECK (true);
    END IF;

    -- Verrouillage des tables legacy (acquisitions & user_library_documents) en lecture seule jusqu'à suppression post-Phase 3
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'acquisitions') THEN
        ALTER TABLE public.acquisitions ENABLE ROW LEVEL SECURITY;
        REVOKE ALL ON public.acquisitions FROM PUBLIC, anon, authenticated;
        GRANT SELECT ON public.acquisitions TO authenticated;
        GRANT ALL ON public.acquisitions TO service_role;
        CREATE POLICY "acquisitions_legacy_select_own" ON public.acquisitions FOR SELECT TO authenticated
            USING (auth.uid() = user_id OR public.is_admin());
        CREATE POLICY "acquisitions_legacy_service_all" ON public.acquisitions FOR ALL TO service_role
            USING (true) WITH CHECK (true);
    END IF;

    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'user_library_documents') THEN
        ALTER TABLE public.user_library_documents ENABLE ROW LEVEL SECURITY;
        REVOKE ALL ON public.user_library_documents FROM PUBLIC, anon, authenticated;
        GRANT SELECT ON public.user_library_documents TO authenticated;
        GRANT ALL ON public.user_library_documents TO service_role;
        CREATE POLICY "user_library_docs_legacy_select_own" ON public.user_library_documents FOR SELECT TO authenticated
            USING (auth.uid() = user_id OR public.is_admin());
        CREATE POLICY "user_library_docs_legacy_service_all" ON public.user_library_documents FOR ALL TO service_role
            USING (true) WITH CHECK (true);
    END IF;
END $$;

-- ==============================================================================
-- SECTION 6 : FONCTIONS RPC ATOMIQUES (SECURITY DEFINER)
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 6.1 RPC : register_or_verify_device (Limite stricte 2 appareils actifs max)
-- ------------------------------------------------------------------------------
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
    v_next_revocation TIMESTAMPTZ;
    v_can_revoke BOOLEAN;
BEGIN
    IF v_uid IS NULL THEN
        RETURN jsonb_build_object('allowed', false, 'code', 'UNAUTHENTICATED', 'message', 'Authentification requise.');
    END IF;
    IF v_fp IS NULL OR length(v_fp) < 6 THEN
        RETURN jsonb_build_object('allowed', false, 'code', 'INVALID_FINGERPRINT', 'message', 'Empreinte appareil invalide.');
    END IF;

    -- Garantir l'existence du profil et poser un verrou exclusif anti-race-condition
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

    -- 2. Compter les appareils actuellement actifs sur ce compte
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

    -- 3. Blocage automatique du 3e appareil différent (renvoie la liste pour dissociation éventuelle)
    v_next_revocation := CASE
        WHEN v_profile.last_device_revocation_at IS NULL THEN NULL
        ELSE v_profile.last_device_revocation_at + interval '7 days'
    END;
    v_can_revoke := (v_next_revocation IS NULL OR v_next_revocation <= now());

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
        'message', 'Limite atteinte : ce compte cauZon est déjà connecté sur 2 appareils actifs. Dissociez l''un de vos appareils existants pour connecter celui-ci.',
        'active_count', v_active_count,
        'max_devices', 2,
        'can_revoke_now', v_can_revoke,
        'next_revocation_available_at', v_next_revocation,
        'active_devices', v_active_devices
    );
END;
$$;

REVOKE ALL ON FUNCTION public.register_or_verify_device(TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.register_or_verify_device(TEXT, TEXT, TEXT) TO authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 6.2 RPC : revoke_user_device (Dissociation avec cooldown anti-abus de 7 jours)
-- ------------------------------------------------------------------------------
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
    v_next_allowed TIMESTAMPTZ;
BEGIN
    IF v_uid IS NULL THEN
        RETURN jsonb_build_object('success', false, 'code', 'UNAUTHENTICATED', 'message', 'Authentification requise.');
    END IF;

    SELECT * INTO v_profile FROM public.profiles WHERE id = v_uid FOR UPDATE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'code', 'PROFILE_NOT_FOUND', 'message', 'Profil introuvable.');
    END IF;

    -- Contrôle strict du cooldown anti-abus de 7 jours entre deux dissociations
    IF v_profile.last_device_revocation_at IS NOT NULL
       AND (v_profile.last_device_revocation_at + interval '7 days') > now() THEN
        v_next_allowed := v_profile.last_device_revocation_at + interval '7 days';
        RETURN jsonb_build_object(
            'success', false,
            'code', 'REVOCATION_COOLDOWN_ACTIVE',
            'message', 'Pour prévenir le partage abusif de compte, un délai de 7 jours est requis entre deux dissociations d''appareils.',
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

    UPDATE public.profiles
    SET last_device_revocation_at = now(),
        updated_at = now()
    WHERE id = v_uid;

    RETURN jsonb_build_object(
        'success', true,
        'message', 'Appareil dissocié avec succès. Vous pouvez maintenant connecter votre nouvel appareil.',
        'revoked_device_id', p_device_id,
        'next_revocation_available_at', now() + interval '7 days'
    );
END;
$$;

REVOKE ALL ON FUNCTION public.revoke_user_device(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.revoke_user_device(UUID) TO authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 6.3 RPC : activer_espace_posteur (Cumulatif avec lambda ; authenticated only)
-- ------------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.activer_espace_posteur(TEXT, TEXT, TEXT) CASCADE;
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
    v_pseudo_clean TEXT := NULLIF(trim(COALESCE(p_pseudo, '')), '');
    v_bio_clean TEXT := NULLIF(trim(COALESCE(p_bio, '')), '');
BEGIN
    IF v_uid IS NULL THEN
        RETURN jsonb_build_object('success', false, 'message', 'Authentification requise pour activer l''Espace Posteur.');
    END IF;

    INSERT INTO public.posteurs_wallets (
        user_id, est_posteur_actif, pseudo_createur, bio_createur, avatar_url,
        quota_stockage_mo, seuil_alerte_stockage_mo, espace_utilise_mo,
        solde_retirable, cumul_gains_historique, total_acquisitions_recues
    )
    VALUES (
        v_uid, true, v_pseudo_clean, v_bio_clean, p_avatar_url,
        400.00, 380.00, 0.00, 0.00, 0.00, 0
    )
    ON CONFLICT (user_id) DO UPDATE SET
        est_posteur_actif = true,
        pseudo_createur = COALESCE(v_pseudo_clean, public.posteurs_wallets.pseudo_createur),
        bio_createur = COALESCE(v_bio_clean, public.posteurs_wallets.bio_createur),
        avatar_url = COALESCE(p_avatar_url, public.posteurs_wallets.avatar_url),
        updated_at = now();

    UPDATE public.documents
    SET author_pseudo = COALESCE(v_pseudo_clean, author_pseudo),
        author_avatar_url = COALESCE(p_avatar_url, author_avatar_url)
    WHERE author_id = v_uid;

    RETURN jsonb_build_object(
        'success', true,
        'message', 'Espace Posteur activé avec succès. Vos droits d''utilisateur lambda restent intacts.'
    );
END;
$$;

REVOKE ALL ON FUNCTION public.activer_espace_posteur(TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.activer_espace_posteur(TEXT, TEXT, TEXT) TO authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 6.4 RPC : get_user_feed (Fil d'actualité excluant les documents en bibliothèque)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_user_feed(
    p_search TEXT DEFAULT NULL,
    p_category TEXT DEFAULT NULL,
    p_limit INT DEFAULT 20,
    p_offset INT DEFAULT 0
)
RETURNS SETOF public.documents
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_search TEXT := NULLIF(trim(replace(COALESCE(p_search, ''), '#', '')), '');
    v_cat TEXT := NULLIF(trim(COALESCE(p_category, '')), '');
    v_lim INT := LEAST(GREATEST(COALESCE(p_limit, 20), 1), 100);
    v_off INT := GREATEST(COALESCE(p_offset, 0), 0);
BEGIN
    RETURN QUERY
    SELECT d.*
    FROM public.documents d
    WHERE d.status = 'published'
      AND d.deleted_at IS NULL
      AND (v_cat IS NULL OR lower(v_cat) = 'tout' OR d.categorie = v_cat)
      AND (
          v_search IS NULL
          OR d.titre ILIKE '%' || v_search || '%'
          OR d.description ILIKE '%' || v_search || '%'
          OR COALESCE(d.tags, '') ILIKE '%' || v_search || '%'
          OR d.categorie ILIKE '%' || v_search || '%'
      )
      AND (
          v_uid IS NULL
          OR NOT EXISTS (
              SELECT 1
              FROM public.user_library_items uli
              WHERE uli.user_id = v_uid
                AND uli.document_id = d.id
          )
      )
    ORDER BY d.created_at DESC
    LIMIT v_lim OFFSET v_off;
END;
$$;

REVOKE ALL ON FUNCTION public.get_user_feed(TEXT, TEXT, INT, INT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_user_feed(TEXT, TEXT, INT, INT) TO anon, authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 6.5 RPC : acquerir_document_vip (Acquisition 30j sous abonnement VIP, quota 10 & 21)
--           Répartition stricte : commercial (+50 F) vs bénévole/admin (0 F)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.acquerir_document_vip(
    p_document_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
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
        RETURN jsonb_build_object('success', false, 'code', 'UNAUTHENTICATED', 'message', 'Connexion requise.');
    END IF;

    -- Verrou profil pour sérialiser le contrôle du quota bibliothèque
    SELECT * INTO v_profile FROM public.profiles WHERE id = v_uid FOR UPDATE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'code', 'PROFILE_NOT_FOUND', 'message', 'Profil introuvable.');
    END IF;

    -- 1. Vérifier abonnement VIP actif
    SELECT * INTO v_abo
    FROM public.abonnements_etudiants
    WHERE user_id = v_uid
      AND statut = 'actif'
      AND date_fin > now()
    ORDER BY date_fin DESC
    LIMIT 1
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object(
            'success', false,
            'code', 'NO_ACTIVE_VIP',
            'message', 'Abonnement VIP actif requis (1 000 FCFA / mois) pour acquérir ce document.'
        );
    END IF;

    -- 2. Vérifier le document cible dans le catalogue actif
    SELECT * INTO v_doc
    FROM public.documents
    WHERE id = p_document_id
      AND status = 'published'
      AND deleted_at IS NULL;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'code', 'DOCUMENT_NOT_FOUND', 'message', 'Document introuvable ou retiré du catalogue.');
    END IF;

    -- 3. Anti-auto-achat absolu
    IF v_doc.author_id IS NOT NULL AND v_doc.author_id = v_uid THEN
        RETURN jsonb_build_object('success', false, 'code', 'SELF_PURCHASE_FORBIDDEN', 'message', 'Un posteur ne peut jamais acquérir son propre document.');
    END IF;

    -- 4. Déjà présent en bibliothèque ?
    SELECT * INTO v_existing_item
    FROM public.user_library_items
    WHERE user_id = v_uid AND document_id = p_document_id;

    IF FOUND THEN
        IF v_existing_item.library_type = 'permanent' THEN
            RETURN jsonb_build_object(
                'success', true,
                'already_owned', true,
                'library_type', 'permanent',
                'message', 'Ce document est déjà dans votre bibliothèque permanente à vie.',
                'acquisitions_restantes', GREATEST(0, v_abo.quota_documents_autorises - v_abo.acquisitions_utilisees)
            );
        END IF;

        -- Si déjà en bibliothèque VIP mais expiré et nouvel abonnement actif -> prolonger si crédit dispo
        IF v_existing_item.expires_at IS NOT NULL AND v_existing_item.expires_at > now() THEN
            RETURN jsonb_build_object(
                'success', true,
                'already_owned', true,
                'library_type', 'vip',
                'message', 'Ce document est déjà actif dans votre bibliothèque VIP.',
                'acquisitions_restantes', GREATEST(0, v_abo.quota_documents_autorises - v_abo.acquisitions_utilisees)
            );
        END IF;
    END IF;

    -- 5. Vérifier le quota des 10 acquisitions de l'abonnement
    IF v_abo.acquisitions_utilisees >= v_abo.quota_documents_autorises THEN
        RETURN jsonb_build_object(
            'success', false,
            'code', 'VIP_ACQUISITION_LIMIT_REACHED',
            'message', 'Quota de 10 documents atteint pour cet abonnement. Achetez ce document à l''acte (200 FCFA) ou renouvelez votre abonnement.',
            'acquisitions_restantes', 0
        );
    END IF;

    -- 6. Vérifier le quota global de la bibliothèque (21 + extensions) si nouvel emplacement
    IF v_existing_item IS NULL THEN
        SELECT COUNT(*) INTO v_library_count
        FROM public.user_library_items
        WHERE user_id = v_uid;

        IF v_library_count >= v_profile.library_quota_limit THEN
            RETURN jsonb_build_object(
                'success', false,
                'code', 'LIBRARY_QUOTA_REACHED',
                'message', format('Votre bibliothèque a atteint sa capacité maximale (%s documents). Étendez votre espace (+21 documents pour 1 500 FCFA).', v_profile.library_quota_limit),
                'library_count', v_library_count,
                'library_quota_limit', v_profile.library_quota_limit,
                'propose_extension', true
            );
        END IF;
    END IF;

    -- 7. Insertion / renouvellement en bibliothèque VIP (temporaire jusqu'à v_abo.date_fin)
    IF v_existing_item IS NULL THEN
        INSERT INTO public.user_library_items (
            user_id, document_id, library_type, source_type, abonnement_id, expires_at, montant_paye
        )
        VALUES (
            v_uid, p_document_id, 'vip', 'vip_acquisition', v_abo.id, v_abo.date_fin, 0.00
        );
    ELSE
        UPDATE public.user_library_items
        SET abonnement_id = v_abo.id,
            expires_at = v_abo.date_fin,
            updated_at = now()
        WHERE id = v_existing_item.id;
    END IF;

    -- 8. Décompte sur l'abonnement & incrément compteur unifié Téléchargements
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
        UPDATE public.documents
        SET downloads_count = downloads_count + 1
        WHERE id = p_document_id;
        PERFORM set_config('cauzon.trusted_rpc', 'off', true);
    EXCEPTION WHEN OTHERS THEN
        PERFORM set_config('cauzon.trusted_rpc', 'off', true);
        RAISE;
    END;

    -- 9. Répartition recettes : Commercial posteur => +50 FCFA ; Bénévole ou Admin => 0 FCFA
    IF v_doc.author_id IS NOT NULL AND v_doc.nature_publication = 'commercial' THEN
        v_ledger_key := 'vip_acq:' || v_abo.id::text || ':' || p_document_id::text;

        SELECT EXISTS (
            SELECT 1 FROM public.ledger_transactions WHERE idempotency_key = v_ledger_key
        ) INTO v_deja_paye_posteur;

        IF NOT v_deja_paye_posteur THEN
            v_gain_posteur := 50.00;

            INSERT INTO public.posteurs_wallets (
                user_id, est_posteur_actif, solde_retirable, cumul_gains_historique, total_acquisitions_recues
            )
            VALUES (v_doc.author_id, true, 50.00, 50.00, 1)
            ON CONFLICT (user_id) DO UPDATE SET
                solde_retirable = public.posteurs_wallets.solde_retirable + 50.00,
                cumul_gains_historique = public.posteurs_wallets.cumul_gains_historique + 50.00,
                total_acquisitions_recues = public.posteurs_wallets.total_acquisitions_recues + 1,
                updated_at = now();

            INSERT INTO public.ledger_transactions (
                idempotency_key, type_operation, user_id, posteur_id, document_id,
                montant_brut, part_posteur, part_cauzon_brute, frais_passerelle_estimes, part_cauzon_nette,
                statut, metadata
            )
            VALUES (
                v_ledger_key, 'part_posteur_vip', v_uid, v_doc.author_id, p_document_id,
                0.00, 50.00, 0.00, 0.00, -50.00,
                'complete',
                jsonb_build_object(
                    'abonnement_id', v_abo.id,
                    'document_titre', v_doc.titre,
                    'nature_publication', v_doc.nature_publication
                )
            );
        END IF;
    ELSIF v_doc.author_id IS NOT NULL AND v_doc.nature_publication = 'benevole' THEN
        -- Bénévole : 0 FCFA crédité au posteur, mais suivi statistique des acquisitions reçues
        UPDATE public.posteurs_wallets
        SET total_acquisitions_recues = total_acquisitions_recues + 1,
            updated_at = now()
        WHERE user_id = v_doc.author_id;
    END IF;

    RETURN jsonb_build_object(
        'success', true,
        'message', 'Document acquis et déplacé dans votre bibliothèque VIP (valable jusqu''à l''échéance de votre abonnement).',
        'library_type', 'vip',
        'expires_at', v_abo.date_fin,
        'acquisitions_restantes', GREATEST(0, v_abo.quota_documents_autorises - (v_abo.acquisitions_utilisees + 1)),
        'part_posteur_creditee', v_gain_posteur
    );
END;
$$;

REVOKE ALL ON FUNCTION public.acquerir_document_vip(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.acquerir_document_vip(UUID) TO authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 6.6 RPC : importer_document_personnel (Exclusivement si VIP actif ET < quota)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.importer_document_personnel(
    p_title TEXT,
    p_personal_file_key TEXT,
    p_folder_name TEXT DEFAULT 'Documents Personnels',
    p_file_size_bytes BIGINT DEFAULT 0,
    p_page_count INT DEFAULT 1
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_profile RECORD;
    v_has_vip BOOLEAN;
    v_library_count INT;
    v_item_id UUID;
BEGIN
    IF v_uid IS NULL THEN
        RETURN jsonb_build_object('success', false, 'code', 'UNAUTHENTICATED', 'message', 'Connexion requise.');
    END IF;
    IF NULLIF(trim(COALESCE(p_title, '')), '') IS NULL OR NULLIF(trim(COALESCE(p_personal_file_key, '')), '') IS NULL THEN
        RETURN jsonb_build_object('success', false, 'code', 'INVALID_INPUT', 'message', 'Titre et clé de fichier R2 obligatoires.');
    END IF;

    SELECT * INTO v_profile FROM public.profiles WHERE id = v_uid FOR UPDATE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'code', 'PROFILE_NOT_FOUND', 'message', 'Profil introuvable.');
    END IF;

    -- Condition 1 : Abonnement VIP actif obligatoire
    SELECT EXISTS (
        SELECT 1
        FROM public.abonnements_etudiants
        WHERE user_id = v_uid
          AND statut = 'actif'
          AND date_fin > now()
    ) INTO v_has_vip;

    IF NOT v_has_vip THEN
        RETURN jsonb_build_object(
            'success', false,
            'code', 'VIP_REQUIRED',
            'message', 'L''importation de fichiers PDF personnels est réservée aux abonnés VIP actifs (1 000 FCFA / mois).'
        );
    END IF;

    -- Condition 2 : Nombre de documents stockés < quota bibliothèque utilisateur
    SELECT COUNT(*) INTO v_library_count
    FROM public.user_library_items
    WHERE user_id = v_uid;

    IF v_library_count >= v_profile.library_quota_limit THEN
        RETURN jsonb_build_object(
            'success', false,
            'code', 'LIBRARY_QUOTA_REACHED',
            'message', format('Bibliothèque pleine (%s / %s documents). Agrandissez votre espace (+21 documents pour 1 500 FCFA).', v_library_count, v_profile.library_quota_limit),
            'library_count', v_library_count,
            'library_quota_limit', v_profile.library_quota_limit,
            'propose_extension', true
        );
    END IF;

    INSERT INTO public.user_library_items (
        user_id, document_id, library_type, source_type,
        custom_title, folder_name, personal_file_key, file_size_bytes, page_count
    )
    VALUES (
        v_uid, NULL, 'permanent', 'personal_import',
        trim(p_title),
        COALESCE(NULLIF(trim(p_folder_name), ''), 'Documents Personnels'),
        trim(p_personal_file_key),
        GREATEST(COALESCE(p_file_size_bytes, 0), 0),
        GREATEST(COALESCE(p_page_count, 1), 1)
    )
    RETURNING id INTO v_item_id;

    RETURN jsonb_build_object(
        'success', true,
        'item_id', v_item_id,
        'library_type', 'permanent',
        'library_count', v_library_count + 1,
        'library_quota_limit', v_profile.library_quota_limit,
        'near_limit', (v_library_count + 1) >= (v_profile.library_quota_limit - 2),
        'message', 'PDF personnel importé dans votre bibliothèque permanente.'
    );
END;
$$;

REVOKE ALL ON FUNCTION public.importer_document_personnel(TEXT, TEXT, TEXT, BIGINT, INT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.importer_document_personnel(TEXT, TEXT, TEXT, BIGINT, INT) TO authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 6.7 RPC : supprimer_document_bibliotheque (Conditions 1 & 2 du cycle de vie)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.supprimer_document_bibliotheque(
    p_item_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_item RECORD;
    v_still_in_catalog BOOLEAN := false;
    v_remaining_refs INT := 0;
BEGIN
    IF v_uid IS NULL THEN
        RETURN jsonb_build_object('success', false, 'code', 'UNAUTHENTICATED', 'message', 'Connexion requise.');
    END IF;

    SELECT * INTO v_item
    FROM public.user_library_items
    WHERE id = p_item_id AND user_id = v_uid
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'code', 'ITEM_NOT_FOUND', 'message', 'Document introuvable dans votre bibliothèque.');
    END IF;

    DELETE FROM public.user_library_items WHERE id = p_item_id;

    IF v_item.document_id IS NOT NULL THEN
        -- Condition 1 vs Condition 2 : le document est-il toujours présent et actif dans le catalogue central ?
        SELECT EXISTS (
            SELECT 1 FROM public.documents
            WHERE id = v_item.document_id
              AND status = 'published'
              AND deleted_at IS NULL
        ) INTO v_still_in_catalog;

        SELECT COUNT(*) INTO v_remaining_refs
        FROM public.user_library_items
        WHERE document_id = v_item.document_id;
    END IF;

    RETURN jsonb_build_object(
        'success', true,
        'source_type', v_item.source_type,
        'document_id', v_item.document_id,
        'reappears_in_feed', v_still_in_catalog,
        'personal_file_key', v_item.personal_file_key,
        'orphan_r2_cleanup_eligible', (v_item.document_id IS NOT NULL AND NOT v_still_in_catalog AND v_remaining_refs = 0),
        'message', CASE
            WHEN v_item.source_type = 'personal_import' THEN 'Document personnel supprimé de votre bibliothèque.'
            WHEN v_still_in_catalog THEN 'Document retiré de votre bibliothèque. Il réapparaît désormais dans votre fil d''actualité et la recherche.'
            ELSE 'Document définitivement retiré de votre bibliothèque (ce document n''est plus présent dans le catalogue central).'
        END
    );
END;
$$;

REVOKE ALL ON FUNCTION public.supprimer_document_bibliotheque(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.supprimer_document_bibliotheque(UUID) TO authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 6.8 RPC : supprimer_document_catalogue (Soft-delete + Immunité bibliothèques)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.supprimer_document_catalogue(
    p_document_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_is_admin BOOLEAN := public.is_admin();
    v_doc RECORD;
    v_active_library_refs INT := 0;
BEGIN
    IF v_uid IS NULL THEN
        RETURN jsonb_build_object('success', false, 'code', 'UNAUTHENTICATED', 'message', 'Connexion requise.');
    END IF;

    SELECT * INTO v_doc FROM public.documents WHERE id = p_document_id FOR UPDATE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'code', 'DOCUMENT_NOT_FOUND', 'message', 'Document introuvable.');
    END IF;

    -- Autorisé uniquement pour l'administrateur cauZon ou le posteur auteur du document
    IF NOT v_is_admin AND (v_doc.author_id IS NULL OR v_doc.author_id <> v_uid) THEN
        RETURN jsonb_build_object('success', false, 'code', 'FORBIDDEN', 'message', 'Seul l''auteur du document ou l''administrateur cauZon peut le retirer du catalogue.');
    END IF;

    -- Soft-delete : retire du catalogue et libère l'espace posteur (via trigger)
    -- SANS JAMAIS supprimer les entrées existantes dans user_library_items (règle d'immunité 4.3)
    BEGIN
        PERFORM set_config('cauzon.trusted_rpc', 'on', true);
        UPDATE public.documents
        SET status = 'deleted',
            deleted_at = COALESCE(deleted_at, now()),
            deleted_by = v_uid,
            updated_at = now()
        WHERE id = p_document_id;
        PERFORM set_config('cauzon.trusted_rpc', 'off', true);
    EXCEPTION WHEN OTHERS THEN
        PERFORM set_config('cauzon.trusted_rpc', 'off', true);
        RAISE;
    END;

    -- Révoquer tous les liens de partage actifs pointant vers ce document supprimé
    UPDATE public.document_share_links
    SET is_active = false,
        revoked_at = now()
    WHERE document_id = p_document_id AND is_active = true;

    SELECT COUNT(*) INTO v_active_library_refs
    FROM public.user_library_items
    WHERE document_id = p_document_id;

    RETURN jsonb_build_object(
        'success', true,
        'document_id', p_document_id,
        'active_library_holders', v_active_library_refs,
        'can_delete_r2_binary_now', (v_active_library_refs = 0),
        'file_key', COALESCE(v_doc.file_key, v_doc.file_path),
        'message', CASE
            WHEN v_active_library_refs > 0
                THEN format('Document retiré du catalogue central. Il reste préservé dans %s bibliothèque(s) utilisateur(s) (règle d''immunité).', v_active_library_refs)
            ELSE 'Document retiré définitivement du catalogue central.'
        END
    );
END;
$$;

REVOKE ALL ON FUNCTION public.supprimer_document_catalogue(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.supprimer_document_catalogue(UUID) TO authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 6.9 RPC : generer_lien_partage (Rotatif, isolé par couple user_id + document_id)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.generer_lien_partage(
    p_document_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_doc_accessible BOOLEAN;
    v_token TEXT;
    v_link_id UUID;
BEGIN
    IF v_uid IS NULL THEN
        RETURN jsonb_build_object('success', false, 'code', 'UNAUTHENTICATED', 'message', 'Vous devez être connecté à cauZon pour partager un document.');
    END IF;

    -- Tout utilisateur cauZon (lambda ou posteur) peut partager n'importe quel document actif
    -- (qu'il l'ait déjà acheté, acquis, ou pas encore acheté/acquis)
    SELECT EXISTS (
        SELECT 1 FROM public.documents
        WHERE id = p_document_id
          AND status = 'published'
          AND deleted_at IS NULL
    ) INTO v_doc_accessible;

    IF NOT v_doc_accessible THEN
        RETURN jsonb_build_object('success', false, 'code', 'DOCUMENT_UNAVAILABLE', 'message', 'Ce document n''est plus disponible dans le catalogue public.');
    END IF;

    -- 1. Révoquer immédiatement l'ancien lien actif de CE même utilisateur pour CE même document uniquement
    --    (ne touche JAMAIS aux liens des autres utilisateurs ni aux liens de cet utilisateur sur d'autres documents)
    UPDATE public.document_share_links
    SET is_active = false,
        revoked_at = now()
    WHERE user_id = v_uid
      AND document_id = p_document_id
      AND is_active = true;

    -- 2. Générer un nouveau token URL-safe cryptographiquement aléatoire (32 chars)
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
        'message', 'Nouveau lien de partage unique généré. L''éventuel lien précédent pour ce document a été révoqué.'
    );
END;
$$;

REVOKE ALL ON FUNCTION public.generer_lien_partage(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.generer_lien_partage(UUID) TO authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 6.10 RPC : resoudre_lien_partage (Validation du token -> document ou accueil)
-- ------------------------------------------------------------------------------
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
BEGIN
    IF v_token IS NULL THEN
        RETURN jsonb_build_object('valid', false, 'redirect', 'home', 'reason', 'TOKEN_MISSING');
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
        d.nombre_pages,
        d.pages_gratuites,
        d.taille_mo,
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

    -- Si le token n'existe pas, a été révoqué par une nouvelle génération ou si le document n'est plus publié -> redirection accueil
    IF NOT FOUND OR v_row.is_active IS NOT TRUE OR v_row.status <> 'published' OR v_row.deleted_at IS NOT NULL THEN
        RETURN jsonb_build_object(
            'valid', false,
            'redirect', 'home',
            'reason', CASE
                WHEN NOT FOUND THEN 'TOKEN_UNKNOWN'
                WHEN v_row.is_active IS NOT TRUE THEN 'TOKEN_REVOKED'
                ELSE 'DOCUMENT_UNAVAILABLE'
            END
        );
    END IF;

    RETURN jsonb_build_object(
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
            'nombre_pages', v_row.nombre_pages,
            'pages_gratuites', v_row.pages_gratuites,
            'taille_mo', v_row.taille_mo,
            'cover_url', v_row.cover_url,
            'author_id', v_row.author_id,
            'author_pseudo', v_row.author_pseudo,
            'author_avatar_url', v_row.author_avatar_url,
            'nature_publication', v_row.nature_publication,
            'downloads_count', v_row.downloads_count
        )
    );
END;
$$;

REVOKE ALL ON FUNCTION public.resoudre_lien_partage(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.resoudre_lien_partage(TEXT) TO anon, authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 6.11 RPC : traiter_paiement_feexpay_valide (Exclusivement service_role / Webhook)
--            Traite atomiquement et de façon idempotente les 4 opérations payantes :
--            - achat_acte (200 F) -> bibliothèque permanente + 50 F si commercial posteur
--            - abonnement_vip (1 000 F) -> 30 jours + 10 acquisitions
--            - extension_lambda (1 500 F) -> +21 documents bibliothèque
--            - extension_posteur (1 500 F) -> +400 Mo espace posteur
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.traiter_paiement_feexpay_valide(
    p_idempotency_key TEXT,
    p_feexpay_reference TEXT,
    p_user_id UUID,
    p_type_operation TEXT,
    p_montant NUMERIC,
    p_document_id UUID DEFAULT NULL,
    p_operateur TEXT DEFAULT 'MOBILE_MONEY',
    p_metadata JSONB DEFAULT '{}'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_tx_existante RECORD;
    v_doc RECORD;
    v_frais NUMERIC(12,2);
    v_part_posteur NUMERIC(12,2) := 0.00;
    v_date_fin TIMESTAMPTZ;
    v_abo_id UUID;
    v_nouveau_quota_docs INT;
    v_nouveau_quota_mo NUMERIC(10,2);
    v_existing_item RECORD;
BEGIN
    IF p_idempotency_key IS NULL OR trim(p_idempotency_key) = '' THEN
        RETURN jsonb_build_object('success', false, 'code', 'INVALID_IDEMPOTENCY_KEY', 'message', 'Clé d''idempotence requise.');
    END IF;
    IF p_user_id IS NULL THEN
        RETURN jsonb_build_object('success', false, 'code', 'MISSING_USER', 'message', 'user_id obligatoire.');
    END IF;

    -- 1. Idempotence stricte (verrou consultatif transactionnel sur la clé)
    PERFORM pg_advisory_xact_lock(hashtext(p_idempotency_key));

    SELECT * INTO v_tx_existante
    FROM public.ledger_transactions
    WHERE idempotency_key = p_idempotency_key;

    IF FOUND AND v_tx_existante.statut = 'complete' THEN
        RETURN jsonb_build_object(
            'success', true,
            'already_processed', true,
            'ledger_id', v_tx_existante.id,
            'message', 'Paiement déjà traité (idempotence).'
        );
    END IF;

    v_frais := ROUND(COALESCE(p_montant, 0) * 0.02, 2);

    -- Mettre à jour le payment_intent associé s'il existe
    UPDATE public.payment_intents
    SET statut = 'succeeded',
        feexpay_reference = COALESCE(p_feexpay_reference, feexpay_reference),
        operateur = COALESCE(p_operateur, operateur),
        updated_at = now()
    WHERE idempotency_key = p_idempotency_key;

    -- ───────────────────────────────────────────────────────────────────────────
    -- FLUX 1 : ACHAT À L'ACTE (200 FCFA) -> BIBLIOTHÈQUE PERMANENTE À VIE
    -- ───────────────────────────────────────────────────────────────────────────
    IF p_type_operation = 'achat_acte' THEN
        IF p_document_id IS NULL THEN
            RETURN jsonb_build_object('success', false, 'code', 'MISSING_DOCUMENT', 'message', 'document_id manquant pour achat_acte.');
        END IF;

        SELECT * INTO v_doc FROM public.documents WHERE id = p_document_id FOR UPDATE;
        IF NOT FOUND THEN
            RETURN jsonb_build_object('success', false, 'code', 'DOCUMENT_NOT_FOUND', 'message', 'Document introuvable.');
        END IF;

        -- Garde Anti-Auto-Achat
        IF v_doc.author_id IS NOT NULL AND v_doc.author_id = p_user_id THEN
            RETURN jsonb_build_object('success', false, 'code', 'SELF_PURCHASE_FORBIDDEN', 'message', 'Auto-achat interdit.');
        END IF;

        -- Insertion ou bascule VIP -> Permanent à vie
        SELECT * INTO v_existing_item
        FROM public.user_library_items
        WHERE user_id = p_user_id AND document_id = p_document_id
        FOR UPDATE;

        IF NOT FOUND THEN
            INSERT INTO public.user_library_items (
                user_id, document_id, library_type, source_type, expires_at, montant_paye
            )
            VALUES (
                p_user_id, p_document_id, 'permanent', 'purchase_200', NULL, COALESCE(p_montant, 200)
            );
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

        -- Répartition recettes : Commercial posteur => +50 F ; Bénévole ou Admin => 0 F (100 % cauZon)
        IF v_doc.author_id IS NOT NULL AND v_doc.nature_publication = 'commercial' THEN
            v_part_posteur := 50.00;
            INSERT INTO public.posteurs_wallets (
                user_id, est_posteur_actif, solde_retirable, cumul_gains_historique, total_acquisitions_recues
            )
            VALUES (v_doc.author_id, true, 50.00, 50.00, 1)
            ON CONFLICT (user_id) DO UPDATE SET
                solde_retirable = public.posteurs_wallets.solde_retirable + 50.00,
                cumul_gains_historique = public.posteurs_wallets.cumul_gains_historique + 50.00,
                total_acquisitions_recues = public.posteurs_wallets.total_acquisitions_recues + 1,
                updated_at = now();
        ELSIF v_doc.author_id IS NOT NULL AND v_doc.nature_publication = 'benevole' THEN
            UPDATE public.posteurs_wallets
            SET total_acquisitions_recues = total_acquisitions_recues + 1,
                updated_at = now()
            WHERE user_id = v_doc.author_id;
        END IF;

        INSERT INTO public.ledger_transactions (
            idempotency_key, reference_externe, type_operation, user_id, posteur_id, document_id,
            montant_brut, part_posteur, part_cauzon_brute, frais_passerelle_estimes, part_cauzon_nette,
            statut, metadata
        )
        VALUES (
            p_idempotency_key, p_feexpay_reference, 'achat_acte', p_user_id, v_doc.author_id, p_document_id,
            COALESCE(p_montant, 200), v_part_posteur, COALESCE(p_montant, 200) - v_part_posteur,
            v_frais, COALESCE(p_montant, 200) - v_part_posteur - v_frais,
            'complete',
            p_metadata || jsonb_build_object(
                'document_titre', v_doc.titre,
                'nature_publication', v_doc.nature_publication,
                'operateur', p_operateur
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

    -- ───────────────────────────────────────────────────────────────────────────
    -- FLUX 2 : ABONNEMENT VIP (1 000 FCFA / 30 JOURS / 10 ACQUISITIONS)
    -- ───────────────────────────────────────────────────────────────────────────
    ELSIF p_type_operation = 'abonnement_vip' THEN
        v_date_fin := now() + interval '30 days';

        -- Clôturer tout abonnement actif antérieur avant d'ouvrir le nouveau cycle 30j / 10 docs
        UPDATE public.abonnements_etudiants
        SET statut = 'expire', updated_at = now()
        WHERE user_id = p_user_id AND statut = 'actif';

        INSERT INTO public.abonnements_etudiants (
            user_id, formule, montant_paye, date_debut, date_fin,
            quota_documents_autorises, acquisitions_utilisees, documents_debloques_ids,
            statut, reference_paiement_feexpay
        )
        VALUES (
            p_user_id, 'mensuel_1000', COALESCE(p_montant, 1000), now(), v_date_fin,
            10, 0, '{}', 'actif', p_feexpay_reference
        )
        RETURNING id INTO v_abo_id;

        INSERT INTO public.ledger_transactions (
            idempotency_key, reference_externe, type_operation, user_id,
            montant_brut, part_posteur, part_cauzon_brute, frais_passerelle_estimes, part_cauzon_nette,
            statut, metadata
        )
        VALUES (
            p_idempotency_key, p_feexpay_reference, 'abonnement_vip', p_user_id,
            COALESCE(p_montant, 1000), 0.00, COALESCE(p_montant, 1000),
            v_frais, COALESCE(p_montant, 1000) - v_frais,
            'complete',
            p_metadata || jsonb_build_object('abonnement_id', v_abo_id, 'date_fin', v_date_fin, 'operateur', p_operateur)
        );

        RETURN jsonb_build_object(
            'success', true,
            'type_operation', 'abonnement_vip',
            'abonnement_id', v_abo_id,
            'date_fin', v_date_fin,
            'quota_acquisitions', 10
        );

    -- ───────────────────────────────────────────────────────────────────────────
    -- FLUX 3 : EXTENSION BIBLIOTHÈQUE LAMBDA (1 500 FCFA -> +21 DOCUMENTS)
    -- ───────────────────────────────────────────────────────────────────────────
    ELSIF p_type_operation = 'extension_lambda' THEN
        UPDATE public.profiles
        SET library_quota_limit = library_quota_limit + 21,
            updated_at = now()
        WHERE id = p_user_id
        RETURNING library_quota_limit INTO v_nouveau_quota_docs;

        INSERT INTO public.ledger_transactions (
            idempotency_key, reference_externe, type_operation, user_id,
            montant_brut, part_posteur, part_cauzon_brute, frais_passerelle_estimes, part_cauzon_nette,
            statut, metadata
        )
        VALUES (
            p_idempotency_key, p_feexpay_reference, 'extension_lambda', p_user_id,
            COALESCE(p_montant, 1500), 0.00, COALESCE(p_montant, 1500),
            v_frais, COALESCE(p_montant, 1500) - v_frais,
            'complete',
            p_metadata || jsonb_build_object('nouveau_quota_documents', v_nouveau_quota_docs, 'operateur', p_operateur)
        );

        RETURN jsonb_build_object(
            'success', true,
            'type_operation', 'extension_lambda',
            'nouveau_quota_documents', v_nouveau_quota_docs
        );

    -- ───────────────────────────────────────────────────────────────────────────
    -- FLUX 4 : EXTENSION STOCKAGE POSTEUR (1 500 FCFA -> +400 MO)
    -- ───────────────────────────────────────────────────────────────────────────
    ELSIF p_type_operation = 'extension_posteur' THEN
        UPDATE public.posteurs_wallets
        SET quota_stockage_mo = quota_stockage_mo + 400.00,
            seuil_alerte_stockage_mo = (quota_stockage_mo + 400.00) - 20.00,
            updated_at = now()
        WHERE user_id = p_user_id
        RETURNING quota_stockage_mo INTO v_nouveau_quota_mo;

        IF NOT FOUND THEN
            RETURN jsonb_build_object('success', false, 'code', 'WALLET_NOT_FOUND', 'message', 'Portefeuille posteur introuvable.');
        END IF;

        INSERT INTO public.ledger_transactions (
            idempotency_key, reference_externe, type_operation, user_id, posteur_id,
            montant_brut, part_posteur, part_cauzon_brute, frais_passerelle_estimes, part_cauzon_nette,
            statut, metadata
        )
        VALUES (
            p_idempotency_key, p_feexpay_reference, 'extension_posteur', p_user_id, p_user_id,
            COALESCE(p_montant, 1500), 0.00, COALESCE(p_montant, 1500),
            v_frais, COALESCE(p_montant, 1500) - v_frais,
            'complete',
            p_metadata || jsonb_build_object('nouveau_quota_mo', v_nouveau_quota_mo, 'operateur', p_operateur)
        );

        RETURN jsonb_build_object(
            'success', true,
            'type_operation', 'extension_posteur',
            'nouveau_quota_mo', v_nouveau_quota_mo
        );

    ELSE
        RETURN jsonb_build_object('success', false, 'code', 'UNKNOWN_OPERATION', 'message', 'Type d''opération inconnu.');
    END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.traiter_paiement_feexpay_valide(TEXT, TEXT, UUID, TEXT, NUMERIC, UUID, TEXT, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.traiter_paiement_feexpay_valide(TEXT, TEXT, UUID, TEXT, NUMERIC, UUID, TEXT, JSONB) TO service_role;

-- ------------------------------------------------------------------------------
-- 6.12 RPC : demander_retrait_posteur (Montant libre partiel ou total >= 5 000 F)
--            Verrou FOR UPDATE, déduction immédiate du solde, idempotence stricte
-- ------------------------------------------------------------------------------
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

-- ------------------------------------------------------------------------------
-- 6.13 RPC : finaliser_retrait_posteur (Succès => ledger ; Échec => re-crédit)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.finaliser_retrait_posteur(
    p_demande_id UUID,
    p_succes BOOLEAN,
    p_reference_payout TEXT DEFAULT NULL,
    p_motif TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_dem RECORD;
    v_solde_apres NUMERIC(12,2);
BEGIN
    SELECT * INTO v_dem FROM public.demandes_retrait_posteurs WHERE id = p_demande_id FOR UPDATE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'message', 'Demande de retrait introuvable.');
    END IF;

    IF v_dem.statut NOT IN ('en_traitement', 'en_attente') THEN
        RETURN jsonb_build_object('success', true, 'deja_traite', true, 'statut', v_dem.statut);
    END IF;

    IF p_succes THEN
        UPDATE public.demandes_retrait_posteurs
        SET statut = 'valide',
            reference_feexpay_payout = p_reference_payout,
            traite_le = now(),
            updated_at = now()
        WHERE id = p_demande_id;

        INSERT INTO public.ledger_transactions (
            idempotency_key, reference_externe, type_operation, posteur_id,
            montant_brut, part_posteur, part_cauzon_brute, frais_passerelle_estimes, part_cauzon_nette,
            statut, metadata
        )
        VALUES (
            'payout:' || p_demande_id::text, p_reference_payout, 'retrait_posteur', v_dem.posteur_id,
            v_dem.montant, 0.00, 0.00, 0.00, 0.00,
            'complete',
            jsonb_build_object('operateur', v_dem.operateur, 'demande_id', p_demande_id)
        )
        ON CONFLICT (idempotency_key) DO NOTHING;

        SELECT solde_retirable INTO v_solde_apres FROM public.posteurs_wallets WHERE user_id = v_dem.posteur_id;
    ELSE
        UPDATE public.demandes_retrait_posteurs
        SET statut = 'rejete',
            motif_rejet = left(COALESCE(p_motif, 'Échec passerelle'), 300),
            traite_le = now(),
            updated_at = now()
        WHERE id = p_demande_id;

        -- Re-crédit intégral du montant verrouillé en cas d'échec FeexPay
        UPDATE public.posteurs_wallets
        SET solde_retirable = solde_retirable + v_dem.montant,
            updated_at = now()
        WHERE user_id = v_dem.posteur_id
        RETURNING solde_retirable INTO v_solde_apres;
    END IF;

    RETURN jsonb_build_object(
        'success', true,
        'statut', CASE WHEN p_succes THEN 'valide' ELSE 'rejete' END,
        'solde_retirable', v_solde_apres
    );
END;
$$;

REVOKE ALL ON FUNCTION public.finaliser_retrait_posteur(UUID, BOOLEAN, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finaliser_retrait_posteur(UUID, BOOLEAN, TEXT, TEXT) TO service_role;

-- ------------------------------------------------------------------------------
-- 6.14 RPC : get_historique_financier_posteur (Bloc Solde Live Rouge/Vert + Historique)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_historique_financier_posteur(
    p_limit INT DEFAULT 50
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_wallet RECORD;
    v_lim INT := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200);
    v_historique JSONB;
    v_seuil NUMERIC(12,2) := 5000.00;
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
            'seuil_retrait', v_seuil,
            'couleur_solde', 'rouge',
            'retrait_autorise', false,
            'historique', '[]'::jsonb
        );
    END IF;

    WITH mouvements AS (
        -- A. Retraits effectués ou en cours (preuve comptable transparente)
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

        -- B. Gains commerciaux (+50 FCFA par vente ou acquisition commerciale)
        SELECT
            l.id::text AS id,
            CASE
                WHEN l.type_operation = 'achat_acte' THEN 'vente_acte'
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
          AND l.part_posteur > 0
          AND l.type_operation IN ('achat_acte', 'part_posteur_vip')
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
            ) ORDER BY m.date_operation DESC
        ),
        '[]'::jsonb
    )
    INTO v_historique
    FROM (
        SELECT * FROM mouvements ORDER BY date_operation DESC LIMIT v_lim
    ) m;

    RETURN jsonb_build_object(
        'success', true,
        'est_posteur_actif', v_wallet.est_posteur_actif,
        'solde_retirable', v_wallet.solde_retirable,
        'seuil_retrait', v_seuil,
        'couleur_solde', CASE WHEN v_wallet.solde_retirable >= v_seuil THEN 'vert' ELSE 'rouge' END,
        'retrait_autorise', (v_wallet.solde_retirable >= v_seuil),
        'manque_pour_retrait', GREATEST(0, v_seuil - v_wallet.solde_retirable),
        'cumul_gains_historique', v_wallet.cumul_gains_historique,
        'total_acquisitions_recues', v_wallet.total_acquisitions_recues,
        'quota_stockage_mo', v_wallet.quota_stockage_mo,
        'espace_utilise_mo', v_wallet.espace_utilise_mo,
        'seuil_alerte_stockage_mo', v_wallet.seuil_alerte_stockage_mo,
        'alerte_stockage_proche', (v_wallet.espace_utilise_mo >= v_wallet.seuil_alerte_stockage_mo),
        'historique', v_historique
    );
END;
$$;

REVOKE ALL ON FUNCTION public.get_historique_financier_posteur(INT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_historique_financier_posteur(INT) TO authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 6.15 RPC : get_user_library_status (État consolidé bibliothèque + VIP + quotas)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_user_library_status()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_profile RECORD;
    v_abo RECORD;
    v_total INT := 0;
    v_permanent INT := 0;
    v_vip_items INT := 0;
    v_imports INT := 0;
BEGIN
    IF v_uid IS NULL THEN
        RETURN jsonb_build_object('authenticated', false);
    END IF;

    SELECT * INTO v_profile FROM public.profiles WHERE id = v_uid;

    SELECT * INTO v_abo
    FROM public.abonnements_etudiants
    WHERE user_id = v_uid AND statut = 'actif' AND date_fin > now()
    ORDER BY date_fin DESC
    LIMIT 1;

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
        'library_quota_limit', COALESCE(v_profile.library_quota_limit, 21),
        'near_library_limit', v_total >= (COALESCE(v_profile.library_quota_limit, 21) - 2),
        'has_active_vip', (v_abo IS NOT NULL),
        'vip_expires_at', CASE WHEN v_abo IS NOT NULL THEN v_abo.date_fin ELSE NULL END,
        'vip_acquisitions_used', CASE WHEN v_abo IS NOT NULL THEN v_abo.acquisitions_utilisees ELSE 0 END,
        'vip_acquisitions_limit', CASE WHEN v_abo IS NOT NULL THEN v_abo.quota_documents_autorises ELSE 10 END,
        'vip_acquisitions_remaining', CASE WHEN v_abo IS NOT NULL THEN GREATEST(0, v_abo.quota_documents_autorises - v_abo.acquisitions_utilisees) ELSE 0 END
    );
END;
$$;

REVOKE ALL ON FUNCTION public.get_user_library_status() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_user_library_status() TO authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 6.16 RPC Admin : admin_set_user_ban (Modération sécurisée sans ouvrir profiles)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_set_user_ban(
    p_target_user_id UUID,
    p_is_banned BOOLEAN,
    p_banned_until TIMESTAMPTZ DEFAULT NULL,
    p_ban_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF NOT public.is_admin() THEN
        RETURN jsonb_build_object('success', false, 'code', 'FORBIDDEN', 'message', 'Action réservée à l''administrateur cauZon.');
    END IF;

    UPDATE public.profiles
    SET is_banned = COALESCE(p_is_banned, false),
        banned_until = CASE WHEN COALESCE(p_is_banned, false) THEN p_banned_until ELSE NULL END,
        ban_reason = CASE WHEN COALESCE(p_is_banned, false) THEN p_ban_reason ELSE NULL END,
        updated_at = now()
    WHERE id = p_target_user_id;

    RETURN jsonb_build_object('success', true, 'user_id', p_target_user_id, 'is_banned', COALESCE(p_is_banned, false));
END;
$$;

REVOKE ALL ON FUNCTION public.admin_set_user_ban(UUID, BOOLEAN, TIMESTAMPTZ, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_set_user_ban(UUID, BOOLEAN, TIMESTAMPTZ, TEXT) TO authenticated, service_role;

-- ==============================================================================
-- SECTION 7 : VUES COMPTABLES & CLASSEMENT POUR LE DASHBOARD ADMIN
-- ==============================================================================

CREATE OR REPLACE VIEW public.classement_documents
WITH (security_invoker = true) AS
SELECT
    d.id,
    d.titre,
    d.categorie,
    d.prix,
    d.cover_url,
    d.status,
    d.author_id,
    d.author_pseudo,
    d.nature_publication,
    d.downloads_count AS nombre_telechargements
FROM public.documents d
WHERE d.deleted_at IS NULL
ORDER BY d.downloads_count DESC;

CREATE OR REPLACE VIEW public.vue_comptable_cauzon
WITH (security_invoker = true) AS
SELECT
    COUNT(*) FILTER (WHERE type_operation IN ('achat_acte', 'abonnement_vip', 'extension_lambda', 'extension_posteur')) AS total_transactions_ventes,
    COALESCE(SUM(montant_brut) FILTER (WHERE type_operation IN ('achat_acte', 'abonnement_vip', 'extension_lambda', 'extension_posteur')), 0.00) AS ca_brut_total,
    COALESCE(SUM(montant_brut) FILTER (WHERE type_operation = 'achat_acte'), 0.00) AS ca_achats_acte,
    COALESCE(SUM(montant_brut) FILTER (WHERE type_operation = 'abonnement_vip'), 0.00) AS ca_abonnements_vip,
    COALESCE(SUM(montant_brut) FILTER (WHERE type_operation = 'extension_lambda'), 0.00) AS ca_extensions_lambda,
    COALESCE(SUM(montant_brut) FILTER (WHERE type_operation = 'extension_posteur'), 0.00) AS ca_extensions_posteur,
    COALESCE(SUM(part_posteur), 0.00) AS total_parts_posteurs_dues,
    COALESCE(SUM(montant_brut) FILTER (WHERE type_operation = 'retrait_posteur' AND statut = 'complete'), 0.00) AS total_retraits_verses,
    (COALESCE(SUM(part_posteur), 0.00) - COALESCE(SUM(montant_brut) FILTER (WHERE type_operation = 'retrait_posteur' AND statut = 'complete'), 0.00)) AS solde_restant_du_aux_posteurs,
    COALESCE(SUM(frais_passerelle_estimes), 0.00) AS total_frais_passerelle,
    COALESCE(SUM(part_cauzon_nette), 0.00) AS ca_propre_net_cauzon
FROM public.ledger_transactions
WHERE statut = 'complete';

REVOKE ALL ON public.classement_documents FROM PUBLIC, anon;
GRANT SELECT ON public.classement_documents TO authenticated, service_role;

-- Sécurité comptable stricte : aucun accès direct pour anon ni pour les utilisateurs lambda authenticated.
-- Lecture directe réservée à service_role ; le Dashboard Admin lit via la RPC dédiée get_vue_comptable_cauzon().
REVOKE ALL ON public.vue_comptable_cauzon FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.vue_comptable_cauzon TO service_role;

CREATE OR REPLACE FUNCTION public.get_vue_comptable_cauzon()
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_row RECORD;
BEGIN
    IF auth.role() <> 'service_role' AND NOT public.is_admin() THEN
        RAISE EXCEPTION 'Accès refusé : indicateurs comptables réservés aux administrateurs cauZon.';
    END IF;

    SELECT * INTO v_row FROM public.vue_comptable_cauzon LIMIT 1;

    RETURN to_jsonb(v_row);
END;
$$;

REVOKE ALL ON FUNCTION public.get_vue_comptable_cauzon() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_vue_comptable_cauzon() TO authenticated, service_role;

-- ==============================================================================
-- SECTION 8 : ACTIVATION SUPABASE REALTIME SUR LES TABLES STRATÉGIQUES
-- ==============================================================================

DO $$
DECLARE
    t TEXT;
    tables_realtime TEXT[] := ARRAY[
        'profiles',
        'user_devices',
        'posteurs_wallets',
        'documents',
        'abonnements_etudiants',
        'user_library_items',
        'payment_intents',
        'ledger_transactions',
        'demandes_retrait_posteurs'
    ];
BEGIN
    FOREACH t IN ARRAY tables_realtime
    LOOP
        BEGIN
            EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I;', t);
        EXCEPTION WHEN duplicate_object THEN
            NULL;
        END;
    END LOOP;
END $$;

-- Rechargement immédiat du cache de schéma PostgREST
NOTIFY pgrst, 'reload schema';

-- ==============================================================================
-- NOTE POST-PHASE 3 (à exécuter UNIQUEMENT après déploiement du frontend v2) :
--   DROP TABLE IF EXISTS public.acquisitions CASCADE;
--   DROP TABLE IF EXISTS public.user_library_documents CASCADE;
-- ==============================================================================

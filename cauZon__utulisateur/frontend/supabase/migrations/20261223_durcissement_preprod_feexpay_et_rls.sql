-- ==============================================================================
-- 🛡️ cauZon — Migration pré-production FeexPay, Retraits Posteurs & Sécurité SQL
-- Projet Supabase : wdipnxewpmhdksrlisix
-- Date : 2026-12-23
--
-- Objectifs P0/P1 :
--   1. Restreindre public.demander_retrait_posteur_v2 à service_role uniquement,
--      fixer SET search_path TO 'public', calculer les frais uniquement côté serveur,
--      contrôler is_banned / est_posteur_actif / est_bloque, et imposer au maximum
--      1 retrait actif (en_attente / en_traitement) par posteur.
--   2. Ventiler proprement montant_net vs frais payout (payout_fee_poster_borne /
--      payout_fee_platform_borne / frais_passerelle_estimes) dans
--      public.finaliser_retrait_posteur et public.ledger_transactions, avec traçabilité
--      optionnelle de l'administrateur (p_traite_par) en cas de réconciliation manuelle.
--   3. Durcir les privilèges RPC :
--      - Révoquer EXECUTE sur public.rls_auto_enable() pour PUBLIC, anon, authenticated.
--      - Retirer les droits anon sur confirmer_telechargement_resultat,
--        obtenir_resultat_examen_debloque et rechercher_resultat_examen.
--      - Fixer SET search_path TO 'public' sur public.normaliser_segment_resultat(text).
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. Durcissement de demander_retrait_posteur (v1 legacy) & demander_retrait_posteur_v2
-- ------------------------------------------------------------------------------

-- Verrouiller l'ancienne v1 si présente (aucun appel direct client autorisé)
DO $$
BEGIN
  IF to_regprocedure('public.demander_retrait_posteur(uuid,numeric,text,text)') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.demander_retrait_posteur(uuid, numeric, text, text) FROM PUBLIC, anon, authenticated;
    GRANT EXECUTE ON FUNCTION public.demander_retrait_posteur(uuid, numeric, text, text) TO service_role;
  END IF;
END;
$$;

-- Supprimer l'ancienne signature 5 arguments de v2 (qui acceptait p_fee_rate côté client)
DROP FUNCTION IF EXISTS public.demander_retrait_posteur_v2(integer, text, text, text, numeric);

-- Unicité base : au maximum 1 demande active (en_attente ou en_traitement) par posteur
CREATE UNIQUE INDEX IF NOT EXISTS uq_demandes_retrait_one_active_per_posteur
  ON public.demandes_retrait_posteurs (posteur_id)
  WHERE statut IN ('en_attente', 'en_traitement');

CREATE OR REPLACE FUNCTION public.demander_retrait_posteur_v2(
  p_posteur_id uuid,
  p_montant_net integer,
  p_operateur text,
  p_idempotency_key text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_min_net integer := 5000;
  v_fee_rate numeric := 0.015;
  v_cfg_rate numeric;
  v_fee integer;
  v_total_debit integer;
  v_operateur text := upper(trim(COALESCE(p_operateur, '')));
  v_idem_key text := trim(COALESCE(p_idempotency_key, ''));
  v_profile RECORD;
  v_wallet RECORD;
  v_existing public.demandes_retrait_posteurs%ROWTYPE;
  v_active_demande RECORD;
  v_created public.demandes_retrait_posteurs%ROWTYPE;
BEGIN
  IF p_posteur_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'UNAUTHENTICATED', 'message', 'Identifiant posteur requis.');
  END IF;

  IF p_montant_net IS NULL OR p_montant_net < v_min_net THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error', 'BELOW_MIN_THRESHOLD',
      'min_net_fcfa', v_min_net,
      'message', 'Le montant net minimum de retrait est de 5 000 FCFA.'
    );
  END IF;

  IF v_operateur NOT IN ('WAVE_CI', 'MTN_CI', 'ORANGE_CI', 'MOOV_CI', 'ORANGE_SN', 'WAVE_SN', 'MTN_BJ', 'MOOV_BJ') THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error', 'OPERATEUR',
      'message', 'Opérateur Mobile Money non supporté.'
    );
  END IF;

  IF length(v_idem_key) < 8 THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error', 'IDEMPOTENCE',
      'message', 'Clé d''idempotence invalide.'
    );
  END IF;

  -- Sérialisation stricte par posteur puis par clé d'idempotence (zéro course concurrente)
  PERFORM pg_advisory_xact_lock(hashtext('payout:user:' || p_posteur_id::text));
  PERFORM pg_advisory_xact_lock(hashtext('payout:' || v_idem_key));

  -- 1. Contrôle idempotence transactionnelle
  SELECT * INTO v_existing
  FROM public.demandes_retrait_posteurs
  WHERE idempotency_key = v_idem_key
  LIMIT 1;

  IF FOUND THEN
    IF v_existing.posteur_id <> p_posteur_id THEN
      RETURN jsonb_build_object(
        'ok', false,
        'error', 'IDEMPOTENCE',
        'message', 'Clé d''idempotence déjà utilisée par un autre compte.'
      );
    END IF;

    RETURN jsonb_build_object(
      'ok', true,
      'idempotent', true,
      'demande_id', v_existing.id,
      'statut', v_existing.statut,
      'montant_net', v_existing.montant_net,
      'payout_fee_poster_borne', v_existing.payout_fee_poster_borne,
      'montant_total_debite', v_existing.montant
    );
  END IF;

  -- 2. Contrôle suspension compte utilisateur
  SELECT id, is_banned, banned_until
  INTO v_profile
  FROM public.profiles
  WHERE id = p_posteur_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'PROFILE_NOT_FOUND', 'message', 'Compte utilisateur introuvable.');
  END IF;

  IF COALESCE(v_profile.is_banned, false)
     AND (v_profile.banned_until IS NULL OR v_profile.banned_until > now()) THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error', 'ACCOUNT_BANNED',
      'message', 'Votre compte est actuellement suspendu : retrait impossible.'
    );
  END IF;

  -- 3. Verrouillage et contrôle du portefeuille posteur
  SELECT user_id, est_posteur_actif, est_bloque, motif_blocage, solde_retirable
  INTO v_wallet
  FROM public.posteurs_wallets
  WHERE user_id = p_posteur_id
  FOR UPDATE;

  IF NOT FOUND OR NOT COALESCE(v_wallet.est_posteur_actif, false) THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error', 'STATUT',
      'message', 'Espace Posteur non activé.'
    );
  END IF;

  IF COALESCE(v_wallet.est_bloque, false) THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error', 'POSTER_LOCKED',
      'motif_blocage', v_wallet.motif_blocage,
      'message', COALESCE(
        NULLIF(trim(v_wallet.motif_blocage), ''),
        'Retrait temporairement bloqué par l''administration cauZon.'
      )
    );
  END IF;

  -- 4. Garde anti-abus : maximum 1 retrait actif (en_attente ou en_traitement) par posteur
  SELECT id, statut, created_at
  INTO v_active_demande
  FROM public.demandes_retrait_posteurs
  WHERE posteur_id = p_posteur_id
    AND statut IN ('en_attente', 'en_traitement')
  ORDER BY created_at DESC
  LIMIT 1;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error', 'PAYOUT_ALREADY_IN_PROGRESS',
      'active_demande_id', v_active_demande.id,
      'active_statut', v_active_demande.statut,
      'message', 'Un retrait est déjà en cours de traitement sur votre compte. Attendez sa confirmation avant d''en lancer un nouveau.'
    );
  END IF;

  -- 5. Taux de frais calculé exclusivement côté serveur (settings.payout_fee_config ou 1,5 % par défaut, borné 0,5 %..10 %)
  BEGIN
    SELECT NULLIF((value ->> 'fee_rate'), '')::numeric
    INTO v_cfg_rate
    FROM public.settings
    WHERE key = 'payout_fee_config'
    LIMIT 1;
  EXCEPTION WHEN OTHERS THEN
    v_cfg_rate := NULL;
  END;

  IF v_cfg_rate IS NOT NULL AND v_cfg_rate >= 0.005 AND v_cfg_rate <= 0.10 THEN
    v_fee_rate := v_cfg_rate;
  END IF;

  v_fee := GREATEST(0, CEIL(p_montant_net * v_fee_rate)::integer);
  v_total_debit := p_montant_net + v_fee;

  IF COALESCE(v_wallet.solde_retirable, 0) < v_total_debit THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error', 'INSUFFICIENT_BALANCE_WITH_FEES',
      'solde_retirable', COALESCE(v_wallet.solde_retirable, 0),
      'montant_net', p_montant_net,
      'payout_fee_poster_borne', v_fee,
      'required_total_fcfa', v_total_debit
    );
  END IF;

  -- 6. Débit atomique du portefeuille + création de la demande
  UPDATE public.posteurs_wallets
  SET solde_retirable = solde_retirable - v_total_debit,
      updated_at = now()
  WHERE user_id = p_posteur_id;

  INSERT INTO public.demandes_retrait_posteurs (
    posteur_id,
    montant,
    montant_net,
    payout_fee_poster_borne,
    payout_fee_platform_borne,
    operateur,
    idempotency_key,
    statut
  )
  VALUES (
    p_posteur_id,
    v_total_debit,
    p_montant_net,
    v_fee,
    0,
    v_operateur,
    v_idem_key,
    'en_attente'
  )
  RETURNING * INTO v_created;

  RETURN jsonb_build_object(
    'ok', true,
    'idempotent', false,
    'demande_id', v_created.id,
    'statut', v_created.statut,
    'montant_net', v_created.montant_net,
    'payout_fee_poster_borne', v_created.payout_fee_poster_borne,
    'payout_fee_platform_borne', v_created.payout_fee_platform_borne,
    'montant_total_debite', v_created.montant,
    'fee_rate_applied', v_fee_rate
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.demander_retrait_posteur_v2(uuid, integer, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.demander_retrait_posteur_v2(uuid, integer, text, text) TO service_role;

-- ------------------------------------------------------------------------------
-- 2. Ventilation comptable montant_net vs frais payout dans finaliser_retrait_posteur
-- ------------------------------------------------------------------------------

DROP FUNCTION IF EXISTS public.finaliser_retrait_posteur(uuid, boolean, text, text);

CREATE OR REPLACE FUNCTION public.finaliser_retrait_posteur(
  p_demande_id uuid,
  p_succes boolean,
  p_reference_payout text DEFAULT NULL::text,
  p_motif text DEFAULT NULL::text,
  p_traite_par uuid DEFAULT NULL::uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_dem RECORD;
  v_solde_apres NUMERIC(12,2);
  v_fee_poster NUMERIC(12,2);
  v_fee_platform NUMERIC(12,2);
  v_montant_net NUMERIC(12,2);
BEGIN
  SELECT * INTO v_dem
  FROM public.demandes_retrait_posteurs
  WHERE id = p_demande_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'message', 'Demande de retrait introuvable.');
  END IF;

  IF v_dem.statut NOT IN ('en_traitement', 'en_attente') THEN
    RETURN jsonb_build_object('success', true, 'deja_traite', true, 'statut', v_dem.statut);
  END IF;

  v_fee_poster := COALESCE(v_dem.payout_fee_poster_borne, 0)::numeric(12,2);
  v_fee_platform := COALESCE(v_dem.payout_fee_platform_borne, 0)::numeric(12,2);
  v_montant_net := COALESCE(
    v_dem.montant_net::numeric(12,2),
    GREATEST(0, v_dem.montant - v_fee_poster)
  );

  IF p_succes THEN
    UPDATE public.demandes_retrait_posteurs
    SET statut = 'valide',
        reference_feexpay_payout = COALESCE(NULLIF(trim(COALESCE(p_reference_payout, '')), ''), reference_feexpay_payout),
        traite_par = COALESCE(p_traite_par, traite_par),
        traite_le = now(),
        updated_at = now()
    WHERE id = p_demande_id;

    -- Note comptable :
    --   - montant_brut = v_dem.montant (total débité du wallet = montant_net + payout_fee_poster_borne)
    --     afin que vue_comptable_cauzon.solde_restant_du_aux_posteurs reste strictement aligné
    --     avec posteurs_wallets.solde_retirable.
    --   - Les frais payout sont ventilés explicitement dans frais_passerelle_estimes,
    --     payout_fee_poster_borne, payout_fee_platform_borne et metadata.
    INSERT INTO public.ledger_transactions (
      idempotency_key,
      reference_externe,
      type_operation,
      posteur_id,
      montant_brut,
      part_posteur,
      part_cauzon_brute,
      frais_passerelle_estimes,
      part_cauzon_nette,
      payout_fee_poster_borne,
      payout_fee_platform_borne,
      statut,
      metadata
    )
    VALUES (
      'payout:' || p_demande_id::text,
      COALESCE(NULLIF(trim(COALESCE(p_reference_payout, '')), ''), v_dem.reference_feexpay_payout),
      'retrait_posteur',
      v_dem.posteur_id,
      v_dem.montant,
      0.00,
      0.00,
      v_fee_poster + v_fee_platform,
      0.00,
      v_fee_poster,
      v_fee_platform,
      'complete',
      jsonb_build_object(
        'operateur', v_dem.operateur,
        'demande_id', p_demande_id,
        'montant_net', v_montant_net,
        'payout_fee_poster_borne', v_fee_poster,
        'payout_fee_platform_borne', v_fee_platform,
        'montant_total_debite', v_dem.montant,
        'traite_par', p_traite_par
      )
    )
    ON CONFLICT (idempotency_key) DO NOTHING;

    SELECT solde_retirable
    INTO v_solde_apres
    FROM public.posteurs_wallets
    WHERE user_id = v_dem.posteur_id;
  ELSE
    UPDATE public.demandes_retrait_posteurs
    SET statut = 'rejete',
        motif_rejet = left(COALESCE(NULLIF(trim(COALESCE(p_motif, '')), ''), 'Échec passerelle'), 300),
        traite_par = COALESCE(p_traite_par, traite_par),
        traite_le = now(),
        updated_at = now()
    WHERE id = p_demande_id;

    UPDATE public.posteurs_wallets
    SET solde_retirable = solde_retirable + v_dem.montant,
        updated_at = now()
    WHERE user_id = v_dem.posteur_id
    RETURNING solde_retirable INTO v_solde_apres;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'statut', CASE WHEN p_succes THEN 'valide' ELSE 'rejete' END,
    'solde_retirable', v_solde_apres,
    'montant_net', v_montant_net,
    'payout_fee_poster_borne', v_fee_poster,
    'payout_fee_platform_borne', v_fee_platform,
    'montant_total_debite', v_dem.montant
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.finaliser_retrait_posteur(uuid, boolean, text, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finaliser_retrait_posteur(uuid, boolean, text, text, uuid) TO service_role;

-- ------------------------------------------------------------------------------
-- 3. Durcissement des privilèges RPC & search_path (audit sécurité pré-prod)
-- ------------------------------------------------------------------------------

-- Event trigger : retirer tout droit EXECUTE à PUBLIC, anon et authenticated (garde portable)
DO $$
BEGIN
  IF to_regprocedure('public.rls_auto_enable()') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.rls_auto_enable() FROM PUBLIC, anon, authenticated;
  END IF;
END;
$$;

-- Résultats d'examen : accès réservé aux utilisateurs authentifiés et au service_role (retrait anon)
REVOKE ALL ON FUNCTION public.confirmer_telechargement_resultat(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.confirmer_telechargement_resultat(uuid) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.obtenir_resultat_examen_debloque(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.obtenir_resultat_examen_debloque(uuid) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.rechercher_resultat_examen(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rechercher_resultat_examen(text) TO authenticated, service_role;

-- Fixer explicitement le search_path sur la fonction utilitaire immuable
ALTER FUNCTION public.normaliser_segment_resultat(text) SET search_path TO 'public';

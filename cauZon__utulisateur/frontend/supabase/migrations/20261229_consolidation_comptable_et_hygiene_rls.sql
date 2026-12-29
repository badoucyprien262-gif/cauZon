-- ==============================================================================
-- 📊 cauZon — Migration Étape 1 : Consolidation comptable & Hygiène RLS
-- Projet Supabase : wdipnxewpmhdksrlisix
-- Date : 2026-12-29
-- Prérequis : exécuter d'abord 20261223_durcissement_preprod_feexpay_et_rls.sql
--
-- Objectifs (sans toucher aux formats multi-périodes ni aux secrets Live) :
--   1. Inclure 'achat_resultat_examen' dans vue_comptable_cauzon (CA brut & compteur)
--      et exposer 'ca_resultats_examens' + 'montant_retraits_en_transit' en fin de vue.
--   2. Aligner get_historique_financier_posteur sur settings.payout_fee_config
--      (calcul dynamique du seuil brut = 5 000 + CEIL(5 000 * fee_rate)).
--   3. Nettoyer settings.payment_mode_config de 'virtual_test' vers 'sandbox'
--      (sans jamais écraser un mode 'live').
--   4. Révoquer tous les droits d'écriture directs (et accès anon) sur
--      exam_result_batches, exam_result_entries et exam_result_accesses.
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. Vue comptable consolidée : inclusion achat_resultat_examen + retraits en transit
--    (les 11 colonnes existantes conservent exactement leur nom, ordre et type)
-- ------------------------------------------------------------------------------

CREATE OR REPLACE VIEW public.vue_comptable_cauzon AS
SELECT
  count(*) FILTER (
    WHERE type_operation = ANY (
      ARRAY[
        'achat_acte'::text,
        'achat_resultat_examen'::text,
        'abonnement_vip'::text,
        'extension_lambda'::text,
        'extension_posteur'::text
      ]
    )
  ) AS total_transactions_ventes,
  COALESCE(
    sum(montant_brut) FILTER (
      WHERE type_operation = ANY (
        ARRAY[
          'achat_acte'::text,
          'achat_resultat_examen'::text,
          'abonnement_vip'::text,
          'extension_lambda'::text,
          'extension_posteur'::text
        ]
      )
    ),
    0.00
  ) AS ca_brut_total,
  COALESCE(sum(montant_brut) FILTER (WHERE type_operation = 'achat_acte'::text), 0.00) AS ca_achats_acte,
  COALESCE(sum(montant_brut) FILTER (WHERE type_operation = 'abonnement_vip'::text), 0.00) AS ca_abonnements_vip,
  COALESCE(sum(montant_brut) FILTER (WHERE type_operation = 'extension_lambda'::text), 0.00) AS ca_extensions_lambda,
  COALESCE(sum(montant_brut) FILTER (WHERE type_operation = 'extension_posteur'::text), 0.00) AS ca_extensions_posteur,
  COALESCE(sum(part_posteur), 0.00) AS total_parts_posteurs_dues,
  COALESCE(
    sum(montant_brut) FILTER (WHERE type_operation = 'retrait_posteur'::text AND statut = 'complete'::text),
    0.00
  ) AS total_retraits_verses,
  COALESCE(sum(part_posteur), 0.00)
    - COALESCE(
        sum(montant_brut) FILTER (WHERE type_operation = 'retrait_posteur'::text AND statut = 'complete'::text),
        0.00
      ) AS solde_restant_du_aux_posteurs,
  COALESCE(sum(frais_passerelle_estimes), 0.00) AS total_frais_passerelle,
  COALESCE(sum(part_cauzon_nette), 0.00) AS ca_propre_net_cauzon,
  COALESCE(sum(montant_brut) FILTER (WHERE type_operation = 'achat_resultat_examen'::text), 0.00) AS ca_resultats_examens,
  (
    SELECT COALESCE(sum(r.montant), 0.00)
    FROM public.demandes_retrait_posteurs r
    WHERE r.statut IN ('en_attente', 'en_traitement')
  ) AS montant_retraits_en_transit
FROM public.ledger_transactions
WHERE statut = 'complete'::text;

-- ------------------------------------------------------------------------------
-- 2. Aligner get_historique_financier_posteur sur settings.payout_fee_config
-- ------------------------------------------------------------------------------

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
  v_fee_rate NUMERIC := 0.015;
  v_cfg_rate NUMERIC;
  v_seuil_avec_frais NUMERIC(12,2);
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'UNAUTHENTICATED', 'message', 'Authentification requise.');
  END IF;

  -- Même source de vérité serveur que demander_retrait_posteur_v2 (borné 0,5 %..10 %, défaut 1,5 %)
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

  v_seuil_avec_frais := v_seuil_net + GREATEST(0, CEIL(v_seuil_net * v_fee_rate));

  SELECT * INTO v_wallet FROM public.posteurs_wallets WHERE user_id = v_uid;
  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'success', true,
      'est_posteur_actif', false,
      'solde_retirable', 0,
      'seuil_retrait', v_seuil_net,
      'seuil_solde_minimum', v_seuil_avec_frais,
      'payout_fee_rate', v_fee_rate,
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
    'payout_fee_rate', v_fee_rate,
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

-- ------------------------------------------------------------------------------
-- 3. Nettoyer settings.payment_mode_config : 'virtual_test' -> 'sandbox'
--    (garde explicite : ne modifie jamais une configuration déjà en 'live')
-- ------------------------------------------------------------------------------

INSERT INTO public.settings (key, value)
VALUES (
  'payment_mode_config',
  jsonb_build_object('mode', 'sandbox', 'updated_at', now())
)
ON CONFLICT (key) DO UPDATE
SET value = jsonb_build_object('mode', 'sandbox', 'updated_at', now())
WHERE lower(trim(COALESCE(public.settings.value ->> 'mode', ''))) <> 'live';

-- ------------------------------------------------------------------------------
-- 4. Hygiène RLS / privilèges : REVOKE des droits d'écriture directs sur exam_result_*
--    - anon : aucun droit (SELECT ni écriture) sur les 3 tables
--    - authenticated : SELECT uniquement sur exam_result_batches (auteur, Realtime)
--      et exam_result_accesses (propriétaire) ; zéro droit direct sur exam_result_entries
-- ------------------------------------------------------------------------------

REVOKE ALL ON TABLE public.exam_result_batches FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.exam_result_batches TO authenticated;

REVOKE ALL ON TABLE public.exam_result_accesses FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.exam_result_accesses TO authenticated;

REVOKE ALL ON TABLE public.exam_result_entries FROM PUBLIC, anon, authenticated;

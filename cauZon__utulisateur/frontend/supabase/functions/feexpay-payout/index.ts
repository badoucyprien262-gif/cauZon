// ==============================================================================
// 💸 cauZon — EDGE FUNCTION : feexpay-payout (Retrait Posteur >= 5 000 FCFA)
//
// Règles métier consolidées :
//   - Authentifie le posteur via JWT Supabase (jamais d'ID fourni par le client)
//   - Montant libre partiel ou total : 5 000 FCFA <= montant <= solde_retirable
//   - Débit atomique + idempotent sous verrou FOR UPDATE via demander_retrait_posteur
//   - Numéro Mobile Money utilisé uniquement en RAM, jamais écrit en base ni loggué
//   - Mode CAUZON_PAYMENT_MODE='sandbox' | 'live' (flux standard FeexPay)
// ==============================================================================

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.0";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const FEEXPAY_SECRET_KEY = (Deno.env.get("FEEXPAY_SECRET_KEY") || "").trim();
const FEEXPAY_SHOP_ID = (Deno.env.get("FEEXPAY_SHOP_ID") || "").trim();
const ENV_PAYOUT_URL = (Deno.env.get("FEEXPAY_PAYOUT_URL") || "").trim().replace(/\/+$/, "");
const ENV_PAYMENT_MODE = (Deno.env.get("CAUZON_PAYMENT_MODE") || "").trim().toLowerCase();
const LEGACY_FEEXPAY_MODE = (Deno.env.get("FEEXPAY_MODE") || "live").trim().toLowerCase();

const DEFAULT_SANDBOX_PAYOUT_BASE_URL = "https://sandbox-api.feexpay.me/api/payouts/public";
const PAYOUT_MOTIF_MAX_30 = "Retrait gains posteur cauZon"; // 28 caractères (<= 30 requis par FeexPay MTN/Moov)

const OPERATEUR_CANAL_FEEXPAY: Record<string, string> = {
  WAVE_CI: "wave_ci",
  MTN_CI: "mtn_ci",
  ORANGE_CI: "orange_ci",
  MOOV_CI: "moov_ci",
  ORANGE_SN: "orange_sn",
  WAVE_SN: "wave_sn",
  MTN_BJ: "mtn_bj",
  MOOV_BJ: "moov_bj",
};

const admin = createClient(SUPABASE_URL, SERVICE_KEY);

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });

type PaymentMode = "sandbox" | "live";

const OPERATEURS = new Set([
  "WAVE_CI",
  "MTN_CI",
  "ORANGE_CI",
  "MOOV_CI",
  "ORANGE_SN",
  "WAVE_SN",
  "MTN_BJ",
  "MOOV_BJ",
]);

const STATUTS_VALIDE = new Set(["SUCCESS", "SUCCESSFUL", "APPROVED", "COMPLETED"]);
const STATUTS_EN_COURS = new Set(["PENDING", "PROCESSING", "INITIATED"]);

async function resolvePaymentMode(): Promise<PaymentMode> {
  if (ENV_PAYMENT_MODE === "live") {
    return "live";
  }
  if (ENV_PAYMENT_MODE === "sandbox" || ENV_PAYMENT_MODE === "virtual_test") {
    // Sécurité : une ancienne valeur de test bascule toujours sur sandbox (jamais live)
    return "sandbox";
  }
  try {
    const { data } = await admin
      .from("settings")
      .select("value")
      .eq("key", "payment_mode_config")
      .maybeSingle();

    const dbMode = String((data?.value as Record<string, unknown> | null)?.mode || "")
      .trim()
      .toLowerCase();
    if (dbMode === "live") {
      return "live";
    }
    if (dbMode === "sandbox" || dbMode === "virtual_test") {
      return "sandbox";
    }
  } catch (_) {}
  return LEGACY_FEEXPAY_MODE === "sandbox" ? "sandbox" : "live";
}

function resolvePayoutEndpoint(mode: PaymentMode, operateur: string): string | null {
  const canal = OPERATEUR_CANAL_FEEXPAY[operateur] || operateur.toLowerCase();
  if (ENV_PAYOUT_URL) {
    if (ENV_PAYOUT_URL.includes("{operator}") || ENV_PAYOUT_URL.includes("{channel}")) {
      return ENV_PAYOUT_URL.replace(/\{operator\}|\{channel\}/g, canal);
    }
    return ENV_PAYOUT_URL;
  }
  if (mode === "sandbox") {
    return `${DEFAULT_SANDBOX_PAYOUT_BASE_URL}/${canal}`;
  }
  return null;
}

serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ success: false, message: "Méthode non autorisée." }, 405);

  try {
    // 1. Authentification JWT du posteur
    const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "").trim();
    if (!token) return json({ success: false, message: "Session requise." }, 401);

    const { data: userData, error: authErr } = await admin.auth.getUser(token);
    if (authErr || !userData?.user) return json({ success: false, message: "Session invalide." }, 401);
    const posteurId = userData.user.id;

    // 1b. Contrôle bannissement compte & blocage granulaire de l'espace posteur
    const [{ data: prof }, { data: wallet }] = await Promise.all([
      admin.from("profiles").select("is_banned, banned_until").eq("id", posteurId).maybeSingle(),
      admin.from("posteurs_wallets").select("est_posteur_actif, est_bloque, motif_blocage").eq("user_id", posteurId).maybeSingle(),
    ]);

    if (prof?.is_banned && (!prof.banned_until || new Date(prof.banned_until).getTime() > Date.now())) {
      return json(
        { success: false, code: "ACCOUNT_BANNED", message: "Votre compte est actuellement suspendu : retrait impossible." },
        403
      );
    }
    if (wallet?.est_bloque) {
      return json(
        {
          success: false,
          code: "POSTER_LOCKED",
          message: wallet.motif_blocage
            ? `Votre espace posteur est bloqué : ${wallet.motif_blocage}`
            : "Retrait temporairement bloqué par l'administration cauZon.",
        },
        403
      );
    }

    // 2. Validation stricte des entrées (montant libre >= 5 000 FCFA)
    const body = await req.json().catch(() => ({}));
    const montant = Math.floor(Number(body.montant));
    const operateur = String(body.operateur || "").toUpperCase().trim();
    const idempotencyKey = String(body.idempotencyKey || "").trim();
    const telephone = String(body.telephone || "").replace(/[^\d+]/g, "");
    const paymentMode = await resolvePaymentMode();

    if (!Number.isFinite(montant) || montant < 5000) {
      return json({ success: false, code: "SEUIL", message: "Le montant minimum de retrait est de 5 000 FCFA." }, 400);
    }
    if (!OPERATEURS.has(operateur)) {
      return json({ success: false, code: "OPERATEUR", message: "Opérateur Mobile Money non supporté." }, 400);
    }
    if (idempotencyKey.length < 8) {
      return json({ success: false, code: "IDEMPOTENCE", message: "Demande invalide. Veuillez réessayer." }, 400);
    }
    if (telephone.length < 8 || telephone.length > 15) {
      return json({ success: false, code: "TELEPHONE", message: "Numéro Mobile Money invalide." }, 400);
    }

    const payoutUrl = resolvePayoutEndpoint(paymentMode, operateur);
    if (!payoutUrl || !FEEXPAY_SECRET_KEY || !FEEXPAY_SHOP_ID) {
      const missing: string[] = [];
      if (!FEEXPAY_SECRET_KEY) missing.push("FEEXPAY_SECRET_KEY");
      if (!FEEXPAY_SHOP_ID) missing.push("FEEXPAY_SHOP_ID");
      if (!payoutUrl) missing.push("FEEXPAY_PAYOUT_URL");
      console.error(`🛑 [feexpay-payout] Secret(s) manquant(s) en mode ${paymentMode} : ${missing.join(", ")}`);
      return json(
        {
          success: false,
          code: "GATEWAY_UNAVAILABLE",
          message: "Le service de retrait est temporairement indisponible. Réessayez plus tard.",
        },
        503
      );
    }

    // 3. Débit atomique + idempotent sous verrou FOR UPDATE (vérifie 5 000 <= montant <= solde_retirable)
    const { data: dem, error: rpcErr } = await admin.rpc("demander_retrait_posteur", {
      p_posteur_id: posteurId,
      p_montant: montant,
      p_operateur: operateur,
      p_idempotency_key: idempotencyKey,
    });

    if (rpcErr) throw rpcErr;
    if (!dem?.success) {
      return json({ success: false, code: dem?.code || "REFUSE", message: dem?.message || "Demande refusée." }, 400);
    }
    if (dem.deja_traite) {
      return json({
        success: true,
        deja_traite: true,
        statut: dem.statut,
        demande_id: dem.demande_id,
        montant: dem.montant,
      });
    }

    // 4. Exécution du virement via le partenaire de paiement FeexPay (sandbox ou live)
    let etat: "valide" | "en_traitement" | "rejete" = "rejete";
    let reference: string | null = null;
    let motif: string | null = null;

    try {
      const res = await fetch(payoutUrl, {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${FEEXPAY_SECRET_KEY}`,
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencyKey,
        },
        body: JSON.stringify({
          shop: FEEXPAY_SHOP_ID,
          amount: montant,
          phoneNumber: telephone,
          operator: operateur,
          reference: dem.demande_id,
          callback_info: dem.demande_id,
          motif: PAYOUT_MOTIF_MAX_30,
          description: PAYOUT_MOTIF_MAX_30,
        }),
      });

      const payload = await res.json().catch(() => ({}));
      const statut = String(payload?.status || payload?.data?.status || "").toUpperCase().trim();
      reference = payload?.reference || payload?.data?.reference || null;

      if (res.ok && STATUTS_VALIDE.has(statut)) {
        etat = "valide";
      } else if (res.ok && STATUTS_EN_COURS.has(statut)) {
        etat = "en_traitement";
      } else {
        etat = "rejete";
        motif = `Virement refusé par l'opérateur (code ${res.status})`;
      }
    } catch (_) {
      etat = "rejete";
      motif = "Service de virement momentanément injoignable";
    }

    // 5. Clôture atomique
    if (etat === "en_traitement") {
      if (reference) {
        await admin
          .from("demandes_retrait_posteurs")
          .update({ reference_feexpay_payout: reference, updated_at: new Date().toISOString() })
          .eq("id", dem.demande_id);
      }

      return json({
        success: true,
        mode: paymentMode,
        demande_id: dem.demande_id,
        statut: "en_traitement",
        montant_retire: dem.montant_retire,
        nouveau_solde_retirable: dem.nouveau_solde_retirable,
        reference_payout: reference,
        message: "Votre virement est en cours de traitement par Mobile Money. Le montant a été déduit de votre solde.",
      });
    }

    const { data: fin } = await admin.rpc("finaliser_retrait_posteur", {
      p_demande_id: dem.demande_id,
      p_succes: etat === "valide",
      p_reference_payout: reference,
      p_motif: motif,
    });

    if (etat !== "valide") {
      return json(
        {
          success: false,
          mode: paymentMode,
          statut: "rejete",
          solde_retirable: fin?.solde_retirable,
          message: "Le virement a échoué. Votre solde a été re-crédité intégralement.",
        },
        502
      );
    }

    return json({
      success: true,
      mode: paymentMode,
      demande_id: dem.demande_id,
      statut: "valide",
      montant_retire: dem.montant_retire,
      solde_retirable: fin?.solde_retirable ?? dem.nouveau_solde_retirable,
      reference_payout: reference,
      message: `${montant.toLocaleString("fr-FR")} FCFA envoyés avec succès sur votre compte Mobile Money.`,
    });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : "Erreur interne";
    console.error("💥 [feexpay-payout] :", msg);
    return json({ success: false, message: "Une erreur est survenue lors du retrait. Réessayez." }, 500);
  }
});

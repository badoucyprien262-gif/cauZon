// ==============================================================================
// 💸 cauZon — EDGE FUNCTION : feexpay-payout (Retrait Posteur >= 5 000 FCFA net)
//
// Règles métier consolidées :
//   - Authentifie le posteur via JWT Supabase (jamais d'ID fourni par le client)
//   - Montant net >= 5 000 FCFA ; solde >= montant_net + frais à la charge du posteur
//   - Débit atomique + idempotent via demander_retrait_posteur_v2 ; amount = demande.montant_net vers FeexPay
//   - Numéro Mobile Money normalisé avec indicatif pays et utilisé uniquement en RAM (jamais persisté)
//   - Timeout strict 20s (AbortController) : sur timeout/erreur réseau/5xx ambigu, zéro re-crédit auto (en_traitement)
//   - Mode CAUZON_PAYMENT_MODE='sandbox' | 'live' (flux standard FeexPay)
// ==============================================================================

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.0";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const FEEXPAY_SECRET_KEY = (Deno.env.get("FEEXPAY_SECRET_KEY") || "").trim();
const FEEXPAY_SHOP_ID = (Deno.env.get("FEEXPAY_SHOP_ID") || "").trim();
const ENV_PAYOUT_URL = (Deno.env.get("FEEXPAY_PAYOUT_URL") || "").trim().replace(/\/+$/, "");
const ENV_PAYOUT_STATUS_URL = (Deno.env.get("FEEXPAY_PAYOUT_STATUS_URL") || "").trim().replace(/\/+$/, "");
const ENV_PAYMENT_MODE = (Deno.env.get("CAUZON_PAYMENT_MODE") || "").trim().toLowerCase();
const LEGACY_FEEXPAY_MODE = (Deno.env.get("FEEXPAY_MODE") || "live").trim().toLowerCase();

const DEFAULT_SANDBOX_PAYOUT_BASE_URL = "https://sandbox-api.feexpay.me/api/payouts/public";
const DEFAULT_SANDBOX_PAYOUT_STATUS_URL = "https://sandbox-api.feexpay.me/api/payouts/status/public";
const DEFAULT_LIVE_PAYOUT_STATUS_URL = "https://api.feexpay.me/api/payouts/status/public";
const PAYOUT_MOTIF_MAX_30 = "Retrait gains posteur cauZon"; // 28 caractères (<= 30 requis par FeexPay MTN/Moov)
const PAYOUT_FETCH_TIMEOUT_MS = 20_000;
const S2S_STATUS_TIMEOUT_MS = 15_000;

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

const PREFIXE_PAYS_OPERATEUR: Record<string, string> = {
  CI: "225",
  SN: "221",
  BJ: "229",
  TG: "228",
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
const STATUTS_REJET_EXPLICITE = new Set([
  "FAILED",
  "DECLINED",
  "REJECTED",
  "CANCELLED",
  "CANCELED",
  "ERROR",
  "INSUFFICIENT_FUNDS",
  "INVALID_NUMBER",
]);

function normaliserTelephoneFeexPay(rawPhone: string, operateur: string): string {
  const digits = rawPhone.replace(/\D/g, "");
  if (!digits) return "";
  const suffix = operateur.includes("_") ? operateur.split("_")[1] : "";
  const prefix = PREFIXE_PAYS_OPERATEUR[suffix];
  if (!prefix) return digits;
  if (digits.startsWith(prefix)) return digits;
  // Numéro local ivoirien (10 chiffres commençant par 0) ou local SN/BJ/TG (8-9 chiffres)
  if ((suffix === "CI" && digits.length === 10) || (suffix !== "CI" && digits.length >= 8 && digits.length <= 9)) {
    return `${prefix}${digits}`;
  }
  return digits;
}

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

function resolvePayoutStatusBaseUrl(mode: PaymentMode): string {
  if (ENV_PAYOUT_STATUS_URL) return ENV_PAYOUT_STATUS_URL;
  return mode === "sandbox" ? DEFAULT_SANDBOX_PAYOUT_STATUS_URL : DEFAULT_LIVE_PAYOUT_STATUS_URL;
}

serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ success: false, message: "Méthode non autorisée." }, 405);

  try {
    // 1. Authentification JWT stricte (posteur ou administrateur)
    const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "").trim();
    if (!token) return json({ success: false, message: "Session requise." }, 401);

    const { data: userData, error: authErr } = await admin.auth.getUser(token);
    if (authErr || !userData?.user) return json({ success: false, message: "Session invalide." }, 401);
    const posteurId = userData.user.id;

    const body = await req.json().catch(() => ({}));
    const action = String(body.action || "request").trim().toLowerCase();
    const paymentMode = await resolvePaymentMode();

    // =========================================================================
    // 1a. ACTIONS ADMINISTRATEUR : RÉCONCILIATION S2S & CLÔTURE MANUELLE
    // =========================================================================
    if (action === "admin_verify_s2s" || action === "admin_finalize") {
      const { data: adminProf } = await admin
        .from("profiles")
        .select("role")
        .eq("id", posteurId)
        .maybeSingle();

      if (adminProf?.role !== "admin") {
        return json({ success: false, code: "ADMIN_REQUIRED", message: "Accès réservé aux administrateurs cauZon." }, 403);
      }

      const demandeId = String(body.demande_id || "").trim();
      if (!demandeId) {
        return json({ success: false, code: "MISSING_DEMANDE_ID", message: "Identifiant de demande manquant." }, 400);
      }

      const { data: demandeRow } = await admin
        .from("demandes_retrait_posteurs")
        .select("id, posteur_id, montant, montant_net, payout_fee_poster_borne, operateur, statut, reference_feexpay_payout, motif_rejet")
        .eq("id", demandeId)
        .maybeSingle();

      if (!demandeRow) {
        return json({ success: false, code: "NOT_FOUND", message: "Demande de retrait introuvable." }, 404);
      }

      if (action === "admin_finalize") {
        const succes = Boolean(body.succes);
        const refPayout = typeof body.reference_payout === "string" ? body.reference_payout.trim() : "";
        const motif = typeof body.motif === "string" ? body.motif.trim() : "";

        if (!succes && !motif) {
          return json(
            { success: false, code: "MOTIF_REQUIRED", message: "Un motif de rejet est obligatoire pour recréditer le posteur." },
            400
          );
        }

        const { data: finRes, error: finErr } = await admin.rpc("finaliser_retrait_posteur", {
          p_demande_id: demandeId,
          p_succes: succes,
          p_reference_payout: refPayout || demandeRow.reference_feexpay_payout || null,
          p_motif: succes ? null : motif,
          p_traite_par: posteurId,
        });

        if (finErr || !finRes?.success) {
          return json(
            { success: false, message: finRes?.message || finErr?.message || "Impossible de finaliser la demande." },
            500
          );
        }

        return json({
          success: true,
          demande_id: demandeId,
          deja_traite: Boolean(finRes.deja_traite),
          statut: finRes.statut,
          solde_retirable: finRes.solde_retirable,
          message: succes
            ? "Retrait validé et comptabilisé dans le ledger."
            : "Retrait rejeté et solde intégralement recrédité au posteur.",
        });
      }

      // action === "admin_verify_s2s"
      if (demandeRow.statut !== "en_attente" && demandeRow.statut !== "en_traitement") {
        return json({
          success: true,
          already_final: true,
          demande_id: demandeId,
          statut: demandeRow.statut,
          message: `Cette demande est déjà clôturée (${demandeRow.statut}).`,
        });
      }

      const refToCheck = String(demandeRow.reference_feexpay_payout || "").trim();
      if (!refToCheck) {
        return json({
          success: true,
          checked: false,
          finalized: false,
          demande_id: demandeId,
          statut: demandeRow.statut,
          message:
            "Aucune référence FeexPay n'a été retournée avant l'expiration du délai. Vérifiez votre tableau de bord FeexPay puis utilisez « Valider » ou « Rejeter & recréditer ».",
        });
      }

      if (!FEEXPAY_SECRET_KEY) {
        return json({ success: false, code: "GATEWAY_UNAVAILABLE", message: "FEEXPAY_SECRET_KEY manquante." }, 503);
      }

      const statusBaseUrl = resolvePayoutStatusBaseUrl(paymentMode);
      const statusUrl = `${statusBaseUrl}/${encodeURIComponent(refToCheck)}`;
      const s2sController = new AbortController();
      const s2sTimeoutId = setTimeout(() => s2sController.abort(), S2S_STATUS_TIMEOUT_MS);

      try {
        const s2sRes = await fetch(statusUrl, {
          method: "GET",
          signal: s2sController.signal,
          headers: {
            "Authorization": `Bearer ${FEEXPAY_SECRET_KEY}`,
            "Content-Type": "application/json",
          },
        });
        const s2sPayload = await s2sRes.json().catch(() => ({}));
        const remoteObj = s2sPayload?.data || s2sPayload;
        const remoteStatus = String(remoteObj?.status || "").toUpperCase().trim();
        const remoteDetail = String(remoteObj?.message || remoteObj?.error || "").trim();
        const remoteRef = String(remoteObj?.reference || refToCheck).trim();
        const autoFinalize = body.auto_finalize !== false;

        if (s2sRes.ok && STATUTS_VALIDE.has(remoteStatus)) {
          if (autoFinalize) {
            const { data: finRes, error: finErr } = await admin.rpc("finaliser_retrait_posteur", {
              p_demande_id: demandeId,
              p_succes: true,
              p_reference_payout: remoteRef,
              p_motif: null,
              p_traite_par: posteurId,
            });
            if (finErr || !finRes?.success) {
              return json({ success: false, message: finRes?.message || finErr?.message || "Erreur clôture SQL." }, 500);
            }
            return json({
              success: true,
              checked: true,
              finalized: true,
              statut: "valide",
              remote_status: remoteStatus,
              reference_payout: remoteRef,
              message: `Confirmé SUCCESSFUL côté FeexPay (${remoteRef}) : demande clôturée en validé.`,
            });
          }
          return json({
            success: true,
            checked: true,
            finalized: false,
            statut: demandeRow.statut,
            remote_status: remoteStatus,
            reference_payout: remoteRef,
            message: `Statut FeexPay : ${remoteStatus}. Vous pouvez valider cette demande.`,
          });
        }

        if (s2sRes.ok && STATUTS_REJET_EXPLICITE.has(remoteStatus)) {
          if (autoFinalize) {
            const motifAuto = remoteDetail
              ? `Rejet confirmé S2S FeexPay (${remoteStatus}) : ${remoteDetail}`
              : `Rejet confirmé S2S FeexPay (${remoteStatus})`;
            const { data: finRes, error: finErr } = await admin.rpc("finaliser_retrait_posteur", {
              p_demande_id: demandeId,
              p_succes: false,
              p_reference_payout: remoteRef,
              p_motif: motifAuto,
              p_traite_par: posteurId,
            });
            if (finErr || !finRes?.success) {
              return json({ success: false, message: finRes?.message || finErr?.message || "Erreur clôture SQL." }, 500);
            }
            return json({
              success: true,
              checked: true,
              finalized: true,
              statut: "rejete",
              remote_status: remoteStatus,
              solde_retirable: finRes.solde_retirable,
              message: `Confirmé ${remoteStatus} côté FeexPay : demande rejetée et solde recrédité.`,
            });
          }
          return json({
            success: true,
            checked: true,
            finalized: false,
            statut: demandeRow.statut,
            remote_status: remoteStatus,
            message: `Statut FeexPay : ${remoteStatus}. Vous pouvez rejeter et recréditer le posteur.`,
          });
        }

        return json({
          success: true,
          checked: true,
          finalized: false,
          statut: demandeRow.statut,
          remote_http: s2sRes.status,
          remote_status: remoteStatus || "INCONNU",
          message:
            s2sRes.ok && STATUTS_EN_COURS.has(remoteStatus)
              ? `FeexPay indique toujours « ${remoteStatus} ». Patientez avant toute clôture manuelle.`
              : `Réponse FeexPay non concluante (HTTP ${s2sRes.status}${remoteStatus ? `, statut ${remoteStatus}` : ""}${remoteDetail ? ` — ${remoteDetail}` : ""}). Vérifiez le tableau de bord FeexPay avant action manuelle.`,
        });
      } catch (errS2s) {
        const isTimeout = errS2s instanceof Error && errS2s.name === "AbortError";
        return json(
          {
            success: false,
            checked: false,
            message: isTimeout
              ? "Délai dépassé (15 s) lors de la vérification S2S FeexPay."
              : "Erreur réseau lors de la vérification S2S FeexPay.",
          },
          502
        );
      } finally {
        clearTimeout(s2sTimeoutId);
      }
    }

    if (action !== "request") {
      return json({ success: false, code: "ACTION_NOT_ALLOWED", message: "Action non reconnue." }, 400);
    }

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
    if (!wallet?.est_posteur_actif) {
      return json(
        { success: false, code: "STATUT", message: "Espace Posteur non activé." },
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

    // 2. Validation stricte des entrées (montant net >= 5 000 FCFA + normalisation indicatif pays)
    const montantNetDemande = Math.floor(Number(body.montant_net ?? body.montant));
    const operateur = String(body.operateur || "").toUpperCase().trim();
    const idempotencyKey = String(body.idempotencyKey || "").trim();
    const rawTelephone = String(body.telephone || "").replace(/[^\d+]/g, "");

    if (!Number.isFinite(montantNetDemande) || montantNetDemande < 5000) {
      return json({ success: false, code: "SEUIL", message: "Le montant net minimum de retrait est de 5 000 FCFA." }, 400);
    }
    if (!OPERATEURS.has(operateur)) {
      return json({ success: false, code: "OPERATEUR", message: "Opérateur Mobile Money non supporté." }, 400);
    }
    if (idempotencyKey.length < 8) {
      return json({ success: false, code: "IDEMPOTENCE", message: "Demande invalide. Veuillez réessayer." }, 400);
    }
    const normalizedPhone = normaliserTelephoneFeexPay(rawTelephone, operateur);
    if (normalizedPhone.length < 8 || normalizedPhone.length > 15) {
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

    // 3. Débit atomique + idempotent via demander_retrait_posteur_v2 (service_role uniquement).
    //    Le taux de frais est déterminé exclusivement côté serveur ; le numéro reste strictement en RAM.
    const { data: dem, error: rpcErr } = await admin.rpc("demander_retrait_posteur_v2", {
      p_posteur_id: posteurId,
      p_montant_net: montantNetDemande,
      p_operateur: operateur,
      p_idempotency_key: idempotencyKey,
    });

    if (rpcErr) throw rpcErr;
    if (!dem?.ok) {
      const errCode = String(dem?.error || "REFUSE");
      if (errCode === "UNAUTHENTICATED") {
        return json({ success: false, code: errCode, message: "Session invalide." }, 401);
      }
      if (errCode === "ACCOUNT_BANNED" || errCode === "POSTER_LOCKED" || errCode === "STATUT") {
        return json({ success: false, code: errCode, message: dem?.message || "Retrait non autorisé." }, 403);
      }
      if (errCode === "PAYOUT_ALREADY_IN_PROGRESS") {
        return json(
          {
            success: false,
            code: "PAYOUT_ALREADY_IN_PROGRESS",
            active_demande_id: dem?.active_demande_id,
            active_statut: dem?.active_statut,
            message:
              dem?.message ||
              "Un retrait est déjà en cours de traitement sur votre compte. Attendez sa finalisation avant d'en lancer un nouveau.",
          },
          409
        );
      }
      if (errCode === "BELOW_MIN_THRESHOLD") {
        return json(
          {
            success: false,
            code: "SEUIL",
            min_net_fcfa: dem?.min_net_fcfa ?? 5000,
            message: "Le montant net minimum de retrait est de 5 000 FCFA.",
          },
          400
        );
      }
      if (errCode === "INSUFFICIENT_BALANCE_WITH_FEES") {
        const net = Number(dem?.montant_net ?? montantNetDemande);
        const fees = Number(dem?.payout_fee_poster_borne ?? 0);
        const total = Number(dem?.required_total_fcfa ?? net + fees);
        const soldeDispo = Number(dem?.solde_retirable ?? 0);
        return json(
          {
            success: false,
            code: "SOLDE_INSUFFISANT",
            solde_retirable: soldeDispo,
            montant_net: net,
            payout_fee_poster_borne: fees,
            required_total_fcfa: total,
            message: `Solde insuffisant : ${total.toLocaleString("fr-FR")} FCFA requis (${net.toLocaleString("fr-FR")} FCFA net + ${fees.toLocaleString("fr-FR")} FCFA de frais), disponible : ${soldeDispo.toLocaleString("fr-FR")} FCFA.`,
          },
          400
        );
      }
      return json({ success: false, code: errCode, message: dem?.message || "Demande refusée." }, 400);
    }

    const { data: demande, error: demFetchErr } = await admin
      .from("demandes_retrait_posteurs")
      .select("id, posteur_id, montant, montant_net, payout_fee_poster_borne, payout_fee_platform_borne, statut")
      .eq("id", dem.demande_id)
      .maybeSingle();

    if (demFetchErr || !demande || demande.posteur_id !== posteurId) {
      return json({ success: false, code: "IDEMPOTENCE", message: "Demande de retrait introuvable ou non autorisée." }, 403);
    }

    const montantNet = Math.floor(Number(demande.montant_net ?? dem.montant_net));
    const montantTotalDebite = Number(demande.montant);
    const fraisPosteur = Number(demande.payout_fee_poster_borne ?? 0);

    if (dem.idempotent) {
      return json({
        success: true,
        deja_traite: true,
        statut: demande.statut,
        demande_id: demande.id,
        montant: montantTotalDebite,
        montant_net: montantNet,
        payout_fee_poster_borne: fraisPosteur,
        montant_total_debite: montantTotalDebite,
      });
    }

    if (!Number.isFinite(montantNet) || montantNet < 5000) {
      console.error(`🛑 [feexpay-payout] montant_net invalide sur demande ${demande.id} :`, demande.montant_net);
      return json({ success: false, code: "INVALID_NET_AMOUNT", message: "Montant net de retrait invalide." }, 500);
    }

    // Marquer immédiatement en_traitement avant l'appel externe (garantit la réconciliation S2S si crash/timeout)
    await admin
      .from("demandes_retrait_posteurs")
      .update({ statut: "en_traitement", updated_at: new Date().toISOString() })
      .eq("id", demande.id)
      .eq("statut", "en_attente");

    const { data: walletAfterDebit } = await admin
      .from("posteurs_wallets")
      .select("solde_retirable")
      .eq("user_id", posteurId)
      .maybeSingle();
    const nouveauSoldeRetirable = Number(walletAfterDebit?.solde_retirable ?? 0);

    // 4. Exécution du virement via FeexPay (amount = demande.montant_net, timeout strict 20s)
    //    Règle FinTech critique : sur timeout, erreur réseau ou HTTP 5xx ambigu, NE JAMAIS re-créditer
    //    automatiquement le portefeuille ; laisser la demande en 'en_traitement' pour réconciliation S2S.
    let etat: "valide" | "en_traitement" | "rejete" = "en_traitement";
    let reference: string | null = null;
    let motif: string | null = null;
    let reconciliationRequise = false;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), PAYOUT_FETCH_TIMEOUT_MS);

    try {
      const res = await fetch(payoutUrl, {
        method: "POST",
        signal: controller.signal,
        headers: {
          "Authorization": `Bearer ${FEEXPAY_SECRET_KEY}`,
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencyKey,
        },
        body: JSON.stringify({
          shop: FEEXPAY_SHOP_ID,
          amount: montantNet,
          phoneNumber: normalizedPhone,
          operator: operateur,
          reference: demande.id,
          callback_info: demande.id,
          motif: PAYOUT_MOTIF_MAX_30,
          description: PAYOUT_MOTIF_MAX_30,
        }),
      });

      const payload = await res.json().catch(() => ({}));
      const statut = String(payload?.status || payload?.data?.status || "").toUpperCase().trim();
      const detailApi = String(
        payload?.message || payload?.error || payload?.data?.message || ""
      ).trim();
      reference = payload?.reference || payload?.data?.reference || null;

      if (res.ok && STATUTS_VALIDE.has(statut)) {
        etat = "valide";
      } else if (res.ok && STATUTS_EN_COURS.has(statut)) {
        etat = "en_traitement";
      } else if (
        // Rejet métier explicite confirmé par FeexPay :
        // - HTTP 4xx hors 408 (Request Timeout) et 429 (Too Many Requests)
        // - OU HTTP 2xx avec statut terminal d'échec explicite
        (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) ||
        (res.ok && STATUTS_REJET_EXPLICITE.has(statut))
      ) {
        etat = "rejete";
        motif = detailApi
          ? `Virement refusé par FeexPay (HTTP ${res.status}) : ${detailApi}`
          : `Virement refusé par l'opérateur (code ${res.status}${statut ? `, statut ${statut}` : ""})`;
      } else {
        // HTTP 5xx, 408, 429, ou statut inconnu/ambigu : conserver en_traitement sans auto-remboursement
        etat = "en_traitement";
        reconciliationRequise = true;
        console.warn(
          `⚠️ [feexpay-payout] Réponse ambiguë FeexPay (HTTP ${res.status}, statut="${statut}") pour demande ${demande.id} — conservée en_traitement pour réconciliation S2S.`
        );
      }
    } catch (fetchErr) {
      // Timeout AbortController (20s) ou erreur réseau : le virement peut avoir été accepté par FeexPay.
      // Ne JAMAIS re-créditer automatiquement : laisser en 'en_traitement' pour réconciliation S2S.
      etat = "en_traitement";
      reconciliationRequise = true;
      const errName = fetchErr instanceof Error ? fetchErr.name : "Error";
      const errMsg = fetchErr instanceof Error ? fetchErr.message : String(fetchErr);
      console.warn(
        `⚠️ [feexpay-payout] ${errName === "AbortError" ? "Timeout 20s" : "Erreur réseau"} FeexPay pour demande ${demande.id} (${errMsg}) — conservée en_traitement pour réconciliation S2S.`
      );
    } finally {
      clearTimeout(timeoutId);
    }

    // 5. Clôture atomique
    if (etat === "en_traitement") {
      await admin
        .from("demandes_retrait_posteurs")
        .update({
          statut: "en_traitement",
          ...(reference ? { reference_feexpay_payout: reference } : {}),
          updated_at: new Date().toISOString(),
        })
        .eq("id", demande.id);

      return json({
        success: true,
        mode: paymentMode,
        demande_id: demande.id,
        statut: "en_traitement",
        reconciliation_requise: reconciliationRequise,
        montant_retire: montantTotalDebite,
        montant_net: montantNet,
        payout_fee_poster_borne: fraisPosteur,
        montant_total_debite: montantTotalDebite,
        nouveau_solde_retirable: nouveauSoldeRetirable,
        reference_payout: reference,
        message: reconciliationRequise
          ? "La confirmation de l'opérateur prend plus de temps que prévu. Votre demande reste en cours de traitement pour vérification sécurisée."
          : "Votre virement est en cours de traitement par Mobile Money. Le montant a été déduit de votre solde.",
      });
    }

    const { data: fin } = await admin.rpc("finaliser_retrait_posteur", {
      p_demande_id: demande.id,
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
          message: "Le virement a été refusé par l'opérateur. Votre solde a été re-crédité intégralement.",
        },
        502
      );
    }

    return json({
      success: true,
      mode: paymentMode,
      demande_id: demande.id,
      statut: "valide",
      montant_retire: montantTotalDebite,
      montant_net: montantNet,
      payout_fee_poster_borne: fraisPosteur,
      montant_total_debite: montantTotalDebite,
      solde_retirable: fin?.solde_retirable ?? nouveauSoldeRetirable,
      reference_payout: reference,
      message: `${montantNet.toLocaleString("fr-FR")} FCFA net envoyés avec succès sur votre compte Mobile Money.`,
    });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : "Erreur interne";
    console.error("💥 [feexpay-payout] :", msg);
    return json({ success: false, message: "Une erreur est survenue lors du retrait. Réessayez." }, 500);
  }
});

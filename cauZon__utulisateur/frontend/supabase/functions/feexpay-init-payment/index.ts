// ==============================================================================
// 💳 cauZon — EDGE FUNCTION : feexpay-init-payment
// Initialise un paiement côté serveur (zéro montant choisi par le client).
// Supporte :
//   - Modes : CAUZON_PAYMENT_MODE = 'sandbox' | 'live'
//     (priorité : variable d'env CAUZON_PAYMENT_MODE > settings.payment_mode_config > 'live')
//   - Opérations : achat_acte (200 F), achat_lot (N x 200 F), achat_resultat_examen (200 F),
//                  abonnement_vip (1 000 F), extension_lambda (1 500 F), extension_posteur (1 500 F)
// ==============================================================================

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.0";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const FEEXPAY_SECRET_KEY = (Deno.env.get("FEEXPAY_SECRET_KEY") || "").trim();
const FEEXPAY_SHOP_ID = (Deno.env.get("FEEXPAY_SHOP_ID") || "").trim();
const ENV_PAYMENT_MODE = (Deno.env.get("CAUZON_PAYMENT_MODE") || "").trim().toLowerCase();
const LEGACY_FEEXPAY_MODE = (Deno.env.get("FEEXPAY_MODE") || "live").trim().toLowerCase();
const ENV_REQUEST_PAY_URL = (Deno.env.get("FEEXPAY_REQUEST_PAY_URL") || "").trim().replace(/\/+$/, "");
const ENV_STATUS_BASE_URL = (Deno.env.get("FEEXPAY_STATUS_BASE_URL") || "").trim().replace(/\/+$/, "");
const APP_BASE_URL = (Deno.env.get("APP_BASE_URL") || "https://app.cauzon.ci").trim().replace(/\/+$/, "");

const SANDBOX_API_BASE = "https://sandbox-api.feexpay.me";
const LIVE_API_BASE = "https://api.feexpay.me";
const DEFAULT_SANDBOX_STATUS_BASE_URL =
  "https://sandbox-api.feexpay.me/api/transactions/public/single/status";
const DEFAULT_LIVE_STATUS_BASE_URL =
  "https://api.feexpay.me/api/transactions/status";
const REQUEST_PAY_TIMEOUT_MS = 15_000;
const S2S_VERIFY_TIMEOUT_MS = 15_000;

const STATUTS_SUCCES = new Set(["SUCCESS", "SUCCESSFUL", "APPROVED"]);
const STATUTS_ECHEC = new Set(["FAILED", "DECLINED", "CANCELLED", "CANCELED", "REJECTED"]);

const OPERATEUR_CANAL_FEEXPAY: Record<string, string> = {
  WAVE_CI: "wave_ci",
  MTN_CI: "mtn_ci",
  ORANGE_CI: "orange_ci",
  MOOV_CI: "moov_ci",
  ORANGE_SN: "orange_sn",
  WAVE_SN: "wave_sn",
  FREE_SN: "free_sn",
  MTN_BJ: "mtn_bj",
  MOOV_BJ: "moov_bj",
  CELTIS_BJ: "celtis_bj",
  MOOV_TG: "moov_tg",
  TOGOCOM_TG: "togocom_tg",
};

const PREFIXE_PAYS_OPERATEUR: Record<string, string> = {
  CI: "225",
  SN: "221",
  BJ: "229",
  TG: "228",
};

const supabaseAdmin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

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

type TypeOperation =
  | "achat_acte"
  | "achat_lot"
  | "achat_resultat_examen"
  | "abonnement_vip"
  | "extension_lambda"
  | "extension_posteur";

const TARIFS_OFFICIELS: Record<TypeOperation, number> = {
  achat_acte: 200,
  achat_lot: 200,
  achat_resultat_examen: 200,
  abonnement_vip: 1000,
  extension_lambda: 1500,
  extension_posteur: 1500,
};

const OPERATEURS_VALIDES = new Set([
  "WAVE_CI",
  "MTN_CI",
  "ORANGE_CI",
  "MOOV_CI",
  "ORANGE_SN",
  "WAVE_SN",
  "FREE_SN",
  "MTN_BJ",
  "MOOV_BJ",
  "CELTIS_BJ",
  "MOOV_TG",
  "TOGOCOM_TG",
  "CARD",
  "WEB",
]);

function randomHex(byteCount: number): string {
  const bytes = new Uint8Array(byteCount);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function genererIdempotencyKey(): string {
  return `CZ_${Date.now()}_${randomHex(8)}`;
}

async function resolvePaymentMode(): Promise<PaymentMode> {
  // 1. La variable d'environnement CAUZON_PAYMENT_MODE a toujours priorité absolue
  if (ENV_PAYMENT_MODE === "live") {
    return "live";
  }
  if (ENV_PAYMENT_MODE === "sandbox" || ENV_PAYMENT_MODE === "virtual_test") {
    // Sécurité : une ancienne valeur de test bascule toujours sur sandbox (jamais live)
    return "sandbox";
  }

  // 2. Configuration serveur administrable (public.settings, écriture réservée admin/service_role)
  try {
    const { data } = await supabaseAdmin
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
  } catch (_) {
    // Repli fail-safe ci-dessous
  }

  // 3. Repli fail-safe
  return LEGACY_FEEXPAY_MODE === "sandbox" ? "sandbox" : "live";
}

function resolveRequestPayUrl(mode: PaymentMode, operateur: string): string {
  const canal = OPERATEUR_CANAL_FEEXPAY[operateur];
  if (ENV_REQUEST_PAY_URL) {
    if (ENV_REQUEST_PAY_URL.includes("{operator}") || ENV_REQUEST_PAY_URL.includes("{channel}")) {
      return ENV_REQUEST_PAY_URL.replace(/\{operator\}|\{channel\}/g, canal || "init");
    }
    // Si l'opérateur est Mobile Money et que ENV_REQUEST_PAY_URL pointe sur .../requesttopay/init,
    // router sur le canal dédié (.../requesttopay/wave_ci, mtn_ci, etc.)
    if (canal && /\/requesttopay\/(init|integration)$/i.test(ENV_REQUEST_PAY_URL)) {
      return ENV_REQUEST_PAY_URL.replace(/\/requesttopay\/(init|integration)$/i, `/requesttopay/${canal}`);
    }
    return ENV_REQUEST_PAY_URL;
  }

  const apiBase = mode === "sandbox" ? SANDBOX_API_BASE : LIVE_API_BASE;
  if (canal) {
    return `${apiBase}/api/transactions/public/requesttopay/${canal}`;
  }
  return `${apiBase}/api/transactions/public/requesttopay/init`;
}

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

function resolveStatusBaseUrl(mode: PaymentMode): string {
  if (ENV_STATUS_BASE_URL) return ENV_STATUS_BASE_URL;
  return mode === "sandbox" ? DEFAULT_SANDBOX_STATUS_BASE_URL : DEFAULT_LIVE_STATUS_BASE_URL;
}

async function notifierPosteur(posteurId: string, documentTitre: string, partPosteur: number, documentId: string) {
  try {
    await fetch(`${SUPABASE_URL}/functions/v1/envoyer-notification`, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        target_user_id: posteurId,
        title: "💰 Nouvelle vente sur cauZon !",
        body: `Un étudiant a acheté "${documentTitre || "votre document"}". +${partPosteur} FCFA crédités sur votre solde.`,
        document_id: documentId,
        route: "EspacePosteur",
      }),
    });
  } catch (pushErr) {
    console.warn("⚠️ [feexpay-init-payment] Push posteur non délivré :", pushErr);
  }
}

function validerCheckoutUrl(url: unknown): string | null {
  if (typeof url !== "string") return null;
  const trimmed = url.trim();
  if (!trimmed.startsWith("https://")) return null;
  try {
    const parsed = new URL(trimmed);
    // Garde stricte : bloquer l'ancien hôte inexistant sandbox.feexpay.me (NXDOMAIN)
    if (parsed.hostname.toLowerCase() === "sandbox.feexpay.me") {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ success: false, message: "Requête non autorisée." }, 405);

  try {
    const body = await req.json().catch(() => ({}));
    const action = String(body.action || "init").trim().toLowerCase();
    const paymentMode = await resolvePaymentMode();

    // 0. Consultation publique du mode de paiement actif (sandbox | live)
    if (action === "get_payment_mode") {
      return json({
        success: true,
        mode: paymentMode,
        test_tools_enabled: false,
      });
    }

    // Rejet explicite de toute action non autorisée
    if (action !== "init" && action !== "verify_intent") {
      return json(
        {
          success: false,
          code: "ACTION_NOT_ALLOWED",
          message: "Action non autorisée. Utilisez le flux de paiement standard.",
        },
        403
      );
    }

    // 1. Authentification stricte JWT pour init et verify_intent
    const authHeader = req.headers.get("Authorization") || "";
    const token = authHeader.replace(/^Bearer\s+/i, "").trim();
    if (!token) {
      return json({ success: false, code: "UNAUTHENTICATED", message: "Connectez-vous pour poursuivre cette opération." }, 401);
    }

    const { data: userData, error: authErr } = await supabaseAdmin.auth.getUser(token);
    if (authErr || !userData?.user) {
      return json({ success: false, code: "INVALID_SESSION", message: "Votre session a expiré. Reconnectez-vous." }, 401);
    }
    const user = userData.user;

    // =========================================================================
    // 1b. VÉRIFICATION S2S EXPLICITE D'UN INTENT PENDING (action = 'verify_intent')
    //     Rattrape un webhook FeexPay retardé ou manqué sans jamais faire confiance au client.
    // =========================================================================
    if (action === "verify_intent") {
      const intentId = body.intent_id ? String(body.intent_id).trim() : "";
      const idempotencyKeyLookup = body.idempotency_key ? String(body.idempotency_key).trim() : "";
      if (!intentId && !idempotencyKeyLookup) {
        return json({ success: false, code: "MISSING_INTENT", message: "Identifiant d'intention manquant." }, 400);
      }

      const query = supabaseAdmin
        .from("payment_intents")
        .select("id, user_id, type_operation, document_id, document_ids, result_entry_id, expected_amount, idempotency_key, operateur, feexpay_reference, statut");
      const { data: intentRow } = intentId
        ? await query.eq("id", intentId).maybeSingle()
        : await query.eq("idempotency_key", idempotencyKeyLookup).maybeSingle();

      if (!intentRow) {
        return json({ success: false, code: "INTENT_NOT_FOUND", message: "Paiement introuvable." }, 404);
      }

      // Contrôle propriétaire (ou administrateur pour réconciliation)
      if (intentRow.user_id !== user.id) {
        const { data: callerProf } = await supabaseAdmin
          .from("profiles")
          .select("role")
          .eq("id", user.id)
          .maybeSingle();
        if (callerProf?.role !== "admin") {
          return json({ success: false, code: "FORBIDDEN", message: "Accès non autorisé à cette transaction." }, 403);
        }
      }

      if (intentRow.statut === "succeeded") {
        return json({
          success: true,
          confirmed: true,
          statut: "succeeded",
          intent_id: intentRow.id,
          recovered: false,
          message: "Paiement déjà confirmé avec succès.",
        });
      }

      if (intentRow.statut === "failed" || intentRow.statut === "cancelled") {
        return json({
          success: true,
          confirmed: false,
          statut: intentRow.statut,
          intent_id: intentRow.id,
          message: intentRow.statut === "cancelled" ? "Le paiement a été annulé." : "Le paiement n'a pas abouti.",
        });
      }

      const ref = String(intentRow.feexpay_reference || "").trim();
      if (!ref) {
        return json({
          success: true,
          confirmed: false,
          statut: "pending",
          intent_id: intentRow.id,
          message: "En attente de confirmation Mobile Money…",
        });
      }

      if (!FEEXPAY_SECRET_KEY) {
        return json({ success: false, code: "GATEWAY_NOT_CONFIGURED", message: "Service de paiement temporairement indisponible." }, 503);
      }

      const statusBaseUrl = resolveStatusBaseUrl(paymentMode);
      const verifyController = new AbortController();
      const verifyTimeoutId = setTimeout(() => verifyController.abort(), S2S_VERIFY_TIMEOUT_MS);
      let verifyRes: Response;
      try {
        verifyRes = await fetch(`${statusBaseUrl}/${encodeURIComponent(ref)}`, {
          method: "GET",
          signal: verifyController.signal,
          headers: {
            "Authorization": `Bearer ${FEEXPAY_SECRET_KEY}`,
            "Content-Type": "application/json",
          },
        });
      } catch (verifyErr) {
        console.warn(
          `⚠️ [feexpay-init-payment:verify_intent] Timeout/erreur réseau S2S (${paymentMode}) :`,
          verifyErr instanceof Error ? verifyErr.message : String(verifyErr)
        );
        return json({
          success: true,
          confirmed: false,
          statut: "pending",
          intent_id: intentRow.id,
          message: "En attente de confirmation de votre opérateur…",
        });
      } finally {
        clearTimeout(verifyTimeoutId);
      }

      if (!verifyRes.ok) {
        return json({
          success: true,
          confirmed: false,
          statut: "pending",
          intent_id: intentRow.id,
          feexpay_status_http: verifyRes.status,
          message: "En attente de confirmation Mobile Money…",
        });
      }

      const remoteJson = await verifyRes.json().catch(() => ({}));
      const remoteObj = remoteJson?.data || remoteJson;
      const remoteStatus = String(remoteObj?.status || "").toUpperCase().trim();

      if (STATUTS_ECHEC.has(remoteStatus)) {
        const finalStatut = remoteStatus.includes("CANCEL") ? "cancelled" : "failed";
        await supabaseAdmin
          .from("payment_intents")
          .update({ statut: finalStatut, updated_at: new Date().toISOString() })
          .eq("id", intentRow.id)
          .neq("statut", "succeeded");

        return json({
          success: true,
          confirmed: false,
          statut: finalStatut,
          remote_status: remoteStatus,
          intent_id: intentRow.id,
          message: finalStatut === "cancelled" ? "Le paiement a été annulé." : "Le paiement n'a pas abouti.",
        });
      }

      if (!STATUTS_SUCCES.has(remoteStatus)) {
        return json({
          success: true,
          confirmed: false,
          statut: "pending",
          remote_status: remoteStatus || "PENDING",
          intent_id: intentRow.id,
          message: "En attente de validation Mobile Money…",
        });
      }

      // Contrôle strict S2S devise (XOF si retournée) et montant >= expected_amount
      const rawRemoteCurrency = remoteObj?.currency ?? remoteObj?.devise ?? remoteObj?.currency_code ?? null;
      if (rawRemoteCurrency !== null && rawRemoteCurrency !== undefined && String(rawRemoteCurrency).trim() !== "") {
        const normalizedCurrency = String(rawRemoteCurrency).toUpperCase().trim();
        if (normalizedCurrency !== "XOF") {
          await supabaseAdmin
            .from("payment_intents")
            .update({ statut: "failed", updated_at: new Date().toISOString() })
            .eq("id", intentRow.id)
            .neq("statut", "succeeded");
          return json({ success: false, confirmed: false, statut: "failed", message: `Devise non supportée (${normalizedCurrency}).` }, 400);
        }
      }

      const rawRemoteAmount = remoteObj?.amount ?? remoteObj?.montant ?? null;
      const remoteAmount =
        rawRemoteAmount !== null && rawRemoteAmount !== undefined && String(rawRemoteAmount).trim() !== ""
          ? Number(rawRemoteAmount)
          : NaN;
      const expectedAmountVerify = Number(intentRow.expected_amount);

      if (!Number.isFinite(remoteAmount) || remoteAmount <= 0 || remoteAmount < expectedAmountVerify) {
        await supabaseAdmin
          .from("payment_intents")
          .update({ statut: "failed", updated_at: new Date().toISOString() })
          .eq("id", intentRow.id)
          .neq("statut", "succeeded");
        return json({ success: false, confirmed: false, statut: "failed", message: "Montant confirmé par FeexPay insuffisant." }, 400);
      }

      const { data: rpcRes, error: rpcErr } = await supabaseAdmin.rpc("traiter_paiement_feexpay_valide", {
        p_idempotency_key: intentRow.idempotency_key,
        p_feexpay_reference: ref,
        p_user_id: intentRow.user_id,
        p_type_operation: intentRow.type_operation,
        p_montant: remoteAmount,
        p_document_id: intentRow.document_id,
        p_operateur: intentRow.operateur || "MOBILE_MONEY",
        p_metadata: {
          intent_id: intentRow.id,
          remote_status: remoteStatus,
          source: "s2s_verify_intent",
          ...(intentRow.document_ids ? { document_ids: intentRow.document_ids } : {}),
          ...(intentRow.result_entry_id ? { result_entry_id: intentRow.result_entry_id } : {}),
        },
      });

      if (rpcErr || !rpcRes?.success) {
        console.error("💥 [feexpay-init-payment:verify_intent] Erreur RPC :", rpcErr || rpcRes);
        return json({ success: false, confirmed: false, statut: "pending", message: "Finalisation en cours, réessayez dans un instant." }, 500);
      }

      if (!rpcRes.already_processed) {
        if (
          (rpcRes.type_operation === "achat_acte" || rpcRes.type_operation === "achat_resultat_examen") &&
          rpcRes.posteur_id &&
          Number(rpcRes.part_posteur) > 0
        ) {
          await notifierPosteur(
            rpcRes.posteur_id,
            rpcRes.document_titre || "votre publication",
            Number(rpcRes.part_posteur),
            rpcRes.document_id || rpcRes.result_entry_id || ""
          );
        } else if (rpcRes.type_operation === "achat_lot" && Array.isArray(rpcRes.poster_notifications)) {
          for (const notif of rpcRes.poster_notifications) {
            if (notif?.posteur_id && Number(notif?.part_posteur) > 0) {
              await notifierPosteur(
                notif.posteur_id,
                notif.document_titre || "votre document",
                Number(notif.part_posteur),
                notif.document_id
              );
            }
          }
        }
      }

      return json({
        success: true,
        confirmed: true,
        statut: "succeeded",
        intent_id: intentRow.id,
        recovered: !rpcRes.already_processed,
        message: "Paiement confirmé avec succès !",
      });
    }

    // =========================================================================
    // 2. INITIALISATION D'UN PAIEMENT (action = 'init')
    // =========================================================================
    const typeOperation = String(body.type_operation || "") as TypeOperation;
    let documentId = body.document_id ? String(body.document_id).trim() : null;
    let resultEntryId = body.result_entry_id ? String(body.result_entry_id).trim() : null;
    const rawDocumentIds: string[] = Array.isArray(body.document_ids)
      ? Array.from(new Set(body.document_ids.map((id: unknown) => String(id || "").trim()).filter(Boolean)))
      : [];
    const operateur = body.operateur ? String(body.operateur).toUpperCase().trim() : "WEB";
    const phone = String(body.phone || "").replace(/[^\d+]/g, "");
    const returnUrl =
      typeof body.return_url === "string" && body.return_url.startsWith("https://")
        ? body.return_url
        : `${APP_BASE_URL}/paiement-retour`;
    const errorUrl =
      typeof body.error_url === "string" && body.error_url.startsWith("https://")
        ? body.error_url
        : `${APP_BASE_URL}/paiement-echec`;

    if (!(typeOperation in TARIFS_OFFICIELS)) {
      return json({ success: false, code: "INVALID_OPERATION", message: "Opération de paiement non reconnue." }, 400);
    }
    if (!OPERATEURS_VALIDES.has(operateur)) {
      return json({ success: false, code: "INVALID_OPERATOR", message: "Opérateur Mobile Money non pris en charge." }, 400);
    }

    const estCanalMobileMoney = operateur in OPERATEUR_CANAL_FEEXPAY;
    const normalizedPhone = normaliserTelephoneFeexPay(phone, operateur);
    if (estCanalMobileMoney && normalizedPhone.length < 8) {
      return json(
        {
          success: false,
          code: "PHONE_REQUIRED",
          message: "Saisissez votre numéro Mobile Money (ex. 0701020304) avant de choisir votre opérateur.",
        },
        400
      );
    }

    if (!FEEXPAY_SECRET_KEY || !FEEXPAY_SHOP_ID) {
      const missing: string[] = [];
      if (!FEEXPAY_SECRET_KEY) missing.push("FEEXPAY_SECRET_KEY");
      if (!FEEXPAY_SHOP_ID) missing.push("FEEXPAY_SHOP_ID");
      console.error(`🛑 [feexpay-init-payment] Secret(s) manquant(s) en mode ${paymentMode} : ${missing.join(", ")}`);
      return json(
        {
          success: false,
          code: "GATEWAY_NOT_CONFIGURED",
          message: "Le service de paiement est temporairement indisponible. Réessayez plus tard.",
        },
        503
      );
    }

    // 3. Profil & suspension
    const { data: profile } = await supabaseAdmin
      .from("profiles")
      .select("id, email, username, nom_complet, library_quota_limit, is_banned, banned_until")
      .eq("id", user.id)
      .maybeSingle();

    if (profile?.is_banned && (!profile.banned_until || new Date(profile.banned_until).getTime() > Date.now())) {
      return json({ success: false, code: "ACCOUNT_BANNED", message: "Votre compte est actuellement suspendu." }, 403);
    }

    let expectedAmount = TARIFS_OFFICIELS[typeOperation];
    let description = "";
    let validLotIds: string[] | null = null;
    const quotaLimit = profile?.library_quota_limit || 21;

    // 4. Contrôles métier pré-paiement
    if (typeOperation === "achat_acte") {
      if (!documentId) {
        return json({ success: false, code: "MISSING_DOCUMENT", message: "Veuillez choisir un document." }, 400);
      }

      const { data: doc } = await supabaseAdmin
        .from("documents")
        .select("id, titre, prix, author_id, status, deleted_at")
        .eq("id", documentId)
        .maybeSingle();

      const { data: existingItem } = await supabaseAdmin
        .from("user_library_items")
        .select("id, library_type")
        .eq("user_id", user.id)
        .eq("document_id", documentId)
        .maybeSingle();

      if (!doc || (!existingItem && (doc.status !== "published" || doc.deleted_at))) {
        return json({ success: false, code: "DOCUMENT_UNAVAILABLE", message: "Ce document n'est plus disponible." }, 404);
      }

      if (doc.author_id && doc.author_id === user.id) {
        return json(
          { success: false, code: "SELF_PURCHASE_FORBIDDEN", message: "Vous êtes l'auteur de ce document : son accès complet est déjà libre." },
          403
        );
      }

      if (existingItem?.library_type === "permanent") {
        return json(
          { success: false, code: "ALREADY_OWNED", message: "Ce document fait déjà partie de votre bibliothèque permanente." },
          409
        );
      }

      if (!existingItem) {
        const { count: libCount } = await supabaseAdmin
          .from("user_library_items")
          .select("id", { count: "exact", head: true })
          .eq("user_id", user.id);

        const used = libCount || 0;
        if (used >= quotaLimit) {
          return json(
            {
              success: false,
              code: "LIBRARY_QUOTA_REACHED",
              propose_extension: true,
              library_count: used,
              library_quota_limit: quotaLimit,
              available_slots: 0,
              requested_slots: 1,
              message: `Votre bibliothèque est pleine (${used}/${quotaLimit} documents). Étendez votre capacité (+21 documents pour 1 500 FCFA) ou libérez une place.`,
            },
            409
          );
        }
      }

      expectedAmount = doc.author_id ? 200 : Number(doc.prix) > 0 ? Number(doc.prix) : 200;
      description = `Achat cauZon : ${doc.titre}`;
    } else if (typeOperation === "achat_lot") {
      if (rawDocumentIds.length === 0) {
        return json({ success: false, code: "MISSING_DOCUMENTS", message: "Sélectionnez au moins un document à acheter." }, 400);
      }
      if (rawDocumentIds.length > 50) {
        return json({ success: false, code: "TOO_MANY_DOCUMENTS", message: "Vous pouvez acheter au maximum 50 documents par lot." }, 400);
      }

      const { data: docs } = await supabaseAdmin
        .from("documents")
        .select("id, titre, author_id, status, deleted_at")
        .in("id", rawDocumentIds);

      const { data: existingItems } = await supabaseAdmin
        .from("user_library_items")
        .select("document_id, library_type")
        .eq("user_id", user.id)
        .in("document_id", rawDocumentIds);

      const existingMap = new Map<string, string>();
      for (const it of existingItems || []) {
        if (it.document_id) existingMap.set(it.document_id, it.library_type);
      }

      const eligibleIds: string[] = [];
      let newSlotsNeeded = 0;

      for (const doc of docs || []) {
        if (doc.author_id && doc.author_id === user.id) continue;
        const existingType = existingMap.get(doc.id);
        if (existingType === "permanent") continue;
        if (!existingType && (doc.status !== "published" || doc.deleted_at)) continue;
        eligibleIds.push(doc.id);
        if (!existingType) newSlotsNeeded += 1;
      }

      if (eligibleIds.length === 0) {
        return json(
          {
            success: false,
            code: "NO_ELIGIBLE_DOCUMENTS",
            message: "Les documents sélectionnés vous appartiennent déjà ou ne peuvent pas être achetés.",
          },
          409
        );
      }

      if (newSlotsNeeded > 0) {
        const { count: libCount } = await supabaseAdmin
          .from("user_library_items")
          .select("id", { count: "exact", head: true })
          .eq("user_id", user.id);

        const used = libCount || 0;
        const availableSlots = Math.max(0, quotaLimit - used);
        if (newSlotsNeeded > availableSlots) {
          return json(
            {
              success: false,
              code: "LIBRARY_QUOTA_REACHED",
              propose_extension: true,
              library_count: used,
              library_quota_limit: quotaLimit,
              available_slots: availableSlots,
              requested_slots: newSlotsNeeded,
              message:
                availableSlots === 0
                  ? `Votre bibliothèque est pleine (${used}/${quotaLimit}). Étendez votre capacité (+21 documents pour 1 500 FCFA) ou libérez des places.`
                  : `Il ne reste que ${availableSlots} place${availableSlots > 1 ? "s" : ""} dans votre bibliothèque pour ${newSlotsNeeded} document${newSlotsNeeded > 1 ? "s" : ""} à ajouter. Ajustez votre sélection ou ajoutez +21 places (1 500 FCFA).`,
            },
            409
          );
        }
      }

      validLotIds = eligibleIds;
      documentId = eligibleIds[0];
      expectedAmount = eligibleIds.length * 200;
      description = `Achat groupé cauZon (${eligibleIds.length} document${eligibleIds.length > 1 ? "s" : ""})`;
    } else if (typeOperation === "abonnement_vip") {
      description = "Pass VIP cauZon (30 jours · 10 acquisitions)";
    } else if (typeOperation === "extension_lambda") {
      description = "Extension Bibliothèque cauZon (+21 documents)";
    } else if (typeOperation === "extension_posteur") {
      const { data: wallet } = await supabaseAdmin
        .from("posteurs_wallets")
        .select("est_posteur_actif")
        .eq("user_id", user.id)
        .maybeSingle();

      if (!wallet?.est_posteur_actif) {
        return json(
          { success: false, code: "POSTER_INACTIVE", message: "Activez d'abord votre Espace Posteur avant d'étendre votre stockage." },
          403
        );
      }
      description = "Extension Espace Posteur cauZon (+400 Mo)";
    } else if (typeOperation === "achat_resultat_examen") {
      if (!resultEntryId) {
        return json({ success: false, code: "MISSING_RESULT_ENTRY", message: "Résultat d'examen introuvable." }, 400);
      }
      documentId = null;

      const { data: entryRow } = await supabaseAdmin
        .from("exam_result_entries")
        .select("id, batch_id, exam_result_batches!inner(id, titre, author_id, est_gratuit, prix_fcfa, status, activates_at, expires_at)")
        .eq("id", resultEntryId)
        .maybeSingle();

      const batchRow = (entryRow as any)?.exam_result_batches;
      if (!entryRow || !batchRow || batchRow.status !== "active" || new Date(batchRow.expires_at).getTime() <= Date.now()) {
        return json({ success: false, code: "RESULT_EXPIRED", message: "Ce résultat temporaire a expiré ou n'est plus disponible." }, 404);
      }
      if (batchRow.activates_at && new Date(batchRow.activates_at).getTime() > Date.now()) {
        return json({ success: false, code: "RESULT_NOT_YET_ACTIVE", message: "Ce résultat est programmé et n'est pas encore ouvert à la consultation." }, 403);
      }
      if (batchRow.est_gratuit) {
        return json({ success: false, code: "RESULT_FREE", message: "Ce résultat est gratuit : aucun paiement requis." }, 409);
      }
      if (batchRow.author_id && batchRow.author_id === user.id) {
        return json({ success: false, code: "SELF_PURCHASE_FORBIDDEN", message: "Vous êtes l'auteur de cette publication : l'accès est déjà libre." }, 403);
      }

      const { data: existingAccess } = await supabaseAdmin
        .from("exam_result_accesses")
        .select("id")
        .eq("user_id", user.id)
        .eq("entry_id", resultEntryId)
        .maybeSingle();

      if (existingAccess) {
        return json({ success: false, code: "ALREADY_OWNED", message: "Ce résultat est déjà débloqué pour votre compte." }, 409);
      }

      expectedAmount = 200;
      description = `Résultat examen cauZon : ${batchRow.titre}`;
    }

    // 5. Création de l'intention de paiement
    const idempotencyKey = genererIdempotencyKey();
    const webhookUrl = `${SUPABASE_URL}/functions/v1/feexpay-webhook`;

    const { data: intent, error: intentErr } = await supabaseAdmin
      .from("payment_intents")
      .insert({
        user_id: user.id,
        type_operation: typeOperation,
        document_id: documentId,
        document_ids: validLotIds,
        result_entry_id: resultEntryId,
        expected_amount: expectedAmount,
        idempotency_key: idempotencyKey,
        operateur,
        statut: "pending",
        metadata: {
          description,
          mode: paymentMode,
          ...(validLotIds ? { document_ids: validLotIds, count: validLotIds.length } : {}),
          ...(resultEntryId ? { result_entry_id: resultEntryId } : {}),
        },
      })
      .select("id, idempotency_key, expected_amount")
      .single();

    if (intentErr || !intent) {
      console.error("[feexpay-init-payment] Erreur initialisation :", intentErr?.message);
      return json({ success: false, message: "Impossible de démarrer le paiement pour le moment. Réessayez." }, 500);
    }

    // 6. Mode sandbox / live : appel API FeexPay (aucune URL de repli inventée / NXDOMAIN)
    const fullName = (profile?.nom_complet || profile?.username || user.user_metadata?.full_name || "Etudiant cauZon").trim();
    const nameParts = fullName.split(/\s+/);
    const firstname = nameParts[0] || "Etudiant";
    const lastname = nameParts.slice(1).join(" ") || "cauZon";
    const email = user.email || profile?.email || `${firstname.toLowerCase()}@cauzon.ci`;
    const feexpayDescription = description.slice(0, 40);

    const requestPayUrl = resolveRequestPayUrl(paymentMode, operateur);
    const feexpayPayload: Record<string, unknown> = {
      shop: FEEXPAY_SHOP_ID,
      amount: expectedAmount,
      description: feexpayDescription,
      first_name: firstname,
      last_name: lastname,
      firstName: firstname,
      lastName: lastname,
      email,
      custom_id: idempotencyKey,
      callback_info: idempotencyKey,
      callback_url: webhookUrl,
      return_url: `${returnUrl}?intent=${intent.id}`,
      cancel_url: `${errorUrl}?intent=${intent.id}`,
      error_url: `${errorUrl}?intent=${intent.id}`,
      error_callback_url: `${errorUrl}?intent=${intent.id}`,
    };
    if (normalizedPhone.length >= 8) {
      feexpayPayload.phoneNumber = normalizedPhone;
    }
    if (estCanalMobileMoney) {
      feexpayPayload.operator = operateur;
    }

    let apiStatus = 0;
    let apiData: Record<string, any> = {};
    let apiNetworkError: string | null = null;
    let apiTimedOut = false;

    const initController = new AbortController();
    const initTimeoutId = setTimeout(() => initController.abort(), REQUEST_PAY_TIMEOUT_MS);

    try {
      const apiRes = await fetch(requestPayUrl, {
        method: "POST",
        signal: initController.signal,
        headers: {
          "Authorization": `Bearer ${FEEXPAY_SECRET_KEY}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(feexpayPayload),
      });
      apiStatus = apiRes.status;
      const rawText = await apiRes.text().catch(() => "");
      try {
        apiData = rawText ? JSON.parse(rawText) : {};
      } catch {
        apiData = rawText ? { raw: rawText.slice(0, 300) } : {};
      }
    } catch (errApi) {
      apiTimedOut = errApi instanceof Error && errApi.name === "AbortError";
      apiNetworkError = apiTimedOut
        ? `TIMEOUT_${REQUEST_PAY_TIMEOUT_MS / 1000}S`
        : errApi instanceof Error
        ? errApi.message
        : "Erreur réseau FeexPay";
      console.error(`💥 [feexpay-init-payment] ${apiTimedOut ? "Timeout 15s" : "Erreur réseau"} sur ${requestPayUrl} :`, apiNetworkError);
    } finally {
      clearTimeout(initTimeoutId);
    }

    const apiOk = apiStatus >= 200 && apiStatus < 300;
    const feexpayReference: string | null =
      apiData?.reference ||
      apiData?.trans_id ||
      apiData?.transaction_id ||
      apiData?.data?.reference ||
      apiData?.data?.trans_id ||
      null;
    const rawCheckoutUrl =
      apiData?.payment_url ||
      apiData?.checkout_url ||
      apiData?.url ||
      apiData?.data?.payment_url ||
      apiData?.data?.checkout_url ||
      apiData?.data?.url ||
      null;
    const checkoutUrl = validerCheckoutUrl(rawCheckoutUrl);

    if (!apiOk || (!checkoutUrl && !feexpayReference)) {
      const remoteDetail = String(
        apiData?.message ||
          apiData?.error ||
          apiData?.detail ||
          apiData?.data?.message ||
          apiNetworkError ||
          ""
      ).trim();

      console.error(
        `🛑 [feexpay-init-payment] Échec FeexPay (${paymentMode}, HTTP ${apiStatus}) sur ${requestPayUrl} :`,
        remoteDetail || JSON.stringify(apiData).slice(0, 300)
      );

      await supabaseAdmin
        .from("payment_intents")
        .update({
          statut: "failed",
          metadata: {
            description,
            mode: paymentMode,
            ...(validLotIds ? { document_ids: validLotIds, count: validLotIds.length } : {}),
            ...(resultEntryId ? { result_entry_id: resultEntryId } : {}),
            feexpay_init_status: apiStatus,
            feexpay_init_error: remoteDetail.slice(0, 240) || "EMPTY_RESPONSE",
          },
          updated_at: new Date().toISOString(),
        })
        .eq("id", intent.id);

      const statusOut = apiTimedOut ? 504 : apiStatus === 400 || apiStatus === 422 ? 400 : 502;
      const userMessage = apiTimedOut
        ? "Le fournisseur de paiement met trop de temps à répondre (délai 15 s dépassé). Aucun débit n'a été lancé, réessayez."
        : apiStatus === 401 || apiStatus === 403
        ? "Clé ou boutique FeexPay refusée par le fournisseur de paiement. Vérifiez la configuration."
        : remoteDetail
        ? `Le fournisseur de paiement a refusé l'initialisation : ${remoteDetail}`
        : "Impossible d'initialiser la page de paiement auprès de FeexPay pour le moment. Réessayez.";

      return json(
        {
          success: false,
          code: apiTimedOut ? "FEEXPAY_INIT_TIMEOUT" : "FEEXPAY_INIT_FAILED",
          feexpay_status: apiStatus || undefined,
          message: userMessage,
        },
        statusOut
      );
    }

    if (feexpayReference) {
      await supabaseAdmin
        .from("payment_intents")
        .update({ feexpay_reference: feexpayReference, updated_at: new Date().toISOString() })
        .eq("id", intent.id);
    }

    const paymentFlow: "redirect" | "direct_push" = checkoutUrl ? "redirect" : "direct_push";

    return json({
      success: true,
      intent_id: intent.id,
      idempotency_key: intent.idempotency_key,
      expected_amount: intent.expected_amount,
      feexpay_reference: feexpayReference,
      checkout_url: checkoutUrl,
      payment_flow: paymentFlow,
      mode: paymentMode,
      description,
      document_ids: validLotIds,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Erreur interne";
    console.error("💥 [feexpay-init-payment] :", message);
    return json({ success: false, message: "Connexion insuffisante ou service indisponible. Réessayez dans un instant." }, 500);
  }
});

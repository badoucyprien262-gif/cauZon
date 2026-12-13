// ==============================================================================
// 💳 cauZon — EDGE FUNCTION : feexpay-webhook (Durci FinTech v5)
// Source unique de vérité serveur pour tous les paiements FeexPay entrants
// (achat_acte, achat_lot, abonnement_vip, extension_lambda, extension_posteur).
// ==============================================================================

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.0";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const FEEXPAY_SECRET_KEY = Deno.env.get("FEEXPAY_SECRET_KEY") || "";
const FEEXPAY_WEBHOOK_SECRET = Deno.env.get("FEEXPAY_WEBHOOK_SECRET") || "";
const FEEXPAY_STATUS_BASE_URL =
  Deno.env.get("FEEXPAY_STATUS_BASE_URL") || "https://api.feexpay.me/api/transactions/status";

const supabaseAdmin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-feexpay-signature",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });

function toHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function verifierSignatureHmac(rawBody: string, signatureHeader: string): Promise<boolean> {
  if (!FEEXPAY_WEBHOOK_SECRET) return true;
  if (!signatureHeader) return false;
  const cleanSig = signatureHeader.replace(/^sha256=/i, "").trim().toLowerCase();
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(FEEXPAY_WEBHOOK_SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(rawBody));
  return timingSafeEqual(toHex(mac), cleanSig);
}

const STATUTS_SUCCES = new Set(["SUCCESS", "SUCCESSFUL", "APPROVED"]);
const STATUTS_ECHEC = new Set(["FAILED", "DECLINED", "CANCELLED", "CANCELED", "REJECTED"]);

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
    console.warn("⚠️ [feexpay-webhook] Push posteur non délivré :", pushErr);
  }
}

serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Méthode non autorisée." }, 405);

  try {
    if (!FEEXPAY_SECRET_KEY) {
      console.error("🛑 [feexpay-webhook] FEEXPAY_SECRET_KEY manquante.");
      return json({ error: "Service de paiement temporairement indisponible." }, 503);
    }

    const rawBody = await req.text();

    // 1. Vérification signature HMAC si secret configuré
    const sigHeader = req.headers.get("x-feexpay-signature") || "";
    const sigOk = await verifierSignatureHmac(rawBody, sigHeader);
    if (!sigOk) {
      return json({ error: "Signature invalide." }, 401);
    }

    let payload: Record<string, any>;
    try {
      payload = JSON.parse(rawBody);
    } catch (_) {
      return json({ error: "Format invalide." }, 400);
    }

    const dataObj = payload.data || payload.entity || payload;
    const reference = String(dataObj.reference || payload.reference || "").trim();
    const customId = String(
      dataObj.custom_id || dataObj.callback_info || payload.custom_id || payload.callback_info || ""
    ).trim();
    const statusRaw = String(dataObj.status || payload.status || "").toUpperCase().trim();
    const operateur = String(dataObj.operator || payload.operator || "MOBILE_MONEY").toUpperCase();

    if (!reference) {
      return json({ error: "Référence manquante." }, 400);
    }

    // 2. Retrouver l'intention de paiement
    let intent: {
      id: string;
      user_id: string;
      type_operation: string;
      document_id: string | null;
      document_ids?: string[] | null;
      result_entry_id?: string | null;
      expected_amount: number;
      idempotency_key: string;
      statut: string;
    } | null = null;

    if (customId) {
      const { data } = await supabaseAdmin
        .from("payment_intents")
        .select("id, user_id, type_operation, document_id, document_ids, result_entry_id, expected_amount, idempotency_key, statut")
        .eq("idempotency_key", customId)
        .maybeSingle();
      intent = data;
    }
    if (!intent) {
      const { data } = await supabaseAdmin
        .from("payment_intents")
        .select("id, user_id, type_operation, document_id, document_ids, result_entry_id, expected_amount, idempotency_key, statut")
        .eq("feexpay_reference", reference)
        .maybeSingle();
      intent = data;
    }
    if (!intent) {
      return json({ error: "Transaction introuvable." }, 404);
    }

    if (intent.statut === "succeeded") {
      return json({ success: true, already_processed: true, intent_id: intent.id });
    }

    if (STATUTS_ECHEC.has(statusRaw)) {
      await supabaseAdmin
        .from("payment_intents")
        .update({
          statut: statusRaw.includes("CANCEL") ? "cancelled" : "failed",
          feexpay_reference: reference,
          updated_at: new Date().toISOString(),
        })
        .eq("id", intent.id);

      return json({ success: true, statut: statusRaw, intent_id: intent.id });
    }

    if (!STATUTS_SUCCES.has(statusRaw)) {
      return json({ success: true, ignored: true, statut: statusRaw });
    }

    // 3. Vérification obligatoire serveur-à-serveur auprès de l'API FeexPay
    const verifyRes = await fetch(`${FEEXPAY_STATUS_BASE_URL}/${encodeURIComponent(reference)}`, {
      method: "GET",
      headers: {
        "Authorization": `Bearer ${FEEXPAY_SECRET_KEY}`,
        "Content-Type": "application/json",
      },
    });

    if (!verifyRes.ok) {
      return json({ error: "Impossible de confirmer le paiement pour l'instant." }, 502);
    }

    const remoteJson = await verifyRes.json().catch(() => ({}));
    const remoteObj = remoteJson?.data || remoteJson;
    const remoteStatus = String(remoteObj?.status || "").toUpperCase().trim();
    const remoteAmount = Number(remoteObj?.amount ?? dataObj?.amount ?? 0);

    if (!STATUTS_SUCCES.has(remoteStatus)) {
      return json({ error: "Transaction non confirmée." }, 400);
    }

    // 4. Contrôle anti-tampering du montant
    const expectedAmount = Number(intent.expected_amount);
    if (!Number.isFinite(remoteAmount) || remoteAmount < expectedAmount) {
      await supabaseAdmin
        .from("payment_intents")
        .update({ statut: "failed", feexpay_reference: reference, updated_at: new Date().toISOString() })
        .eq("id", intent.id);
      return json({ error: "Montant réglé insuffisant." }, 400);
    }

    // 5. Validation atomique & idempotente
    const { data: rpcRes, error: rpcErr } = await supabaseAdmin.rpc("traiter_paiement_feexpay_valide", {
      p_idempotency_key: intent.idempotency_key,
      p_feexpay_reference: reference,
      p_user_id: intent.user_id,
      p_type_operation: intent.type_operation,
      p_montant: remoteAmount,
      p_document_id: intent.document_id,
      p_operateur: operateur,
      p_metadata: {
        intent_id: intent.id,
        remote_status: remoteStatus,
        ...(intent.document_ids ? { document_ids: intent.document_ids } : {}),
        ...(intent.result_entry_id ? { result_entry_id: intent.result_entry_id } : {}),
      },
    });

    if (rpcErr || !rpcRes?.success) {
      console.error("💥 [feexpay-webhook] Erreur traitement :", rpcErr || rpcRes);
      return json({ error: rpcRes?.message || rpcErr?.message || "Échec traitement." }, 500);
    }

    // 6. Push ciblé aux posteurs commerciaux uniquement (+50 F)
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
      } else if (
        rpcRes.type_operation === "achat_lot" &&
        Array.isArray(rpcRes.poster_notifications)
      ) {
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
      intent_id: intent.id,
      type_operation: intent.type_operation,
      already_processed: Boolean(rpcRes.already_processed),
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Erreur interne";
    console.error("💥 [feexpay-webhook] :", message);
    return json({ error: message }, 500);
  }
});

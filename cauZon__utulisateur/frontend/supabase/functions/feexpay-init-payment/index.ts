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
const ENV_REQUEST_PAY_URL = (Deno.env.get("FEEXPAY_REQUEST_PAY_URL") || "").trim();
const APP_BASE_URL = (Deno.env.get("APP_BASE_URL") || "https://app.cauzon.ci").trim().replace(/\/+$/, "");

const DEFAULT_SANDBOX_REQUEST_PAY_URL =
  "https://sandbox-api.feexpay.me/api/transactions/public/requesttopay/init";
const DEFAULT_LIVE_REQUEST_PAY_URL =
  "https://api.feexpay.me/api/transactions/public/requesttopay/integration";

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

function resolveRequestPayUrl(mode: PaymentMode): string {
  if (ENV_REQUEST_PAY_URL) return ENV_REQUEST_PAY_URL;
  return mode === "sandbox" ? DEFAULT_SANDBOX_REQUEST_PAY_URL : DEFAULT_LIVE_REQUEST_PAY_URL;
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

    // Rejet explicite de toute action de simulation retirée
    if (action !== "init") {
      return json(
        {
          success: false,
          code: "ACTION_NOT_ALLOWED",
          message: "Action non autorisée. Utilisez le flux de paiement standard.",
        },
        403
      );
    }

    // 1. Authentification stricte JWT pour l'initialisation de paiement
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

    // 6. Mode sandbox / live : appel API partenaire de paiement
    const fullName = (profile?.nom_complet || profile?.username || user.user_metadata?.full_name || "Etudiant cauZon").trim();
    const nameParts = fullName.split(/\s+/);
    const firstname = nameParts[0] || "Etudiant";
    const lastname = nameParts.slice(1).join(" ") || "cauZon";
    const email = user.email || profile?.email || `${firstname.toLowerCase()}@cauzon.ci`;

    let checkoutUrl: string | null = null;
    let feexpayReference: string | null = null;

    if (phone.length >= 8 && operateur !== "WEB" && operateur !== "CARD") {
      const requestPayUrl = resolveRequestPayUrl(paymentMode);
      try {
        const apiRes = await fetch(requestPayUrl, {
          method: "POST",
          headers: {
            "Authorization": `Bearer ${FEEXPAY_SECRET_KEY}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            shop: FEEXPAY_SHOP_ID,
            amount: expectedAmount,
            phoneNumber: phone,
            operator: operateur,
            firstName: firstname,
            lastName: lastname,
            email,
            custom_id: idempotencyKey,
            callback_info: idempotencyKey,
            callback_url: webhookUrl,
            return_url: `${returnUrl}?intent=${intent.id}`,
            error_url: `${errorUrl}?intent=${intent.id}`,
            description,
          }),
        });

        const apiData = await apiRes.json().catch(() => ({}));
        if (apiRes.ok) {
          feexpayReference = apiData?.reference || apiData?.data?.reference || null;
          checkoutUrl = apiData?.payment_url || apiData?.url || apiData?.data?.payment_url || null;
          if (feexpayReference) {
            await supabaseAdmin
              .from("payment_intents")
              .update({ feexpay_reference: feexpayReference, updated_at: new Date().toISOString() })
              .eq("id", intent.id);
          }
        } else {
          console.warn(
            `⚠️ [feexpay-init-payment] API FeexPay (${paymentMode}) HTTP ${apiRes.status} sur ${requestPayUrl}`
          );
        }
      } catch (errApi) {
        console.warn("[feexpay-init-payment] Repli page de paiement suite erreur réseau :", errApi);
      }
    }

    if (!checkoutUrl) {
      const baseCheckout =
        paymentMode === "sandbox" ? "https://sandbox.feexpay.me/pay" : "https://api.feexpay.me/pay";

      const params = new URLSearchParams({
        shop: FEEXPAY_SHOP_ID,
        shop_id: FEEXPAY_SHOP_ID,
        amount: String(expectedAmount),
        custom_id: idempotencyKey,
        callback_info: idempotencyKey,
        description,
        firstname,
        lastname,
        email,
        callback_url: webhookUrl,
        return_url: `${returnUrl}?intent=${intent.id}`,
        error_url: `${errorUrl}?intent=${intent.id}`,
        mode: paymentMode,
      });
      if (phone.length >= 8) params.set("phone", phone);
      if (operateur !== "WEB" && operateur !== "CARD") params.set("operator", operateur);

      checkoutUrl = `${baseCheckout}?${params.toString()}`;
    }

    return json({
      success: true,
      intent_id: intent.id,
      idempotency_key: intent.idempotency_key,
      expected_amount: intent.expected_amount,
      feexpay_reference: feexpayReference,
      checkout_url: checkoutUrl,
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

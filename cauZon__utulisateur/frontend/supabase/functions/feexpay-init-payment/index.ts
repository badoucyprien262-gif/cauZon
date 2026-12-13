// ==============================================================================
// 💳 cauZon — EDGE FUNCTION : feexpay-init-payment
// Initialise un paiement côté serveur (zéro montant choisi par le client).
// Supporte :
//   - Modes : CAUZON_PAYMENT_MODE = 'virtual_test' | 'sandbox' | 'live'
//     (priorité : variable d'env CAUZON_PAYMENT_MODE > settings.payment_mode_config > 'live')
//   - Opérations : achat_acte (200 F), achat_lot (N x 200 F), abonnement_vip (1 000 F),
//                  extension_lambda (1 500 F), extension_posteur (1 500 F)
//   - Actions mode virtual_test (verrouillées HTTP 403 hors virtual_test) :
//     confirm_virtual, reject_virtual, test_expire_vip, test_credit_poster_balance
// ==============================================================================

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.0";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const FEEXPAY_SECRET_KEY = Deno.env.get("FEEXPAY_SECRET_KEY") || "";
const FEEXPAY_SHOP_ID = Deno.env.get("FEEXPAY_SHOP_ID") || "";
const ENV_PAYMENT_MODE = (Deno.env.get("CAUZON_PAYMENT_MODE") || "").trim().toLowerCase();
const LEGACY_FEEXPAY_MODE = (Deno.env.get("FEEXPAY_MODE") || "live").trim().toLowerCase();
const FEEXPAY_REQUEST_PAY_URL =
  Deno.env.get("FEEXPAY_REQUEST_PAY_URL") ||
  "https://api.feexpay.me/api/transactions/public/requesttopay/integration";
const APP_BASE_URL = Deno.env.get("APP_BASE_URL") || "https://app.cauzon.ci";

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

type PaymentMode = "virtual_test" | "sandbox" | "live";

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
  // 1. La variable d'environnement CAUZON_PAYMENT_MODE a toujours priorité absolue (verrou production)
  if (ENV_PAYMENT_MODE === "live" || ENV_PAYMENT_MODE === "sandbox" || ENV_PAYMENT_MODE === "virtual_test") {
    return ENV_PAYMENT_MODE;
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
    if (dbMode === "virtual_test" || dbMode === "sandbox" || dbMode === "live") {
      return dbMode;
    }
  } catch (_) {
    // Repli fail-safe ci-dessous
  }

  // 3. Repli fail-safe : jamais virtual_test par défaut
  return LEGACY_FEEXPAY_MODE === "sandbox" ? "sandbox" : "live";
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

serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ success: false, message: "Requête non autorisée." }, 405);

  try {
    const body = await req.json().catch(() => ({}));
    const action = String(body.action || "init").trim().toLowerCase();
    const paymentMode = await resolvePaymentMode();

    // 0. Consultation publique du mode de paiement actif (pour afficher/masquer les outils test)
    if (action === "get_payment_mode") {
      return json({
        success: true,
        mode: paymentMode,
        test_tools_enabled: paymentMode === "virtual_test",
      });
    }

    // 1. Authentification stricte JWT pour toutes les autres actions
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
    // ACTIONS MODE TEST VIRTUEL — VERROUILLAGE STRICT (HTTP 403 HORS virtual_test)
    // =========================================================================
    if (
      action === "confirm_virtual" ||
      action === "reject_virtual" ||
      action === "test_expire_vip" ||
      action === "test_credit_poster_balance"
    ) {
      if (paymentMode !== "virtual_test") {
        return json(
          {
            success: false,
            code: "VIRTUAL_MODE_DISABLED",
            message: "Cette action n'est disponible qu'en mode test virtuel.",
          },
          403
        );
      }

      // A. Confirmation d'un paiement virtuel (passe par la vraie RPC atomique)
      if (action === "confirm_virtual") {
        const intentId = String(body.intent_id || "").trim();
        if (!intentId) {
          return json({ success: false, code: "MISSING_INTENT", message: "Transaction introuvable." }, 400);
        }

        const { data: intent, error: findErr } = await supabaseAdmin
          .from("payment_intents")
          .select("id, user_id, type_operation, document_id, document_ids, result_entry_id, expected_amount, idempotency_key, operateur, statut, metadata")
          .eq("id", intentId)
          .maybeSingle();

        if (findErr || !intent) {
          return json({ success: false, code: "INTENT_NOT_FOUND", message: "Transaction introuvable." }, 404);
        }
        if (intent.user_id !== user.id) {
          return json({ success: false, code: "FORBIDDEN", message: "Accès refusé à cette transaction." }, 403);
        }
        if (intent.statut === "succeeded") {
          return json({
            success: true,
            confirmed: true,
            already_processed: true,
            intent_id: intent.id,
            type_operation: intent.type_operation,
          });
        }
        if (intent.statut !== "pending") {
          return json({ success: false, code: "INTENT_CLOSED", message: "Cette tentative de paiement est déjà clôturée." }, 409);
        }

        const intentMeta = (intent.metadata && typeof intent.metadata === "object" ? intent.metadata : {}) as Record<string, unknown>;
        if (String(intentMeta.mode || "") !== "virtual_test") {
          return json({ success: false, code: "INVALID_INTENT_MODE", message: "Transaction non compatible avec le mode test." }, 403);
        }

        // Garde anti-achat sur document supprimé entre l'initialisation et la confirmation
        if (intent.type_operation === "achat_acte" && intent.document_id) {
          const [{ data: liveDoc }, { data: existingLib }] = await Promise.all([
            supabaseAdmin
              .from("documents")
              .select("id, status, deleted_at, author_id")
              .eq("id", intent.document_id)
              .maybeSingle(),
            supabaseAdmin
              .from("user_library_items")
              .select("id")
              .eq("user_id", user.id)
              .eq("document_id", intent.document_id)
              .maybeSingle(),
          ]);

          if (!liveDoc || (!existingLib && (liveDoc.status !== "published" || liveDoc.deleted_at))) {
            await supabaseAdmin
              .from("payment_intents")
              .update({ statut: "failed", updated_at: new Date().toISOString() })
              .eq("id", intent.id);
            return json(
              {
                success: false,
                code: "DOCUMENT_UNAVAILABLE",
                message: "Ce document a été retiré du catalogue et ne peut plus être acheté.",
              },
              409
            );
          }
          if (liveDoc.author_id && liveDoc.author_id === user.id) {
            return json(
              {
                success: false,
                code: "SELF_PURCHASE_FORBIDDEN",
                message: "Vous êtes l'auteur de ce document : son accès complet est déjà libre.",
              },
              403
            );
          }
        } else if (intent.type_operation === "achat_lot" && Array.isArray(intent.document_ids) && intent.document_ids.length > 0) {
          const [{ data: liveDocs }, { data: existingLibs }] = await Promise.all([
            supabaseAdmin
              .from("documents")
              .select("id, status, deleted_at, author_id")
              .in("id", intent.document_ids),
            supabaseAdmin
              .from("user_library_items")
              .select("document_id")
              .eq("user_id", user.id)
              .in("document_id", intent.document_ids),
          ]);
          const ownedSet = new Set((existingLibs || []).map((r: any) => r.document_id));
          const stillBuyable = (liveDocs || []).filter(
            (d: any) =>
              (!d.author_id || d.author_id !== user.id) &&
              (ownedSet.has(d.id) || (d.status === "published" && !d.deleted_at))
          );
          if (stillBuyable.length === 0) {
            await supabaseAdmin
              .from("payment_intents")
              .update({ statut: "failed", updated_at: new Date().toISOString() })
              .eq("id", intent.id);
            return json(
              {
                success: false,
                code: "DOCUMENT_UNAVAILABLE",
                message: "Les documents de ce lot ont été retirés du catalogue et ne peuvent plus être achetés.",
              },
              409
            );
          }
        }

        const virtualRef = `VIRT_${Date.now()}_${randomHex(4)}`;
        const { data: rpcRes, error: rpcErr } = await supabaseAdmin.rpc("traiter_paiement_feexpay_valide", {
          p_idempotency_key: intent.idempotency_key,
          p_feexpay_reference: virtualRef,
          p_user_id: intent.user_id,
          p_type_operation: intent.type_operation,
          p_montant: Number(intent.expected_amount),
          p_document_id: intent.document_id,
          p_operateur: intent.operateur || "MOBILE_MONEY",
          p_metadata: {
            ...intentMeta,
            intent_id: intent.id,
            mode: "virtual_test",
            simulated: true,
            ...(intent.document_ids ? { document_ids: intent.document_ids } : {}),
            ...(intent.result_entry_id ? { result_entry_id: intent.result_entry_id } : {}),
          },
        });

        if (rpcErr || !rpcRes?.success) {
          console.error("💥 [feexpay-init-payment] Échec confirmation virtuelle :", rpcErr || rpcRes);
          return json(
            {
              success: false,
              message: rpcRes?.message || rpcErr?.message || "Impossible de valider ce paiement pour le moment.",
            },
            500
          );
        }

        // Notifications push posteurs sur ventes commerciales (+50 FCFA)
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
          mode: "virtual_test",
          intent_id: intent.id,
          reference: virtualRef,
          type_operation: intent.type_operation,
          already_processed: Boolean(rpcRes.already_processed),
          message: "Paiement virtuel confirmé avec succès !",
        });
      }

      // B. Refus / échec simulé d'un paiement virtuel
      if (action === "reject_virtual") {
        const intentId = String(body.intent_id || "").trim();
        if (!intentId) {
          return json({ success: false, code: "MISSING_INTENT", message: "Transaction introuvable." }, 400);
        }

        const { data: intent } = await supabaseAdmin
          .from("payment_intents")
          .select("id, user_id, statut, metadata")
          .eq("id", intentId)
          .maybeSingle();

        if (!intent || intent.user_id !== user.id) {
          return json({ success: false, code: "INTENT_NOT_FOUND", message: "Transaction introuvable." }, 404);
        }

        if (intent.statut === "pending") {
          const prevMeta = (intent.metadata && typeof intent.metadata === "object" ? intent.metadata : {}) as Record<string, unknown>;
          await supabaseAdmin
            .from("payment_intents")
            .update({
              statut: "failed",
              metadata: { ...prevMeta, mode: "virtual_test", simulated_failure: true },
              updated_at: new Date().toISOString(),
            })
            .eq("id", intent.id);
        }

        return json({
          success: true,
          statut: "failed",
          message: "Paiement refusé (simulation test). Aucun accès ni solde n'a été activé.",
        });
      }

      // C. Outil test : expirer immédiatement le Pass VIP actif + documents VIP de l'utilisateur
      if (action === "test_expire_vip") {
        const pastIso = new Date(Date.now() - 3600 * 1000).toISOString();
        const nowIso = new Date().toISOString();

        const { data: updatedAbos } = await supabaseAdmin
          .from("abonnements_etudiants")
          .update({ date_fin: pastIso, statut: "expire", updated_at: nowIso })
          .eq("user_id", user.id)
          .eq("statut", "actif")
          .select("id");

        const { data: updatedDocs } = await supabaseAdmin
          .from("user_library_items")
          .update({ expires_at: pastIso })
          .eq("user_id", user.id)
          .eq("library_type", "vip")
          .select("id");

        return json({
          success: true,
          mode: "virtual_test",
          abonnements_expires: updatedAbos?.length || 0,
          documents_vip_verrouilles: updatedDocs?.length || 0,
          message:
            (updatedAbos?.length || 0) > 0 || (updatedDocs?.length || 0) > 0
              ? "Votre Pass VIP a été expiré (test). Vos documents VIP sont maintenant verrouillés dans l'onglet VIP."
              : "Aucun Pass VIP actif trouvé à expirer sur votre compte.",
        });
      }

      // D. Outil test : créditer le solde retirable posteur (+5 000 FCFA par défaut)
      if (action === "test_credit_poster_balance") {
        const montantCredit = Math.min(20000, Math.max(1000, Math.floor(Number(body.amount) || 5000)));

        const { data: wallet, error: wErr } = await supabaseAdmin
          .from("posteurs_wallets")
          .select("user_id, est_posteur_actif, solde_retirable, cumul_gains_historique")
          .eq("user_id", user.id)
          .maybeSingle();

        if (wErr || !wallet?.est_posteur_actif) {
          return json(
            {
              success: false,
              code: "POSTER_INACTIVE",
              message: "Activez d'abord votre Espace Posteur avant d'ajouter un crédit de test.",
            },
            400
          );
        }

        const nouveauSolde = Number(wallet.solde_retirable || 0) + montantCredit;
        const nouveauCumul = Number(wallet.cumul_gains_historique || 0) + montantCredit;
        const nowIso = new Date().toISOString();

        const { error: updErr } = await supabaseAdmin
          .from("posteurs_wallets")
          .update({
            solde_retirable: nouveauSolde,
            cumul_gains_historique: nouveauCumul,
            updated_at: nowIso,
          })
          .eq("user_id", user.id);

        if (updErr) {
          return json({ success: false, message: "Impossible d'ajouter le crédit de test pour le moment." }, 500);
        }

        const refTest = `VIRT_CREDIT_${Date.now()}_${randomHex(3)}`;
        await supabaseAdmin.from("ledger_transactions").insert({
          idempotency_key: refTest,
          reference_externe: refTest,
          type_operation: "achat_acte",
          user_id: user.id,
          posteur_id: user.id,
          document_id: null,
          montant_brut: 0,
          part_posteur: montantCredit,
          part_cauzon_brute: 0,
          frais_passerelle_estimes: 0,
          part_cauzon_nette: 0,
          statut: "valide",
          metadata: {
            mode: "virtual_test",
            simulated: true,
            document_titre: `Crédit de test virtuel (+${montantCredit.toLocaleString("fr-FR")} F)`,
          },
        });

        return json({
          success: true,
          mode: "virtual_test",
          montant_credite: montantCredit,
          nouveau_solde: nouveauSolde,
          message: `+${montantCredit.toLocaleString("fr-FR")} FCFA (mode test) crédités sur votre solde posteur.`,
        });
      }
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

    if (paymentMode !== "virtual_test" && (!FEEXPAY_SECRET_KEY || !FEEXPAY_SHOP_ID)) {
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

    // 4. Contrôles métier pré-paiement (strictement identiques en mode virtuel et réel)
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

    // 6A. Mode test virtuel : retour immédiat vers l'écran de validation virtuelle
    if (paymentMode === "virtual_test") {
      return json({
        success: true,
        intent_id: intent.id,
        idempotency_key: intent.idempotency_key,
        expected_amount: intent.expected_amount,
        feexpay_reference: null,
        checkout_url: null,
        mode: "virtual_test",
        description,
        document_ids: validLotIds,
      });
    }

    // 6B. Mode sandbox / live : appel API partenaire de paiement
    const fullName = (profile?.nom_complet || profile?.username || user.user_metadata?.full_name || "Etudiant cauZon").trim();
    const nameParts = fullName.split(/\s+/);
    const firstname = nameParts[0] || "Etudiant";
    const lastname = nameParts.slice(1).join(" ") || "cauZon";
    const email = user.email || profile?.email || `${firstname.toLowerCase()}@cauzon.ci`;

    let checkoutUrl: string | null = null;
    let feexpayReference: string | null = null;

    if (phone.length >= 8 && operateur !== "WEB" && operateur !== "CARD") {
      try {
        const apiRes = await fetch(FEEXPAY_REQUEST_PAY_URL, {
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

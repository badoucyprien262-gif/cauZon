// ==============================================================================
// ⚡ cauZon — EDGE FUNCTION : envoyer-notification (Sécurisée Admin & Service Role)
//
// Correctifs de sécurité Phase 2 :
//   - Authentification stricte de l'appelant : service_role OU JWT d'un compte role='admin'
//   - Anti-broadcast accidentel : refus si target_user_id ET tokens absents sans send_to_all: true
//   - Compatibilité colonnes push_tokens (push_token / token) + nettoyage DeviceNotRegistered
// ==============================================================================

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.0";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const EXPO_PUSH_API_URL = "https://exp.host/--/api/v2/push/send";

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

interface NotificationRequest {
  title: string;
  body: string;
  document_id?: string;
  route?: string;
  target_user_id?: string;
  tokens?: string[];
  send_to_all?: boolean;
}

serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Méthode non autorisée." }, 405);

  try {
    // 1. Authentification stricte : service_role interne OU administrateur authentifié
    const authHeader = req.headers.get("Authorization") || "";
    const bearer = authHeader.replace(/^Bearer\s+/i, "").trim();

    if (!bearer) {
      return json({ error: "Authentification requise." }, 401);
    }

    const isInternalService = Boolean(SUPABASE_SERVICE_ROLE_KEY) && bearer === SUPABASE_SERVICE_ROLE_KEY;
    if (!isInternalService) {
      const { data: userData, error: authErr } = await supabaseAdmin.auth.getUser(bearer);
      if (authErr || !userData?.user) {
        return json({ error: "Session invalide." }, 401);
      }

      const { data: prof } = await supabaseAdmin
        .from("profiles")
        .select("role, est_actif, is_banned")
        .eq("id", userData.user.id)
        .maybeSingle();

      if (!prof || prof.role !== "admin" || !prof.est_actif || prof.is_banned) {
        return json({ error: "Accès refusé : réservé aux administrateurs cauZon." }, 403);
      }
    }

    // 2. Validation payload & protection anti-broadcast accidentel
    const payload: NotificationRequest = await req.json();
    const { title, body, document_id, route, target_user_id, tokens, send_to_all } = payload;

    if (!title || !body) {
      return json({ error: "title et body sont obligatoires." }, 400);
    }

    const hasExplicitTokens = Array.isArray(tokens) && tokens.length > 0;
    if (!target_user_id && !hasExplicitTokens && send_to_all !== true) {
      return json(
        { error: "Cible requise : fournissez target_user_id, tokens, ou send_to_all: true explicitement." },
        400
      );
    }

    const tokensToNotify = new Set<string>();
    const addIfExpoToken = (t?: string | null) => {
      if (typeof t === "string" && (t.startsWith("ExponentPushToken[") || t.startsWith("ExpoPushToken["))) {
        tokensToNotify.add(t);
      }
    };

    if (hasExplicitTokens) {
      tokens!.forEach(addIfExpoToken);
    } else {
      // A. Table push_tokens (compatible colonne push_token)
      let queryPush = supabaseAdmin.from("push_tokens").select("push_token");
      if (target_user_id) {
        queryPush = queryPush.eq("user_id", target_user_id);
      }
      const { data: pushData } = await queryPush;
      if (pushData) {
        pushData.forEach((row: { push_token?: string | null }) => addIfExpoToken(row.push_token));
      }

      // B. Repli profiles.push_token
      let queryProfiles = supabaseAdmin
        .from("profiles")
        .select("push_token")
        .not("push_token", "is", null)
        .eq("est_actif", true);

      if (target_user_id) {
        queryProfiles = queryProfiles.eq("id", target_user_id);
      }
      const { data: profData } = await queryProfiles;
      if (profData) {
        profData.forEach((row: { push_token?: string | null }) => addIfExpoToken(row.push_token));
      }
    }

    const validTokens = Array.from(tokensToNotify);
    if (validTokens.length === 0) {
      return json({ success: true, sent: 0, message: "Aucun token push actif trouvé pour cette cible." });
    }

    const messages = validTokens.map((token) => ({
      to: token,
      sound: "default",
      title,
      body,
      priority: "high",
      ttl: 86400,
      channelId: "default",
      _displayInForeground: true,
      data: {
        document_id: document_id || undefined,
        route: route || "Bibliothèque",
      },
    }));

    const CHUNK_SIZE = 100;
    let totalSuccess = 0;
    let totalErrors = 0;
    const invalidTokens: string[] = [];

    for (let i = 0; i < messages.length; i += CHUNK_SIZE) {
      const chunk = messages.slice(i, i + CHUNK_SIZE);
      const res = await fetch(EXPO_PUSH_API_URL, {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Accept-Encoding": "gzip, deflate",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(chunk),
      });

      if (!res.ok) {
        totalErrors += chunk.length;
        continue;
      }

      const expoJson = await res.json().catch(() => ({}));
      const tickets = expoJson?.data || [];

      for (let k = 0; k < tickets.length; k++) {
        const ticket = tickets[k];
        if (ticket?.status === "ok") {
          totalSuccess++;
        } else {
          totalErrors++;
          if (ticket?.details?.error === "DeviceNotRegistered") {
            const badToken = chunk[k]?.to;
            if (badToken) invalidTokens.push(badToken);
          }
        }
      }
    }

    if (invalidTokens.length > 0) {
      await supabaseAdmin.from("push_tokens").delete().in("push_token", invalidTokens);
      await supabaseAdmin.from("profiles").update({ push_token: null }).in("push_token", invalidTokens);
    }

    return json({
      success: totalSuccess > 0,
      total_targeted: validTokens.length,
      total_success: totalSuccess,
      total_errors: totalErrors,
      purged_invalid_tokens: invalidTokens.length,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Erreur interne";
    console.error("💥 [envoyer-notification] :", message);
    return json({ error: message }, 500);
  }
});

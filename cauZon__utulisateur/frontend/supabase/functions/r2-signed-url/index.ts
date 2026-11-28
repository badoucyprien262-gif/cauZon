// ==============================================================================
// 🔐 cauZon — EDGE FUNCTION : r2-signed-url (Stockage privé chiffré)
//
// Durcissement D7 :
//   - Pour tout utilisateur connecté (hors admin), tout accès protégé (upload
//     ou lecture complète) exige que l'appareil appelant (x-device-fingerprint)
//     soit enregistré ET is_active = true dans user_devices.
//   - Les aperçus gratuits (preview) restent accessibles pour le catalogue actif.
//   - Zéro jargon technique dans les messages retournés à l'utilisateur.
// ==============================================================================

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.0";

const R2_ACCOUNT_ID = Deno.env.get("R2_ACCOUNT_ID") || "";
const R2_ACCESS_KEY_ID = Deno.env.get("R2_ACCESS_KEY_ID") || "";
const R2_SECRET_ACCESS_KEY = Deno.env.get("R2_SECRET_ACCESS_KEY") || "";
const R2_BUCKET_NAME = Deno.env.get("R2_BUCKET_NAME") || "cauzon-docs";
const R2_ENDPOINT =
  Deno.env.get("R2_ENDPOINT") || `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`;

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";

const supabaseAdmin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-device-fingerprint",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });

function encodeRfc3986(str: string): string {
  return encodeURIComponent(str).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

function encodeS3Path(key: string): string {
  return key
    .replace(/^\/+/, "")
    .split("/")
    .map(encodeRfc3986)
    .join("/");
}

function toHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function hmac(key: ArrayBuffer | Uint8Array, message: string): Promise<ArrayBuffer> {
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    key,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  return crypto.subtle.sign("HMAC", cryptoKey, new TextEncoder().encode(message));
}

async function sha256Hex(message: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(message));
  return toHex(buf);
}

async function genererUrlPresigneeR2(
  method: "GET" | "PUT",
  fileKey: string,
  ttlSeconds: number
): Promise<string> {
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:\-]|\.\d{3}/g, "").slice(0, 15) + "Z";
  const dateStamp = amzDate.slice(0, 8);

  const region = "auto";
  const service = "s3";
  const host = new URL(R2_ENDPOINT).host;
  const encodedKey = encodeS3Path(fileKey);
  const canonicalUri = `/${encodeRfc3986(R2_BUCKET_NAME)}/${encodedKey}`;

  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const credential = `${R2_ACCESS_KEY_ID}/${credentialScope}`;

  const queryEntries: [string, string][] = [
    ["X-Amz-Algorithm", "AWS4-HMAC-SHA256"],
    ["X-Amz-Credential", credential],
    ["X-Amz-Date", amzDate],
    ["X-Amz-Expires", String(Math.min(Math.max(ttlSeconds, 60), 3600))],
    ["X-Amz-SignedHeaders", "host"],
  ];

  if (method === "GET") {
    queryEntries.push(["response-content-disposition", "inline"]);
    queryEntries.push(["response-content-type", "application/pdf"]);
  }

  queryEntries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const canonicalQuery = queryEntries
    .map(([k, v]) => `${encodeRfc3986(k)}=${encodeRfc3986(v)}`)
    .join("&");

  const canonicalRequest = [
    method,
    canonicalUri,
    canonicalQuery,
    `host:${host}\n`,
    "host",
    "UNSIGNED-PAYLOAD",
  ].join("\n");

  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    await sha256Hex(canonicalRequest),
  ].join("\n");

  const kDate = await hmac(new TextEncoder().encode(`AWS4${R2_SECRET_ACCESS_KEY}`), dateStamp);
  const kRegion = await hmac(kDate, region);
  const kService = await hmac(kRegion, service);
  const kSigning = await hmac(kService, "aws4_request");
  const signature = toHex(await hmac(kSigning, stringToSign));

  return `${R2_ENDPOINT}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}

function sanitizeFileName(name: string): string {
  const base = name.toLowerCase().replace(/\.pdf$/i, "").replace(/[^a-z0-9._-]+/g, "_").replace(/^_+|_+$/g, "");
  return (base || "document").slice(0, 80);
}

serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ success: false, error: "Requête non autorisée." }, 405);

  try {
    if (!R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY || !R2_BUCKET_NAME) {
      return json({ success: false, error: "Service temporairement indisponible. Réessayez plus tard." }, 503);
    }

    // 1. Authentification (optionnelle pour aperçu public, stricte pour lecture complète / envoi)
    const authHeader = req.headers.get("Authorization") || "";
    const token = authHeader.replace(/^Bearer\s+/i, "").trim();
    let user: { id: string } | null = null;
    if (token) {
      const { data: userData } = await supabaseAdmin.auth.getUser(token);
      if (userData?.user) user = { id: userData.user.id };
    }

    let isAdmin = false;
    let libraryQuotaLimit = 21;
    let deviceAuthorized = false;
    let deviceRevoked = false;
    const deviceFp = (req.headers.get("x-device-fingerprint") || "").trim();

    if (user) {
      const { data: prof } = await supabaseAdmin
        .from("profiles")
        .select("role, library_quota_limit, is_banned, banned_until")
        .eq("id", user.id)
        .maybeSingle();

      if (prof?.is_banned && (!prof.banned_until || new Date(prof.banned_until).getTime() > Date.now())) {
        return json({ success: false, code: "ACCOUNT_BANNED", error: "Votre compte est actuellement suspendu." }, 403);
      }
      isAdmin = prof?.role === "admin";
      libraryQuotaLimit = prof?.library_quota_limit || 21;

      if (isAdmin) {
        deviceAuthorized = true;
      } else if (deviceFp.length >= 6) {
        const { data: dev } = await supabaseAdmin
          .from("user_devices")
          .select("is_active")
          .eq("user_id", user.id)
          .eq("device_fingerprint", deviceFp)
          .maybeSingle();

        if (dev && dev.is_active === true) {
          deviceAuthorized = true;
        } else if (dev && dev.is_active === false) {
          deviceRevoked = true;
        }
      }

      if (deviceRevoked) {
        return json(
          {
            success: false,
            code: "DEVICE_REVOKED",
            error: "Cet appareil a été dissocié de votre compte cauZon.",
          },
          403
        );
      }
    }

    const body = await req.json().catch(() => ({}));
    const action = String(body.action || "read").toLowerCase();

    // =========================================================================
    // ACTION A : UPLOAD PRÉ-SIGNÉ (exige utilisateur + appareil actif)
    // =========================================================================
    if (action === "upload") {
      if (!user) {
        return json({ success: false, code: "UNAUTHENTICATED", error: "Connectez-vous pour envoyer un document." }, 401);
      }
      if (!isAdmin && !deviceAuthorized) {
        return json(
          {
            success: false,
            code: "DEVICE_NOT_ACTIVE",
            error: "Cet appareil n'est pas autorisé sur votre compte cauZon (2 appareils actifs maximum).",
          },
          403
        );
      }

      const purpose = String(body.purpose || "");
      const fileName = sanitizeFileName(String(body.fileName || "document.pdf"));
      const fileSizeBytes = Number(body.fileSizeBytes || 0);
      const tailleMo = fileSizeBytes / (1024 * 1024);

      if (!Number.isFinite(fileSizeBytes) || fileSizeBytes <= 0) {
        return json({ success: false, error: "Fichier invalide." }, 400);
      }

      let targetKey = "";

      if (purpose === "poster_document") {
        if (tailleMo > 100) {
          return json({ success: false, code: "FILE_TOO_LARGE", error: "Taille maximale par document : 100 Mo." }, 400);
        }
        const { data: wallet } = await supabaseAdmin
          .from("posteurs_wallets")
          .select("est_posteur_actif, quota_stockage_mo, espace_utilise_mo")
          .eq("user_id", user.id)
          .maybeSingle();

        if (!wallet?.est_posteur_actif) {
          return json({ success: false, code: "POSTER_INACTIVE", error: "Activez d'abord votre Espace Posteur." }, 403);
        }
        const restantMo = Number(wallet.quota_stockage_mo) - Number(wallet.espace_utilise_mo);
        if (tailleMo > restantMo) {
          return json(
            {
              success: false,
              code: "POSTER_QUOTA_EXCEEDED",
              error: `Espace de stockage insuffisant (${restantMo.toFixed(1)} Mo restants). Étendez votre espace (+400 Mo pour 1 500 FCFA).`,
            },
            403
          );
        }
        targetKey = `posteurs/${user.id}/${Date.now()}_${fileName}.pdf`;
      } else if (purpose === "personal_import") {
        if (tailleMo > 50) {
          return json({ success: false, code: "FILE_TOO_LARGE", error: "Taille maximale pour un import personnel : 50 Mo." }, 400);
        }
        const { data: activeVip } = await supabaseAdmin
          .from("abonnements_etudiants")
          .select("id")
          .eq("user_id", user.id)
          .eq("statut", "actif")
          .gt("date_fin", new Date().toISOString())
          .limit(1)
          .maybeSingle();

        if (!activeVip) {
          return json(
            { success: false, code: "VIP_REQUIRED", error: "Un Pass VIP actif (1 000 FCFA / mois) est requis pour importer vos PDF personnels." },
            403
          );
        }
        const { count: libCount } = await supabaseAdmin
          .from("user_library_items")
          .select("id", { count: "exact", head: true })
          .eq("user_id", user.id);

        if ((libCount || 0) >= libraryQuotaLimit) {
          return json(
            {
              success: false,
              code: "LIBRARY_QUOTA_REACHED",
              error: `Votre bibliothèque est pleine (${libCount}/${libraryQuotaLimit}). Étendez votre capacité (+21 documents pour 1 500 FCFA).`,
            },
            403
          );
        }
        targetKey = `personal/${user.id}/${Date.now()}_${fileName}.pdf`;
      } else if (purpose === "admin_document") {
        if (!isAdmin) {
          return json({ success: false, code: "FORBIDDEN", error: "Action réservée aux administrateurs cauZon." }, 403);
        }
        if (tailleMo > 100) {
          return json({ success: false, code: "FILE_TOO_LARGE", error: "Taille maximale par document : 100 Mo." }, 400);
        }
        targetKey = `documents/admin/${Date.now()}_${fileName}.pdf`;
      } else {
        return json({ success: false, error: "Type d'envoi non reconnu." }, 400);
      }

      const uploadUrl = await genererUrlPresigneeR2("PUT", targetKey, 600);
      return json({
        success: true,
        uploadUrl,
        fileKey: targetKey,
        expiresAt: new Date(Date.now() + 600 * 1000).toISOString(),
      });
    }

    // =========================================================================
    // ACTION B : LECTURE PRÉ-SIGNÉE
    // =========================================================================
    const rawKey = String(body.fileKey || "").replace(/^\/+/, "");
    const documentId = body.documentId ? String(body.documentId).trim() : null;
    const libraryItemId = body.libraryItemId ? String(body.libraryItemId).trim() : null;

    if (!rawKey && !documentId && !libraryItemId) {
      return json({ success: false, error: "Document introuvable." }, 400);
    }

    // 1. PDF personnel importé (exige utilisateur + appareil actif)
    if (rawKey.startsWith("personal/") || libraryItemId) {
      if (!user) {
        return json({ success: false, code: "UNAUTHENTICATED", error: "Connectez-vous pour ouvrir vos documents personnels." }, 401);
      }
      if (!isAdmin && !deviceAuthorized) {
        return json(
          {
            success: false,
            code: "DEVICE_NOT_ACTIVE",
            error: "Cet appareil n'est pas autorisé sur votre compte cauZon (2 appareils actifs maximum).",
          },
          403
        );
      }

      let itemQuery = supabaseAdmin
        .from("user_library_items")
        .select("id, user_id, personal_file_key, source_type")
        .eq("user_id", user.id)
        .eq("source_type", "personal_import");

      if (libraryItemId) {
        itemQuery = itemQuery.eq("id", libraryItemId);
      } else {
        itemQuery = itemQuery.eq("personal_file_key", rawKey);
      }

      const { data: item } = await itemQuery.maybeSingle();
      if (!item?.personal_file_key) {
        return json({ success: false, error: "Document personnel introuvable." }, 403);
      }

      const ttl = 900;
      const signedUrl = await genererUrlPresigneeR2("GET", item.personal_file_key, ttl);
      return json({
        success: true,
        accessLevel: "full",
        signedUrl,
        fileKey: item.personal_file_key,
        expiresAt: new Date(Date.now() + ttl * 1000).toISOString(),
        ttlSeconds: ttl,
      });
    }

    // 2. Document catalogue / posteur
    let doc: {
      id: string;
      author_id: string | null;
      file_key: string | null;
      file_path: string | null;
      pages_gratuites: number | null;
      status: string | null;
      deleted_at: string | null;
    } | null = null;

    if (documentId) {
      const { data } = await supabaseAdmin
        .from("documents")
        .select("id, author_id, file_key, file_path, pages_gratuites, status, deleted_at")
        .eq("id", documentId)
        .maybeSingle();
      doc = data;
    } else {
      const { data: byKey } = await supabaseAdmin
        .from("documents")
        .select("id, author_id, file_key, file_path, pages_gratuites, status, deleted_at")
        .eq("file_key", rawKey)
        .maybeSingle();
      doc = byKey;
      if (!doc) {
        const { data: byPath } = await supabaseAdmin
          .from("documents")
          .select("id, author_id, file_key, file_path, pages_gratuites, status, deleted_at")
          .eq("file_path", rawKey)
          .maybeSingle();
        doc = byPath;
      }
    }
    if (!doc) {
      return json({ success: false, error: "Document introuvable." }, 404);
    }

    const resolvedKey = (doc.file_key || doc.file_path || rawKey).replace(/^\/+/, "");
    if (
      !resolvedKey.startsWith("documents/") &&
      !resolvedKey.startsWith("cours/") &&
      !resolvedKey.startsWith("posteurs/")
    ) {
      return json({ success: false, error: "Document indisponible." }, 400);
    }

    const docIsActiveInCatalog = doc.status === "published" && !doc.deleted_at;
    let accessLevel: "full" | "preview" | "denied" = "denied";

    if (isAdmin || (user && doc.author_id === user.id)) {
      accessLevel = "full";
    } else if (user) {
      const { data: libItem } = await supabaseAdmin
        .from("user_library_items")
        .select("library_type, expires_at")
        .eq("user_id", user.id)
        .eq("document_id", doc.id)
        .maybeSingle();

      if (libItem?.library_type === "permanent") {
        accessLevel = "full";
      } else if (
        libItem?.library_type === "vip" &&
        libItem.expires_at &&
        new Date(libItem.expires_at).getTime() > Date.now()
      ) {
        accessLevel = "full";
      } else if (docIsActiveInCatalog) {
        const { data: activeVip } = await supabaseAdmin
          .from("abonnements_etudiants")
          .select("id")
          .eq("user_id", user.id)
          .eq("statut", "actif")
          .gt("date_fin", new Date().toISOString())
          .limit(1)
          .maybeSingle();

        accessLevel = activeVip ? "full" : "preview";
      }
    } else if (docIsActiveInCatalog) {
      accessLevel = "preview";
    }

    // Durcissement D7 : tout accès complet pour un utilisateur non-admin exige un appareil actif
    if (accessLevel === "full" && user && !isAdmin && !deviceAuthorized) {
      return json(
        {
          success: false,
          code: "DEVICE_NOT_ACTIVE",
          error: "Cet appareil n'est pas autorisé sur votre compte cauZon (2 appareils actifs maximum).",
        },
        403
      );
    }

    if (accessLevel === "denied") {
      return json(
        {
          success: false,
          code: "FORBIDDEN",
          error: "Ce document nécessite un Pass VIP actif ou un achat à l'acte (200 FCFA).",
        },
        403
      );
    }

    const ttl = accessLevel === "full" ? 900 : 300;
    const signedUrl = await genererUrlPresigneeR2("GET", resolvedKey, ttl);

    return json({
      success: true,
      accessLevel,
      freePages: accessLevel === "preview" ? Math.max(1, Number(doc.pages_gratuites) || 1) : null,
      signedUrl,
      fileKey: resolvedKey,
      expiresAt: new Date(Date.now() + ttl * 1000).toISOString(),
      ttlSeconds: ttl,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("💥 [r2-signed-url] :", message);
    return json({ success: false, error: "Impossible d'ouvrir ce document pour le moment. Vérifiez votre connexion." }, 500);
  }
});

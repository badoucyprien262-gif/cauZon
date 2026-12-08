// ==============================================================================
// 🖼️ cauZon — EDGE FUNCTION : upload-cover
// Validation stricte côté serveur des couvertures de documents (Posteur & Admin) :
//   - Authentification JWT obligatoire + vérification non-banni & posteur actif non bloqué (ou admin)
//   - Plafond strict : 5 Mo maximum (5 242 880 octets), 32 octets minimum
//   - Inspection des OCTETS RÉELS (magic bytes + structure) :
//       JPEG (FF D8 FF + FF D9), PNG (89 50 4E 47 0D 0A 1A 0A + IHDR + IEND),
//       WebP (RIFF....WEBP)
//   - Rejet absolu des fichiers falsifiés / polyglottes (<script, <?php, <svg, <html, %PDF-)
//   - Stockage sur espace Cloudflare R2 public dédié (`R2_COVERS_BUCKET_NAME` + `R2_COVERS_PUBLIC_URL`)
//     avec `Cache-Control: public, max-age=31536000, immutable` (zéro bande passante Supabase Storage)
//   - Fallback automatique vers Supabase Storage `cours-documents/covers/...` uniquement si
//     `R2_COVERS_PUBLIC_URL` n'est pas encore configurée dans les secrets Supabase.
// ==============================================================================

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.0";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const supabaseAdmin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

const R2_ACCOUNT_ID = Deno.env.get("R2_ACCOUNT_ID") || "";
const R2_ACCESS_KEY_ID = Deno.env.get("R2_ACCESS_KEY_ID") || "";
const R2_SECRET_ACCESS_KEY = Deno.env.get("R2_SECRET_ACCESS_KEY") || "";
const R2_ENDPOINT =
  (Deno.env.get("R2_ENDPOINT") || (R2_ACCOUNT_ID ? `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com` : "")).replace(/\/+$/, "");
const R2_COVERS_BUCKET_NAME =
  Deno.env.get("R2_COVERS_BUCKET_NAME") ||
  Deno.env.get("R2_PUBLIC_BUCKET_NAME") ||
  "cauzon-covers";
const R2_COVERS_PUBLIC_URL = (
  Deno.env.get("R2_COVERS_PUBLIC_URL") ||
  Deno.env.get("R2_PUBLIC_BASE_URL") ||
  ""
).replace(/\/+$/, "");

const MAX_COVER_BYTES = 5 * 1024 * 1024; // 5 Mo strict
const MIN_COVER_BYTES = 32;
const CACHE_CONTROL_IMMUTABLE = "public, max-age=31536000, immutable";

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

async function sha256HexBytes(data: Uint8Array): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", data);
  return toHex(buf);
}

async function sha256HexStr(message: string): Promise<string> {
  return sha256HexBytes(new TextEncoder().encode(message));
}

function decodeBase64ToBytes(b64: string): Uint8Array {
  const clean = b64.includes(",") ? b64.split(",").pop() || "" : b64;
  const binStr = atob(clean.replace(/\s+/g, ""));
  const out = new Uint8Array(binStr.length);
  for (let i = 0; i < binStr.length; i++) {
    out[i] = binStr.charCodeAt(i);
  }
  return out;
}

function contientSignatureDangereuse(bytes: Uint8Array): boolean {
  const headLen = Math.min(bytes.length, 2048);
  const headText = new TextDecoder("latin1").decode(bytes.subarray(0, headLen)).toLowerCase();
  const tailLen = Math.min(bytes.length, 1024);
  const tailText = new TextDecoder("latin1").decode(bytes.subarray(bytes.length - tailLen)).toLowerCase();
  const interdits = [
    "<script",
    "<?php",
    "<svg",
    "<!doctype html",
    "<html",
    "javascript:",
    "%pdf-",
  ];
  return interdits.some((sig) => headText.includes(sig) || tailText.includes(sig));
}

function validerImageCouverture(bytes: Uint8Array): { ok: true; mime: string; ext: string } | { ok: false; reason: string } {
  if (bytes.length < MIN_COVER_BYTES) {
    return { ok: false, reason: "L'image sélectionnée est vide ou endommagée." };
  }
  if (bytes.length > MAX_COVER_BYTES) {
    return { ok: false, reason: "L'image de couverture dépasse la taille maximale autorisée (5 Mo)." };
  }
  if (contientSignatureDangereuse(bytes)) {
    return { ok: false, reason: "Fichier refusé : contenu non conforme à une image de couverture." };
  }

  // 1. PNG : 89 50 4E 47 0D 0A 1A 0A + IHDR + IEND
  if (
    bytes.length >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    const hasIhdr =
      bytes[12] === 0x49 && bytes[13] === 0x48 && bytes[14] === 0x44 && bytes[15] === 0x52;
    const tail = bytes.subarray(Math.max(0, bytes.length - 64));
    let hasIend = false;
    for (let i = 0; i <= tail.length - 4; i++) {
      if (tail[i] === 0x49 && tail[i + 1] === 0x45 && tail[i + 2] === 0x4e && tail[i + 3] === 0x44) {
        hasIend = true;
        break;
      }
    }
    if (!hasIhdr || !hasIend) {
      return { ok: false, reason: "Image PNG incomplète ou corrompue." };
    }
    return { ok: true, mime: "image/png", ext: "png" };
  }

  // 2. JPEG : FF D8 FF + marqueur EOI FF D9
  if (bytes.length >= 16 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    const tail = bytes.subarray(Math.max(0, bytes.length - 64));
    let hasEoi = false;
    for (let i = 0; i <= tail.length - 2; i++) {
      if (tail[i] === 0xff && tail[i + 1] === 0xd9) {
        hasEoi = true;
        break;
      }
    }
    if (!hasEoi) {
      return { ok: false, reason: "Image JPEG incomplète ou corrompue." };
    }
    return { ok: true, mime: "image/jpeg", ext: "jpg" };
  }

  // 3. WebP : RIFF....WEBP
  if (
    bytes.length >= 16 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return { ok: true, mime: "image/webp", ext: "webp" };
  }

  return {
    ok: false,
    reason: "Format non pris en charge. Utilisez une image JPEG, PNG ou WebP (maximum 5 Mo).",
  };
}

function sanitizeSegment(value: string, fallback: string): string {
  const cleaned = value
    .toLowerCase()
    .replace(/\.[^/.]+$/, "")
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 50);
  return cleaned || fallback;
}

async function putObjectR2Public(
  objectKey: string,
  bytes: Uint8Array,
  contentType: string
): Promise<{ ok: boolean; error?: string }> {
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:\-]|\.\d{3}/g, "").slice(0, 15) + "Z";
  const dateStamp = amzDate.slice(0, 8);
  const region = "auto";
  const service = "s3";

  const host = new URL(R2_ENDPOINT).host;
  const encodedKey = encodeS3Path(objectKey);
  const canonicalUri = `/${encodeRfc3986(R2_COVERS_BUCKET_NAME)}/${encodedKey}`;
  const payloadHash = await sha256HexBytes(bytes);

  const canonicalHeaders =
    `cache-control:${CACHE_CONTROL_IMMUTABLE}\n` +
    `content-type:${contentType}\n` +
    `host:${host}\n` +
    `x-amz-content-sha256:${payloadHash}\n` +
    `x-amz-date:${amzDate}\n`;

  const signedHeaders = "cache-control;content-type;host;x-amz-content-sha256;x-amz-date";

  const canonicalRequest = [
    "PUT",
    canonicalUri,
    "",
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");

  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    await sha256HexStr(canonicalRequest),
  ].join("\n");

  const kDate = await hmac(new TextEncoder().encode(`AWS4${R2_SECRET_ACCESS_KEY}`), dateStamp);
  const kRegion = await hmac(kDate, region);
  const kService = await hmac(kRegion, service);
  const kSigning = await hmac(kService, "aws4_request");
  const signature = toHex(await hmac(kSigning, stringToSign));

  const authorization =
    `AWS4-HMAC-SHA256 Credential=${R2_ACCESS_KEY_ID}/${credentialScope}, ` +
    `SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const res = await fetch(`${R2_ENDPOINT}${canonicalUri}`, {
    method: "PUT",
    headers: {
      "Cache-Control": CACHE_CONTROL_IMMUTABLE,
      "Content-Type": contentType,
      "x-amz-content-sha256": payloadHash,
      "x-amz-date": amzDate,
      Authorization: authorization,
    },
    body: bytes,
  });

  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    return { ok: false, error: `HTTP ${res.status} ${txt.slice(0, 120)}` };
  }
  return { ok: true };
}

serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ success: false, message: "Méthode non autorisée." }, 405);

  try {
    const authHeader = req.headers.get("Authorization") || "";
    const token = authHeader.replace(/^Bearer\s+/i, "").trim();
    if (!token) {
      return json({ success: false, code: "UNAUTHENTICATED", message: "Connexion requise pour envoyer une couverture." }, 401);
    }

    const { data: userData, error: authErr } = await supabaseAdmin.auth.getUser(token);
    if (authErr || !userData?.user) {
      return json({ success: false, code: "INVALID_SESSION", message: "Votre session a expiré. Reconnectez-vous." }, 401);
    }
    const user = userData.user;

    const { data: prof } = await supabaseAdmin
      .from("profiles")
      .select("role, is_banned, banned_until")
      .eq("id", user.id)
      .maybeSingle();

    if (prof?.is_banned && (!prof.banned_until || new Date(prof.banned_until).getTime() > Date.now())) {
      return json({ success: false, code: "ACCOUNT_BANNED", message: "Votre compte est actuellement suspendu." }, 403);
    }

    const isAdmin = prof?.role === "admin";
    if (!isAdmin) {
      let { data: wallet, error: walletErr } = await supabaseAdmin
        .from("posteurs_wallets")
        .select("est_posteur_actif, est_bloque, motif_blocage")
        .eq("user_id", user.id)
        .maybeSingle();

      if (walletErr && /est_bloque|motif_blocage|schema cache|column/i.test(walletErr.message || "")) {
        const fallbackWallet = await supabaseAdmin
          .from("posteurs_wallets")
          .select("est_posteur_actif")
          .eq("user_id", user.id)
          .maybeSingle();
        wallet = fallbackWallet.data
          ? { ...fallbackWallet.data, est_bloque: false, motif_blocage: null }
          : null;
      }

      if (!wallet?.est_posteur_actif) {
        return json({ success: false, code: "POSTER_INACTIVE", message: "Activez d'abord votre Espace Posteur." }, 403);
      }
      if (wallet.est_bloque) {
        return json(
          {
            success: false,
            code: "POSTER_LOCKED",
            message: wallet.motif_blocage
              ? `Votre espace posteur est bloqué : ${wallet.motif_blocage}`
              : "Votre espace posteur est actuellement bloqué par l'administration.",
          },
          403
        );
      }
    }

    const contentType = (req.headers.get("content-type") || "").toLowerCase();
    let imageBytes: Uint8Array | null = null;
    let docSlug = "couverture";

    if (contentType.includes("multipart/form-data")) {
      const form = await req.formData();
      const file = form.get("file");
      const rawSlug = form.get("docId") || form.get("name");
      if (typeof rawSlug === "string" && rawSlug.trim()) {
        docSlug = sanitizeSegment(rawSlug, "couverture");
      }
      if (file instanceof File) {
        if (file.size > MAX_COVER_BYTES) {
          return json({ success: false, code: "FILE_TOO_LARGE", message: "L'image de couverture dépasse 5 Mo maximum." }, 400);
        }
        imageBytes = new Uint8Array(await file.arrayBuffer());
      }
    } else {
      const body = await req.json().catch(() => ({}));
      if (typeof body.docId === "string" && body.docId.trim()) {
        docSlug = sanitizeSegment(body.docId, "couverture");
      } else if (typeof body.name === "string" && body.name.trim()) {
        docSlug = sanitizeSegment(body.name, "couverture");
      }
      if (typeof body.base64 === "string" && body.base64.trim()) {
        try {
          imageBytes = decodeBase64ToBytes(body.base64.trim());
        } catch (_) {
          return json({ success: false, code: "INVALID_IMAGE", message: "Le fichier image est corrompu ou illisible." }, 400);
        }
      }
    }

    if (!imageBytes) {
      return json({ success: false, code: "MISSING_IMAGE", message: "Aucune image de couverture reçue." }, 400);
    }

    const validation = validerImageCouverture(imageBytes);
    if (!validation.ok) {
      return json({ success: false, code: "INVALID_IMAGE", message: validation.reason }, 400);
    }

    const ownerPrefix = isAdmin ? "admin" : user.id;
    const objectKey = `covers/${ownerPrefix}/${Date.now()}_${docSlug}.${validation.ext}`;

    // 1. Priorité absolue : Cloudflare R2 public dédié aux couvertures (zéro egress Supabase)
    const r2Ready = Boolean(R2_ENDPOINT && R2_ACCESS_KEY_ID && R2_SECRET_ACCESS_KEY && R2_COVERS_BUCKET_NAME && R2_COVERS_PUBLIC_URL);
    if (r2Ready) {
      const r2Put = await putObjectR2Public(objectKey, imageBytes, validation.mime);
      if (r2Put.ok) {
        const coverUrl = `${R2_COVERS_PUBLIC_URL}/${objectKey}`;
        return json({
          success: true,
          coverUrl,
          coverKey: objectKey,
          storageProvider: "r2_public",
          mimeType: validation.mime,
          sizeBytes: imageBytes.length,
        });
      }
      console.error("[upload-cover] Échec dépôt R2 public :", r2Put.error);
      return json({ success: false, message: "Impossible d'enregistrer la couverture sur le stockage sécurisé. Réessayez." }, 502);
    }

    // 2. Fallback transitoire tant que R2_COVERS_PUBLIC_URL n'est pas encore renseignée dans les secrets
    const { error: uploadErr } = await supabaseAdmin.storage
      .from("cours-documents")
      .upload(objectKey, imageBytes, {
        contentType: validation.mime,
        cacheControl: "31536000",
        upsert: true,
      });

    if (uploadErr) {
      console.error("[upload-cover] Échec dépôt fallback Storage :", uploadErr.message);
      return json({ success: false, message: "Impossible d'enregistrer l'image de couverture pour le moment." }, 500);
    }

    const { data: pubData } = supabaseAdmin.storage.from("cours-documents").getPublicUrl(objectKey);
    if (!pubData?.publicUrl) {
      return json({ success: false, message: "Impossible de finaliser l'URL de la couverture." }, 500);
    }

    return json({
      success: true,
      coverUrl: pubData.publicUrl,
      coverKey: objectKey,
      storageProvider: "supabase_fallback",
      mimeType: validation.mime,
      sizeBytes: imageBytes.length,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Erreur interne";
    console.error("💥 [upload-cover] :", message);
    return json({ success: false, message: "Connexion insuffisante ou erreur lors de l'envoi de la couverture." }, 500);
  }
});

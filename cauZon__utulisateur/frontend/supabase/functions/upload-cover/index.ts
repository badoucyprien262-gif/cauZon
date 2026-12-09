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

function cleanEnvSecret(val: string | undefined): string {
  const trimmed = (val || "").trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const supabaseAdmin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

const R2_ACCOUNT_ID = cleanEnvSecret(Deno.env.get("R2_ACCOUNT_ID"));
const R2_ACCESS_KEY_ID =
  cleanEnvSecret(Deno.env.get("R2_COVERS_ACCESS_KEY_ID")) ||
  cleanEnvSecret(Deno.env.get("R2_ACCESS_KEY_ID"));
const R2_SECRET_ACCESS_KEY =
  cleanEnvSecret(Deno.env.get("R2_COVERS_SECRET_ACCESS_KEY")) ||
  cleanEnvSecret(Deno.env.get("R2_SECRET_ACCESS_KEY"));
const RAW_R2_ENDPOINT = (
  cleanEnvSecret(Deno.env.get("R2_COVERS_ENDPOINT")) ||
  cleanEnvSecret(Deno.env.get("R2_ENDPOINT")) ||
  (R2_ACCOUNT_ID ? `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com` : "")
).replace(/\/+$/, "");

let R2_ENDPOINT = "";
let R2_ENDPOINT_HAD_PATH = false;
if (RAW_R2_ENDPOINT) {
  try {
    const parsedEndpoint = new URL(RAW_R2_ENDPOINT);
    R2_ENDPOINT_HAD_PATH = parsedEndpoint.pathname !== "/" && parsedEndpoint.pathname !== "";
    R2_ENDPOINT = parsedEndpoint.origin;
  } catch (_) {
    R2_ENDPOINT = RAW_R2_ENDPOINT;
  }
}

const R2_COVERS_BUCKET_NAME = (
  cleanEnvSecret(Deno.env.get("R2_COVERS_BUCKET_NAME")) ||
  cleanEnvSecret(Deno.env.get("R2_PUBLIC_BUCKET_NAME")) ||
  "cauzon-covers"
).replace(/^\/+|\/+$/g, "");
const R2_COVERS_PUBLIC_URL = (
  cleanEnvSecret(Deno.env.get("R2_COVERS_PUBLIC_URL")) ||
  cleanEnvSecret(Deno.env.get("R2_PUBLIC_BASE_URL")) ||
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
    .replace(/\/+/g, "/")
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

function bytesToLowerAscii(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    const c = bytes[i];
    out += String.fromCharCode(c >= 65 && c <= 90 ? c + 32 : c);
  }
  return out;
}

function contientSignatureDangereuse(bytes: Uint8Array): boolean {
  const headLen = Math.min(bytes.length, 2048);
  const headText = bytesToLowerAscii(bytes.subarray(0, headLen));
  const tailLen = Math.min(bytes.length, 1024);
  const tailText = bytesToLowerAscii(bytes.subarray(bytes.length - tailLen));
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

function sanitizeDiagnosticDetail(raw: unknown, maxLen: number = 900): string {
  let msg = raw instanceof Error ? `${raw.name}: ${raw.message}` : String(raw || "erreur inconnue");
  const secrets = [R2_SECRET_ACCESS_KEY, R2_ACCESS_KEY_ID, SUPABASE_SERVICE_ROLE_KEY].filter(
    (s) => s && s.length >= 6
  );
  for (const s of secrets) {
    msg = msg.split(s).join("[REDACTED]");
  }
  msg = msg
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, "Bearer [REDACTED]")
    .replace(/X-Amz-Signature=[0-9a-f]+/gi, "X-Amz-Signature=[REDACTED]")
    .replace(/Signature=[0-9a-f]+/gi, "Signature=[REDACTED]")
    .replace(/\s+/g, " ")
    .trim();
  return msg.slice(0, maxLen) || "erreur interne";
}

function buildR2CanonicalUri(host: string, bucket: string, objectKey: string): string {
  const encodedKey = encodeS3Path(objectKey);
  if (bucket && host.toLowerCase().startsWith(`${bucket.toLowerCase()}.`)) {
    return `/${encodedKey}`;
  }
  return `/${encodeRfc3986(bucket)}/${encodedKey}`;
}

async function genererUrlPresigneeR2Put(
  objectKey: string,
  ttlSeconds: number = 180
): Promise<string> {
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:\-]|\.\d{3}/g, "").slice(0, 15) + "Z";
  const dateStamp = amzDate.slice(0, 8);
  const region = "auto";
  const service = "s3";

  const host = new URL(R2_ENDPOINT).host;
  const canonicalUri = buildR2CanonicalUri(host, R2_COVERS_BUCKET_NAME, objectKey);
  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const credential = `${R2_ACCESS_KEY_ID}/${credentialScope}`;

  const queryEntries: [string, string][] = [
    ["X-Amz-Algorithm", "AWS4-HMAC-SHA256"],
    ["X-Amz-Credential", credential],
    ["X-Amz-Date", amzDate],
    ["X-Amz-Expires", String(Math.min(Math.max(ttlSeconds, 60), 600))],
    ["X-Amz-SignedHeaders", "host"],
  ];
  queryEntries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const canonicalQuery = queryEntries
    .map(([k, v]) => `${encodeRfc3986(k)}=${encodeRfc3986(v)}`)
    .join("&");

  const canonicalRequest = [
    "PUT",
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
    await sha256HexStr(canonicalRequest),
  ].join("\n");

  const kDate = await hmac(new TextEncoder().encode(`AWS4${R2_SECRET_ACCESS_KEY}`), dateStamp);
  const kRegion = await hmac(kDate, region);
  const kService = await hmac(kRegion, service);
  const kSigning = await hmac(kService, "aws4_request");
  const signature = toHex(await hmac(kSigning, stringToSign));

  return `${R2_ENDPOINT}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}

async function putObjectR2Public(
  objectKey: string,
  bytes: Uint8Array,
  contentType: string
): Promise<{
  ok: boolean;
  status?: number;
  stage?: string;
  error?: string;
  diagnostics?: Record<string, unknown>;
}> {
  let host = "";
  let encodedKey = "";
  let canonicalUri = "";
  try {
    host = new URL(R2_ENDPOINT).host;
    encodedKey = encodeS3Path(objectKey);
    canonicalUri = buildR2CanonicalUri(host, R2_COVERS_BUCKET_NAME, objectKey);
  } catch (err: unknown) {
    return {
      ok: false,
      status: 0,
      stage: "sign_r2",
      error: sanitizeDiagnosticDetail(err),
    };
  }

  // Tentative 1 : PUT pré-signé (`host` seul + `UNSIGNED-PAYLOAD`, même mécanisme éprouvé que `r2-signed-url`)
  let presignedStatus = 0;
  let presignedTxt = "";
  try {
    const presignedUrl = await genererUrlPresigneeR2Put(objectKey, 180);
    const preRes = await fetch(presignedUrl, {
      method: "PUT",
      headers: {
        "Cache-Control": CACHE_CONTROL_IMMUTABLE,
        "Content-Type": contentType,
      },
      body: bytes,
    });
    if (preRes.ok) {
      return { ok: true, status: preRes.status };
    }
    presignedStatus = preRes.status;
    presignedTxt = await preRes.text().catch(() => "");
    if (preRes.status !== 403) {
      const xmlClean = sanitizeDiagnosticDetail(presignedTxt, 500);
      const akPrefix = R2_ACCESS_KEY_ID ? R2_ACCESS_KEY_ID.slice(0, 4) : "";
      return {
        ok: false,
        status: preRes.status,
        stage: "r2_http_presigned",
        diagnostics: {
          host,
          bucket: R2_COVERS_BUCKET_NAME,
          encodedKey,
          canonicalUri,
          akLen: R2_ACCESS_KEY_ID.length,
          skLen: R2_SECRET_ACCESS_KEY.length,
          akPrefix,
          hadPath: R2_ENDPOINT_HAD_PATH,
          presignedStatus: preRes.status,
          xmlPresigned: xmlClean,
        },
        error: `host=${host} bucket=${R2_COVERS_BUCKET_NAME} uri=${canonicalUri} pre=${preRes.status} | XML=${xmlClean}`,
      };
    }
  } catch (err: unknown) {
    return {
      ok: false,
      status: 0,
      stage: "r2_fetch",
      error: `${host || "R2"} — ${sanitizeDiagnosticDetail(err)}`,
    };
  }

  // Tentative 2 : Header SigV4 minimal (`host;x-amz-content-sha256;x-amz-date`, sans signer cache-control/content-type)
  let payloadHash = "";
  let amzDate = "";
  let authorization = "";
  const signedHeaders = "host;x-amz-content-sha256;x-amz-date";

  try {
    const now = new Date();
    amzDate = now.toISOString().replace(/[:\-]|\.\d{3}/g, "").slice(0, 15) + "Z";
    const dateStamp = amzDate.slice(0, 8);
    const region = "auto";
    const service = "s3";

    payloadHash = await sha256HexBytes(bytes);

    const canonicalHeaders =
      `host:${host}\n` +
      `x-amz-content-sha256:${payloadHash}\n` +
      `x-amz-date:${amzDate}\n`;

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

    authorization =
      `AWS4-HMAC-SHA256 Credential=${R2_ACCESS_KEY_ID}/${credentialScope}, ` +
      `SignedHeaders=${signedHeaders}, Signature=${signature}`;
  } catch (err: unknown) {
    return {
      ok: false,
      status: 0,
      stage: "sign_r2",
      error: sanitizeDiagnosticDetail(err),
    };
  }

  let res: Response;
  try {
    res = await fetch(`${R2_ENDPOINT}${canonicalUri}`, {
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
  } catch (err: unknown) {
    return {
      ok: false,
      status: 0,
      stage: "r2_fetch",
      error: `${host || "R2"} — ${sanitizeDiagnosticDetail(err)}`,
    };
  }

  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    const xmlDirectClean = sanitizeDiagnosticDetail(txt, 500);
    const xmlPresignedClean = sanitizeDiagnosticDetail(presignedTxt, 500);
    const akPrefix = R2_ACCESS_KEY_ID ? R2_ACCESS_KEY_ID.slice(0, 4) : "";
    const diagnostics = {
      host,
      bucket: R2_COVERS_BUCKET_NAME,
      encodedKey,
      canonicalUri,
      signedHeaders,
      xAmzContentSha256: payloadHash,
      akLen: R2_ACCESS_KEY_ID.length,
      skLen: R2_SECRET_ACCESS_KEY.length,
      akPrefix,
      amzDate,
      hadPath: R2_ENDPOINT_HAD_PATH,
      presignedStatus,
      directStatus: res.status,
      xmlDirect: xmlDirectClean,
      xmlPresigned: xmlPresignedClean,
    };
    const compactHeader =
      `akLen=${R2_ACCESS_KEY_ID.length} skLen=${R2_SECRET_ACCESS_KEY.length} ak=${akPrefix}… ` +
      `host=${host} bucket=${R2_COVERS_BUCKET_NAME} uri=${canonicalUri} pre=${presignedStatus} dir=${res.status}` +
      `${R2_ENDPOINT_HAD_PATH ? " hadPath=1" : ""}`;
    return {
      ok: false,
      status: res.status,
      stage: "r2_http",
      diagnostics,
      error: `${compactHeader} | XML=${xmlDirectClean || xmlPresignedClean}`,
    };
  }
  return { ok: true, status: res.status };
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
      if (file instanceof Blob) {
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
        let publicUrlVerified = true;
        try {
          const headCtrl = new AbortController();
          const headTimer = setTimeout(() => headCtrl.abort(), 4000);
          const headRes = await fetch(coverUrl, { method: "HEAD", signal: headCtrl.signal });
          clearTimeout(headTimer);
          if (headRes.status === 403 || headRes.status === 404) {
            const detail = `bucket=${R2_COVERS_BUCKET_NAME} publicUrl=${coverUrl} headStatus=${headRes.status}`;
            console.error("[upload-cover] URL publique R2 inaccessible après PUT :", detail);
            return json(
              {
                success: false,
                code: "R2_COVER_PUBLIC_URL_MISMATCH",
                stage: "verify_public_url",
                r2Status: headRes.status,
                detail,
                message: `Couverture déposée sur ${R2_COVERS_BUCKET_NAME}, mais l'URL publique répond HTTP ${headRes.status}. Vérifiez le secret R2_COVERS_PUBLIC_URL et l'accès public du compartiment ${R2_COVERS_BUCKET_NAME}.`,
              },
              502
            );
          }
          publicUrlVerified = headRes.ok;
        } catch (_) {
          // Micro-timeout réseau sur la sonde HEAD : ne pas bloquer un PUT R2 déjà confirmé
          publicUrlVerified = false;
        }
        return json({
          success: true,
          coverUrl,
          coverKey: objectKey,
          storageProvider: "r2_public",
          publicUrlVerified,
          mimeType: validation.mime,
          sizeBytes: imageBytes.length,
        });
      }
      const failStage = r2Put.stage || "r2_put";
      const failDetail = sanitizeDiagnosticDetail(r2Put.error || "échec inconnu", 1000);
      console.error(`[upload-cover] Échec dépôt R2 public (${failStage}) :`, failDetail);
      return json(
        {
          success: false,
          code: r2Put.status ? "R2_COVER_PUT_FAILED" : "R2_COVER_NETWORK_ERROR",
          stage: failStage,
          r2Status: r2Put.status || 0,
          detail: failDetail,
          diagnostics: r2Put.diagnostics || null,
          message: r2Put.status
            ? `Couverture refusée par R2 (HTTP ${r2Put.status}) — ${failDetail}`
            : `Impossible de joindre R2 pour enregistrer la couverture (${failStage}) — ${failDetail}`,
        },
        502
      );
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
    const detail = sanitizeDiagnosticDetail(err, 400);
    console.error("💥 [upload-cover] :", detail);
    return json(
      {
        success: false,
        code: "COVER_INTERNAL_ERROR",
        detail,
        message: `Erreur interne lors de l'envoi de la couverture — ${detail}`,
      },
      500
    );
  }
});

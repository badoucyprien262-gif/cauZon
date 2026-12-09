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

const R2_ACCOUNT_ID = cleanEnvSecret(Deno.env.get("R2_ACCOUNT_ID"));
const R2_ACCESS_KEY_ID = cleanEnvSecret(Deno.env.get("R2_ACCESS_KEY_ID"));
const R2_SECRET_ACCESS_KEY = cleanEnvSecret(Deno.env.get("R2_SECRET_ACCESS_KEY"));
const R2_BUCKET_NAME = (cleanEnvSecret(Deno.env.get("R2_BUCKET_NAME")) || "cauzon-docs").replace(/^\/+|\/+$/g, "");
const RAW_R2_ENDPOINT = (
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
const MAX_PROXY_UPLOAD_BYTES = 18 * 1024 * 1024; // 18 Mo max pour le repli serveur-à-serveur Web/PWA

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";

const supabaseAdmin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-device-fingerprint, x-cauzon-action, x-cauzon-file-key",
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

async function sha256Hex(message: string): Promise<string> {
  return sha256HexBytes(new TextEncoder().encode(message));
}

function isPdfSignature(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 5 &&
    bytes[0] === 0x25 && // %
    bytes[1] === 0x50 && // P
    bytes[2] === 0x44 && // D
    bytes[3] === 0x46 && // F
    bytes[4] === 0x2d    // -
  );
}

function sanitizeDiagnosticDetail(raw: unknown, maxLen: number = 1200): string {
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

function buildR2CanonicalUri(host: string, fileKey: string): string {
  const encodedKey = encodeS3Path(fileKey);
  if (R2_BUCKET_NAME && host.toLowerCase().startsWith(`${R2_BUCKET_NAME.toLowerCase()}.`)) {
    return `/${encodedKey}`;
  }
  return `/${encodeRfc3986(R2_BUCKET_NAME)}/${encodedKey}`;
}

function parseR2XmlError(txt: string): { code: string; summary: string } {
  const xmlCode = txt.match(/<Code>([^<]{1,80})<\/Code>/i)?.[1]?.trim() || "";
  const xmlMsg = txt.match(/<Message>([^<]{1,300})<\/Message>/i)?.[1]?.trim() || "";
  if (xmlCode) {
    return {
      code: xmlCode,
      summary: xmlMsg ? `${xmlCode}: ${xmlMsg}` : xmlCode,
    };
  }
  return { code: "", summary: sanitizeDiagnosticDetail(txt.slice(0, 160)) };
}

/**
 * Envoi direct serveur-à-serveur vers Cloudflare R2 privé (PUT).
 * 1. Tente d'abord le PUT pré-signé (`genererUrlPresigneeR2`, uniquement `host` signé + `UNSIGNED-PAYLOAD`,
 *    identique au flux GET/HEAD déjà éprouvé et sans risque d'altération de `Content-Type`).
 * 2. En cas de 403, retente 1 fois en Header SigV4 minimal (`host;x-amz-content-sha256;x-amz-date`, sans `content-type`).
 * 3. Remonte un diagnostic non sensible (host, bucket, akLen/skLen) si 403 persiste.
 */
async function putObjectR2Direct(
  fileKey: string,
  bytes: Uint8Array,
  contentType: string = "application/pdf"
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
    encodedKey = encodeS3Path(fileKey);
    canonicalUri = buildR2CanonicalUri(host, fileKey);
  } catch (err: unknown) {
    return {
      ok: false,
      status: 0,
      stage: "sign_r2",
      error: sanitizeDiagnosticDetail(err),
    };
  }

  // Tentative 1 : PUT via URL pré-signée (seul `host` signé + `UNSIGNED-PAYLOAD`)
  let presignedStatus = 0;
  let presignedTxt = "";
  try {
    const presignedPutUrl = await genererUrlPresigneeR2("PUT", fileKey, 180, { inlinePdf: false });
    const preRes = await fetch(presignedPutUrl, {
      method: "PUT",
      headers: {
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
      const parsed = parseR2XmlError(presignedTxt);
      const xmlSanitized = sanitizeDiagnosticDetail(presignedTxt, 600);
      return {
        ok: false,
        status: preRes.status,
        stage: "r2_http_presigned",
        diagnostics: {
          host,
          bucket: R2_BUCKET_NAME,
          encodedKey,
          canonicalUri,
          signedHeaders: "host",
          xAmzContentSha256: "UNSIGNED-PAYLOAD",
          akLen: R2_ACCESS_KEY_ID.length,
          skLen: R2_SECRET_ACCESS_KEY.length,
          akPrefix: R2_ACCESS_KEY_ID ? R2_ACCESS_KEY_ID.slice(0, 4) : "",
          hadPath: R2_ENDPOINT_HAD_PATH,
          presignedStatus: preRes.status,
          xmlPresigned: xmlSanitized,
        },
        error: `HTTP ${preRes.status} host=${host} bucket=${R2_BUCKET_NAME} uri=${canonicalUri} | ${parsed.summary || xmlSanitized}`,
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

  // Tentative 2 : Header SigV4 minimal (`host;x-amz-content-sha256;x-amz-date`, sans `content-type`)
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
      await sha256Hex(canonicalRequest),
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
    const xmlDirectClean = sanitizeDiagnosticDetail(txt, 600);
    const xmlPresignedClean = sanitizeDiagnosticDetail(presignedTxt, 600);
    const akPrefix = R2_ACCESS_KEY_ID ? R2_ACCESS_KEY_ID.slice(0, 4) : "";
    const diagnostics = {
      host,
      bucket: R2_BUCKET_NAME,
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
      `host=${host} bucket=${R2_BUCKET_NAME} uri=${canonicalUri} key=${encodedKey} ` +
      `signed=${signedHeaders} sha256=${payloadHash} date=${amzDate} ` +
      `pre=${presignedStatus} dir=${res.status}${R2_ENDPOINT_HAD_PATH ? " hadPath=1" : ""}`;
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

async function genererUrlPresigneeR2(
  method: "GET" | "PUT" | "HEAD" | "DELETE",
  fileKey: string,
  ttlSeconds: number,
  options?: { inlinePdf?: boolean }
): Promise<string> {
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:\-]|\.\d{3}/g, "").slice(0, 15) + "Z";
  const dateStamp = amzDate.slice(0, 8);

  const region = "auto";
  const service = "s3";
  const host = new URL(R2_ENDPOINT).host;
  const canonicalUri = buildR2CanonicalUri(host, fileKey);

  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const credential = `${R2_ACCESS_KEY_ID}/${credentialScope}`;

  const queryEntries: [string, string][] = [
    ["X-Amz-Algorithm", "AWS4-HMAC-SHA256"],
    ["X-Amz-Credential", credential],
    ["X-Amz-Date", amzDate],
    ["X-Amz-Expires", String(Math.min(Math.max(ttlSeconds, 60), 3600))],
    ["X-Amz-SignedHeaders", "host"],
  ];

  if (method === "GET" && options?.inlinePdf !== false) {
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

  let currentStage = "init";
  let isProxyRequest = false;

  try {
    currentStage = "config_check";
    if (!R2_ENDPOINT || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY || !R2_BUCKET_NAME) {
      return json(
        {
          success: false,
          code: "R2_NOT_CONFIGURED",
          stage: currentStage,
          error: "Le stockage sécurisé R2 n'est pas configuré sur le serveur.",
        },
        503
      );
    }

    // 1. Authentification (optionnelle pour aperçu public, stricte pour lecture complète / envoi)
    currentStage = "auth";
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

    // =========================================================================
    // ACTION A-0 : REPLI UPLOAD SERVEUR-À-SERVEUR (binaire brut ou multipart <= 18 Mo)
    // =========================================================================
    const reqContentType = (req.headers.get("content-type") || "").toLowerCase();
    const headerAction = (req.headers.get("x-cauzon-action") || "").trim().toLowerCase();
    const isRawProxyUpload = headerAction === "proxy_upload";
    const isMultipartProxyUpload = reqContentType.includes("multipart/form-data");

    if (isRawProxyUpload || isMultipartProxyUpload) {
      isProxyRequest = true;
      currentStage = "proxy_auth";
      if (!user) {
        return json({ success: false, code: "UNAUTHENTICATED", stage: currentStage, error: "Connectez-vous pour envoyer un document." }, 401);
      }
      if (!isAdmin && !deviceAuthorized) {
        return json(
          {
            success: false,
            code: "DEVICE_NOT_ACTIVE",
            stage: currentStage,
            error: "Cet appareil n'est pas autorisé sur votre compte cauZon (2 appareils actifs maximum).",
          },
          403
        );
      }

      let proxyKey = "";
      let pdfBytes: Uint8Array | null = null;

      currentStage = "read_body";
      if (isRawProxyUpload) {
        const rawHeaderKey = (req.headers.get("x-cauzon-file-key") || "").trim();
        try {
          proxyKey = decodeURIComponent(rawHeaderKey).replace(/^\/+/, "");
        } catch (_) {
          proxyKey = rawHeaderKey.replace(/^\/+/, "");
        }

        const declaredLength = Number(req.headers.get("content-length") || 0);
        if (Number.isFinite(declaredLength) && declaredLength > MAX_PROXY_UPLOAD_BYTES) {
          return json(
            {
              success: false,
              code: "PROXY_SIZE_LIMIT",
              stage: currentStage,
              error: "Ce fichier dépasse 18 Mo : vérifiez la règle CORS du bucket R2 pour l'envoi direct.",
            },
            413
          );
        }

        const ownerAllowed =
          isAdmin ||
          proxyKey.startsWith(`posteurs/${user.id}/`) ||
          proxyKey.startsWith(`previews/${user.id}/`) ||
          proxyKey.startsWith(`personal/${user.id}/`);

        if (!proxyKey || !ownerAllowed) {
          return json({ success: false, code: "FORBIDDEN", stage: currentStage, error: "Clé de fichier non autorisée." }, 403);
        }

        try {
          pdfBytes = new Uint8Array(await req.arrayBuffer());
        } catch (readErr: unknown) {
          const detail = sanitizeDiagnosticDetail(readErr);
          console.error("[r2-signed-url] Échec lecture corps binaire proxy_upload :", detail);
          return json(
            {
              success: false,
              code: "PROXY_BODY_READ_ERROR",
              stage: currentStage,
              detail,
              error: `Impossible de lire le fichier PDF transmis au relais sécurisé (${detail}).`,
            },
            400
          );
        }
      } else {
        let form: FormData;
        try {
          form = await req.formData();
        } catch (formErr: unknown) {
          const detail = sanitizeDiagnosticDetail(formErr);
          console.error("[r2-signed-url] Échec parsing multipart proxy_upload :", detail);
          return json(
            {
              success: false,
              code: "PROXY_BODY_READ_ERROR",
              stage: currentStage,
              detail,
              error: `Impossible de lire le formulaire PDF transmis au relais sécurisé (${detail}).`,
            },
            400
          );
        }

        const formAction = String(form.get("action") || "").toLowerCase();
        if (formAction !== "proxy_upload") {
          return json({ success: false, code: "INVALID_ACTION", stage: currentStage, error: "Action multipart non reconnue." }, 400);
        }

        proxyKey = String(form.get("fileKey") || "").replace(/^\/+/, "");
        const ownerAllowed =
          isAdmin ||
          proxyKey.startsWith(`posteurs/${user.id}/`) ||
          proxyKey.startsWith(`previews/${user.id}/`) ||
          proxyKey.startsWith(`personal/${user.id}/`);

        if (!proxyKey || !ownerAllowed) {
          return json({ success: false, code: "FORBIDDEN", stage: currentStage, error: "Clé de fichier non autorisée." }, 403);
        }

        const filePart = form.get("file");
        if (!(filePart instanceof Blob)) {
          return json({ success: false, code: "MISSING_FILE", stage: currentStage, error: "Fichier PDF manquant." }, 400);
        }
        if (filePart.size < 64) {
          return json({ success: false, code: "INVALID_PDF", stage: currentStage, error: "Le fichier PDF est vide ou endommagé." }, 400);
        }
        if (filePart.size > MAX_PROXY_UPLOAD_BYTES) {
          return json(
            {
              success: false,
              code: "PROXY_SIZE_LIMIT",
              stage: currentStage,
              error: "Ce fichier dépasse 18 Mo : vérifiez la règle CORS du bucket R2 pour l'envoi direct.",
            },
            413
          );
        }

        try {
          pdfBytes = new Uint8Array(await filePart.arrayBuffer());
        } catch (partErr: unknown) {
          const detail = sanitizeDiagnosticDetail(partErr);
          console.error("[r2-signed-url] Échec lecture Blob multipart proxy_upload :", detail);
          return json(
            {
              success: false,
              code: "PROXY_BODY_READ_ERROR",
              stage: currentStage,
              detail,
              error: `Impossible de lire le contenu du PDF (${detail}).`,
            },
            400
          );
        }
      }

      currentStage = "validate_pdf";
      if (!pdfBytes || pdfBytes.byteLength < 64) {
        return json({ success: false, code: "INVALID_PDF", stage: currentStage, error: "Le fichier PDF est vide ou endommagé." }, 400);
      }
      if (pdfBytes.byteLength > MAX_PROXY_UPLOAD_BYTES) {
        return json(
          {
            success: false,
            code: "PROXY_SIZE_LIMIT",
            stage: currentStage,
            error: "Ce fichier dépasse 18 Mo : vérifiez la règle CORS du bucket R2 pour l'envoi direct.",
          },
          413
        );
      }

      if (!isPdfSignature(pdfBytes)) {
        return json({ success: false, code: "INVALID_PDF", stage: currentStage, error: "Le fichier envoyé n'est pas un PDF valide." }, 400);
      }

      currentStage = "r2_put";
      const putDirect = await putObjectR2Direct(proxyKey, pdfBytes, "application/pdf");
      if (!putDirect.ok) {
        const failStage = putDirect.stage || currentStage;
        const failDetail = sanitizeDiagnosticDetail(putDirect.error || "échec inconnu", 1400);
        console.error(`[r2-signed-url] Échec proxy_upload (${failStage}) :`, failDetail);
        return json(
          {
            success: false,
            code: putDirect.status ? "R2_PROXY_PUT_FAILED" : "R2_PROXY_NETWORK_ERROR",
            stage: failStage,
            r2Status: putDirect.status || 0,
            detail: failDetail,
            diagnostics: putDirect.diagnostics || null,
            error: putDirect.status
              ? `R2 HTTP ${putDirect.status} — ${failDetail}`
              : `Impossible de joindre Cloudflare R2 depuis le relais sécurisé (${failStage} — ${failDetail}).`,
          },
          502
        );
      }

      return json({
        success: true,
        fileKey: proxyKey,
        sizeBytes: pdfBytes.byteLength,
        tailleMo: Math.max(0.01, parseFloat((pdfBytes.byteLength / (1024 * 1024)).toFixed(2))),
        serverTimeIso: new Date().toISOString(),
      });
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
        let { data: wallet, error: walletErr } = await supabaseAdmin
          .from("posteurs_wallets")
          .select("est_posteur_actif, est_bloque, motif_blocage, quota_stockage_mo, espace_utilise_mo")
          .eq("user_id", user.id)
          .maybeSingle();

        // Compatibilité rétroactive si les colonnes `est_bloque`/`motif_blocage` (20261202) ne sont pas encore posées
        if (walletErr && /est_bloque|motif_blocage|schema cache|column/i.test(walletErr.message || "")) {
          const fallbackWallet = await supabaseAdmin
            .from("posteurs_wallets")
            .select("est_posteur_actif, quota_stockage_mo, espace_utilise_mo")
            .eq("user_id", user.id)
            .maybeSingle();
          wallet = fallbackWallet.data
            ? { ...fallbackWallet.data, est_bloque: false, motif_blocage: null }
            : null;
          walletErr = fallbackWallet.error;
        }

        if (walletErr) {
          console.error("[r2-signed-url] Erreur lecture posteurs_wallets :", walletErr.message);
          return json({ success: false, code: "DB_ERROR", error: "Impossible de vérifier votre espace posteur pour le moment." }, 500);
        }

        if (!wallet?.est_posteur_actif) {
          return json({ success: false, code: "POSTER_INACTIVE", error: "Activez d'abord votre Espace Posteur." }, 403);
        }
        if (wallet.est_bloque) {
          return json(
            {
              success: false,
              code: "POSTER_LOCKED",
              error: wallet.motif_blocage
                ? `Votre espace posteur est bloqué : ${wallet.motif_blocage}`
                : "Votre espace posteur est actuellement bloqué par l'administration.",
            },
            403
          );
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
      } else if (purpose === "document_preview") {
        if (tailleMo > 25) {
          return json({ success: false, code: "FILE_TOO_LARGE", error: "L'extrait d'aperçu gratuit ne peut dépasser 25 Mo." }, 400);
        }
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
            return json({ success: false, code: "POSTER_INACTIVE", error: "Activez d'abord votre Espace Posteur." }, 403);
          }
          if (wallet.est_bloque) {
            return json(
              {
                success: false,
                code: "POSTER_LOCKED",
                error: wallet.motif_blocage
                  ? `Votre espace posteur est bloqué : ${wallet.motif_blocage}`
                  : "Votre espace posteur est actuellement bloqué par l'administration.",
              },
              403
            );
          }
        }
        const prefix = isAdmin ? "admin" : user.id;
        targetKey = `previews/${prefix}/${Date.now()}_${fileName}_preview.pdf`;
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
        serverTimeIso: new Date().toISOString(),
        proxyUploadSupported: true,
        proxyMaxBytes: MAX_PROXY_UPLOAD_BYTES,
      });
    }

    // =========================================================================
    // ACTION A-bis : VÉRIFICATION SERVEUR POST-UPLOAD (taille réelle + %PDF-)
    // =========================================================================
    if (action === "verify_upload") {
      if (!user) {
        return json({ success: false, code: "UNAUTHENTICATED", error: "Authentification requise." }, 401);
      }
      if (!isAdmin && !deviceAuthorized) {
        return json({ success: false, code: "DEVICE_NOT_ACTIVE", error: "Appareil non autorisé." }, 403);
      }

      const verifyKey = String(body.fileKey || "").replace(/^\/+/, "");
      const maxAllowedBytes = verifyKey.startsWith("previews/")
        ? 25 * 1024 * 1024
        : verifyKey.startsWith("personal/")
          ? 50 * 1024 * 1024
          : 100 * 1024 * 1024;

      const ownerAllowed =
        isAdmin ||
        verifyKey.startsWith(`posteurs/${user.id}/`) ||
        verifyKey.startsWith(`previews/${user.id}/`) ||
        verifyKey.startsWith(`personal/${user.id}/`);

      if (!verifyKey || !ownerAllowed) {
        return json({ success: false, code: "FORBIDDEN", error: "Clé de fichier non autorisée." }, 403);
      }

      const headUrl = await genererUrlPresigneeR2("HEAD", verifyKey, 120, { inlinePdf: false });
      const headRes = await fetch(headUrl, { method: "HEAD" });
      if (!headRes.ok) {
        return json({ success: false, code: "UPLOAD_NOT_FOUND", error: "Fichier introuvable sur le stockage sécurisé." }, 404);
      }

      const realBytes = Number(headRes.headers.get("content-length") || 0);
      const rejectAndCleanup = async (code: string, errorMsg: string) => {
        try {
          const delUrl = await genererUrlPresigneeR2("DELETE", verifyKey, 120, { inlinePdf: false });
          await fetch(delUrl, { method: "DELETE" });
        } catch (_) {}
        return json({ success: false, code, error: errorMsg }, 400);
      };

      if (!Number.isFinite(realBytes) || realBytes < 64) {
        return await rejectAndCleanup("INVALID_PDF", "Le fichier téléversé est vide ou corrompu.");
      }
      if (realBytes > maxAllowedBytes) {
        const maxMo = Math.round(maxAllowedBytes / (1024 * 1024));
        return await rejectAndCleanup("FILE_TOO_LARGE", `Le fichier dépasse la taille maximale autorisée (${maxMo} Mo).`);
      }

      const rangeUrl = await genererUrlPresigneeR2("GET", verifyKey, 120, { inlinePdf: false });
      const headProbe = await fetch(rangeUrl, { method: "GET", headers: { Range: "bytes=0-7" } });
      if (headProbe.ok) {
        const headBuf = new Uint8Array(await headProbe.arrayBuffer());
        if (!isPdfSignature(headBuf)) {
          return await rejectAndCleanup("INVALID_PDF", "Le fichier envoyé n'est pas un document PDF valide.");
        }
      }

      return json({
        success: true,
        fileKey: verifyKey,
        sizeBytes: realBytes,
        tailleMo: Math.max(0.01, parseFloat((realBytes / (1024 * 1024)).toFixed(2))),
        serverTimeIso: new Date().toISOString(),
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
      preview_file_key: string | null;
      pages_gratuites: number | null;
      status: string | null;
      deleted_at: string | null;
    } | null = null;

    const docColumnsFull = "id, author_id, file_key, file_path, preview_file_key, pages_gratuites, status, deleted_at";
    const docColumnsCompat = "id, author_id, file_key, file_path, pages_gratuites, status, deleted_at";

    const selectDocumentBy = async (column: "id" | "file_key" | "file_path", value: string) => {
      const primary = await supabaseAdmin
        .from("documents")
        .select(docColumnsFull)
        .eq(column, value)
        .maybeSingle();
      if (primary.error && /preview_file_key|schema cache|column/i.test(primary.error.message || "")) {
        const compat = await supabaseAdmin
          .from("documents")
          .select(docColumnsCompat)
          .eq(column, value)
          .maybeSingle();
        return compat.data ? { ...compat.data, preview_file_key: null } : null;
      }
      return primary.data;
    };

    if (documentId) {
      doc = await selectDocumentBy("id", documentId);
    } else {
      doc = await selectDocumentBy("file_key", rawKey);
      if (!doc) {
        doc = await selectDocumentBy("file_path", rawKey);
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

    // Étanchéité aperçu gratuit : en mode preview, signer UNIQUEMENT le mini-extrait tronqué
    // (`preview_file_key`) s'il existe, sans jamais exposer l'URL du PDF complet.
    const cleanPreviewKey = (doc.preview_file_key || "").replace(/^\/+/, "");
    const useTruncatedPreview =
      accessLevel === "preview" && Boolean(cleanPreviewKey && cleanPreviewKey.startsWith("previews/"));
    const keyToSign = useTruncatedPreview ? cleanPreviewKey : resolvedKey;

    const ttl = accessLevel === "full" ? 900 : 300;
    const signedUrl = await genererUrlPresigneeR2("GET", keyToSign, ttl);

    return json({
      success: true,
      accessLevel,
      isPreviewTruncated: useTruncatedPreview,
      freePages: accessLevel === "preview" ? Math.max(1, Number(doc.pages_gratuites) || 1) : null,
      signedUrl,
      fileKey: keyToSign,
      expiresAt: new Date(Date.now() + ttl * 1000).toISOString(),
      serverTimeIso: new Date().toISOString(),
      ttlSeconds: ttl,
    });
  } catch (err: unknown) {
    const detail = sanitizeDiagnosticDetail(err);
    console.error(`💥 [r2-signed-url] stage=${currentStage} :`, detail);
    return json(
      {
        success: false,
        code: isProxyRequest ? "PROXY_INTERNAL_ERROR" : "INTERNAL_ERROR",
        stage: currentStage,
        detail,
        error: isProxyRequest
          ? `Erreur interne du relais sécurisé (${currentStage}) : ${detail}`
          : "Impossible d'ouvrir ce document pour le moment. Vérifiez votre connexion.",
      },
      500
    );
  }
});

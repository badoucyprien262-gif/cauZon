// ==============================================================================
// 🎓 cauZon — EDGE FUNCTION : exam-results-manager
// Module isolé de publication temporaire de résultats d'examens / contrôles
//
// Actions :
//   - check_prefix        : vérifie la disponibilité de PREFIXE-ANNEE (actifs)
//   - create_batch        : crée un lot (<= 45 jours) + insère les entrées validées
//   - upload_photos_chunk : valide (magic bytes JPEG/PNG/WebP <= 2 Mo) et dépose sur R2 privé
//   - get_batch_entries   : liste les lignes d'un lot actif pour son posteur originel (rectification)
//   - rectify_batch_entries : rectifie uniquement notes/moyennes (ligne ou colonne/matière) et photos
//   - sign_photo          : signe une URL courte (5 min) pour une photo candidat active
//   - delete_batch        : supprime un lot du posteur + purge ses photos R2
//   - purge_expired       : purge les lots expirés en base + supprime les photos R2 associées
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
const R2_ACCOUNT_ID = cleanEnvSecret(Deno.env.get("R2_ACCOUNT_ID"));
const R2_ENDPOINT_RAW = (
  cleanEnvSecret(Deno.env.get("R2_ENDPOINT")) ||
  (R2_ACCOUNT_ID ? `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com` : "")
).replace(/\/+$/, "");
const R2_ACCESS_KEY_ID = cleanEnvSecret(Deno.env.get("R2_ACCESS_KEY_ID"));
const R2_SECRET_ACCESS_KEY = cleanEnvSecret(Deno.env.get("R2_SECRET_ACCESS_KEY"));
const R2_BUCKET_NAME = (cleanEnvSecret(Deno.env.get("R2_BUCKET_NAME")) || "cauzon-docs").replace(/^\/+|\/+$/g, "");
const CRON_PURGE_SECRET = cleanEnvSecret(Deno.env.get("CRON_PURGE_SECRET"));

function normalizeOrigin(raw: string): string {
  if (!raw) return "";
  try {
    return new URL(raw).origin;
  } catch (_) {
    return raw.replace(/\/+$/, "");
  }
}

const R2_ENDPOINT = normalizeOrigin(R2_ENDPOINT_RAW);
const MAX_PHOTO_BYTES = 2 * 1024 * 1024; // 2 Mo max / photo candidat
const MAX_BATCH_ENTRIES = 10000;

const supabaseAdmin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-secret",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });

function normaliserSegment(val: string): string {
  return String(val || "")
    .trim()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9._/-]+/g, "");
}

function encodeRfc3986(str: string): string {
  return encodeURIComponent(str).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

function encodeR2Path(host: string, bucket: string, key: string): string {
  const segments = key
    .replace(/^\/+/, "")
    .replace(/\/+/g, "/")
    .split("/")
    .filter(Boolean)
    .map(encodeRfc3986);
  if (bucket && host.toLowerCase().startsWith(`${bucket.toLowerCase()}.`)) {
    return `/${segments.join("/")}`;
  }
  return `/${encodeRfc3986(bucket)}/${segments.join("/")}`;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function toHex(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function sha256Hex(data: Uint8Array | string): Promise<string> {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return toHex(hash);
}

async function hmacSha256(key: Uint8Array | string, data: string): Promise<Uint8Array> {
  const rawKey = typeof key === "string" ? new TextEncoder().encode(key) : key;
  const cryptoKey = await crypto.subtle.importKey("raw", rawKey, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", cryptoKey, new TextEncoder().encode(data));
  return new Uint8Array(sig);
}

async function deriveSigningKey(secretKey: string, dateStamp: string): Promise<Uint8Array> {
  const kDate = await hmacSha256(`AWS4${secretKey}`, dateStamp);
  const kRegion = await hmacSha256(kDate, "auto");
  const kService = await hmacSha256(kRegion, "s3");
  return await hmacSha256(kService, "aws4_request");
}

function amzDates(): { amzDate: string; dateStamp: string } {
  const now = new Date();
  const iso = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  return { amzDate: iso, dateStamp: iso.slice(0, 8) };
}

async function createPresignedR2Url(
  method: "GET" | "PUT" | "DELETE",
  key: string,
  expiresSeconds = 300
): Promise<string> {
  if (!R2_ENDPOINT || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY) {
    throw new Error("Configuration Cloudflare R2 incomplète.");
  }
  const urlObj = new URL(R2_ENDPOINT);
  const host = urlObj.host;
  const canonicalUri = encodeR2Path(host, R2_BUCKET_NAME, key);
  const { amzDate, dateStamp } = amzDates();
  const credentialScope = `${dateStamp}/auto/s3/aws4_request`;

  const queryEntries: [string, string][] = [
    ["X-Amz-Algorithm", "AWS4-HMAC-SHA256"],
    ["X-Amz-Credential", `${R2_ACCESS_KEY_ID}/${credentialScope}`],
    ["X-Amz-Date", amzDate],
    ["X-Amz-Expires", String(expiresSeconds)],
    ["X-Amz-SignedHeaders", "host"],
  ];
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

  const signingKey = await deriveSigningKey(R2_SECRET_ACCESS_KEY, dateStamp);
  const signature = toHex(await hmacSha256(signingKey, stringToSign));

  return `${R2_ENDPOINT}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}

async function putObjectR2(key: string, bytes: Uint8Array, contentType: string): Promise<boolean> {
  const putUrl = await createPresignedR2Url("PUT", key, 180);
  const res = await fetch(putUrl, {
    method: "PUT",
    headers: { "Content-Type": contentType },
    body: bytes,
  });
  return res.ok;
}

async function deleteObjectsR2(keys: string[]): Promise<number> {
  if (!keys.length || !R2_ENDPOINT || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY) return 0;
  let deleted = 0;
  for (const key of keys) {
    if (!key || !key.startsWith("exam-results/")) continue;
    try {
      const delUrl = await createPresignedR2Url("DELETE", key, 120);
      const res = await fetch(delUrl, { method: "DELETE" });
      if (res.ok || res.status === 404) deleted += 1;
    } catch (_) {}
  }
  return deleted;
}

function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.includes(",") ? b64.split(",")[1] : b64;
  const bin = atob(clean.replace(/\s+/g, ""));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function detectImageTypeByMagicBytes(bytes: Uint8Array): { ext: string; mime: string } | null {
  if (bytes.byteLength < 12 || bytes.byteLength > MAX_PHOTO_BYTES) return null;
  // JPEG : FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { ext: "jpg", mime: "image/jpeg" };
  }
  // PNG : 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return { ext: "png", mime: "image/png" };
  }
  // WebP : RIFF....WEBP
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return { ext: "webp", mime: "image/webp" };
  }
  return null;
}

async function requireAuthenticatedPoster(req: Request) {
  const authHeader = req.headers.get("Authorization") || "";
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  if (!token) {
    return { error: json({ success: false, code: "UNAUTHENTICATED", message: "Connexion requise." }, 401) };
  }
  const { data: userData, error: authErr } = await supabaseAdmin.auth.getUser(token);
  if (authErr || !userData?.user) {
    return { error: json({ success: false, code: "INVALID_SESSION", message: "Session expirée. Reconnectez-vous." }, 401) };
  }
  const user = userData.user;

  const [{ data: profile }, { data: wallet }] = await Promise.all([
    supabaseAdmin.from("profiles").select("is_banned, banned_until").eq("id", user.id).maybeSingle(),
    supabaseAdmin
      .from("posteurs_wallets")
      .select("est_posteur_actif, est_bloque, motif_blocage")
      .eq("user_id", user.id)
      .maybeSingle(),
  ]);

  if (profile?.is_banned && (!profile.banned_until || new Date(profile.banned_until).getTime() > Date.now())) {
    return { error: json({ success: false, code: "ACCOUNT_BANNED", message: "Votre compte est actuellement suspendu." }, 403) };
  }
  if (!wallet?.est_posteur_actif) {
    return { error: json({ success: false, code: "POSTER_INACTIVE", message: "Activez d'abord votre Espace Posteur." }, 403) };
  }
  if (wallet.est_bloque) {
    return {
      error: json(
        {
          success: false,
          code: "POSTER_LOCKED",
          message: wallet.motif_blocage || "Votre espace posteur est temporairement bloqué par l'administration.",
        },
        403
      ),
    };
  }

  return { user };
}

serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ success: false, message: "Méthode non autorisée." }, 405);

  try {
    const body = await req.json().catch(() => ({}));
    const action = String(body.action || "").trim().toLowerCase();

    // ── 1. Signature courte d'une photo candidat (5 min, JWT authentifié requis) ──
    if (action === "sign_photo") {
      const authHeader = req.headers.get("Authorization") || "";
      const token = authHeader.replace(/^Bearer\s+/i, "").trim();
      if (!token) {
        return json({ success: false, code: "UNAUTHENTICATED", message: "Connexion requise.", signedUrl: null }, 401);
      }
      const { data: userData, error: authErr } = await supabaseAdmin.auth.getUser(token);
      if (authErr || !userData?.user || (userData.user as any).is_anonymous) {
        return json({ success: false, code: "INVALID_SESSION", message: "Session invalide ou expirée.", signedUrl: null }, 401);
      }

      const entryId = String(body.entry_id || "").trim();
      if (!entryId) return json({ success: false, message: "Entrée manquante." }, 400);

      const { data: entry } = await supabaseAdmin
        .from("exam_result_entries")
        .select("id, photo_r2_key, exam_result_batches!inner(status, activates_at, expires_at)")
        .eq("id", entryId)
        .maybeSingle();

      const batchInfo = (entry as any)?.exam_result_batches;
      const nowMs = Date.now();
      if (
        !entry ||
        !entry.photo_r2_key ||
        !batchInfo ||
        batchInfo.status !== "active" ||
        (batchInfo.activates_at && new Date(batchInfo.activates_at).getTime() > nowMs) ||
        new Date(batchInfo.expires_at).getTime() <= nowMs
      ) {
        return json({ success: false, signedUrl: null }, 200);
      }

      const signedUrl = await createPresignedR2Url("GET", entry.photo_r2_key, 900);

      // Repli facultatif pour la PWA (ex. intégration PDF ou chargement bloqué par CORS/réseau)
      if (body.as_data_url === true) {
        try {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 8000);
          try {
            const imgRes = await fetch(signedUrl, { signal: controller.signal });
            if (imgRes.ok) {
              const bytes = new Uint8Array(await imgRes.arrayBuffer());
              const detected = detectImageTypeByMagicBytes(bytes);
              if (detected) {
                const dataUrl = `data:${detected.mime};base64,${bytesToBase64(bytes)}`;
                return json({ success: true, signedUrl, dataUrl });
              }
            }
          } finally {
            clearTimeout(timer);
          }
        } catch (_) {}
        return json({ success: true, signedUrl, dataUrl: null });
      }

      return json({ success: true, signedUrl });
    }

    // ── 2. Purge automatique des lots expirés (DB + R2) ─────────────────────
    if (action === "purge_expired") {
      const cronHeader = req.headers.get("x-cron-secret") || "";
      const authHeader = req.headers.get("Authorization") || "";
      const isServiceRole = authHeader === `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`;
      const isValidCron = Boolean(CRON_PURGE_SECRET && cronHeader === CRON_PURGE_SECRET);
      if (!isServiceRole && !isValidCron) {
        return json({ success: false, message: "Accès non autorisé." }, 403);
      }

      const { data: purgeRes, error: purgeErr } = await supabaseAdmin.rpc("purger_resultats_examens_expires");
      if (purgeErr) {
        return json({ success: false, message: purgeErr.message }, 500);
      }
      const photoKeys: string[] = Array.isArray(purgeRes?.photo_keys) ? purgeRes.photo_keys : [];
      const deletedR2 = await deleteObjectsR2(photoKeys);
      return json({
        success: true,
        deleted_batches: purgeRes?.deleted_batches || 0,
        deleted_photos_r2: deletedR2,
      });
    }

    // ── 3. Actions réservées aux posteurs authentifiés ──────────────────────
    const auth = await requireAuthenticatedPoster(req);
    if (auth.error) return auth.error;
    const user = auth.user!;

    // 3a. Vérification disponibilité préfixe + année
    if (action === "check_prefix") {
      const prefixeNorm = normaliserSegment(String(body.prefixe || ""));
      const annee = Number(body.annee);
      if (prefixeNorm.length < 2 || prefixeNorm.length > 24 || !Number.isInteger(annee) || annee < 2000 || annee > 2100) {
        return json({ success: false, available: false, message: "Préfixe (2-24 caractères) ou année invalide." }, 400);
      }
      const cle = `${prefixeNorm}-${annee}`;
      const { data: existing } = await supabaseAdmin
        .from("exam_result_batches")
        .select("id, expires_at")
        .eq("cle_campagne_norm", cle)
        .eq("status", "active")
        .gt("expires_at", new Date().toISOString())
        .maybeSingle();

      return json({
        success: true,
        available: !existing,
        cle_campagne_norm: cle,
        message: existing ? `La clé "${cle}" est déjà utilisée par une publication active.` : `Clé "${cle}" disponible.`,
      });
    }

    // 3b. Création d'un lot de résultats temporaires (<= 45 jours)
    if (action === "create_batch") {
      // Purge opportuniste des lots expirés pour libérer immédiatement les anciennes clés
      try {
        const { data: purgeRes } = await supabaseAdmin.rpc("purger_resultats_examens_expires");
        if (Array.isArray(purgeRes?.photo_keys) && purgeRes.photo_keys.length > 0) {
          await deleteObjectsR2(purgeRes.photo_keys);
        }
      } catch (_) {}

      const titre = String(body.titre || "").trim();
      const etablissement = body.etablissement ? String(body.etablissement).trim().slice(0, 140) : null;
      const prefixeRaw = String(body.prefixe || "").trim();
      const prefixeNorm = normaliserSegment(prefixeRaw);
      const annee = Number(body.annee);
      const dureeJours = Math.floor(Number(body.duree_jours || 30));
      const estGratuit = Boolean(body.est_gratuit);
      const naturePublication = String(body.nature_publication || "commercial").trim() === "benevole" ? "benevole" : "commercial";
      const hasMatieresNotes = Boolean(body.has_matieres_notes);
      const rawEntries: any[] = Array.isArray(body.entries) ? body.entries : [];
      const RESULT_KINDS_VALIDES = new Set(["exam_session", "course_grade", "internal_exam", "official_exam", "period_summary"]);
      const rawResultKind = String(body.result_kind || "exam_session").trim();
      const resultKind = RESULT_KINDS_VALIDES.has(rawResultKind) ? rawResultKind : "exam_session";
      const periodCode = body.period_code ? String(body.period_code).trim().slice(0, 32) : null;
      const periodLabel = body.period_label ? String(body.period_label).trim().slice(0, 80) : null;
      const schemaConfig =
        body.schema_config && typeof body.schema_config === "object" && !Array.isArray(body.schema_config)
          ? body.schema_config
          : {};

      if (titre.length < 3 || titre.length > 160) {
        return json({ success: false, message: "Le titre de l'examen doit contenir entre 3 et 160 caractères." }, 400);
      }
      if (prefixeNorm.length < 2 || prefixeNorm.length > 24) {
        return json({ success: false, message: "Le préfixe doit contenir entre 2 et 24 caractères alphanumériques." }, 400);
      }
      if (!Number.isInteger(annee) || annee < 2000 || annee > 2100) {
        return json({ success: false, message: "L'année doit être un nombre valide à 4 chiffres (ex. 2026)." }, 400);
      }
      if (!Number.isInteger(dureeJours) || dureeJours < 1 || dureeJours > 45) {
        return json({ success: false, message: "La durée de validité doit être comprise entre 1 et 45 jours maximum." }, 400);
      }
      if (rawEntries.length === 0 || rawEntries.length > MAX_BATCH_ENTRIES) {
        return json({ success: false, message: `Le fichier doit contenir entre 1 et ${MAX_BATCH_ENTRIES} candidats valides.` }, 400);
      }

      const cleCampagneNorm = `${prefixeNorm}-${annee}`;

      // Vérifier l'unicité de la clé campagne active
      const { data: conflict } = await supabaseAdmin
        .from("exam_result_batches")
        .select("id")
        .eq("cle_campagne_norm", cleCampagneNorm)
        .eq("status", "active")
        .gt("expires_at", new Date().toISOString())
        .maybeSingle();

      if (conflict) {
        return json(
          {
            success: false,
            code: "PREFIX_ALREADY_USED",
            message: `La clé "${cleCampagneNorm}" est déjà utilisée par une publication active. Choisissez un préfixe plus précis (ex. ${prefixeNorm}_S1).`,
          },
          409
        );
      }

      // Valider et dédupliquer toutes les lignes candidats
      const seenMatricules = new Set<string>();
      const preparedEntries: Array<{
        matricule_raw: string;
        matricule_norm: string;
        lookup_key_norm: string;
        nom_prenoms: string;
        moyenne: string | null;
        statut: string | null;
        matieres_notes: Array<{ matiere: string; note: string }> | null;
      }> = [];

      for (let i = 0; i < rawEntries.length; i++) {
        const item = rawEntries[i] || {};
        const matriculeRaw = String(item.matriculeRaw || item.matricule || "").trim();
        const matriculeNorm = normaliserSegment(matriculeRaw);
        const nomPrenoms = String(item.nomPrenoms || item.nom_prenoms || "").trim();

        if (!matriculeNorm || nomPrenoms.length < 2) {
          return json(
            { success: false, message: `Ligne ${i + 1} invalide : MATRICULE et NOM_PRENOMS sont obligatoires.` },
            400
          );
        }
        if (seenMatricules.has(matriculeNorm)) {
          return json(
            { success: false, message: `Matricule en doublon détecté dans le fichier : "${matriculeRaw}".` },
            400
          );
        }
        seenMatricules.add(matriculeNorm);

        let matieresNotes: Array<{ matiere: string; note: string }> | null = null;
        if (hasMatieresNotes) {
          const arr = Array.isArray(item.matieresNotes) ? item.matieresNotes : [];
          const cleanArr = arr
            .map((mn: any) => ({
              matiere: String(mn?.matiere || "").trim().slice(0, 80),
              note: String(mn?.note ?? "").trim().slice(0, 32),
            }))
            .filter((mn: { matiere: string; note: string }) => mn.matiere.length > 0 && mn.note.length > 0);

          if (cleanArr.length === 0) {
            return json(
              {
                success: false,
                message: `Ligne "${matriculeRaw}" : les Matières et Notes sont mutuellement obligatoires lorsque le détail des notes est activé.`,
              },
              400
            );
          }
          matieresNotes = cleanArr;
        }

        preparedEntries.push({
          matricule_raw: matriculeRaw.slice(0, 60),
          matricule_norm: matriculeNorm,
          lookup_key_norm: `${cleCampagneNorm}:${matriculeNorm}`,
          nom_prenoms: nomPrenoms.slice(0, 140),
          moyenne: item.moyenne ? String(item.moyenne).trim().slice(0, 40) : null,
          statut: item.statut ? String(item.statut).trim().slice(0, 60) : null,
          matieres_notes: matieresNotes,
        });
      }

      const now = new Date();
      let activatesAt = now;
      if (body.activates_at !== undefined && body.activates_at !== null && String(body.activates_at).trim() !== "") {
        const parsedAct = new Date(String(body.activates_at).trim());
        if (Number.isNaN(parsedAct.getTime())) {
          return json({ success: false, message: "Date d'activation programmée invalide." }, 400);
        }
        if (parsedAct.getTime() < now.getTime() - 15 * 60 * 1000) {
          return json({ success: false, message: "La date d'activation programmée ne peut pas être dans le passé." }, 400);
        }
        if (parsedAct.getTime() > now.getTime() + 365 * 24 * 60 * 60 * 1000) {
          return json({ success: false, message: "La programmation ne peut pas dépasser 365 jours à l'avance." }, 400);
        }
        activatesAt = parsedAct.getTime() < now.getTime() ? now : parsedAct;
      }

      const expiresAt = new Date(activatesAt.getTime() + dureeJours * 24 * 60 * 60 * 1000);

      const { data: batch, error: batchErr } = await supabaseAdmin
        .from("exam_result_batches")
        .insert({
          author_id: user.id,
          titre,
          etablissement,
          prefixe_raw: prefixeRaw.slice(0, 30),
          prefixe_norm: prefixeNorm,
          annee,
          cle_campagne_norm: cleCampagneNorm,
          est_gratuit: estGratuit,
          prix_fcfa: estGratuit ? 0 : 200,
          nature_publication: naturePublication,
          duree_jours: dureeJours,
          activates_at: activatesAt.toISOString(),
          expires_at: expiresAt.toISOString(),
          has_matieres_notes: hasMatieresNotes,
          total_candidats: preparedEntries.length,
          status: "active",
          result_kind: resultKind,
          period_code: periodCode,
          period_label: periodLabel,
          schema_config: schemaConfig,
        })
        .select("id, cle_campagne_norm, activates_at, expires_at")
        .single();

      if (batchErr || !batch) {
        console.error("[exam-results-manager] create_batch err:", batchErr?.message);
        return json({ success: false, message: batchErr?.message || "Impossible de créer la publication de résultats." }, 500);
      }

      // Insertion par paquets de 250 lignes
      const CHUNK = 250;
      for (let offset = 0; offset < preparedEntries.length; offset += CHUNK) {
        const slice = preparedEntries.slice(offset, offset + CHUNK).map((row) => ({
          batch_id: batch.id,
          ...row,
        }));
        const { error: insErr } = await supabaseAdmin.from("exam_result_entries").insert(slice);
        if (insErr) {
          // Rollback propre du lot en cas d'erreur
          await supabaseAdmin.from("exam_result_batches").delete().eq("id", batch.id);
          return json({ success: false, message: `Erreur d'import des candidats : ${insErr.message}` }, 500);
        }
      }

      return json({
        success: true,
        batch_id: batch.id,
        cle_campagne_norm: batch.cle_campagne_norm,
        activates_at: batch.activates_at,
        expires_at: batch.expires_at,
        total_candidats: preparedEntries.length,
      });
    }

    // 3c. Envoi par lots des photos candidats associées (.zip) vers R2 privé
    if (action === "upload_photos_chunk") {
      const batchId = String(body.batch_id || "").trim();
      const photos: Array<{ matricule_norm: string; base64: string }> = Array.isArray(body.photos) ? body.photos : [];
      if (!batchId || photos.length === 0) {
        return json({ success: false, message: "Paramètres d'upload photos invalides." }, 400);
      }

      const { data: batch } = await supabaseAdmin
        .from("exam_result_batches")
        .select("id, author_id")
        .eq("id", batchId)
        .maybeSingle();

      if (!batch || batch.author_id !== user.id) {
        return json({ success: false, message: "Lot non autorisé." }, 403);
      }

      let uploaded = 0;
      let skipped = 0;
      for (const p of photos.slice(0, 15)) {
        try {
          const matNorm = normaliserSegment(String(p.matricule_norm || ""));
          if (!matNorm || !p.base64) {
            skipped += 1;
            continue;
          }
          const bytes = base64ToBytes(String(p.base64));
          const detected = detectImageTypeByMagicBytes(bytes);
          if (!detected) {
            skipped += 1;
            continue;
          }
          const key = `exam-results/${batchId}/${crypto.randomUUID()}.${detected.ext}`;
          const ok = await putObjectR2(key, bytes, detected.mime);
          if (!ok) {
            skipped += 1;
            continue;
          }
          await supabaseAdmin
            .from("exam_result_entries")
            .update({ photo_r2_key: key })
            .eq("batch_id", batchId)
            .eq("matricule_norm", matNorm);
          uploaded += 1;
        } catch (_) {
          skipped += 1;
        }
      }

      return json({ success: true, uploaded, skipped });
    }

    // 3c-bis. Lecture des entrées d'un lot par son posteur originel (pour rectification notes/photos)
    if (action === "get_batch_entries") {
      const batchId = String(body.batch_id || "").trim();
      const searchRaw = String(body.search || "").trim().slice(0, 80);
      const limit = Math.min(500, Math.max(1, Math.floor(Number(body.limit || 250))));
      const offset = Math.max(0, Math.floor(Number(body.offset || 0)));

      if (!batchId) {
        return json({ success: false, message: "Lot manquant." }, 400);
      }

      const { data: batch } = await supabaseAdmin
        .from("exam_result_batches")
        .select("id, author_id, titre, etablissement, cle_campagne_norm, has_matieres_notes, total_candidats, activates_at, expires_at, status")
        .eq("id", batchId)
        .maybeSingle();

      if (!batch || batch.author_id !== user.id) {
        return json({ success: false, message: "Publication introuvable ou réservée au posteur originel." }, 403);
      }
      if (batch.status !== "active" || new Date(batch.expires_at).getTime() <= Date.now()) {
        return json({ success: false, message: "Ce lot a expiré et ne peut plus être rectifié." }, 410);
      }

      let query = supabaseAdmin
        .from("exam_result_entries")
        .select("id, matricule_raw, matricule_norm, nom_prenoms, moyenne, statut, matieres_notes, photo_r2_key")
        .eq("batch_id", batchId)
        .order("matricule_norm", { ascending: true })
        .range(offset, offset + limit - 1);

      if (searchRaw) {
        const safeLike = searchRaw.replace(/[%_,()]/g, " ").trim();
        if (safeLike) {
          query = query.or(`matricule_raw.ilike.%${safeLike}%,nom_prenoms.ilike.%${safeLike}%`);
        }
      }

      const { data: rows, error: rowsErr } = await query;
      if (rowsErr) {
        return json({ success: false, message: rowsErr.message }, 500);
      }

      const matieresSet = new Set<string>();
      const entries = (rows || []).map((r: any) => {
        const mnList = Array.isArray(r.matieres_notes) ? r.matieres_notes : [];
        for (const mn of mnList) {
          const nomMat = String(mn?.matiere || "").trim();
          if (nomMat) matieresSet.add(nomMat);
        }
        return {
          id: r.id,
          matricule_raw: r.matricule_raw,
          matricule_norm: r.matricule_norm,
          nom_prenoms: r.nom_prenoms,
          moyenne: r.moyenne ?? null,
          statut: r.statut ?? null,
          matieres_notes: Array.isArray(r.matieres_notes) ? r.matieres_notes : null,
          has_photo: Boolean(r.photo_r2_key),
        };
      });

      return json({
        success: true,
        batch: {
          id: batch.id,
          titre: batch.titre,
          etablissement: batch.etablissement,
          cle_campagne_norm: batch.cle_campagne_norm,
          has_matieres_notes: Boolean(batch.has_matieres_notes),
          total_candidats: Number(batch.total_candidats) || entries.length,
          activates_at: batch.activates_at,
          expires_at: batch.expires_at,
        },
        entries,
        matieres_colonnes: Array.from(matieresSet),
      });
    }

    // 3c-ter. Rectification ciblée (UNIQUEMENT notes/moyennes et photos) par le posteur originel
    if (action === "rectify_batch_entries") {
      const batchId = String(body.batch_id || "").trim();
      const updates: any[] = Array.isArray(body.updates) ? body.updates : [];

      if (!batchId || updates.length === 0) {
        return json({ success: false, message: "Aucune rectification à enregistrer." }, 400);
      }
      if (updates.length > 250) {
        return json({ success: false, message: "Maximum 250 rectifications par envoi." }, 400);
      }

      const { data: batch } = await supabaseAdmin
        .from("exam_result_batches")
        .select("id, author_id, has_matieres_notes, status, expires_at")
        .eq("id", batchId)
        .maybeSingle();

      if (!batch || batch.author_id !== user.id) {
        return json({ success: false, message: "Seul le posteur originel peut rectifier ce lot." }, 403);
      }
      if (batch.status !== "active" || new Date(batch.expires_at).getTime() <= Date.now()) {
        return json({ success: false, message: "Ce lot a expiré et ne peut plus être rectifié." }, 410);
      }

      let updatedCount = 0;
      let photosUpdated = 0;
      const oldPhotoKeysToDelete: string[] = [];
      const rectifiedEntryIds: string[] = [];

      for (const upd of updates) {
        const entryId = String(upd?.entry_id || "").trim();
        const matNorm = normaliserSegment(String(upd?.matricule_norm || ""));
        if (!entryId && !matNorm) continue;

        let findQuery = supabaseAdmin
          .from("exam_result_entries")
          .select("id, moyenne, matieres_notes, photo_r2_key")
          .eq("batch_id", batchId);
        findQuery = entryId ? findQuery.eq("id", entryId) : findQuery.eq("matricule_norm", matNorm);

        const { data: current } = await findQuery.maybeSingle();
        if (!current) continue;

        const patch: Record<string, unknown> = {};

        // 1. Rectification de la moyenne (optionnelle)
        if (Object.prototype.hasOwnProperty.call(upd, "moyenne")) {
          const valMoy = upd.moyenne === null || upd.moyenne === undefined ? "" : String(upd.moyenne).trim();
          patch.moyenne = valMoy ? valMoy.slice(0, 40) : null;
        }

        // 2. Rectification des matières & notes (par ligne complète OU par colonne/matière)
        if (upd.matiere_patch && typeof upd.matiere_patch === "object") {
          const targetMatiere = String(upd.matiere_patch.matiere || "").trim().slice(0, 80);
          const nextNote = String(upd.matiere_patch.note ?? "").trim().slice(0, 32);
          if (!targetMatiere || !nextNote) {
            return json(
              { success: false, message: "Chaque matière rectifiée doit conserver une note valide." },
              400
            );
          }
          const existingList: Array<{ matiere: string; note: string }> = Array.isArray(current.matieres_notes)
            ? current.matieres_notes.map((m: any) => ({
                matiere: String(m?.matiere || "").trim(),
                note: String(m?.note ?? "").trim(),
              }))
            : [];
          const idx = existingList.findIndex(
            (m) => m.matiere.toLowerCase() === targetMatiere.toLowerCase()
          );
          if (idx >= 0) {
            existingList[idx] = { matiere: existingList[idx].matiere, note: nextNote };
          } else {
            existingList.push({ matiere: targetMatiere, note: nextNote });
          }
          patch.matieres_notes = existingList;
        } else if (Object.prototype.hasOwnProperty.call(upd, "matieres_notes")) {
          const arr = Array.isArray(upd.matieres_notes) ? upd.matieres_notes : [];
          const cleanArr = arr
            .map((mn: any) => ({
              matiere: String(mn?.matiere || "").trim().slice(0, 80),
              note: String(mn?.note ?? "").trim().slice(0, 32),
            }))
            .filter((mn: { matiere: string; note: string }) => mn.matiere.length > 0 && mn.note.length > 0);

          if (batch.has_matieres_notes && cleanArr.length === 0) {
            return json(
              {
                success: false,
                message: "Impossible de vider toutes les matières/notes d'un lot où le détail par matière est actif.",
              },
              400
            );
          }
          patch.matieres_notes = cleanArr.length > 0 ? cleanArr : null;
        }

        // 3. Rectification ou suppression de la photo associée sur R2 privé
        if (upd.remove_photo === true) {
          if (current.photo_r2_key) {
            oldPhotoKeysToDelete.push(String(current.photo_r2_key));
          }
          patch.photo_r2_key = null;
          photosUpdated += 1;
        } else if (typeof upd.photo_base64 === "string" && upd.photo_base64.trim().length > 32) {
          const bytes = base64ToBytes(upd.photo_base64.trim());
          const detected = detectImageTypeByMagicBytes(bytes);
          if (!detected) {
            return json(
              { success: false, message: "Photo refusée : format JPEG/PNG/WebP valide requis (2 Mo maximum)." },
              400
            );
          }
          const newKey = `exam-results/${batchId}/${crypto.randomUUID()}.${detected.ext}`;
          const uploadedOk = await putObjectR2(newKey, bytes, detected.mime);
          if (!uploadedOk) {
            return json(
              { success: false, message: "Échec d'enregistrement de la photo rectifiée sur le stockage sécurisé." },
              502
            );
          }
          if (current.photo_r2_key) {
            oldPhotoKeysToDelete.push(String(current.photo_r2_key));
          }
          patch.photo_r2_key = newKey;
          photosUpdated += 1;
        }

        if (Object.keys(patch).length === 0) continue;

        const { error: updErr } = await supabaseAdmin
          .from("exam_result_entries")
          .update(patch)
          .eq("id", current.id)
          .eq("batch_id", batchId);

        if (updErr) {
          return json({ success: false, message: `Échec de rectification : ${updErr.message}` }, 500);
        }

        updatedCount += 1;
        rectifiedEntryIds.push(current.id);
      }

      // Réinitialiser uniquement `downloaded_at` pour les candidats rectifiés afin qu'ils puissent
      // retélécharger immédiatement le PDF d'une page mis à jour (sans jamais repayer ni reperdre leurs droits).
      if (rectifiedEntryIds.length > 0) {
        try {
          await supabaseAdmin
            .from("exam_result_access")
            .update({ downloaded_at: null })
            .in("entry_id", rectifiedEntryIds);
        } catch (_) {}
      }

      if (oldPhotoKeysToDelete.length > 0) {
        await deleteObjectsR2(oldPhotoKeysToDelete);
      }

      return json({
        success: true,
        updated_count: updatedCount,
        photos_updated: photosUpdated,
        message:
          updatedCount > 0
            ? `${updatedCount} candidat${updatedCount > 1 ? "s" : ""} rectifié${updatedCount > 1 ? "s" : ""}${
                photosUpdated > 0 ? ` (${photosUpdated} photo${photosUpdated > 1 ? "s" : ""})` : ""
              }. Le PDF d'une page est immédiatement à jour.`
            : "Aucune modification appliquée.",
      });
    }

    // 3d. Suppression anticipée d'un lot + nettoyage R2
    if (action === "delete_batch") {
      const batchId = String(body.batch_id || "").trim();
      if (!batchId) return json({ success: false, message: "Lot manquant." }, 400);

      const { data: batch } = await supabaseAdmin
        .from("exam_result_batches")
        .select("id, author_id")
        .eq("id", batchId)
        .maybeSingle();

      if (!batch || batch.author_id !== user.id) {
        return json({ success: false, message: "Publication introuvable ou non autorisée." }, 403);
      }

      const { data: entries } = await supabaseAdmin
        .from("exam_result_entries")
        .select("photo_r2_key")
        .eq("batch_id", batchId)
        .not("photo_r2_key", "is", null);

      const photoKeys = (entries || []).map((e: any) => String(e.photo_r2_key || "")).filter(Boolean);
      const { error: delErr } = await supabaseAdmin.from("exam_result_batches").delete().eq("id", batchId).eq("author_id", user.id);
      if (delErr) {
        return json({ success: false, message: delErr.message }, 500);
      }

      await deleteObjectsR2(photoKeys);
      return json({ success: true, message: "Publication de résultats supprimée." });
    }

    return json({ success: false, message: "Action non reconnue." }, 400);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Erreur interne serveur.";
    console.error("💥 [exam-results-manager] :", message);
    return json({ success: false, message }, 500);
  }
});

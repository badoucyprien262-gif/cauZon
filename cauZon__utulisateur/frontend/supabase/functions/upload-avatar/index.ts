// ==============================================================================
// 🖼️ cauZon — EDGE FUNCTION : upload-avatar
// Validation stricte côté serveur des avatars utilisateurs/posteurs :
//   - Accepte un avatar prédéfini ('avatar-1'..'avatar-8') OU un fichier image
//   - Contrôle la taille maximale (2 Mo) et minimale (32 octets)
//   - Inspecte les OCTETS RÉELS (magic bytes + marqueurs de structure) :
//       JPEG (FF D8 FF + FF D9), PNG (89 50 4E 47 0D 0A 1A 0A + IHDR + IEND),
//       WebP (RIFF....WEBP), GIF (GIF87a / GIF89a)
//   - Rejette tout fichier corrompu, falsifié, polyglotte (<script, <?php, <svg, %PDF, etc.)
//   - Enregistre dans le bucket public `avatars` et met à jour immédiatement
//     `profiles.avatar_url` et `documents.author_avatar_url`.
// ==============================================================================

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.0";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const supabaseAdmin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

const MAX_BYTES = 2 * 1024 * 1024; // 2 Mo
const MIN_BYTES = 32;
const PRESETS_VALIDES = new Set([
  "avatar-1",
  "avatar-2",
  "avatar-3",
  "avatar-4",
  "avatar-5",
  "avatar-6",
  "avatar-7",
  "avatar-8",
]);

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
  const headLen = Math.min(bytes.length, 1024);
  const headText = new TextDecoder("latin1").decode(bytes.subarray(0, headLen)).toLowerCase();
  const interdits = [
    "<script",
    "<?php",
    "<svg",
    "<!doctype html",
    "<html",
    "javascript:",
    "%pdf-",
  ];
  return interdits.some((sig) => headText.includes(sig));
}

function detecterEtValiderImage(bytes: Uint8Array): { ok: true; mime: string; ext: string } | { ok: false; reason: string } {
  if (bytes.length < MIN_BYTES) {
    return { ok: false, reason: "Le fichier sélectionné est vide ou endommagé." };
  }
  if (bytes.length > MAX_BYTES) {
    return { ok: false, reason: "L'image est trop volumineuse (maximum 2 Mo)." };
  }
  if (contientSignatureDangereuse(bytes)) {
    return { ok: false, reason: "Ce fichier ne correspond pas à une image valide." };
  }

  // 1. PNG : 89 50 4E 47 0D 0A 1A 0A + IHDR à l'offset 12 + IEND présent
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
    // Chercher IEND dans les 64 derniers octets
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

  // 2. JPEG : FF D8 FF + marqueur de fin FF D9 dans les 32 derniers octets
  if (bytes.length >= 16 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    const tail = bytes.subarray(Math.max(0, bytes.length - 32));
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

  // 4. GIF87a / GIF89a
  if (
    bytes.length >= 14 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return { ok: true, mime: "image/gif", ext: "gif" };
  }

  return {
    ok: false,
    reason: "Format non pris en charge ou fichier invalide. Choisissez une image JPG, PNG ou WebP (max 2 Mo).",
  };
}

serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ success: false, message: "Requête non autorisée." }, 405);

  try {
    const authHeader = req.headers.get("Authorization") || "";
    const token = authHeader.replace(/^Bearer\s+/i, "").trim();
    if (!token) {
      return json({ success: false, code: "UNAUTHENTICATED", message: "Connectez-vous pour modifier votre photo de profil." }, 401);
    }

    const { data: userData, error: authErr } = await supabaseAdmin.auth.getUser(token);
    if (authErr || !userData?.user) {
      return json({ success: false, code: "INVALID_SESSION", message: "Votre session a expiré. Reconnectez-vous." }, 401);
    }
    const user = userData.user;

    const contentType = (req.headers.get("content-type") || "").toLowerCase();
    let imageBytes: Uint8Array | null = null;
    let presetId: string | null = null;

    if (contentType.includes("multipart/form-data")) {
      const form = await req.formData();
      const file = form.get("file");
      if (file instanceof File) {
        if (file.size > MAX_BYTES) {
          return json({ success: false, code: "FILE_TOO_LARGE", message: "L'image dépasse la taille maximale autorisée (2 Mo)." }, 400);
        }
        imageBytes = new Uint8Array(await file.arrayBuffer());
      } else if (typeof form.get("presetId") === "string") {
        presetId = String(form.get("presetId")).trim();
      }
    } else {
      const body = await req.json().catch(() => ({}));
      if (typeof body.presetId === "string" && body.presetId.trim()) {
        presetId = body.presetId.trim();
      } else if (typeof body.base64 === "string" && body.base64.trim()) {
        try {
          imageBytes = decodeBase64ToBytes(body.base64.trim());
        } catch (_) {
          return json({ success: false, code: "INVALID_IMAGE", message: "Le fichier image est corrompu ou illisible." }, 400);
        }
      }
    }

    // Cas A : Avatar prédéfini / classique
    if (presetId) {
      if (!PRESETS_VALIDES.has(presetId)) {
        return json({ success: false, code: "INVALID_PRESET", message: "Avatar sélectionné invalide." }, 400);
      }

      await supabaseAdmin
        .from("profiles")
        .update({ avatar_url: presetId, updated_at: new Date().toISOString() })
        .eq("id", user.id);

      await supabaseAdmin
        .from("documents")
        .update({ author_avatar_url: null })
        .eq("author_id", user.id);

      return json({ success: true, avatarUrl: presetId, isPreset: true });
    }

    // Cas B : Image importée depuis l'appareil -> inspection stricte des octets
    if (!imageBytes) {
      return json({ success: false, code: "MISSING_IMAGE", message: "Aucune image reçue." }, 400);
    }

    const validation = detecterEtValiderImage(imageBytes);
    if (!validation.ok) {
      return json({ success: false, code: "INVALID_IMAGE", message: validation.reason }, 400);
    }

    const filePath = `${user.id}/avatar_${Date.now()}.${validation.ext}`;

    // Nettoyer les anciens avatars de l'utilisateur (best-effort)
    try {
      const { data: oldFiles } = await supabaseAdmin.storage.from("avatars").list(user.id);
      if (oldFiles && oldFiles.length > 0) {
        const toDelete = oldFiles.map((f) => `${user.id}/${f.name}`);
        await supabaseAdmin.storage.from("avatars").remove(toDelete);
      }
    } catch (_) {}

    const { error: uploadErr } = await supabaseAdmin.storage
      .from("avatars")
      .upload(filePath, imageBytes, {
        contentType: validation.mime,
        cacheControl: "3600",
        upsert: true,
      });

    if (uploadErr) {
      console.error("[upload-avatar] Erreur enregistrement :", uploadErr.message);
      return json({ success: false, message: "Impossible d'enregistrer l'image pour le moment. Réessayez." }, 500);
    }

    const { data: pubData } = supabaseAdmin.storage.from("avatars").getPublicUrl(filePath);
    const avatarUrl = pubData?.publicUrl;

    if (!avatarUrl) {
      return json({ success: false, message: "Impossible de finaliser l'enregistrement de votre photo." }, 500);
    }

    // Persistance immédiate sur le profil et les publications de l'utilisateur
    await supabaseAdmin
      .from("profiles")
      .update({ avatar_url: avatarUrl, updated_at: new Date().toISOString() })
      .eq("id", user.id);

    await supabaseAdmin
      .from("documents")
      .update({ author_avatar_url: avatarUrl })
      .eq("author_id", user.id);

    return json({
      success: true,
      avatarUrl,
      mimeType: validation.mime,
      sizeBytes: imageBytes.length,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Erreur interne";
    console.error("💥 [upload-avatar] :", message);
    return json({ success: false, message: "Connexion insuffisante ou erreur lors de l'envoi de l'image." }, 500);
  }
});

// Vercel Serverless Function — Métadonnées OpenGraph & Twitter Card dynamiques pour cauzon.ci
// Gère /c/:code et /share/:token :
//  - Robots d'aperçu (WhatsApp, Facebook, X/Twitter, Telegram, LinkedIn, Discord, Slack, iMessage...)
//    → HTML avec og:title, og:description, og:image (couverture du cours) et Twitter Card.
//  - Navigateurs utilisateurs classiques
//    → Redirection HTTP 302 immédiate vers https://app.cauzon.ci/c/:code (ou /share/:token).

const DEFAULT_SUPABASE_URL = 'https://wdipnxewpmhdksrlisix.supabase.co';
const DEFAULT_SUPABASE_ANON_KEY = 'sb_publishable_oD0zi8_KXt6grTq5PX0jiA_hYTJyZQ6';

const SITE_BASE_URL = 'https://cauzon.ci';
const APP_BASE_URL = 'https://app.cauzon.ci';
const FALLBACK_OG_IMAGE = `${SITE_BASE_URL}/assets/og-preview.png`;

const DEFAULT_TITLE = 'cauZon — Bibliothèque universitaire numérique';
const DEFAULT_DESCRIPTION =
  "Découvrez des cours, fiches de révision et annales universitaires sur cauZon, la plateforme dédiée à la réussite étudiante en Côte d'Ivoire.";

const PREVIEW_BOT_REGEX =
  /whatsapp|facebookexternalhit|facebot|meta-externalagent|meta-externalfetcher|twitterbot|telegrambot|linkedinbot|slackbot|discordbot|applebot|googlebot|bingbot|pinterest|embedly|skypeuripreview|viber|signal|vkshare|outbrain|quora|rogerbot|showyoubot|ia_archiver/i;

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function cleanText(value, maxLength = 180) {
  const normalized = String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!normalized) return '';
  if (normalized.length <= maxLength) return normalized;
  return `${normalized.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
}

function sanitizeImageUrl(url) {
  if (typeof url !== 'string') return FALLBACK_OG_IMAGE;
  const trimmed = url.trim();
  if (/^https:\/\//i.test(trimmed)) return trimmed;
  if (/^http:\/\//i.test(trimmed)) return trimmed.replace(/^http:\/\//i, 'https://');
  return FALLBACK_OG_IMAGE;
}

function getQueryParam(req, key) {
  const raw = req.query && req.query[key];
  if (Array.isArray(raw)) return String(raw[0] || '').trim();
  return String(raw || '').trim();
}

async function resolveSharedDocument(token) {
  if (!token) return null;

  const supabaseUrl = (
    process.env.SUPABASE_URL ||
    process.env.EXPO_PUBLIC_SUPABASE_URL ||
    DEFAULT_SUPABASE_URL
  ).replace(/\/+$/, '');

  const supabaseKey =
    process.env.SUPABASE_ANON_KEY ||
    process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ||
    DEFAULT_SUPABASE_ANON_KEY;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);

  try {
    const response = await fetch(`${supabaseUrl}/rest/v1/rpc/resoudre_lien_partage`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: supabaseKey,
        Authorization: `Bearer ${supabaseKey}`,
      },
      body: JSON.stringify({ p_token: token }),
      signal: controller.signal,
    });

    if (!response.ok) return null;
    const payload = await response.json();
    if (payload && payload.success && payload.valid && payload.document) {
      return payload.document;
    }
    return null;
  } catch (_) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function buildDescription(doc) {
  if (!doc) return DEFAULT_DESCRIPTION;

  const explicitDesc = cleanText(doc.description, 175);
  if (explicitDesc) return explicitDesc;

  const parts = [];
  if (doc.categorie) parts.push(cleanText(doc.categorie, 60));
  const pages = Number(doc.nombre_pages);
  if (Number.isFinite(pages) && pages > 0) {
    parts.push(`${pages} page${pages > 1 ? 's' : ''}`);
  }
  if (doc.author_pseudo) {
    parts.push(`par ${cleanText(doc.author_pseudo, 40)}`);
  }

  if (parts.length > 0) {
    return `${parts.join(' · ')} — Consultez ce cours sur cauZon.`;
  }
  return DEFAULT_DESCRIPTION;
}

function renderPreviewHtml({ title, description, imageUrl, imageAlt, canonicalUrl, targetAppUrl, isArticle }) {
  const safeTitle = escapeHtml(title);
  const safeDesc = escapeHtml(description);
  const safeImage = escapeHtml(imageUrl);
  const safeImageAlt = escapeHtml(imageAlt);
  const safeCanonical = escapeHtml(canonicalUrl);
  const safeTarget = escapeHtml(targetAppUrl);
  const ogType = isArticle ? 'article' : 'website';

  return `<!DOCTYPE html>
<html lang="fr">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeTitle}</title>
  <meta name="description" content="${safeDesc}" />
  <meta name="theme-color" content="#6B1124" />
  <link rel="canonical" href="${safeCanonical}" />

  <meta property="og:type" content="${ogType}" />
  <meta property="og:site_name" content="cauZon" />
  <meta property="og:locale" content="fr_FR" />
  <meta property="og:url" content="${safeCanonical}" />
  <meta property="og:title" content="${safeTitle}" />
  <meta property="og:description" content="${safeDesc}" />
  <meta property="og:image" content="${safeImage}" />
  <meta property="og:image:secure_url" content="${safeImage}" />
  <meta property="og:image:alt" content="${safeImageAlt}" />

  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${safeTitle}" />
  <meta name="twitter:description" content="${safeDesc}" />
  <meta name="twitter:image" content="${safeImage}" />
  <meta name="twitter:image:alt" content="${safeImageAlt}" />

  <style>
    body {
      margin: 0;
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px;
      background-color: #FAF6EB;
      color: #2B1218;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }
    .card {
      max-width: 460px;
      width: 100%;
      background: #FFFFFF;
      border: 1px solid rgba(107, 17, 36, 0.14);
      border-radius: 20px;
      overflow: hidden;
      box-shadow: 0 12px 32px rgba(107, 17, 36, 0.10);
    }
    .cover {
      width: 100%;
      max-height: 260px;
      object-fit: cover;
      display: block;
      background: #6B1124;
    }
    .body {
      padding: 22px;
    }
    .badge {
      display: inline-block;
      padding: 4px 10px;
      border-radius: 999px;
      background: rgba(107, 17, 36, 0.10);
      color: #6B1124;
      font-size: 12px;
      font-weight: 700;
      margin-bottom: 10px;
    }
    h1 {
      margin: 0 0 10px 0;
      font-size: 20px;
      line-height: 1.3;
      color: #6B1124;
    }
    p {
      margin: 0 0 18px 0;
      font-size: 14px;
      line-height: 1.5;
      color: #4A353A;
    }
    .cta {
      display: inline-block;
      padding: 12px 18px;
      border-radius: 12px;
      background: #6B1124;
      color: #FAF6EB;
      text-decoration: none;
      font-weight: 700;
      font-size: 14px;
    }
  </style>
</head>
<body>
  <main class="card">
    <img class="cover" src="${safeImage}" alt="${safeImageAlt}" />
    <div class="body">
      <span class="badge">cauZon · Bibliothèque numérique</span>
      <h1>${safeTitle}</h1>
      <p>${safeDesc}</p>
      <a class="cta" href="${safeTarget}">Ouvrir sur cauZon</a>
    </div>
  </main>
</body>
</html>`;
}

module.exports = async function handler(req, res) {
  const code = getQueryParam(req, 'code');
  const legacyToken = getQueryParam(req, 'token');
  const lookupToken = code || legacyToken;

  const targetAppUrl = code
    ? `${APP_BASE_URL}/c/${encodeURIComponent(code)}`
    : legacyToken
      ? `${APP_BASE_URL}/share/${encodeURIComponent(legacyToken)}`
      : `${APP_BASE_URL}/`;

  const userAgent = String((req.headers && req.headers['user-agent']) || '');
  const forcePreview = getQueryParam(req, 'preview') === '1';
  const isPreviewBot = PREVIEW_BOT_REGEX.test(userAgent);

  // Navigateurs classiques : redirection immédiate vers l'application cauZon
  if (!isPreviewBot && !forcePreview) {
    res.statusCode = 302;
    res.setHeader('Location', targetAppUrl);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Vary', 'User-Agent');
    res.end();
    return;
  }

  const doc = await resolveSharedDocument(lookupToken);
  const docTitle = doc && doc.titre ? cleanText(doc.titre, 95) : '';
  const title = docTitle ? `${docTitle} — cauZon` : DEFAULT_TITLE;
  const description = buildDescription(doc);
  const imageUrl = doc ? sanitizeImageUrl(doc.cover_url) : FALLBACK_OG_IMAGE;
  const imageAlt = docTitle ? `Couverture du document ${docTitle} sur cauZon` : 'cauZon — Bibliothèque universitaire';
  const canonicalUrl = code
    ? `${SITE_BASE_URL}/c/${encodeURIComponent(code)}`
    : `${SITE_BASE_URL}/`;

  const html = renderPreviewHtml({
    title,
    description,
    imageUrl,
    imageAlt,
    canonicalUrl,
    targetAppUrl,
    isArticle: Boolean(doc),
  });

  res.statusCode = 200;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'public, s-maxage=300, stale-while-revalidate=600');
  res.setHeader('Vary', 'User-Agent');
  res.end(html);
};

// ==============================================================================
// Vercel Serverless Function — Aperçu OpenGraph / Twitter Card riche & sécurisé
// pour app.cauzon.ci & cauzon.ci (`/c/:code` et `/share/:token`)
//
// Fonctionnalités :
//  1. Validation stricte regex des codes/tokens + anti-scanners + rate-limit léger
//     tout en laissant passer 100 % des utilisateurs et crawlers sociaux (WhatsApp, etc.)
//  2. Aperçu riche personnalisé : couverture du document (ou 1er document en sélection
//     multiple `?n=N`), description courte ciblée, lien court et logo officiel cauZon
//  3. Respect strict de l'invalidation des liens (`no-store` sur lien révoqué/expiré
//     + redirection automatique 302 vers le catalogue pour un navigateur humain)
// ==============================================================================

const DEFAULT_SUPABASE_URL = 'https://wdipnxewpmhdksrlisix.supabase.co';
const DEFAULT_SUPABASE_ANON_KEY = 'sb_publishable_oD0zi8_KXt6grTq5PX0jiA_hYTJyZQ6';

const SITE_BASE_URL = 'https://cauzon.ci';
const APP_BASE_URL = 'https://app.cauzon.ci';
const LOGO_URL = `${APP_BASE_URL}/icon-512.png`;
const FALLBACK_SITE_OG_IMAGE = `${SITE_BASE_URL}/assets/og-preview.png`;
const FALLBACK_APP_OG_IMAGE = `${APP_BASE_URL}/og-preview.png`;

const DEFAULT_TITLE = 'cauZon — Bibliothèque universitaire numérique';
const DEFAULT_DESCRIPTION =
  "Découvrez des cours, fiches de révision et annales universitaires sur cauZon, la plateforme dédiée à la réussite étudiante en Côte d'Ivoire.";

const CODE_REGEX = /^[A-Za-z0-9]{4,12}$/;
const TOKEN_REGEX = /^[A-Za-z0-9_-]{6,128}$/;

// Liste blanche explicite des crawlers d'aperçu messagerie / réseaux / moteurs légitimes
const SOCIAL_BOT_REGEX =
  /WhatsApp|facebookexternalhit|Facebot|Meta-External|Twitterbot|TelegramBot|LinkedInBot|Slackbot|Discordbot|Applebot|Googlebot|Bingbot|Pinterest|Embedly|SkypeUriPreview|Viber|Signal|VKShare/i;

// Scanners / aspirateurs malveillants bloqués immédiatement
const MALICIOUS_BOT_REGEX =
  /sqlmap|nikto|nmap|masscan|zgrab|scrapy|httrack|acunetix|nuclei|wpscan|dirbuster|gobuster|wfuzz|havij|netsparker/i;

// Rate-limiter mémoire léger par IP (complémentaire au Vercel WAF)
const RATE_WINDOW_MS = 60 * 1000;
const RATE_MAX_REQUESTS = 60;
const ipHits = new Map();

function checkRateLimit(req, isSocialBot) {
  if (isSocialBot) return true;
  const xff = String(req.headers['x-forwarded-for'] || '');
  const ip = (xff.split(',')[0] || req.socket?.remoteAddress || 'unknown').trim();
  const now = Date.now();
  const entry = ipHits.get(ip);

  if (!entry || now - entry.windowStart > RATE_WINDOW_MS) {
    ipHits.set(ip, { windowStart: now, count: 1 });
    // Purge douce pour éviter toute croissance mémoire
    if (ipHits.size > 500) {
      for (const [k, v] of ipHits.entries()) {
        if (now - v.windowStart > RATE_WINDOW_MS) ipHits.delete(k);
      }
    }
    return true;
  }

  entry.count += 1;
  return entry.count <= RATE_MAX_REQUESTS;
}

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

function sanitizeImageUrl(url, fallbackImage) {
  if (typeof url !== 'string') return fallbackImage;
  const trimmed = url.trim();
  if (/^https:\/\//i.test(trimmed)) return trimmed;
  if (/^http:\/\//i.test(trimmed)) return trimmed.replace(/^http:\/\//i, 'https://');
  return fallbackImage;
}

function guessImageMime(url) {
  const lower = String(url || '').toLowerCase();
  if (lower.includes('.webp')) return 'image/webp';
  if (lower.includes('.jpg') || lower.includes('.jpeg')) return 'image/jpeg';
  return 'image/png';
}

function getQueryParam(req, key) {
  const raw = req.query && req.query[key];
  if (Array.isArray(raw)) return String(raw[0] || '').trim();
  return String(raw || '').trim();
}

// Cache mémoire d'instance ultra-court (15 s) pour absorber instantanément
// la rafale pré-réchauffage -> WhatsApp -> Facebook sans compromettre l'invalidation des liens.
const DOC_CACHE_TTL_MS = 15 * 1000;
const docHotCache = new Map();

// Cache court (5 min) de vérification d'accessibilité des couvertures publiques
const COVER_PROBE_TTL_MS = 5 * 60 * 1000;
const coverProbeCache = new Map();

async function verifyCoverReachable(url, fallbackImage) {
  if (!url || url === fallbackImage) return fallbackImage;
  const now = Date.now();
  const cached = coverProbeCache.get(url);
  if (cached && now - cached.ts < COVER_PROBE_TTL_MS) {
    return cached.ok ? url : fallbackImage;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 900);
  try {
    const res = await fetch(url, { method: 'HEAD', redirect: 'follow', signal: controller.signal });
    const ct = String(res.headers.get('content-type') || '').toLowerCase();
    const ok = res.ok && (!ct || ct.startsWith('image/'));
    coverProbeCache.set(url, { ok, ts: now });
    if (coverProbeCache.size > 300) {
      const firstKey = coverProbeCache.keys().next().value;
      if (firstKey) coverProbeCache.delete(firstKey);
    }
    return ok ? url : fallbackImage;
  } catch (_) {
    // En cas de timeout réseau ponctuel sur la sonde, conserver l'URL publique HTTPS telle quelle
    return url;
  } finally {
    clearTimeout(timer);
  }
}

async function resolveSharedDocument(token, bypassHotCache = false) {
  if (!token) return null;

  const now = Date.now();
  if (!bypassHotCache) {
    const cached = docHotCache.get(token);
    if (cached && now - cached.ts < DOC_CACHE_TTL_MS) {
      return cached.doc;
    }
  }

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
  const timer = setTimeout(() => controller.abort(), 2800);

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
      docHotCache.set(token, { doc: payload.document, ts: now });
      if (docHotCache.size > 250) {
        const firstKey = docHotCache.keys().next().value;
        if (firstKey) docHotCache.delete(firstKey);
      }
      return payload.document;
    }
    // Lien révoqué / expiré : purger immédiatement du cache chaud
    docHotCache.delete(token);
    return null;
  } catch (_) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function buildDescription(doc, batchCount) {
  if (!doc) return DEFAULT_DESCRIPTION;

  const metaParts = [];
  if (doc.categorie) metaParts.push(cleanText(doc.categorie, 45));
  const pages = Number(doc.nombre_pages);
  if (Number.isFinite(pages) && pages > 0) {
    metaParts.push(`${pages} p.`);
  }
  if (doc.author_pseudo) {
    metaParts.push(`par ${cleanText(doc.author_pseudo, 32)}`);
  }
  const metaPrefix = metaParts.length > 0 ? `${metaParts.join(' · ')} — ` : '';
  const explicitDesc = cleanText(doc.description, 130);

  if (batchCount > 1) {
    const suite = explicitDesc || 'Consultez cette sélection de ressources sur cauZon.';
    return cleanText(`Sélection de ${batchCount} documents cauZon (${metaPrefix}${suite})`, 190);
  }

  if (explicitDesc) {
    return cleanText(`${metaPrefix}${explicitDesc}`, 190);
  }

  if (metaPrefix) {
    return cleanText(`${metaPrefix}Consultez l'aperçu gratuit sur cauZon.`, 180);
  }
  return DEFAULT_DESCRIPTION;
}

module.exports = async function handler(req, res) {
  const userAgent = String(req.headers['user-agent'] || '');
  const isSocialBot = SOCIAL_BOT_REGEX.test(userAgent);

  // 1. Blocage immédiat des scanners malveillants (jamais les bots sociaux)
  if (!isSocialBot && MALICIOUS_BOT_REGEX.test(userAgent)) {
    res.statusCode = 403;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.end('Forbidden');
    return;
  }

  // 2. Rate-limit anti-énumération par IP
  if (!checkRateLimit(req, isSocialBot)) {
    res.statusCode = 429;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Retry-After', '60');
    res.setHeader('Cache-Control', 'no-store');
    res.end('Too Many Requests');
    return;
  }

  const rawCode = getQueryParam(req, 'code');
  const rawLegacyToken = getQueryParam(req, 'token');
  const fromSite = getQueryParam(req, 'from') === 'site';
  const forcePreview = getQueryParam(req, 'preview') === '1';
  const rawBatch = parseInt(getQueryParam(req, 'n') || '1', 10);
  const batchCount = Number.isFinite(rawBatch) && rawBatch > 1 ? Math.min(rawBatch, 50) : 1;

  const code = CODE_REGEX.test(rawCode) ? rawCode : '';
  const legacyToken = TOKEN_REGEX.test(rawLegacyToken) ? rawLegacyToken : '';
  const lookupToken = code || legacyToken;
  const fallbackImage = fromSite ? FALLBACK_SITE_OG_IMAGE : FALLBACK_APP_OG_IMAGE;

  const isWarmRequest = String(req.headers['x-cauzon-warm'] || '') === '1';
  const doc = lookupToken ? await resolveSharedDocument(lookupToken, isWarmRequest) : null;

  // 3. Lien expiré, remplacé par un nouveau partage ou invalide :
  //    - Navigateur humain : redirection directe 302 vers le catalogue cauZon
  //    - Crawler social / pré-réchauffage : réponse générique catalogue + `Cache-Control: no-store`
  if (!doc && !isSocialBot && !forcePreview && !isWarmRequest) {
    res.statusCode = 302;
    res.setHeader('Location', `${APP_BASE_URL}/`);
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.end();
    return;
  }

  const targetAppUrl = doc
    ? code
      ? `${APP_BASE_URL}/c/${encodeURIComponent(code)}`
      : `${APP_BASE_URL}/share/${encodeURIComponent(legacyToken)}`
    : `${APP_BASE_URL}/`;

  const docTitle = doc && doc.titre ? cleanText(doc.titre, 90) : '';
  const title = docTitle
    ? batchCount > 1
      ? `Sélection (${batchCount} cours) · ${docTitle} — cauZon`
      : `${docTitle} — cauZon`
    : DEFAULT_TITLE;
  const description = buildDescription(doc, batchCount);
  const rawCoverUrl = doc ? sanitizeImageUrl(doc.cover_url, fallbackImage) : fallbackImage;
  const imageUrl = await verifyCoverReachable(rawCoverUrl, fallbackImage);
  const isFallbackBanner = imageUrl === fallbackImage;
  const imageMime = guessImageMime(imageUrl);
  const imageAlt = docTitle
    ? `Couverture de ${docTitle} sur cauZon`
    : 'cauZon — Bibliothèque universitaire';

  const canonicalUrl = doc && code
    ? `${SITE_BASE_URL}/c/${encodeURIComponent(code)}${batchCount > 1 ? `?n=${batchCount}` : ''}`
    : doc && legacyToken
      ? `${SITE_BASE_URL}/share/${encodeURIComponent(legacyToken)}`
      : fromSite
        ? `${SITE_BASE_URL}/`
        : `${APP_BASE_URL}/`;

  const safeTitle = escapeHtml(title);
  const safeDesc = escapeHtml(description);
  const safeImage = escapeHtml(imageUrl);
  const safeImageMime = escapeHtml(imageMime);
  const safeImageAlt = escapeHtml(imageAlt);
  const safeLogo = escapeHtml(LOGO_URL);
  const safeCanonical = escapeHtml(canonicalUrl);
  const safeTarget = escapeHtml(targetAppUrl);
  const ogType = doc ? 'article' : 'website';

  const badgeText = doc
    ? batchCount > 1
      ? `cauZon · Sélection de ${batchCount} cours`
      : doc.categorie
        ? `cauZon · ${cleanText(doc.categorie, 40)}`
        : 'cauZon · Cours numérique'
    : 'cauZon · Bibliothèque numérique';

  const html = `<!DOCTYPE html>
<html lang="fr">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeTitle}</title>
  <meta name="description" content="${safeDesc}" />
  <meta name="theme-color" content="#6B1124" />
  <link rel="canonical" href="${safeCanonical}" />
  <link rel="icon" type="image/png" href="${safeLogo}" />
  <link rel="apple-touch-icon" href="${safeLogo}" />

  <meta property="og:type" content="${ogType}" />
  <meta property="og:site_name" content="cauZon" />
  <meta property="og:locale" content="fr_FR" />
  <meta property="og:url" content="${safeCanonical}" />
  <meta property="og:title" content="${safeTitle}" />
  <meta property="og:description" content="${safeDesc}" />
  <meta property="og:logo" content="${safeLogo}" />
  <meta property="og:image" content="${safeImage}" />
  <meta property="og:image:url" content="${safeImage}" />
  <meta property="og:image:secure_url" content="${safeImage}" />
  <meta property="og:image:type" content="${safeImageMime}" />
  ${isFallbackBanner ? '<meta property="og:image:width" content="1200" />\n  <meta property="og:image:height" content="630" />' : ''}
  <meta property="og:image:alt" content="${safeImageAlt}" />
  <meta itemprop="image" content="${safeImage}" />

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
      border-radius: 22px;
      overflow: hidden;
      box-shadow: 0 12px 32px rgba(107, 17, 36, 0.12);
    }
    .cover-wrap {
      position: relative;
      background: #6B1124;
    }
    .cover {
      width: 100%;
      max-height: 260px;
      object-fit: cover;
      display: block;
    }
    .brand-pill {
      position: absolute;
      top: 12px;
      left: 12px;
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 6px 11px 6px 6px;
      border-radius: 999px;
      background: rgba(61, 6, 19, 0.88);
      color: #FAF6EB;
      font-size: 12px;
      font-weight: 800;
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.25);
    }
    .brand-pill img {
      width: 22px;
      height: 22px;
      border-radius: 6px;
      object-fit: cover;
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
    <div class="cover-wrap">
      <img class="cover" src="${safeImage}" alt="${safeImageAlt}" />
      <div class="brand-pill">
        <img src="${safeLogo}" alt="Logo cauZon" />
        <span>cauZon</span>
      </div>
    </div>
    <div class="body">
      <span class="badge">${escapeHtml(badgeText)}</span>
      <h1>${safeTitle}</h1>
      <p>${safeDesc}</p>
      <a class="cta" href="${safeTarget}">Ouvrir sur cauZon</a>
    </div>
  </main>
</body>
</html>`;

  res.statusCode = 200;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader(
    'Cache-Control',
    doc
      ? 'public, max-age=0, s-maxage=60, stale-while-revalidate=180'
      : 'no-store, no-cache, must-revalidate'
  );
  // Réponse ultra-rapide sur requête HEAD (sonde Facebook / WhatsApp)
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  // Pas de `Vary: User-Agent` sur lien valide : permet au pré-réchauffage de remplir
  // le cache Edge Vercel pour toutes les versions de WhatsApp / Telegram / Facebook.
  res.end(html);
};

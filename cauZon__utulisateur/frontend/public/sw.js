/**
 * ==============================================================================
 * 🚀 cauZon — Service Worker PWA (App Shell Rapide, Versionné & Étanchéité Stricte)
 * Fichier : public/sw.js
 *
 * Règles d'architecture :
 *  1. JAMAIS de mise en cache des API Supabase (*.supabase.co), des fonctions (/api/)
 *     ni des PDF privés Cloudflare R2 (*.r2.cloudflarestorage.com) :
 *     -> Le stockage hors-ligne des PDF est exclusivement géré par IndexedDB
 *        cloisonné par `userId` (`gestionnaireCachePdf.ts`), zéro fuite inter-comptes.
 *  2. Purge automatique de tous les anciens caches (y compris `cauzon-pdf-documents-v1`)
 *     à chaque nouveau déploiement via le tag de version injecté au build.
 *  3. Navigation HTML en Network-First (timeout 4s) pour des mises à jour immédiates
 *     et un démarrage instantané hors-ligne (Bibliothèque accessible sans réseau).
 *  4. Assets statiques hashés (/_expo/, /assets/, polices, icônes, couvertures R2 publiques)
 *     en Cache-First / Stale-While-Revalidate pour une fluidité identique à l'APK.
 * ==============================================================================
 */

const CACHE_SHELL_NAME = '__CAUZON_SW_VERSION__';
const CACHE_COVERS_NAME = 'cauzon-public-covers-v1';
const PUBLIC_R2_COVERS_HOST = 'pub-921156881e4c40c69c49e96f83c127a4.r2.dev';

const ASSETS_APP_SHELL = [
  '/',
  '/index.html',
  '/manifest.json',
  '/assets/fonts/Ionicons.ttf',
  '/assets/icon-192.png',
  '/assets/icon-512.png',
  '/assets/apple-touch-icon.png',
  '/favicon.png',
];

// ─── 1. Installation : pré-cache minimal de l'App Shell ───────────────────────
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_SHELL_NAME).then(async (cache) => {
      await Promise.allSettled(
        ASSETS_APP_SHELL.map((url) =>
          cache.add(new Request(url, { cache: 'reload' })).catch(() => {})
        )
      );
    })
  );
  self.skipWaiting();
});

// ─── 2. Activation : purge stricte des anciens caches (et de l'ancien cache PDF SW) ─
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.map((key) => {
          if (key !== CACHE_SHELL_NAME && key !== CACHE_COVERS_NAME) {
            return caches.delete(key);
          }
          return Promise.resolve();
        })
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

// ─── 3. Routage réseau strict ─────────────────────────────────────────────────
self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  let url;
  try {
    url = new URL(request.url);
  } catch (_) {
    return;
  }

  if (!url.protocol.startsWith('http')) return;

  // 🚫 A. INTERDICTION ABSOLUE de cacher Supabase, R2 privé, API serverless ou PDFs
  const isForbiddenForSwCache =
    url.hostname.endsWith('.supabase.co') ||
    url.hostname.includes('r2.cloudflarestorage.com') ||
    url.pathname.startsWith('/api/') ||
    url.pathname.includes('/storage/v1/object/') ||
    url.pathname.includes('/functions/v1/') ||
    url.pathname.includes('/rest/v1/') ||
    url.pathname.includes('/auth/v1/') ||
    url.pathname.endsWith('.pdf') ||
    url.searchParams.has('response-content-type') ||
    (request.headers.get('accept') || '').includes('application/pdf');

  if (isForbiddenForSwCache) {
    // Laisser passer directement au réseau (zéro interception, zéro cache partagé)
    return;
  }

  // 🖼️ B. Couvertures publiques R2 (immutable, sans données privées) : Cache-First résilient
  const isPublicR2Cover =
    (url.hostname === PUBLIC_R2_COVERS_HOST || url.hostname.endsWith('.r2.dev')) &&
    url.pathname.startsWith('/covers/');
  if (isPublicR2Cover) {
    event.respondWith(
      caches.open(CACHE_COVERS_NAME).then(async (cache) => {
        const cached = await cache.match(request);
        if (cached) return cached;
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 9000);
        try {
          const response = await fetch(request, { signal: controller.signal });
          clearTimeout(timeoutId);
          if (response && response.ok) {
            cache.put(request, response.clone()).catch(() => {});
          }
          return response;
        } catch (_) {
          clearTimeout(timeoutId);
          return Response.error();
        }
      })
    );
    return;
  }

  // 🌐 C. Navigation SPA (HTML) : Network-First (timeout 4 s), fallback App Shell hors-ligne
  if (request.mode === 'navigate') {
    event.respondWith(
      (async () => {
        const shellCache = await caches.open(CACHE_SHELL_NAME);
        const isRootShellPath = url.pathname === '/' || url.pathname === '/index.html';

        try {
          const controller = new AbortController();
          const timeoutId = setTimeout(() => controller.abort(), 4000);
          const networkResponse = await fetch(request, {
            cache: 'no-cache',
            signal: controller.signal,
          });
          clearTimeout(timeoutId);

          if (networkResponse && networkResponse.ok) {
            // Ne mettre à jour `/index.html` qu'à partir de la racine (jamais depuis /c/ ou /share/)
            if (isRootShellPath) {
              shellCache.put('/index.html', networkResponse.clone()).catch(() => {});
            }
            return networkResponse;
          }
        } catch (_) {}

        const cachedShell =
          (await shellCache.match('/index.html')) ||
          (await shellCache.match('/'));
        if (cachedShell) return cachedShell;

        try {
          return await fetch(request);
        } catch (_) {
          return new Response(
            '<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>cauZon — Hors-ligne</title></head><body style="font-family:system-ui,sans-serif;background:#FAF6EB;color:#6B1124;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:24px;text-align:center;"><div><h2>cauZon est temporairement hors-ligne</h2><p>Vérifiez votre connexion puis rechargez la page.</p></div></body></html>',
            { headers: { 'Content-Type': 'text/html; charset=utf-8' } }
          );
        }
      })()
    );
    return;
  }

  // ⚡ D. Assets statiques même origine (bundles /_expo/, /assets/, polices, wasm, images)
  const isSameOrigin = url.origin === self.location.origin;
  const isHashedBundle = isSameOrigin && url.pathname.startsWith('/_expo/');
  const isStaticAsset =
    isSameOrigin &&
    (url.pathname.startsWith('/assets/') ||
      url.pathname.endsWith('.js') ||
      url.pathname.endsWith('.css') ||
      url.pathname.endsWith('.woff2') ||
      url.pathname.endsWith('.woff') ||
      url.pathname.endsWith('.ttf') ||
      url.pathname.endsWith('.png') ||
      url.pathname.endsWith('.jpg') ||
      url.pathname.endsWith('.jpeg') ||
      url.pathname.endsWith('.webp') ||
      url.pathname.endsWith('.svg') ||
      url.pathname.endsWith('.wasm') ||
      url.pathname === '/manifest.json');

  if (isHashedBundle) {
    // Bundles hashés immuables : Cache-First pour démarrage instantané
    event.respondWith(
      caches.open(CACHE_SHELL_NAME).then(async (cache) => {
        const cached = await cache.match(request);
        if (cached) return cached;
        const response = await fetch(request);
        if (response && response.ok) {
          cache.put(request, response.clone()).catch(() => {});
        }
        return response;
      })
    );
    return;
  }

  if (isStaticAsset && url.pathname !== '/sw.js') {
    // Autres assets statiques locaux : Stale-While-Revalidate
    event.respondWith(
      caches.open(CACHE_SHELL_NAME).then(async (cache) => {
        const cached = await cache.match(request);
        const networkPromise = fetch(request)
          .then((networkResponse) => {
            if (networkResponse && networkResponse.ok) {
              cache.put(request, networkResponse.clone()).catch(() => {});
            }
            return networkResponse;
          })
          .catch(() => cached);
        return cached || networkPromise;
      })
    );
  }
});

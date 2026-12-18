// ==============================================================================
// 🛠️ CauZon — Post-Export Script pour le Web (Parité PWA / APK)
// Fichier : scripts/post-export-web.js
//
// 1. Copie Ionicons.ttf en asset statique immuable (`/assets/fonts/Ionicons.ttf`)
//    avec `<link rel="preload">` (fini l'injection Base64 de 507 Ko dans index.html)
// 2. Diffère `pdf.min.js` et `/pdf-lib.min.js` (`defer`) pour un démarrage rapide en 3G/4G
// 3. Injecte des styles tactiles propres sans `!important` sur `transform` (zéro conflit Animated.View)
// 4. Versionne automatiquement `dist/sw.js` à chaque build pour purger les vieux caches
// 5. Copie manifest, icônes, SEO, PDFium WASM et vercel.json dans dist/
// ==============================================================================

const fs = require('fs');
const path = require('path');

const rootDir = path.resolve(__dirname, '..');
const distDir = path.join(rootDir, 'dist');
const distAssetsDir = path.join(distDir, 'assets');
const distFontsDir = path.join(distAssetsDir, 'fonts');
const htmlFile = path.join(distDir, 'index.html');
const buildStamp = Date.now().toString(36);
const swCacheVersion = `cauzon-shell-${buildStamp}`;

console.log(`🚀 [CauZon Post-Export Web] Début du post-traitement (version ${swCacheVersion})...`);

if (!fs.existsSync(distAssetsDir)) {
  fs.mkdirSync(distAssetsDir, { recursive: true });
}
if (!fs.existsSync(distFontsDir)) {
  fs.mkdirSync(distFontsDir, { recursive: true });
}

// ────────────────────────────────────────────────────────────────────────────
// 1. Copie statique de la police Ionicons.ttf (mise en cache immutable 1 an)
//    + Injection propre dans dist/index.html (HTML léger < 15 Ko)
// ────────────────────────────────────────────────────────────────────────────
if (fs.existsSync(htmlFile)) {
  let html = fs.readFileSync(htmlFile, 'utf8');

  const fontsDir = path.join(
    rootDir,
    'node_modules/@expo/vector-icons/build/vendor/react-native-vector-icons/Fonts'
  );

  let fontFaceStyle = '';

  if (fs.existsSync(fontsDir)) {
    const ioniconsFile = fs
      .readdirSync(fontsDir)
      .find(f => f.startsWith('Ionicons') && f.endsWith('.ttf'));

    if (ioniconsFile) {
      const ttfPath = path.join(fontsDir, ioniconsFile);
      const destTtfPath = path.join(distFontsDir, 'Ionicons.ttf');
      fs.copyFileSync(ttfPath, destTtfPath);
      const sizeKo = Math.round(fs.statSync(destTtfPath).size / 1024);

      fontFaceStyle =
        `<link rel="preload" href="/assets/fonts/Ionicons.ttf" as="font" type="font/ttf" crossorigin>` +
        `<style id="cauzon-vector-icons-web-fonts">` +
        `@font-face{` +
        `font-family:'Ionicons';` +
        `src:url('/assets/fonts/Ionicons.ttf') format('truetype');` +
        `font-display:swap;` +
        `}` +
        `</style>`;

      console.log(`✅ Police Ionicons copiée en asset statique : /assets/fonts/Ionicons.ttf (${sizeKo} Ko, zéro bloat Base64 dans index.html)`);
    } else {
      console.warn('⚠️ Aucun fichier Ionicons*.ttf trouvé dans', fontsDir);
    }
  } else {
    console.warn('⚠️ Dossier Fonts introuvable :', fontsDir);
  }

  // Suppression d'éventuels blocs résiduels avant ré-injection
  html = html.replace(/<link rel="preload" href="\/assets\/fonts\/Ionicons\.ttf"[^>]*>/i, '');
  html = html.replace(/<style id="cauzon-vector-icons-web-fonts">[\s\S]*?<\/style>/i, '');
  html = html.replace(/<style id="cauzon-scroll-fix">[\s\S]*?<\/style>/i, '');

  // Déblocage propre du scroll vertical tactile sur iOS Safari, Chrome Android & Desktop
  html = html.replace(
    /body\s*\{\s*overflow:\s*hidden;\s*\}/i,
    'body { overflow-y: auto !important; -webkit-overflow-scrolling: touch !important; }'
  );

  // Styles tactiles propres : PAS de `transform: scale(...) !important` ni `transition: ... !important`
  // pour laisser React Native Animated / Pressable animer avec la même fluidité que sur APK.
  const scrollFixStyle = `<style id="cauzon-scroll-fix">` +
    `:root {` +
    ` --cauzon-duree-btn: 140ms;` +
    ` --cauzon-duree-carte: 180ms;` +
    ` --cauzon-duree-page: 260ms;` +
    ` --cauzon-courbe-naturelle: cubic-bezier(0.22, 1, 0.36, 1);` +
    ` --cauzon-kb-inset: 0px;` +
    `}` +
    `html, body {` +
    ` height: 100% !important;` +
    ` width: 100% !important;` +
    ` margin: 0 !important;` +
    ` padding: 0 !important;` +
    ` overflow-y: auto !important;` +
    ` touch-action: auto !important;` +
    ` -webkit-overflow-scrolling: touch !important;` +
    ` -webkit-user-select: none !important;` +
    ` -moz-user-select: none !important;` +
    ` -ms-user-select: none !important;` +
    ` user-select: none !important;` +
    ` -webkit-touch-callout: none !important;` +
    ` overscroll-behavior-y: none !important;` +
    `}` +
    `input, textarea {` +
    ` -webkit-user-select: text !important;` +
    ` user-select: text !important;` +
    ` -webkit-touch-callout: default !important;` +
    `}` +
    `#root {` +
    ` display: flex !important;` +
    ` flex-direction: column !important;` +
    ` flex: 1 1 auto !important;` +
    ` width: 100% !important;` +
    ` height: 100% !important;` +
    ` min-height: 100% !important;` +
    ` position: relative !important;` +
    ` overflow-y: auto !important;` +
    ` touch-action: auto !important;` +
    ` -webkit-overflow-scrolling: touch !important;` +
    ` overscroll-behavior-y: none !important;` +
    `}` +
    `/* Empêcher React Native Web de bloquer le défilement mobile */` +
    `div[style*="touch-action: none"] {` +
    ` touch-action: pan-y !important;` +
    `}` +
    `/* Micro-interactions tactiles PWA : suppression du délai 300ms + retour franc sans conflit transform */` +
    `button, [role="button"], a, [tabindex="0"] {` +
    ` touch-action: manipulation !important;` +
    ` -webkit-tap-highlight-color: transparent !important;` +
    ` -webkit-touch-callout: none !important;` +
    ` cursor: pointer;` +
    ` transition: opacity 85ms ease-out, filter 85ms ease-out;` +
    `}` +
    `button:not(:disabled):active, [role="button"]:not([aria-disabled="true"]):active {` +
    ` opacity: 0.84;` +
    ` filter: brightness(0.94);` +
    `}` +
    `@media (hover: hover) {` +
    ` button:not(:disabled):hover, [role="button"]:not([aria-disabled="true"]):hover {` +
    `  filter: brightness(1.03);` +
    ` }` +
    `}` +
    `button:disabled, [role="button"][aria-disabled="true"] {` +
    ` cursor: default;` +
    `}` +
    `/* Stabilité absolue de la barre de navigation inférieure (zéro saut / clignotement) */` +
    `div[style*="borderTopWidth"][style*="bottom: 0"],` +
    `div[style*="border-top-width"][style*="bottom: 0px"],` +
    `nav[role="navigation"] {` +
    ` position: fixed !important;` +
    ` bottom: 0 !important;` +
    ` left: 0 !important;` +
    ` right: 0 !important;` +
    ` z-index: 9999 !important;` +
    ` transform: translateZ(0) !important;` +
    ` -webkit-transform: translateZ(0) !important;` +
    ` will-change: transform !important;` +
    ` backface-visibility: hidden !important;` +
    ` -webkit-backface-visibility: hidden !important;` +
    ` contain: layout paint !important;` +
    `}` +
    `/* Masquage fluide de la barre de navigation fixe quand le clavier virtuel PWA est ouvert */` +
    `body.cauzon-kb-open nav[role="navigation"] {` +
    ` opacity: 0 !important;` +
    ` pointer-events: none !important;` +
    ` transform: translateY(100%) !important;` +
    ` -webkit-transform: translateY(100%) !important;` +
    `}` +
    `/* Accessibilité & Performance : respect strict de prefers-reduced-motion */` +
    `@media (prefers-reduced-motion: reduce) {` +
    ` *, *::before, *::after {` +
    `  animation-duration: 0.001ms !important;` +
    `  animation-iteration-count: 1 !important;` +
    `  transition-duration: 0.001ms !important;` +
    `  scroll-behavior: auto !important;` +
    ` }` +
    `}` +
    `/* Défilement vertical strict & respect du ratio A4 sans compression */` +
    `.cauzon-pdf-scroll-container {` +
    ` display: block !important;` +
    ` width: 100% !important;` +
    ` height: 100% !important;` +
    ` overflow-y: scroll !important;` +
    ` overflow-x: auto !important;` +
    ` -webkit-overflow-scrolling: touch !important;` +
    ` touch-action: pan-x pan-y pinch-zoom !important;` +
    ` padding-bottom: 120px !important;` +
    ` overscroll-behavior-y: contain !important;` +
    ` box-sizing: border-box !important;` +
    `}` +
    `.cauzon-page-wrapper {` +
    ` display: block !important;` +
    ` width: 100% !important;` +
    ` max-width: 800px !important;` +
    ` margin: 0 auto 16px auto !important;` +
    ` flex-shrink: 0 !important;` +
    ` box-sizing: border-box !important;` +
    ` position: relative !important;` +
    `}` +
    `.cauzon-page-wrapper canvas {` +
    ` display: block !important;` +
    ` width: 100% !important;` +
    ` height: auto !important;` +
    ` flex-shrink: 0 !important;` +
    `}` +
    `/* Sécurité DRM cauZon : Blocage copie et téléchargement */` +
    `.cauzon-mobile-scroll-container, .cauzon-pdf-scroll-container, .cauzon-page-wrapper, canvas {` +
    ` -webkit-touch-callout: none !important;` +
    ` -webkit-user-select: none !important;` +
    ` -moz-user-select: none !important;` +
    ` -ms-user-select: none !important;` +
    ` user-select: none !important;` +
    ` -webkit-user-drag: none !important;` +
    `}` +
    `@media print {` +
    ` html, body, #root {` +
    `  display: none !important;` +
    `  visibility: hidden !important;` +
    ` }` +
    `}` +
    `</style>`;

  // ────────────────────────────────────────────────────────────────────────────
  // Injection Pack Référencement & SEO Google, Open Graph, Schema.org et PWA
  // ────────────────────────────────────────────────────────────────────────────
  html = html.replace(/<html(\s[^>]*)?>/i, '<html lang="fr">');

  html = html.replace(/<title>[\s\S]*?<\/title>/i, '');
  html = html.replace(/<meta\s+name=["']description["'][^>]*>/gi, '');
  html = html.replace(/<meta\s+name=["']keywords["'][^>]*>/gi, '');
  html = html.replace(/<meta\s+name=["']viewport["'][^>]*>/gi, '');
  html = html.replace(/<link\s+rel=["']canonical["'][^>]*>/gi, '');
  html = html.replace(/<meta\s+property=["']og:[^"']*["'][^>]*>/gi, '');
  html = html.replace(/<meta\s+name=["']twitter:[^"']*["'][^>]*>/gi, '');
  html = html.replace(/<script\s+type=["']application\/ld\+json["']>[\s\S]*?<\/script>/gi, '');
  html = html.replace(/<!-- PWA & Haute Résolution[\s\S]*?<script src="https:\/\/accounts\.google\.com\/gsi\/client" async defer><\/script>\n?/i, '');
  html = html.replace(/<!-- PWA & Haute Résolution[\s\S]*?<meta name="apple-mobile-web-app-title" content="cauZon">\n?/i, '');
  html = html.replace(/<!-- 🔍 Métadonnées SEO Essentielles[\s\S]*?<script src="https:\/\/accounts\.google\.com\/gsi\/client" async defer><\/script>\n?/i, '');
  html = html.replace(/<script id="cauzon-security-shield">[\s\S]*?<\/script>/i, '');
  html = html.replace(/<script id="cauzon-sw-registration">[\s\S]*?<\/script>/i, '');
  html = html.replace(/<script id="cauzon-pwa-early-capture">[\s\S]*?<\/script>/i, '');

  const fullSeoAndPwaBlock = `\n    <!-- 🔍 Métadonnées SEO Essentielles Google -->\n` +
    `    <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=5.0, user-scalable=yes, viewport-fit=cover">\n` +
    `    <title>cauZon — Bibliothèque Universitaire & Excellence Académique en Côte d'Ivoire</title>\n` +
    `    <meta name="description" content="Accédez à la plateforme cauZon : annales d'examens, fiches de révision universitaires, cours certifiés et bibliothèque numérique hors-ligne pour étudiants en Côte d'Ivoire.">\n` +
    `    <meta name="keywords" content="cauZon, cauzon, causon, cauzon ci, cauzon app, bibliothèque universitaire cote d'ivoire, annales examens abidjan, fiches de révision, cours université Abidjan, sujets BAC CI, BEPC CI">\n` +
    `    <meta name="robots" content="index, follow">\n` +
    `    <link rel="canonical" href="https://app.cauzon.ci">\n` +
    `    <meta name="theme-color" content="#6B1124">\n` +
    `\n    <!-- 🌐 Balises Open Graph (WhatsApp, Facebook, LinkedIn) -->\n` +
    `    <meta property="og:type" content="website">\n` +
    `    <meta property="og:site_name" content="cauZon">\n` +
    `    <meta property="og:url" content="https://app.cauzon.ci">\n` +
    `    <meta property="og:title" content="cauZon — Excellence Académique">\n` +
    `    <meta property="og:description" content="Accédez à vos cours, fiches de révision et bibliothèque universitaire hors-ligne sur cauZon.">\n` +
    `    <meta property="og:image" content="https://app.cauzon.ci/og-preview.png">\n` +
    `    <meta property="og:image:secure_url" content="https://app.cauzon.ci/og-preview.png">\n` +
    `    <meta property="og:image:type" content="image/png">\n` +
    `    <meta property="og:image:width" content="1200">\n` +
    `    <meta property="og:image:height" content="630">\n` +
    `    <meta property="og:image:alt" content="Plateforme académique cauZon">\n` +
    `\n    <!-- 🐦 Twitter Card -->\n` +
    `    <meta name="twitter:card" content="summary_large_image">\n` +
    `    <meta name="twitter:title" content="cauZon — Excellence Académique en Côte d'Ivoire">\n` +
    `    <meta name="twitter:description" content="Accédez à vos cours, fiches de révision et bibliothèque universitaire hors-ligne sur cauZon.">\n` +
    `    <meta name="twitter:image" content="https://app.cauzon.ci/og-preview.png">\n` +
    `\n    <!-- 📱 PWA & Haute Résolution Android & iOS Icons -->\n` +
    `    <link rel="manifest" href="/manifest.json">\n` +
    `    <link rel="apple-touch-icon" sizes="180x180" href="/assets/apple-touch-icon.png">\n` +
    `    <link rel="icon" type="image/png" sizes="512x512" href="/assets/icon-512.png">\n` +
    `    <link rel="icon" type="image/png" sizes="192x192" href="/assets/icon-192.png">\n` +
    `    <link rel="icon" type="image/png" sizes="64x64" href="/assets/favicon.png">\n` +
    `    <link rel="icon" href="/favicon.png">\n` +
    `    <meta name="mobile-web-app-capable" content="yes">\n` +
    `    <meta name="apple-mobile-web-app-capable" content="yes">\n` +
    `    <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">\n` +
    `    <meta name="apple-mobile-web-app-title" content="cauZon">\n` +
    `\n    <!-- 📊 Données Structurées Google Schema.org (JSON-LD) -->\n` +
    `    <script type="application/ld+json">\n` +
    `    {\n` +
    `      "@context": "https://schema.org",\n` +
    `      "@graph": [\n` +
    `        {\n` +
    `          "@type": "WebApplication",\n` +
    `          "@id": "https://app.cauzon.ci/#app",\n` +
    `          "name": "cauZon",\n` +
    `          "alternateName": "Espace \u00c9tudiant cauZon",\n` +
    `          "url": "https://app.cauzon.ci",\n` +
    `          "applicationCategory": "EducationalApplication",\n` +
    `          "operatingSystem": "All",\n` +
    `          "inLanguage": "fr",\n` +
    `          "logo": "https://app.cauzon.ci/icon.png",\n` +
    `          "description": "Plateforme acad\u00e9mique num\u00e9rique et biblioth\u00e8que hors-ligne pour \u00e9tudiants universitaires en C\u00f4te d'Ivoire (200 FCFA/doc, Pass VIP 1 000 FCFA/30j).",\n` +
    `          "offers": {\n` +
    `            "@type": "Offer",\n` +
    `            "price": "200",\n` +
    `            "priceCurrency": "XOF"\n` +
    `          }\n` +
    `        },\n` +
    `        {\n` +
    `          "@type": "EducationalOrganization",\n` +
    `          "@id": "https://app.cauzon.ci/#organization",\n` +
    `          "name": "cauZon",\n` +
    `          "alternateName": "Espace \u00c9tudiant cauZon",\n` +
    `          "url": "https://app.cauzon.ci",\n` +
    `          "logo": "https://app.cauzon.ci/icon.png",\n` +
    `          "description": "Plateforme acad\u00e9mique num\u00e9rique et biblioth\u00e8que pour \u00e9tudiants universitaires en C\u00f4te d'Ivoire.",\n` +
    `          "address": {\n` +
    `            "@type": "PostalAddress",\n` +
    `            "addressCountry": "CI",\n` +
    `            "addressLocality": "Abidjan"\n` +
    `          },\n` +
    `          "areaServed": {\n` +
    `            "@type": "Country",\n` +
    `            "name": "Côte d'Ivoire"\n` +
    `          }\n` +
    `        }\n` +
    `      ]\n` +
    `    }\n` +
    `    </script>\n` +
    `\n    <!-- Google Identity Services (GIS) Web -->\n` +
    `    <script src="https://accounts.google.com/gsi/client" async defer></script>\n` +
    `\n    <!-- Moteurs PDF auto-hébergés en local (0 dépendance CDN tiers, différés pour 3G/4G) -->\n` +
    `    <script src="/pdf.min.js" defer></script>\n` +
    `    <script src="/pdf-lib.min.js" defer></script>\n`;

  const earlyPwaPromptScript = `<script id="cauzon-pwa-early-capture">` +
    `window.__cauzonDeferredPrompt=null;` +
    `window.addEventListener('beforeinstallprompt',function(e){` +
    `e.preventDefault();` +
    `window.__cauzonDeferredPrompt=e;` +
    `window.dispatchEvent(new CustomEvent('cauzon-pwa-installable'));` +
    `});` +
    `window.addEventListener('appinstalled',function(){` +
    `window.__cauzonDeferredPrompt=null;` +
    `});` +
    `</script>`;

  let headInjections = fullSeoAndPwaBlock + scrollFixStyle + earlyPwaPromptScript;
  if (fontFaceStyle) {
    headInjections += fontFaceStyle;
  }

  html = html.replace('</head>', headInjections + '</head>');
  console.log('✅ Pack SEO, Open Graph, Schema.org (200 FCFA) et scripts PDF différés injectés.');

  // Enregistrement du Service Worker PWA cauZon + auto-nettoyage contrôlé si un ancien index.html/SW bloque le démarrage
  // Note : ne touche JAMAIS à IndexedDB (`cauzon_pdf_storage_db`) ni au cache couvertures (`cauzon-public-covers-v2`).
  const swScript = `<script id="cauzon-sw-registration">` +
    `(function(){` +
    `var rootEl=document.getElementById('root');` +
    `var bootOk=false;` +
    `function checkMounted(){if(rootEl&&rootEl.childElementCount>0){bootOk=true;try{sessionStorage.removeItem('cauzon_sw_recovered');}catch(_){}}}` +
    `if(rootEl&&typeof MutationObserver!=='undefined'){var mo=new MutationObserver(function(){checkMounted();if(bootOk){mo.disconnect();}});mo.observe(rootEl,{childList:true});}` +
    `function recoverStaleShell(reason){` +
    `checkMounted();` +
    `if(bootOk||(typeof navigator!=='undefined'&&navigator.onLine===false))return;` +
    `try{if(sessionStorage.getItem('cauzon_sw_recovered')==='1')return;sessionStorage.setItem('cauzon_sw_recovered','1');}catch(_){return;}` +
    `console.warn('⚠️ [PWA Recovery] Auto-nettoyage des anciens caches shell :',reason);` +
    `var jobs=[];` +
    `if('serviceWorker' in navigator){jobs.push(navigator.serviceWorker.getRegistrations().then(function(regs){return Promise.all(regs.map(function(r){return r.unregister().catch(function(){});}));}).catch(function(){}));}` +
    `if('caches' in window){jobs.push(caches.keys().then(function(keys){return Promise.all(keys.map(function(k){if(k!=='cauzon-public-covers-v2'){return caches.delete(k).catch(function(){});}return Promise.resolve();}));}).catch(function(){}));}` +
    `Promise.all(jobs).finally(function(){window.location.reload();});` +
    `}` +
    `window.addEventListener('error',function(ev){` +
    `checkMounted();` +
    `if(!bootOk){var msg=(ev&&ev.message)||'boot_script_error';setTimeout(function(){recoverStaleShell(msg);},250);}` +
    `});` +
    `setTimeout(function(){checkMounted();if(!bootOk){recoverStaleShell('empty_root_timeout');}},7000);` +
    // Mise à jour douce du Service Worker : aucun window.location.reload() brutal sur controllerchange
    // pour ne jamais couper un téléchargement PDF, une publication ou une connexion OAuth en cours.
    `if('serviceWorker' in navigator){` +
    `window.addEventListener('load',function(){` +
    `navigator.serviceWorker.register('/sw.js',{scope:'/',updateViaCache:'none'})` +
    `.then(function(reg){reg.update().catch(function(){});})` +
    `.catch(function(err){console.warn('⚠️ [PWA] Échec enregistrement Service Worker:',err);});` +
    `});` +
    `}` +
    `})();` +
    `</script>`;

  // Bouclier Anti-Fuite Web cauZon (Neutralisation de Ctrl+P et Ctrl+S)
  const securityScript = `<script id="cauzon-security-shield">` +
    `window.addEventListener('keydown',function(e){` +
    `if((e.ctrlKey||e.metaKey)&&(e.key==='p'||e.key==='P'||e.key==='s'||e.key==='S')){` +
    `e.preventDefault();` +
    `}` +
    `});` +
    `</script>`;

  html = html.replace('</body>', swScript + securityScript + '</body>');

  fs.writeFileSync(htmlFile, html, 'utf8');
  console.log(`✅ dist/index.html finalisé (${Math.round(fs.statSync(htmlFile).size / 1024)} Ko).`);
} else {
  console.warn('⚠️ dist/index.html introuvable — build expo manquant ?');
}

// ────────────────────────────────────────────────────────────────────────────
// 2. Copie du manifest PWA et des icônes haute résolution dans dist/
// ────────────────────────────────────────────────────────────────────────────
const sourceManifest = fs.existsSync(path.join(rootDir, 'web', 'manifest.json'))
  ? path.join(rootDir, 'web', 'manifest.json')
  : path.join(rootDir, 'manifest.json');

if (fs.existsSync(sourceManifest)) {
  fs.copyFileSync(sourceManifest, path.join(distDir, 'manifest.json'));
  console.log('✅ Manifest PWA copié dans dist/manifest.json.');
}

const iconFiles = [
  'icon-192.png',
  'icon-512.png',
  'apple-touch-icon.png',
  'favicon.png',
  'icon.png',
  'og-preview.png',
  'logo-cauzon.png',
];

const sourceAssetsDir = path.join(rootDir, 'assets');
iconFiles.forEach(iconName => {
  const src = path.join(sourceAssetsDir, iconName);
  if (fs.existsSync(src)) {
    fs.copyFileSync(src, path.join(distAssetsDir, iconName));
    fs.copyFileSync(src, path.join(distDir, iconName));
  }
});
console.log('✅ Icônes haute résolution et aperçu Open Graph synchronisés dans dist/.');

// ────────────────────────────────────────────────────────────────────────────
// 2-bis. Copie des fichiers SEO Google + Versionnement automatique de dist/sw.js
// ────────────────────────────────────────────────────────────────────────────
const publicDir = path.join(rootDir, 'public');
[
  'robots.txt',
  'sitemap.xml',
  'google0a16ebf370de0768.html',
  'politique-de-confidentialite.html',
  'confidentialite.html',
].forEach(fileName => {
  const src = path.join(publicDir, fileName);
  if (fs.existsSync(src)) {
    fs.copyFileSync(src, path.join(distDir, fileName));
    console.log(`✅ Fichier ${fileName} copié dans dist/${fileName}.`);
  }
});

const swSrc = path.join(publicDir, 'sw.js');
if (fs.existsSync(swSrc)) {
  const swContent = fs
    .readFileSync(swSrc, 'utf8')
    .replace(/__CAUZON_SW_VERSION__/g, swCacheVersion);
  fs.writeFileSync(path.join(distDir, 'sw.js'), swContent, 'utf8');
  console.log(`✅ Service Worker versionné copié dans dist/sw.js (${swCacheVersion}).`);
}

// Copie de /.well-known/assetlinks.json pour Android App Links
const assetlinksSrc = path.join(publicDir, '.well-known', 'assetlinks.json');
if (fs.existsSync(assetlinksSrc)) {
  const distWellKnown = path.join(distDir, '.well-known');
  if (!fs.existsSync(distWellKnown)) {
    fs.mkdirSync(distWellKnown, { recursive: true });
  }
  fs.copyFileSync(assetlinksSrc, path.join(distWellKnown, 'assetlinks.json'));
  console.log('✅ Android App Links copié dans dist/.well-known/assetlinks.json.');
}

// ────────────────────────────────────────────────────────────────────────────
// 2-ter. Copie des binaires WebAssembly (.wasm) pour EmbedPDF / PDFium + pdf-lib
// ────────────────────────────────────────────────────────────────────────────
const wasmCandidates = [
  path.join(rootDir, 'node_modules/@embedpdf/pdfium/dist/pdfium.wasm'),
  path.join(rootDir, 'node_modules/@embedpdf/snippet/dist/pdfium.wasm'),
];

for (const wasmPath of wasmCandidates) {
  if (fs.existsSync(wasmPath)) {
    fs.copyFileSync(wasmPath, path.join(distDir, 'pdfium.wasm'));
    fs.copyFileSync(wasmPath, path.join(distAssetsDir, 'pdfium.wasm'));
    console.log(`✅ Binaire WebAssembly PDFium synchronisé (${Math.round(fs.statSync(wasmPath).size / 1024)} Ko)`);
    break;
  }
}

const pdfJsCandidates = [
  path.join(rootDir, 'node_modules/pdfjs-dist/legacy/build/pdf.min.js'),
  path.join(rootDir, 'node_modules/pdfjs-dist/build/pdf.min.js'),
  path.join(rootDir, 'public/pdf.min.js'),
];
for (const src of pdfJsCandidates) {
  if (fs.existsSync(src)) {
    fs.copyFileSync(src, path.join(distDir, 'pdf.min.js'));
    console.log(`✅ Moteur PDF.js local copié dans dist/pdf.min.js (${Math.round(fs.statSync(src).size / 1024)} Ko)`);
    break;
  }
}

const pdfWorkerCandidates = [
  path.join(rootDir, 'node_modules/pdfjs-dist/legacy/build/pdf.worker.min.js'),
  path.join(rootDir, 'node_modules/pdfjs-dist/build/pdf.worker.min.js'),
  path.join(rootDir, 'public/pdf.worker.min.js'),
];
for (const src of pdfWorkerCandidates) {
  if (fs.existsSync(src)) {
    fs.copyFileSync(src, path.join(distDir, 'pdf.worker.min.js'));
    console.log(`✅ Worker PDF.js local copié dans dist/pdf.worker.min.js (${Math.round(fs.statSync(src).size / 1024)} Ko)`);
    break;
  }
}

const pdfLibSource = path.join(rootDir, 'node_modules/pdf-lib/dist/pdf-lib.min.js');
const pdfLibPublic = path.join(rootDir, 'public/pdf-lib.min.js');
if (fs.existsSync(pdfLibSource)) {
  fs.copyFileSync(pdfLibSource, path.join(distDir, 'pdf-lib.min.js'));
  console.log('✅ Binaire pdf-lib.min.js copié dans dist/pdf-lib.min.js');
} else if (fs.existsSync(pdfLibPublic)) {
  fs.copyFileSync(pdfLibPublic, path.join(distDir, 'pdf-lib.min.js'));
  console.log('✅ Binaire public/pdf-lib.min.js copié dans dist/pdf-lib.min.js');
}

// ────────────────────────────────────────────────────────────────────────────
// 3. Copie de vercel.json dans dist/
// ────────────────────────────────────────────────────────────────────────────
const rootVercelJson = path.join(rootDir, 'vercel.json');
const distVercelJson = path.join(distDir, 'vercel.json');
const defaultVercelConfig = {
  rewrites: [
    { source: '/(.*)', destination: '/index.html' }
  ]
};

try {
  if (fs.existsSync(rootVercelJson)) {
    fs.copyFileSync(rootVercelJson, distVercelJson);
  } else {
    fs.writeFileSync(distVercelJson, JSON.stringify(defaultVercelConfig, null, 2), 'utf8');
  }
  console.log('✅ Configuration dist/vercel.json validée.');
} catch (e) {
  console.warn('⚠️ Erreur copie vercel.json :', e.message);
}

const scanScript = path.join(__dirname, 'scan-icons.js');
if (fs.existsSync(scanScript)) {
  try { fs.unlinkSync(scanScript); } catch (_) {}
}

console.log(`🎉 [CauZon Post-Export Web] Terminé avec succès (${swCacheVersion}) !`);

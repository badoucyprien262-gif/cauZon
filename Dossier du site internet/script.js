/* ==============================================================================
   cauzon.ci — Scripts JavaScript Vanille Autonomes (Zéro dépendance)
   - Détection fiable d'appareil : Android (mobile/tablette) vs iOS vs Desktop
   - Détection des navigateurs intégrés (WhatsApp, Facebook, Instagram, TikTok)
   - Bascule manuelle permanente (APK Android / Web PWA) : les 2 choix restent
     toujours visibles et accessibles sur tous les appareils
   - Navigation mobile accessible & Modale juridique (CGU / Confidentialité)
============================================================================== */

document.addEventListener('DOMContentLoaded', () => {
  // URLs officielles de distribution cauZon
  const OFFICIAL_APP_URL = 'https://app.cauzon.ci';
  const OFFICIAL_APK_URL =
    'https://github.com/badoucyprien262-gif/cauZon/releases/download/cauZon_APK_Testeurs/cauzon-latest.apk';

  // Support WhatsApp officiel cauZon
  const WHATSAPP_PHONE_NUMBER = '2250585988248';
  const WHATSAPP_DEFAULT_TEXT = "Bonjour cauZon, j'aimerais avoir des informations.";
  const WHATSAPP_URL = `https://wa.me/${WHATSAPP_PHONE_NUMBER}?text=${encodeURIComponent(
    WHATSAPP_DEFAULT_TEXT
  )}`;

  // ── 1. Détection fiable d'appareil + navigateur intégré (WebView) ──────────
  function detectDevice() {
    const ua = navigator.userAgent || '';
    const uadPlatform =
      (navigator.userAgentData && navigator.userAgentData.platform) || '';
    const legacyPlatform = navigator.platform || '';
    const platform = `${uadPlatform} ${legacyPlatform}`;

    const isIos =
      /iPhone|iPad|iPod/i.test(ua) ||
      /\biOS\b/i.test(uadPlatform) ||
      ((/Macintosh|MacIntel/i.test(platform) || /Macintosh/i.test(ua)) &&
        typeof navigator.maxTouchPoints === 'number' &&
        navigator.maxTouchPoints > 1);

    if (isIos) return 'ios';

    const isAndroid =
      /\bAndroid\b/i.test(uadPlatform) ||
      /Android|HarmonyOS|Silk|KFAPWI/i.test(ua);

    if (isAndroid) return 'android';

    return 'desktop';
  }

  function isInAppWebView() {
    const ua = navigator.userAgent || '';
    return /WhatsApp|FBAN|FBAV|Instagram|TikTok|BytedanceWebview|Snapchat|Line\//i.test(ua);
  }

  const detectedDevice = detectDevice();
  const inAppBrowser = isInAppWebView();

  const primaryCta = document.getElementById('hero-cta-primary');
  const primaryLabel = document.getElementById('hero-cta-primary-label');
  const primaryBadge = document.getElementById('hero-cta-primary-badge');
  const secondaryCta = document.getElementById('hero-cta-secondary');
  const secondaryLabel = document.getElementById('hero-cta-secondary-label');
  const secondaryBadge = document.getElementById('hero-cta-secondary-badge');
  const guidanceText = document.getElementById('device-guidance-text');
  const iosGuideCard = document.getElementById('ios-install-guide');
  const androidTipCard = document.getElementById('android-install-tip');
  const webviewNotice = document.getElementById('webview-notice');
  const tabModePwa = document.getElementById('tab-mode-pwa');
  const tabModeAndroid = document.getElementById('tab-mode-android');

  // Synchroniser tous les liens APK et Web/PWA de la page
  document.querySelectorAll('a[data-role="apk-download"]').forEach((el) => {
    el.setAttribute('href', OFFICIAL_APK_URL);
    el.setAttribute('download', 'cauzon-latest.apk');
  });

  document.querySelectorAll('a[data-role="web-app-open"]').forEach((el) => {
    el.setAttribute('href', OFFICIAL_APP_URL);
    el.removeAttribute('target');
  });

  function applyAccessMode(mode) {
    if (!primaryCta || !secondaryCta || !primaryLabel || !secondaryLabel) return;

    const isAndroidMode = mode === 'android';

    if (tabModeAndroid) {
      tabModeAndroid.setAttribute('aria-pressed', isAndroidMode ? 'true' : 'false');
    }
    if (tabModePwa) {
      tabModePwa.setAttribute('aria-pressed', isAndroidMode ? 'false' : 'true');
    }

    if (isAndroidMode) {
      primaryCta.setAttribute('href', OFFICIAL_APK_URL);
      primaryCta.setAttribute('download', 'cauzon-latest.apk');
      primaryCta.removeAttribute('target');
      primaryLabel.textContent = "Télécharger l'APK Android";
      if (primaryBadge) {
        primaryBadge.textContent =
          detectedDevice === 'android' ? 'Recommandé Android' : 'v1.0.0 Testeurs';
      }

      secondaryCta.setAttribute('href', OFFICIAL_APP_URL);
      secondaryCta.removeAttribute('download');
      secondaryCta.removeAttribute('target');
      secondaryLabel.textContent = "Ouvrir l'application Web";
      if (secondaryBadge) {
        secondaryBadge.textContent = 'app.cauzon.ci';
      }

      if (androidTipCard) androidTipCard.classList.remove('hidden');
      if (iosGuideCard) iosGuideCard.classList.add('hidden');
      if (webviewNotice) {
        webviewNotice.classList.toggle('hidden', !inAppBrowser);
      }
      if (guidanceText) {
        guidanceText.textContent =
          detectedDevice === 'android'
            ? 'Appareil Android détecté · APK officiel recommandé'
            : 'Mode Android (APK) · Téléchargement direct du fichier signé';
      }
    } else {
      primaryCta.setAttribute('href', OFFICIAL_APP_URL);
      primaryCta.removeAttribute('download');
      primaryCta.removeAttribute('target');
      primaryLabel.textContent =
        detectedDevice === 'ios'
          ? "Ouvrir l'application (iOS / PWA)"
          : "Ouvrir l'application Web / PWA";
      if (primaryBadge) {
        primaryBadge.textContent =
          detectedDevice === 'ios' ? 'Optimisé iPhone / iPad' : 'Accès immédiat';
      }

      secondaryCta.setAttribute('href', OFFICIAL_APK_URL);
      secondaryCta.setAttribute('download', 'cauzon-latest.apk');
      secondaryCta.removeAttribute('target');
      secondaryLabel.textContent = "Télécharger l'APK Android";
      if (secondaryBadge) {
        secondaryBadge.textContent = 'Pour Android';
      }

      if (androidTipCard) androidTipCard.classList.add('hidden');
      if (iosGuideCard) {
        iosGuideCard.classList.toggle('hidden', detectedDevice !== 'ios');
      }
      if (webviewNotice) {
        webviewNotice.classList.add('hidden');
      }
      if (guidanceText) {
        if (detectedDevice === 'ios') {
          guidanceText.textContent = 'iPhone / iPad détecté · Application Web / PWA recommandée';
        } else if (detectedDevice === 'android') {
          guidanceText.textContent = 'Mode Web / PWA · Sans installation (APK disponible à côté)';
        } else {
          guidanceText.textContent = 'Ordinateur détecté · Application Web / PWA recommandée';
        }
      }
    }
  }

  // Initialisation automatique selon l'appareil détecté
  applyAccessMode(detectedDevice === 'android' ? 'android' : 'pwa');

  // Bascule manuelle toujours disponible
  if (tabModeAndroid) {
    tabModeAndroid.addEventListener('click', () => applyAccessMode('android'));
  }
  if (tabModePwa) {
    tabModePwa.addEventListener('click', () => applyAccessMode('pwa'));
  }

  // ── 2. Menu Mobile ─────────────────────────────────────────────────────────
  const menuBtn = document.getElementById('menu-btn');
  const mobileMenu = document.getElementById('mobile-menu');

  if (menuBtn && mobileMenu) {
    menuBtn.addEventListener('click', () => {
      const isHidden = mobileMenu.classList.toggle('hidden');
      menuBtn.setAttribute('aria-expanded', isHidden ? 'false' : 'true');
    });

    mobileMenu.querySelectorAll('a').forEach((link) => {
      link.addEventListener('click', () => {
        mobileMenu.classList.add('hidden');
        menuBtn.setAttribute('aria-expanded', 'false');
      });
    });
  }

  // ── 3. Modale Légale (CGU & Confidentialité) ──────────────────────────────
  const legalModal = document.getElementById('legal-modal');
  const closeLegalBtns = document.querySelectorAll('.btn-close-legal');
  const openCguBtns = document.querySelectorAll('.btn-open-cgu, .btn-open-mentions');
  const openPrivacyBtns = document.querySelectorAll('.btn-open-privacy');
  const tabCgu = document.getElementById('tab-cgu');
  const tabPrivacy = document.getElementById('tab-privacy');
  const contentCgu = document.getElementById('content-cgu');
  const contentPrivacy = document.getElementById('content-privacy');

  function showLegalTab(tab) {
    if (!contentCgu || !contentPrivacy || !tabCgu || !tabPrivacy) return;
    const isCgu = tab === 'cgu';
    contentCgu.classList.toggle('hidden', !isCgu);
    contentPrivacy.classList.toggle('hidden', isCgu);
    tabCgu.classList.toggle('is-active', isCgu);
    tabPrivacy.classList.toggle('is-active', !isCgu);
  }

  function openLegalModal(tab = 'cgu') {
    if (!legalModal) return;
    showLegalTab(tab);
    legalModal.classList.add('active');
    document.body.style.overflow = 'hidden';
  }

  function closeLegalModal() {
    if (!legalModal) return;
    legalModal.classList.remove('active');
    document.body.style.overflow = '';
  }

  openCguBtns.forEach((btn) =>
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      openLegalModal('cgu');
    })
  );

  openPrivacyBtns.forEach((btn) =>
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      openLegalModal('privacy');
    })
  );

  if (tabCgu) tabCgu.addEventListener('click', () => showLegalTab('cgu'));
  if (tabPrivacy) tabPrivacy.addEventListener('click', () => showLegalTab('privacy'));

  closeLegalBtns.forEach((btn) =>
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      closeLegalModal();
    })
  );

  if (legalModal) {
    legalModal.addEventListener('click', (e) => {
      if (e.target === legalModal) {
        closeLegalModal();
      }
    });
  }

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && legalModal && legalModal.classList.contains('active')) {
      closeLegalModal();
    }
  });

  // Synchronisation dynamique des liens WhatsApp
  document.querySelectorAll('a[href*="wa.me"]').forEach((link) => {
    link.setAttribute('href', WHATSAPP_URL);
  });
});

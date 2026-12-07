/* ==============================================================================
   cauZon.ci — Scripts JavaScript Vanille Optimisés & Sans Dépendance
   - Détection automatique de l'appareil (Android → APK direct R2, iOS → PWA + guide
     Safari "Sur l'écran d'accueil", PC → Web/PWA + lien APK secondaire)
   - Navigation mobile & Sticky Header
   - FAQ Accordéon fluide
   - Modale juridique (CGU & Politique de confidentialité)
============================================================================== */

document.addEventListener('DOMContentLoaded', () => {
  // URLs officielles de distribution cauZon
  const OFFICIAL_APP_URL = 'https://app.cauzon.ci';
  const OFFICIAL_APK_URL =
    'https://pub-921156881e4c40c69c49e96f83c127a4.r2.dev/releases/cauzon-latest.apk';

  // Support WhatsApp officiel cauZon
  const WHATSAPP_PHONE_NUMBER = '2250585988248';
  const WHATSAPP_DEFAULT_TEXT = "Bonjour cauZon, j'aimerais avoir des informations.";
  const WHATSAPP_URL = `https://wa.me/${WHATSAPP_PHONE_NUMBER}?text=${encodeURIComponent(
    WHATSAPP_DEFAULT_TEXT
  )}`;

  // ── 1. Détection automatique d'appareil (Android / iOS / PC) ───────────────
  function detectDevice() {
    const ua = navigator.userAgent || '';
    const platform = (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || '';

    const isIos =
      /iPhone|iPad|iPod/i.test(ua) ||
      ((/Macintosh|MacIntel/i.test(platform) || /Macintosh/i.test(ua)) &&
        typeof navigator.maxTouchPoints === 'number' &&
        navigator.maxTouchPoints > 1);

    if (isIos) return 'ios';
    if (/Android/i.test(ua)) return 'android';
    return 'desktop';
  }

  const device = detectDevice();
  const primaryCta = document.getElementById('hero-cta-primary');
  const primaryLabel = document.getElementById('hero-cta-primary-label');
  const primaryBadge = document.getElementById('hero-cta-primary-badge');
  const secondaryCta = document.getElementById('hero-cta-secondary');
  const secondaryLabel = document.getElementById('hero-cta-secondary-label');
  const secondaryBadge = document.getElementById('hero-cta-secondary-badge');
  const deviceBanner = document.getElementById('device-guidance-banner');
  const iosGuideCard = document.getElementById('ios-install-guide');
  const androidTipCard = document.getElementById('android-install-tip');

  // Synchroniser tous les liens directs APK du site vers Cloudflare R2 public
  document.querySelectorAll('a[data-role="apk-download"]').forEach((el) => {
    el.setAttribute('href', OFFICIAL_APK_URL);
    el.setAttribute('download', 'cauzon-latest.apk');
  });

  // Synchroniser tous les liens directs Web/PWA vers app.cauzon.ci (même onglet)
  document.querySelectorAll('a[data-role="web-app-open"]').forEach((el) => {
    el.setAttribute('href', OFFICIAL_APP_URL);
    el.removeAttribute('target');
  });

  if (primaryCta && secondaryCta && primaryLabel && secondaryLabel) {
    if (device === 'android') {
      // Android : APK direct en priorité + accès Web/PWA en secondaire
      primaryCta.setAttribute('href', OFFICIAL_APK_URL);
      primaryCta.setAttribute('download', 'cauzon-latest.apk');
      primaryCta.removeAttribute('target');
      primaryLabel.textContent = "Télécharger l'APK Android";
      if (primaryBadge) {
        primaryBadge.textContent = 'Recommandé Android';
        primaryBadge.classList.remove('hidden');
      }

      secondaryCta.setAttribute('href', OFFICIAL_APP_URL);
      secondaryCta.removeAttribute('download');
      secondaryCta.removeAttribute('target');
      secondaryLabel.textContent = 'Ouvrir en version Web';
      if (secondaryBadge) {
        secondaryBadge.textContent = 'Sans installation';
        secondaryBadge.classList.remove('hidden');
      }

      if (androidTipCard) androidTipCard.classList.remove('hidden');
      if (iosGuideCard) iosGuideCard.classList.add('hidden');
      if (deviceBanner) {
        deviceBanner.textContent = 'Appareil Android détecté · Téléchargement direct APK sécurisé';
        deviceBanner.classList.remove('hidden');
      }
    } else if (device === 'ios') {
      // iPhone / iPad : PWA dans le même onglet + guide Safari "Sur l'écran d'accueil"
      primaryCta.setAttribute('href', OFFICIAL_APP_URL);
      primaryCta.removeAttribute('download');
      primaryCta.removeAttribute('target');
      primaryLabel.textContent = "Ouvrir l'application cauZon";
      if (primaryBadge) {
        primaryBadge.textContent = 'Optimisé iPhone / iPad';
        primaryBadge.classList.remove('hidden');
      }

      secondaryCta.setAttribute('href', '#ios-install-guide');
      secondaryCta.removeAttribute('download');
      secondaryCta.removeAttribute('target');
      secondaryLabel.textContent = 'Installer sur mon iPhone';
      if (secondaryBadge) {
        secondaryBadge.textContent = '2 étapes Safari';
        secondaryBadge.classList.remove('hidden');
      }
      secondaryCta.addEventListener('click', (e) => {
        if (iosGuideCard) {
          e.preventDefault();
          iosGuideCard.classList.remove('hidden');
          iosGuideCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      });

      if (iosGuideCard) iosGuideCard.classList.remove('hidden');
      if (androidTipCard) androidTipCard.classList.add('hidden');
      if (deviceBanner) {
        deviceBanner.textContent = "iPhone / iPad détecté · Même application complète en Web / PWA";
        deviceBanner.classList.remove('hidden');
      }
    } else {
      // PC (Windows / Mac / Linux) : Web / PWA en priorité + APK Android en secondaire
      primaryCta.setAttribute('href', OFFICIAL_APP_URL);
      primaryCta.removeAttribute('download');
      primaryCta.removeAttribute('target');
      primaryLabel.textContent = 'Ouvrir cauZon sur PC (Web / PWA)';
      if (primaryBadge) {
        primaryBadge.textContent = 'Accès immédiat';
        primaryBadge.classList.remove('hidden');
      }

      secondaryCta.setAttribute('href', OFFICIAL_APK_URL);
      secondaryCta.setAttribute('download', 'cauzon-latest.apk');
      secondaryCta.removeAttribute('target');
      secondaryLabel.textContent = "Télécharger l'APK Android";
      if (secondaryBadge) {
        secondaryBadge.textContent = 'Pour téléphone Android';
        secondaryBadge.classList.remove('hidden');
      }

      if (iosGuideCard) iosGuideCard.classList.add('hidden');
      if (androidTipCard) androidTipCard.classList.add('hidden');
      if (deviceBanner) {
        deviceBanner.textContent =
          'Ordinateur détecté · Application complète dans votre navigateur (Chrome / Edge / Safari)';
        deviceBanner.classList.remove('hidden');
      }
    }
  }

  // ── 2. Menu Mobile ─────────────────────────────────────────────────────────
  const menuBtn = document.getElementById('menu-btn');
  const mobileMenu = document.getElementById('mobile-menu');

  if (menuBtn && mobileMenu) {
    menuBtn.addEventListener('click', () => {
      mobileMenu.classList.toggle('hidden');
    });

    mobileMenu.querySelectorAll('a').forEach((link) => {
      link.addEventListener('click', () => {
        mobileMenu.classList.add('hidden');
      });
    });
  }

  // ── 3. FAQ Accordéon fluide ────────────────────────────────────────────────
  const faqItems = document.querySelectorAll('.faq-item');
  faqItems.forEach((item) => {
    const header = item.querySelector('.faq-header');
    if (header) {
      header.addEventListener('click', () => {
        const isActive = item.classList.contains('active');
        faqItems.forEach((other) => {
          if (other !== item) other.classList.remove('active');
        });
        item.classList.toggle('active', !isActive);
      });
    }
  });

  // ── 4. Modale Légale (CGU & Confidentialité) ──────────────────────────────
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
    if (tab === 'cgu') {
      contentCgu.classList.remove('hidden');
      contentPrivacy.classList.add('hidden');
      tabCgu.classList.add('border-[#6B1124]', 'text-[#6B1124]', 'font-bold');
      tabCgu.classList.remove('border-transparent', 'text-gray-500');
      tabPrivacy.classList.remove('border-[#6B1124]', 'text-[#6B1124]', 'font-bold');
      tabPrivacy.classList.add('border-transparent', 'text-gray-500');
    } else {
      contentPrivacy.classList.remove('hidden');
      contentCgu.classList.add('hidden');
      tabPrivacy.classList.add('border-[#6B1124]', 'text-[#6B1124]', 'font-bold');
      tabPrivacy.classList.remove('border-transparent', 'text-gray-500');
      tabCgu.classList.remove('border-[#6B1124]', 'text-[#6B1124]', 'font-bold');
      tabCgu.classList.add('border-transparent', 'text-gray-500');
    }
  }

  function openLegalModal(tab = 'cgu') {
    if (legalModal) {
      showLegalTab(tab);
      legalModal.classList.add('active');
      document.body.style.overflow = 'hidden';
    }
  }

  function closeLegalModal() {
    if (legalModal) {
      legalModal.classList.remove('active');
      document.body.style.overflow = '';
    }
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

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && legalModal && legalModal.classList.contains('active')) {
      closeLegalModal();
    }
  });

  // Synchronisation dynamique de tous les liens WhatsApp du site
  document.querySelectorAll('a[href*="wa.me"]').forEach((link) => {
    link.href = WHATSAPP_URL;
  });
});

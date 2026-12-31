import React, { useEffect, useState, useRef, useCallback } from 'react';
import type { LecteurPdfProps } from '../../components/PdfViewer/types';
import { chargerPdfJs, extrairePdfBytes, ouvrirDocumentPdfJs } from '../../components/PdfViewer/pdfjsLoader';
import { classifierErreurPwa, journaliserDiagnosticPwa } from '../../utils/diagnosticPwa';

const FENETRE_GLISSANTE_MOBILE_RAYON = 1; // Rendu strict page courante +- 1 (anti-crash RAM Safari iOS / Android PWA)

/**
 * LecteurPwaMobile (Bloc 3 - PWA Mobile / iOS Safari & Android Chrome)
 * - Fit-Width automatique au viewport mobile (window.innerWidth - 16px)
 * - Plafond DPR strict à 2.2 (anti-crash mémoire Safari iOS 16MP)
 * - Support tactile hybride natif 60/120 FPS :
 *   * Pinch-to-zoom 2 doigts avec transform GPU direct scale3d
 *   * Double-tap (< 280ms) avec bascule animée douce 1.0x <-> 2.0x
 * - Handoff vectoriel HD avec Double-Buffering et fondu optique 100ms
 * - Continuité géométrique absolue du point focal (invariance projective affine)
 * - Lazy-rendering des pages (rootMargin: '300px') + Rendu prioritaire Page 1 (< 800ms)
 * - Protection anti-copie (user-select: none, blocage onContextMenu)
 */
export const LecteurPwaMobile: React.FC<LecteurPdfProps> = ({
  urlFichier,
  pdfUrl,
  titre,
  estVerrouille = false,
  limiteApercuPages = 1,
  limiteApercuType = 'pourcentage',
  limiteApercuValeur = 30,
  prix = 200,
  estSombre = false,
  scale = 1.0,
  estAbonneVIP = false,
  creditsAbonnementRestants = 0,
  onAcquerir,
  onAcheter,
  onVip,
  onFermer,
  onPageChange,
  onDocumentLoad,
  onError,
  onReessayer,
}) => {
  // Stabilisation absolue des callbacks par refs pour empêcher TOUTE boucle de
  // rechargement infini sur mobile/iOS lorsque le parent re-rend après onDocumentLoad/onPageChange.
  const onAcquerirRef = useRef(onAcquerir);
  const onAcheterRef = useRef(onAcheter);
  const onVipRef = useRef(onVip);
  const onPageChangeRef = useRef(onPageChange);
  const onDocumentLoadRef = useRef(onDocumentLoad);
  const onErrorRef = useRef(onError);
  useEffect(() => {
    onAcquerirRef.current = onAcquerir;
    onAcheterRef.current = onAcheter;
    onVipRef.current = onVip;
    onPageChangeRef.current = onPageChange;
    onDocumentLoadRef.current = onDocumentLoad;
    onErrorRef.current = onError;
  }, [onAcquerir, onAcheter, onVip, onPageChange, onDocumentLoad, onError]);

  const rootRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const pagesLayerRef = useRef<HTMLDivElement | null>(null);

  const [chargement, setChargement] = useState<boolean>(true);
  const [erreur, setErreur] = useState<string | null>(null);
  const [pageCourante, setPageCourante] = useState<number>(1);
  const [nombrePagesTotal, setNombrePagesTotal] = useState<number>(0);
  const [tentativeKey, setTentativeKey] = useState<number>(0);
  const [modeCompatibilite, setModeCompatibilite] = useState<boolean>(false);
  const [visualZoomPercent, setVisualZoomPercent] = useState<number>(Math.round((scale || 1.0) * 100));

  // Références techniques PDF & Rendu
  const pdfDocRef = useRef<any>(null);
  const pageInstancesRef = useRef<{ [pageNumber: number]: any }>({});
  const pageRenderTasks = useRef<{ [pageNumber: number]: any }>({});
  const canvasRefs = useRef<{ [pageNumber: number]: HTMLCanvasElement }>({});
  const wrapperRefs = useRef<{ [pageNumber: number]: HTMLElement }>({});
  const renderedScalesMap = useRef<Map<number, number>>(new Map());
  const pagesVisiblesRef = useRef<Set<number>>(new Set([1]));
  const maxPagesAutoriseesRef = useRef<number>(1);
  const targetWidthRef = useRef<number>(360);
  const baseWidthRef = useRef<number>(360);
  const baseHeightRef = useRef<number>(508);
  const committedZoomRef = useRef<number>(scale || 1.0);
  const currentVisualZoomRef = useRef<number>(scale || 1.0);
  const prevPropScaleRef = useRef<number>(scale || 1.0);
  const pageCouranteRef = useRef<number>(1);
  const zoomDebounceTimerRef = useRef<any>(null);

  // Gestion des gestes tactiles
  const lastTapTimeRef = useRef<number>(0);
  const initialPinchDistRef = useRef<number>(0);
  const initialZoomOnPinchRef = useRef<number>(1.0);
  const isGestureActiveRef = useRef<boolean>(false);
  const focalPointRef = useRef<{ clientX: number; clientY: number; focalX: number; focalY: number } | null>(null);
  const refElementRef = useRef<HTMLElement | null>(null);

  const sourceCible = pdfUrl || (typeof urlFichier === 'string' ? urlFichier : null);

  const reessayerChargement = useCallback(() => {
    setErreur(null);
    setChargement(true);
    setTentativeKey(k => k + 1);
    onReessayer?.();
  }, [onReessayer]);

  // 🧹 Libération stricte de la mémoire GPU/Canvas hors fenêtre glissante [pageCourante +- 1]
  const libererPagesHorsFenetreMobile = useCallback((centrePage: number) => {
    const pagesConnues = new Set<number>([
      ...Array.from(renderedScalesMap.current.keys()),
      ...Object.keys(canvasRefs.current).map(Number),
      ...Object.keys(pageRenderTasks.current).map(Number),
      ...Object.keys(pageInstancesRef.current).map(Number),
    ]);

    pagesConnues.forEach((pNum) => {
      if (!Number.isFinite(pNum)) return;
      if (Math.abs(pNum - centrePage) <= FENETRE_GLISSANTE_MOBILE_RAYON) return;

      if (pageRenderTasks.current[pNum]) {
        try {
          pageRenderTasks.current[pNum].cancel();
        } catch (_) {}
        delete pageRenderTasks.current[pNum];
      }

      const canvas = canvasRefs.current[pNum];
      if (canvas) {
        try {
          canvas.width = 0;
          canvas.height = 0;
          canvas.remove();
        } catch (_) {}
        delete canvasRefs.current[pNum];
      }

      const wrapper = wrapperRefs.current[pNum];
      if (wrapper) {
        wrapper.querySelectorAll('.cauzon-crossfade-canvas').forEach((el) => {
          try {
            (el as HTMLCanvasElement).width = 0;
            (el as HTMLCanvasElement).height = 0;
            el.remove();
          } catch (_) {}
        });
        if (!wrapper.querySelector('.cauzon-page-placeholder')) {
          const placeholder = document.createElement('div');
          placeholder.className = 'cauzon-page-placeholder';
          placeholder.style.display = 'flex';
          placeholder.style.alignItems = 'center';
          placeholder.style.justifyContent = 'center';
          placeholder.style.width = '100%';
          placeholder.style.height = '100%';
          placeholder.style.color = '#94A3B8';
          placeholder.style.fontSize = '13px';
          placeholder.style.fontWeight = '600';
          placeholder.style.backgroundColor = '#FAFAFA';
          placeholder.innerHTML = `<span>Page ${pNum}...</span>`;
          wrapper.appendChild(placeholder);
        }
      }

      if (pageInstancesRef.current[pNum]) {
        try {
          pageInstancesRef.current[pNum].cleanup?.();
        } catch (_) {}
        delete pageInstancesRef.current[pNum];
      }

      renderedScalesMap.current.delete(pNum);
    });
  }, []);

  // 🎯 Rendu vectoriel haute netteté Canvas via Double-Buffering et Cross-Fade 100ms
  const rasteriserPageMobile = useCallback(async (
    pageNumber: number,
    targetZoomScale: number,
    pageInstance?: any
  ) => {
    const pdfDoc = pdfDocRef.current;
    if (!pdfDoc) return;

    // Respect strict de la fenêtre glissante [pageCourante +- 1]
    if (Math.abs(pageNumber - pageCouranteRef.current) > FENETRE_GLISSANTE_MOBILE_RAYON) {
      return;
    }

    // 1. Annulation impérative de la tâche précédente si active
    if (pageRenderTasks.current[pageNumber]) {
      try {
        pageRenderTasks.current[pageNumber].cancel();
      } catch (_) {}
      delete pageRenderTasks.current[pageNumber];
    }

    const wrapper = wrapperRefs.current[pageNumber];
    let canvas = canvasRefs.current[pageNumber];
    if (!canvas && wrapper) {
      canvas = wrapper.querySelector('canvas:not(.cauzon-crossfade-canvas)') as HTMLCanvasElement;
      if (canvas) canvasRefs.current[pageNumber] = canvas;
    }
    if (!wrapper) return;

    try {
      const page = pageInstance || pageInstancesRef.current[pageNumber] || (await pdfDoc.getPage(pageNumber));
      pageInstancesRef.current[pageNumber] = page;
      const unscaledViewport = page.getViewport({ scale: 1.0 });

      // Plafond DPR adapté : 1.75 max sur iOS Safari (limite mémoire canvas WebKit), 2.0 sur Android Web
      const isIosUa =
        typeof navigator !== 'undefined' &&
        (/iPhone|iPad|iPod/i.test(navigator.userAgent || '') ||
          (/Macintosh/i.test(navigator.userAgent || '') && (navigator.maxTouchPoints || 0) > 1));
      const dpr = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, isIosUa ? 1.75 : 2.0) : 1.5;
      const baseW = Number(wrapper.getAttribute('data-base-width')) || baseWidthRef.current || 360;
      const baseScale = baseW / unscaledViewport.width;
      const effectiveScale = baseScale * targetZoomScale;

      const viewport = page.getViewport({ scale: effectiveScale });
      const cssW = Math.floor(viewport.width);
      const cssH = Math.floor(viewport.height);

      // Mettre à jour le placeholder si présent
      const placeholder = wrapper.querySelector('.cauzon-page-placeholder');
      if (placeholder) placeholder.remove();

      // Rendu initial direct si le canvas n'existe pas encore
      if (!canvas) {
        canvas = document.createElement('canvas');
        canvas.style.display = 'block';
        canvas.style.margin = '0 auto';
        canvas.style.touchAction = 'pan-x pan-y pinch-zoom';
        canvas.width = Math.floor(viewport.width * dpr);
        canvas.height = Math.floor(viewport.height * dpr);
        canvas.style.width = `${cssW}px`;
        canvas.style.height = `${cssH}px`;
        wrapper.appendChild(canvas);
        canvasRefs.current[pageNumber] = canvas;

        const ctx = canvas.getContext('2d', { alpha: false });
        if (!ctx) return;
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';

        const renderTask = page.render({
          canvasContext: ctx,
          viewport: page.getViewport({ scale: effectiveScale * dpr }),
        });
        pageRenderTasks.current[pageNumber] = renderTask;
        await renderTask.promise;
        renderedScalesMap.current.set(pageNumber, targetZoomScale);
        return;
      }

      // Re-rastérisation via Double-Buffering et fondu enchaîné 100ms
      const tempCanvas = document.createElement('canvas');
      tempCanvas.className = 'cauzon-crossfade-canvas';
      tempCanvas.width = Math.floor(viewport.width * dpr);
      tempCanvas.height = Math.floor(viewport.height * dpr);
      tempCanvas.style.width = `${cssW}px`;
      tempCanvas.style.height = `${cssH}px`;
      tempCanvas.style.position = 'absolute';
      tempCanvas.style.left = '0';
      tempCanvas.style.top = '0';
      tempCanvas.style.opacity = '0';
      tempCanvas.style.pointerEvents = 'none';
      tempCanvas.style.transition = 'opacity 100ms cubic-bezier(0.4, 0, 0.2, 1)';
      tempCanvas.style.touchAction = 'pan-x pan-y pinch-zoom';
      wrapper.appendChild(tempCanvas);

      const tempCtx = tempCanvas.getContext('2d', { alpha: false });
      if (!tempCtx) {
        tempCanvas.remove();
        return;
      }
      tempCtx.imageSmoothingEnabled = true;
      tempCtx.imageSmoothingQuality = 'high';

      const renderTask = page.render({
        canvasContext: tempCtx,
        viewport: page.getViewport({ scale: effectiveScale * dpr }),
      });
      pageRenderTasks.current[pageNumber] = renderTask;
      await renderTask.promise;

      // Déclencher le fondu optique 100ms
      void tempCanvas.offsetHeight;
      tempCanvas.style.opacity = '1';

      setTimeout(() => {
        if (!canvas.isConnected || !wrapper.isConnected) {
          tempCanvas.remove();
          return;
        }
        canvas.width = tempCanvas.width;
        canvas.height = tempCanvas.height;
        canvas.style.width = `${cssW}px`;
        canvas.style.height = `${cssH}px`;
        const mainCtx = canvas.getContext('2d', { alpha: false });
        if (mainCtx) {
          mainCtx.drawImage(tempCanvas, 0, 0);
        }
        tempCanvas.remove();
        renderedScalesMap.current.set(pageNumber, targetZoomScale);
      }, 100);
    } catch (err: any) {
      if (err?.name !== 'RenderingCancelledException') {
        journaliserDiagnosticPwa('pdf-mobile-render', classifierErreurPwa(err), err?.message || `Erreur rendu page ${pageNumber}`, {
          pageNumber,
        });
      }
    } finally {
      if (pageRenderTasks.current[pageNumber]) {
        delete pageRenderTasks.current[pageNumber];
      }
    }
  }, []);

  const maintenirFenetreGlissanteMobile = useCallback(
    (centrePage: number, zoomCible: number) => {
      libererPagesHorsFenetreMobile(centrePage);
      const maxP = maxPagesAutoriseesRef.current || 1;
      const ordre = [centrePage, centrePage + 1, centrePage - 1].filter(
        (p) => p >= 1 && p <= maxP
      );
      ordre.forEach((pNum) => {
        const rendu = renderedScalesMap.current.get(pNum);
        if (rendu === undefined || Math.abs(rendu - zoomCible) >= 0.01) {
          void rasteriserPageMobile(pNum, zoomCible);
        }
      });
    },
    [libererPagesHorsFenetreMobile, rasteriserPageMobile]
  );

  // 🎯 Handoff synchrone atomique à zéro layout shift (Continuité spatiale absolue du point focal)
  const commettreZoomStabilisation = useCallback((targetZoom: number) => {
    const container = containerRef.current;
    const pagesLayer = pagesLayerRef.current;
    if (!container || !pagesLayer || !pdfDocRef.current) return;

    const newZoom = Number(Math.min(Math.max(targetZoom, 0.8), 2.5).toFixed(2));

    const cRect = container.getBoundingClientRect();
    const focalInfo = focalPointRef.current || {
      clientX: cRect.left + container.clientWidth / 2,
      clientY: cRect.top + container.clientHeight / 2,
      focalX: container.clientWidth / 2,
      focalY: container.clientHeight / 2,
    };

    let refElement = refElementRef.current;
    if (!refElement || !refElement.isConnected) {
      refElement = (canvasRefs.current[pageCouranteRef.current] as HTMLElement) ||
                   (wrapperRefs.current[pageCouranteRef.current] as HTMLElement) ||
                   pagesLayer.querySelector<HTMLElement>('.cauzon-page-wrapper');
    }

    const rectBefore = refElement ? refElement.getBoundingClientRect() : null;

    // Coordonnées affines (u, v) normalisées du point focal dans refElement à la dernière frame GPU
    let u = 0.5;
    let v = 0.5;
    if (rectBefore && rectBefore.width > 0 && rectBefore.height > 0) {
      u = (focalInfo.clientX - rectBefore.left) / rectBefore.width;
      v = (focalInfo.clientY - rectBefore.top) / rectBefore.height;
    }

    // 1. Mise à jour de la taille géométrique physique des wrappers et canvas
    const wrappers = pagesLayer.querySelectorAll<HTMLElement>('.cauzon-page-wrapper');
    wrappers.forEach(w => {
      const baseW = Number(w.getAttribute('data-base-width')) || baseWidthRef.current || targetWidthRef.current || 360;
      const baseH = Number(w.getAttribute('data-base-height')) || baseHeightRef.current || Math.floor(baseW * 1.414);
      const immediateWidth = Math.floor(baseW * newZoom);
      const immediateHeight = Math.floor(baseH * newZoom);

      w.style.width = `${immediateWidth}px`;
      w.style.minWidth = `${immediateWidth}px`;
      w.style.maxWidth = 'none';
      w.style.height = `${immediateHeight}px`;
      w.style.minHeight = `${immediateHeight}px`;

      const c = w.querySelector('canvas:not(.cauzon-crossfade-canvas)') as HTMLCanvasElement;
      if (c) {
        c.style.width = `${immediateWidth}px`;
        c.style.height = `${immediateHeight}px`;
      }
      const crossfade = w.querySelector('.cauzon-crossfade-canvas') as HTMLCanvasElement;
      if (crossfade) {
        crossfade.style.width = `${immediateWidth}px`;
        crossfade.style.height = `${immediateHeight}px`;
      }
    });

    // 2. Réinitialisation synchrone du transform GPU à l'état neutre
    pagesLayer.style.transition = 'none';
    pagesLayer.style.transform = 'none';
    pagesLayer.style.transformOrigin = 'top left';
    pagesLayer.style.willChange = 'auto';

    // 3. Compensation par invariance spatiale projective absolue (< 0.5px garanti, 0 saut de repère)
    if (refElement && rectBefore) {
      const rectNow = refElement.getBoundingClientRect();
      const pointNowX = rectNow.left + u * rectNow.width;
      const pointNowY = rectNow.top + v * rectNow.height;

      const shiftX = pointNowX - focalInfo.clientX;
      const shiftY = pointNowY - focalInfo.clientY;

      container.scrollLeft = Math.max(0, Math.round(container.scrollLeft + shiftX));
      container.scrollTop = Math.max(0, Math.round(container.scrollTop + shiftY));
    }

    // Mettre à jour les références et l'état
    committedZoomRef.current = newZoom;
    currentVisualZoomRef.current = newZoom;
    setVisualZoomPercent(Math.round(newZoom * 100));
    refElementRef.current = null;
    focalPointRef.current = null;
    isGestureActiveRef.current = false;

    // 4. Re-rastérisation vectorielle HD de la fenêtre glissante [pageCourante +- 1] + purge hors-fenêtre
    maintenirFenetreGlissanteMobile(pageCouranteRef.current || 1, newZoom);
  }, [maintenirFenetreGlissanteMobile]);

  // 🚀 Animation fluide du double-tap ou des boutons via transition CSS 150ms
  const animerZoomMobile = useCallback((targetZoomCalcul: (prev: number) => number, focalCoords?: { clientX: number; clientY: number }) => {
    const container = containerRef.current;
    const pagesLayer = pagesLayerRef.current;
    if (!container || !pagesLayer) return;

    if (zoomDebounceTimerRef.current) {
      clearTimeout(zoomDebounceTimerRef.current);
    }

    const currentZoom = currentVisualZoomRef.current || committedZoomRef.current || 1.0;
    const nextZoom = Math.min(Math.max(Number(targetZoomCalcul(currentZoom).toFixed(2)), 0.8), 2.5);
    if (nextZoom === currentZoom) return;

    currentVisualZoomRef.current = nextZoom;

    const cRect = container.getBoundingClientRect();
    const clientX = focalCoords ? focalCoords.clientX : (cRect.left + container.clientWidth / 2);
    const clientY = focalCoords ? focalCoords.clientY : (cRect.top + container.clientHeight / 2);
    const focalX = clientX - cRect.left;
    const focalY = clientY - cRect.top;
    focalPointRef.current = { clientX, clientY, focalX, focalY };

    const elUnderPoint = typeof document !== 'undefined' && document.elementFromPoint
      ? document.elementFromPoint(clientX, clientY)
      : null;
    const targetCanvas = (elUnderPoint?.closest('canvas') as HTMLElement) || null;
    const targetWrap = (elUnderPoint?.closest('.cauzon-page-wrapper') as HTMLElement) ||
                       wrapperRefs.current[pageCouranteRef.current] || null;
    refElementRef.current = targetCanvas || targetWrap;
    isGestureActiveRef.current = true;

    const committedZoom = committedZoomRef.current || 1.0;
    const currentVisualScale = nextZoom / committedZoom;

    // Animation via transition CSS douce sur 150ms centrée sur le point focal
    const layerRect = pagesLayer.getBoundingClientRect();
    const originX = clientX - layerRect.left;
    const originY = clientY - layerRect.top;

    pagesLayer.style.transformOrigin = `${originX.toFixed(2)}px ${originY.toFixed(2)}px`;
    pagesLayer.style.willChange = 'transform';
    pagesLayer.style.transition = 'transform 150ms cubic-bezier(0.2, 0, 0, 1)';
    pagesLayer.style.transform = `scale3d(${currentVisualScale.toFixed(4)}, ${currentVisualScale.toFixed(4)}, 1)`;
    setVisualZoomPercent(Math.round(nextZoom * 100));

    // Déclenchement de la re-rastérisation à l'issue de l'animation
    zoomDebounceTimerRef.current = setTimeout(() => {
      commettreZoomStabilisation(nextZoom);
    }, 150);
  }, [commettreZoomStabilisation]);

  // Contrôles manuels (+, -, 100%)
  const zoomer = useCallback(() => {
    animerZoomMobile(prev => prev + 0.25);
  }, [animerZoomMobile]);

  const dezoomer = useCallback(() => {
    animerZoomMobile(prev => prev - 0.25);
  }, [animerZoomMobile]);

  const reinitialiserZoom = useCallback(() => {
    animerZoomMobile(() => 1.0);
  }, [animerZoomMobile]);

  // Synchronisation avec la prop `scale` parente si fournie
  useEffect(() => {
    if (scale !== undefined && scale !== null && scale !== prevPropScaleRef.current) {
      prevPropScaleRef.current = scale;
      commettreZoomStabilisation(scale);
    }
  }, [scale, commettreZoomStabilisation]);

  // Initialisation du document PDF en mode Fit-Width
  useEffect(() => {
    let actif = true;
    let lazyObserver: IntersectionObserver | null = null;
    let pageObserver: IntersectionObserver | null = null;

    async function initialiserMobile() {
      try {
        setChargement(true);
        setErreur(null);

        const [pdfjsLib, pdfData] = await Promise.all([
          chargerPdfJs(),
          extrairePdfBytes(sourceCible, urlFichier),
        ]);
        if (!actif) return;

        const pdf = await ouvrirDocumentPdfJs(pdfjsLib, pdfData, {
          timeoutMs: 14000,
          modeCompatibilite,
        });
        if (!actif) {
          try { pdf.destroy?.(); } catch (_) {}
          return;
        }

        pdfDocRef.current = pdf;
        const totalPages = pdf.numPages;
        setNombrePagesTotal(totalPages);
        onDocumentLoadRef.current?.(totalPages);

        const container = containerRef.current;
        if (!container) return;
        container.innerHTML = '';

        // Conteneur intermédiaire pagesLayer pour zoom GPU unifié
        const pagesLayer = document.createElement('div');
        pagesLayer.className = 'cauzon-mobile-pages-layer';
        pagesLayer.style.display = 'block';
        pagesLayer.style.position = 'relative';
        pagesLayer.style.margin = '0 auto';
        pagesLayer.style.width = '100%';
        pagesLayer.style.transformOrigin = 'top left';
        pagesLayer.style.transform = 'none';
        pagesLayerRef.current = pagesLayer;
        container.appendChild(pagesLayer);

        // Fit-Width automatique au viewport mobile (window.innerWidth - 16px de marges)
        const screenW = typeof window !== 'undefined' ? (window.innerWidth || 360) : 360;
        const fitWidth = Math.max(screenW - 16, 280);
        targetWidthRef.current = fitWidth;

        const page1 = await pdf.getPage(1);
        if (!actif) return;

        const unscaledViewport1 = page1.getViewport({ scale: 1.0 });
        const baseScale = fitWidth / unscaledViewport1.width;
        const defaultDisplayWidth = Math.round(unscaledViewport1.width * baseScale);
        const defaultDisplayHeight = Math.round(unscaledViewport1.height * baseScale);
        baseWidthRef.current = defaultDisplayWidth;
        baseHeightRef.current = defaultDisplayHeight;
        const defaultAspectRatioStr = `${unscaledViewport1.width} / ${unscaledViewport1.height}`;

        let maxPages = totalPages;

        if (estVerrouille && !estAbonneVIP) {
          const limitePagesEffectives = Number(limiteApercuPages) ||
            (limiteApercuType === 'page' ? Number(limiteApercuValeur) : 0) ||
            (limiteApercuType === 'pourcentage' ? Math.max(1, Math.round(totalPages * ((Number(limiteApercuValeur) || 30) / 100))) : 2);
          maxPages = Math.min(Math.max(1, limitePagesEffectives), totalPages);
        }
        maxPagesAutoriseesRef.current = maxPages;

        const wrappersElements: HTMLElement[] = [];

        for (let pageNum = 1; pageNum <= maxPages; pageNum++) {
          const wrapper = document.createElement('div');
          wrapper.className = 'cauzon-page-wrapper';
          wrapper.setAttribute('data-page', String(pageNum));
          wrapper.setAttribute('data-base-width', String(defaultDisplayWidth));
          wrapper.setAttribute('data-base-height', String(defaultDisplayHeight));
          wrapper.style.display = 'block';
          wrapper.style.position = 'relative';
          wrapper.style.width = `${defaultDisplayWidth}px`;
          wrapper.style.minWidth = `${defaultDisplayWidth}px`;
          wrapper.style.height = `${defaultDisplayHeight}px`;
          wrapper.style.minHeight = `${defaultDisplayHeight}px`;
          wrapper.style.margin = '0 auto 12px auto';
          wrapper.style.backgroundColor = '#FFFFFF';
          wrapper.style.borderRadius = '4px';
          wrapper.style.boxShadow = '0 2px 8px rgba(0,0,0,0.10)';
          wrapper.style.overflow = 'hidden';
          wrapper.style.touchAction = 'pan-x pan-y pinch-zoom';
          wrapper.style.setProperty('user-select', 'none', 'important');
          wrapper.style.setProperty('-webkit-user-select', 'none', 'important');

          const placeholder = document.createElement('div');
          placeholder.className = 'cauzon-page-placeholder';
          placeholder.style.display = 'flex';
          placeholder.style.alignItems = 'center';
          placeholder.style.justifyContent = 'center';
          placeholder.style.width = '100%';
          placeholder.style.height = '100%';
          placeholder.style.aspectRatio = defaultAspectRatioStr;
          placeholder.style.color = '#94A3B8';
          placeholder.style.fontSize = '13px';
          placeholder.style.fontWeight = '600';
          placeholder.style.backgroundColor = '#FAFAFA';
          placeholder.innerHTML = `<span>Page ${pageNum}...</span>`;
          wrapper.appendChild(placeholder);

          pagesLayer.appendChild(wrapper);
          wrappersElements.push(wrapper);
          wrapperRefs.current[pageNum] = wrapper;
        }

        // 🛡️ Paywall de blocage après la dernière page gratuite autorisée (uniquement si non-abonné)
        if (estVerrouille && !estAbonneVIP && maxPages < totalPages) {
          const paywallWrapper = document.createElement('div');
          paywallWrapper.className = 'cauzon-paywall-block';
          paywallWrapper.style.display = 'block';
          paywallWrapper.style.width = `${defaultDisplayWidth}px`;
          paywallWrapper.style.maxWidth = '100%';
          paywallWrapper.style.margin = '16px auto 36px auto';
          paywallWrapper.style.backgroundColor = '#FFFFFF';
          paywallWrapper.style.borderRadius = '16px';
          paywallWrapper.style.padding = '24px 16px';
          paywallWrapper.style.boxShadow = '0 8px 30px rgba(107, 17, 36, 0.2)';
          paywallWrapper.style.textAlign = 'center';
          paywallWrapper.style.boxSizing = 'border-box';

          if (estAbonneVIP && creditsAbonnementRestants > 0) {
            paywallWrapper.innerHTML = `
              <div style="font-size: 32px; margin-bottom: 8px;">✨</div>
              <div style="color: #10B981; font-size: 16px; font-weight: 800; margin-bottom: 6px;">
                Inclus dans votre abonnement
              </div>
              <div style="color: #64748B; font-size: 13px; line-height: 1.5; margin-bottom: 16px;">
                Aperçu gratuit terminé (${maxPages} sur ${totalPages} pages).<br/>
                Débloquez ce cours avec votre abonnement (${creditsAbonnementRestants} crédit${creditsAbonnementRestants > 1 ? 's' : ''} restant${creditsAbonnementRestants > 1 ? 's' : ''} sur 10).
              </div>
              <div style="display: flex; flex-direction: column; gap: 10px; width: 100%;">
                <button id="cauzon-btn-acquerir-mobile" style="background-color: #10B981; color: #FFFFFF; border: none; padding: 13px; border-radius: 12px; font-weight: 800; font-size: 14px; cursor: pointer; box-shadow: 0 4px 12px rgba(16,185,129,0.3);">
                  ✨ Acquérir (${creditsAbonnementRestants}/10 disponibles)
                </button>
                <button id="cauzon-btn-achat-mobile" style="background-color: #6B1124; color: #FFFFFF; border: none; padding: 11px; border-radius: 12px; font-weight: 700; font-size: 13px; cursor: pointer;">
                  🛒 Ou acheter définitivement à vie (${prix} FCFA)
                </button>
              </div>
            `;
          } else if (estAbonneVIP && creditsAbonnementRestants <= 0) {
            paywallWrapper.innerHTML = `
              <div style="font-size: 32px; margin-bottom: 8px;">🔒</div>
              <div style="color: #F59E0B; font-size: 16px; font-weight: 800; margin-bottom: 6px;">
                Quota mensuel atteint (10/10)
              </div>
              <div style="color: #64748B; font-size: 13px; line-height: 1.5; margin-bottom: 16px;">
                Aperçu gratuit terminé (${maxPages} sur ${totalPages} pages). Vos 10 cours du mois sont débloqués. Renouvelez votre abonnement ou achetez ce cours à vie.
              </div>
              <div style="display: flex; flex-direction: column; gap: 10px; width: 100%;">
                <button id="cauzon-btn-achat-mobile" style="background-color: #6B1124; color: #FFFFFF; border: none; padding: 13px; border-radius: 12px; font-weight: 800; font-size: 14px; cursor: pointer; box-shadow: 0 4px 12px rgba(107,17,36,0.25);">
                  🛒 Acheter définitivement à vie (${prix} FCFA)
                </button>
                <button id="cauzon-btn-vip-mobile" style="background-color: #D97706; color: #FFFFFF; border: none; padding: 12px; border-radius: 12px; font-weight: 800; font-size: 13.5px; cursor: pointer;">
                  👑 Renouveler l'abonnement (1 000 FCFA / 10 cours)
                </button>
              </div>
            `;
          } else {
            paywallWrapper.innerHTML = `
              <div style="font-size: 32px; margin-bottom: 8px;">🔒</div>
              <div style="color: #6B1124; font-size: 16px; font-weight: 800; margin-bottom: 6px;">
                Aperçu gratuit terminé (${maxPages} sur ${totalPages} pages)
              </div>
              <div style="color: #64748B; font-size: 13px; line-height: 1.5; margin-bottom: 16px;">
                Débloquez l'intégralité du cours de <strong>${totalPages} pages</strong> pour poursuivre vos révisions.
              </div>
              <div style="display: flex; flex-direction: column; gap: 10px; width: 100%;">
                <button id="cauzon-btn-achat-mobile" style="background-color: #6B1124; color: #FFFFFF; border: none; padding: 13px; border-radius: 12px; font-weight: 800; font-size: 14px; cursor: pointer; box-shadow: 0 4px 12px rgba(107,17,36,0.25);">
                  🛒 Débloquer le cours (${prix} FCFA)
                </button>
                <button id="cauzon-btn-vip-mobile" style="background-color: #D97706; color: #FFFFFF; border: none; padding: 12px; border-radius: 12px; font-weight: 800; font-size: 13.5px; cursor: pointer;">
                  👑 Abonnement (1 000 FCFA / 10 cours)
                </button>
              </div>
            `;
          }

          pagesLayer.appendChild(paywallWrapper);
          const bAcquerir = paywallWrapper.querySelector('#cauzon-btn-acquerir-mobile') as HTMLButtonElement | null;
          const bAchat = paywallWrapper.querySelector('#cauzon-btn-achat-mobile') as HTMLButtonElement | null;
          const bVip = paywallWrapper.querySelector('#cauzon-btn-vip-mobile') as HTMLButtonElement | null;
          if (bAcquerir) bAcquerir.onclick = () => onAcquerirRef.current?.();
          if (bAchat) bAchat.onclick = () => onAcheterRef.current?.();
          if (bVip) bVip.onclick = () => onVipRef.current?.();
        }

        // 🚀 Rendu prioritaire Page 1 (< 800 ms) + préchauffage Page 2 (fenêtre glissante +- 1)
        pageCouranteRef.current = 1;
        await rasteriserPageMobile(1, committedZoomRef.current, page1);
        if (!actif) return;

        setChargement(false);
        if (maxPages >= 2) {
          void rasteriserPageMobile(2, committedZoomRef.current);
        }

        // Lazy-rendering borné à la fenêtre glissante [pageCourante +- 1]
        lazyObserver = new IntersectionObserver(
          (entries) => {
            for (const entry of entries) {
              if (entry.isIntersecting) {
                const pageAttr = entry.target.getAttribute('data-page');
                if (pageAttr) {
                  const pNum = parseInt(pageAttr, 10);
                  if (Math.abs(pNum - pageCouranteRef.current) > FENETRE_GLISSANTE_MOBILE_RAYON) {
                    continue;
                  }
                  const rendu = renderedScalesMap.current.get(pNum);
                  if (rendu === undefined || rendu !== committedZoomRef.current) {
                    rasteriserPageMobile(pNum, committedZoomRef.current);
                  }
                }
              }
            }
          },
          { root: container, rootMargin: '300px 0px 300px 0px' }
        );

        wrappersElements.forEach(w => lazyObserver?.observe(w));

        pageObserver = new IntersectionObserver(
          (entries) => {
            let nouvellePageActive: number | null = null;
            for (const entry of entries) {
              const pageAttr = entry.target.getAttribute('data-page');
              if (pageAttr) {
                const pNum = parseInt(pageAttr, 10);
                if (entry.isIntersecting) {
                  pagesVisiblesRef.current.add(pNum);
                  nouvellePageActive = pNum;
                } else {
                  pagesVisiblesRef.current.delete(pNum);
                }
              }
            }
            if (nouvellePageActive !== null && nouvellePageActive !== pageCouranteRef.current) {
              pageCouranteRef.current = nouvellePageActive;
              setPageCourante(nouvellePageActive);
              onPageChangeRef.current?.(nouvellePageActive, totalPages);
              maintenirFenetreGlissanteMobile(nouvellePageActive, committedZoomRef.current);
            }
          },
          { root: container, threshold: 0.1 }
        );

        wrappersElements.forEach(w => pageObserver?.observe(w));
      } catch (err: any) {
        journaliserDiagnosticPwa('pdf-mobile-init', classifierErreurPwa(err), err?.message || 'Erreur chargement PDF mobile', {
          source: sourceCible || '',
          modeCompatibilite,
        });
        if (actif) {
          setErreur(err?.message || 'Impossible d\'afficher le document.');
          setChargement(false);
          onErrorRef.current?.(err);
        }
      }
    }

    initialiserMobile();

    return () => {
      actif = false;
      if (lazyObserver) lazyObserver.disconnect();
      if (pageObserver) pageObserver.disconnect();
      if (zoomDebounceTimerRef.current) clearTimeout(zoomDebounceTimerRef.current);

      Object.keys(pageRenderTasks.current).forEach(key => {
        try { pageRenderTasks.current[Number(key)]?.cancel(); } catch (_) {}
      });
      pageRenderTasks.current = {};
      Object.values(canvasRefs.current).forEach((canvas) => {
        try {
          canvas.width = 0;
          canvas.height = 0;
        } catch (_) {}
      });
      canvasRefs.current = {};
      Object.keys(pageInstancesRef.current).forEach((key) => {
        try { pageInstancesRef.current[Number(key)]?.cleanup?.(); } catch (_) {}
      });
      pageInstancesRef.current = {};
      wrapperRefs.current = {};
      pagesVisiblesRef.current.clear();
      renderedScalesMap.current.clear();

      if (pdfDocRef.current) {
        try { pdfDocRef.current.destroy?.(); } catch (_) {}
        pdfDocRef.current = null;
      }

      if (containerRef.current) {
        containerRef.current.innerHTML = '';
      }
      pagesLayerRef.current = null;
    };
  }, [sourceCible, urlFichier, estVerrouille, limiteApercuPages, limiteApercuType, limiteApercuValeur, prix, estAbonneVIP, creditsAbonnementRestants, tentativeKey, modeCompatibilite, rasteriserPageMobile, maintenirFenetreGlissanteMobile]);

  // Écouteur tactile natif haute précision pour Pinch-to-zoom (2 doigts) & Double-tap
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const onTouchStart = (e: TouchEvent) => {
      const pagesLayer = pagesLayerRef.current;
      if (!pagesLayer) return;

      if (e.touches.length === 1) {
        const now = Date.now();
        const touch = e.touches[0];
        // Double-tap : délai strict < 280ms
        if (now - lastTapTimeRef.current < 280) {
          e.preventDefault();
          const targetZoom = committedZoomRef.current > 1.2 ? 1.0 : 2.0;
          animerZoomMobile(() => targetZoom, { clientX: touch.clientX, clientY: touch.clientY });
          lastTapTimeRef.current = 0;
          return;
        }
        lastTapTimeRef.current = now;
      } else if (e.touches.length === 2) {
        // Début de pincement tactile (Pinch-to-zoom 2 doigts)
        isGestureActiveRef.current = true;
        const t0 = e.touches[0];
        const t1 = e.touches[1];
        const dist = Math.hypot(t0.clientX - t1.clientX, t0.clientY - t1.clientY);
        initialPinchDistRef.current = dist;
        initialZoomOnPinchRef.current = committedZoomRef.current || 1.0;

        const midX = (t0.clientX + t1.clientX) / 2;
        const midY = (t0.clientY + t1.clientY) / 2;
        const cRect = container.getBoundingClientRect();
        const focalX = midX - cRect.left;
        const focalY = midY - cRect.top;
        focalPointRef.current = { clientX: midX, clientY: midY, focalX, focalY };

        const elUnderPoint = typeof document !== 'undefined' && document.elementFromPoint
          ? document.elementFromPoint(midX, midY)
          : null;
        const targetCanvas = (elUnderPoint?.closest('canvas') as HTMLElement) || null;
        const targetWrap = (elUnderPoint?.closest('.cauzon-page-wrapper') as HTMLElement) ||
                           wrapperRefs.current[pageCouranteRef.current] || null;
        refElementRef.current = targetCanvas || targetWrap;

        // Origine exacte dans le repère local de pagesLayer
        const layerRect = pagesLayer.getBoundingClientRect();
        const originX = midX - layerRect.left;
        const originY = midY - layerRect.top;

        pagesLayer.style.transition = 'none';
        pagesLayer.style.willChange = 'transform';
        pagesLayer.style.transformOrigin = `${originX.toFixed(2)}px ${originY.toFixed(2)}px`;
      }
    };

    const onTouchMove = (e: TouchEvent) => {
      const pagesLayer = pagesLayerRef.current;
      if (!pagesLayer) return;

      if (isGestureActiveRef.current && e.touches.length === 2 && initialPinchDistRef.current > 0) {
        e.preventDefault();
        const t0 = e.touches[0];
        const t1 = e.touches[1];
        const dist = Math.hypot(t0.clientX - t1.clientX, t0.clientY - t1.clientY);
        const factor = dist / initialPinchDistRef.current;
        const liveZoom = Math.min(Math.max(initialZoomOnPinchRef.current * factor, 0.8), 2.8);
        currentVisualZoomRef.current = liveZoom;

        const committedZoom = committedZoomRef.current || 1.0;
        const liveScale = liveZoom / committedZoom;

        // Transformation GPU directe à 60/120 FPS sans re-rendu PDF.js
        pagesLayer.style.transform = `scale3d(${liveScale.toFixed(4)}, ${liveScale.toFixed(4)}, 1)`;
        setVisualZoomPercent(Math.round(liveZoom * 100));

        // Debounce de stabilisation de 140ms
        if (zoomDebounceTimerRef.current) {
          clearTimeout(zoomDebounceTimerRef.current);
        }
        zoomDebounceTimerRef.current = setTimeout(() => {
          commettreZoomStabilisation(currentVisualZoomRef.current);
        }, 140);
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      if (isGestureActiveRef.current && e.touches.length < 2) {
        initialPinchDistRef.current = 0;
        // Laisser le debounce de 140ms stabiliser ou forcer le handoff immédiat
        if (zoomDebounceTimerRef.current) {
          clearTimeout(zoomDebounceTimerRef.current);
        }
        zoomDebounceTimerRef.current = setTimeout(() => {
          commettreZoomStabilisation(currentVisualZoomRef.current);
        }, 80);
      }
    };

    container.addEventListener('touchstart', onTouchStart, { passive: false });
    container.addEventListener('touchmove', onTouchMove, { passive: false });
    container.addEventListener('touchend', onTouchEnd);

    return () => {
      container.removeEventListener('touchstart', onTouchStart);
      container.removeEventListener('touchmove', onTouchMove);
      container.removeEventListener('touchend', onTouchEnd);
    };
  }, [commettreZoomStabilisation, animerZoomMobile]);

  return (
    <div
      ref={rootRef}
      style={{
        width: '100%',
        maxWidth: '100vw',
        height: '100%',
        overflow: 'hidden',
        position: 'relative',
        backgroundColor: estSombre ? '#0F172A' : '#F1F5F9',
        display: 'flex',
        flexDirection: 'column',
        userSelect: 'none',
        WebkitUserSelect: 'none',
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <style>{`
        .cauzon-mobile-scroll-container {
          flex: 1 1 auto !important;
          min-height: 0 !important;
          width: 100% !important;
          overflow-y: auto !important;
          overflow-x: auto !important;
          overflow-anchor: none !important;
          -webkit-overflow-scrolling: touch !important;
          touch-action: pan-x pan-y pinch-zoom !important;
          padding: 10px 8px 110px 8px !important;
          box-sizing: border-box !important;
          overscroll-behavior-y: contain !important;
        }
        .cauzon-mobile-pages-layer {
          display: block !important;
          position: relative !important;
          margin: 0 auto !important;
          width: 100% !important;
          box-sizing: border-box !important;
        }
        .cauzon-page-wrapper {
          display: block !important;
          margin: 0 auto 12px auto !important;
          flex-shrink: 0 !important;
          box-sizing: border-box !important;
          position: relative !important;
          user-select: none !important;
          -webkit-user-select: none !important;
        }
        .cauzon-page-wrapper canvas {
          display: block !important;
          margin: 0 auto !important;
          flex-shrink: 0 !important;
          user-select: none !important;
          -webkit-user-select: none !important;
        }
        @keyframes cauzon-spin {
          to { transform: rotate(360deg); }
        }
      `}</style>

      {/* En-tête compact mobile/iOS PWA standalone (bouton Retour + titre + safe-area) */}
      <div
        style={{
          flexShrink: 0,
          display: 'flex',
          alignItems: 'center',
          gap: '10px',
          paddingTop: 'calc(env(safe-area-inset-top, 0px) + 10px)',
          paddingBottom: '10px',
          paddingLeft: '12px',
          paddingRight: '14px',
          backgroundColor: '#6B1124',
          color: '#FAF6EB',
          boxShadow: '0 2px 8px rgba(0, 0, 0, 0.16)',
          zIndex: 20,
        }}
      >
        {onFermer && (
          <button
            onClick={onFermer}
            aria-label="Retour"
            style={{
              background: 'rgba(255, 255, 255, 0.15)',
              border: 'none',
              color: '#FAF6EB',
              width: '34px',
              height: '34px',
              borderRadius: '17px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: '18px',
              fontWeight: 700,
              cursor: 'pointer',
              flexShrink: 0,
            }}
          >
            ←
          </button>
        )}
        <div
          style={{
            flex: 1,
            minWidth: 0,
            fontSize: '14px',
            fontWeight: 700,
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            fontFamily: 'system-ui, -apple-system, sans-serif',
          }}
        >
          {titre || 'Document cauZon'}
        </div>
        {nombrePagesTotal > 0 && !chargement && !erreur && (
          <div
            style={{
              fontSize: '11.5px',
              fontWeight: 800,
              backgroundColor: 'rgba(255, 255, 255, 0.16)',
              padding: '4px 9px',
              borderRadius: '999px',
              flexShrink: 0,
              fontFamily: 'system-ui, -apple-system, sans-serif',
            }}
          >
            {pageCourante}/{nombrePagesTotal}
          </div>
        )}
      </div>

      {/* Zone de contenu relative pour overlay chargement / erreur sans recouvrir le bouton Retour */}
      <div style={{ flex: 1, minHeight: 0, position: 'relative', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
      {/* Conteneur défilant PWA Mobile */}
      <div
        ref={containerRef}
        className="cauzon-mobile-scroll-container"
        style={{
          visibility: chargement || erreur ? 'hidden' : 'visible',
          overflowAnchor: 'none',
        } as any}
      />

      {/* Chargement réactif mobile */}
      {chargement && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: estSombre ? '#0F172A' : '#F8FAFC',
            gap: '12px',
            zIndex: 10,
          }}
        >
          <div
            style={{
              width: '36px',
              height: '36px',
              border: '3.5px solid rgba(107, 17, 36, 0.15)',
              borderTopColor: '#6B1124',
              borderRadius: '50%',
              animation: 'cauzon-spin 0.8s linear infinite',
            }}
          />
          <div style={{ color: '#6B1124', fontSize: '14px', fontWeight: 700 }}>
            Chargement optimisé smartphone...
          </div>
          <div style={{ color: '#64748B', fontSize: '11px' }}>
            Rendu haute résolution Retina
          </div>
        </div>
      )}

      {/* Écran d'erreur mobile */}
      {erreur && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: estSombre ? '#0F172A' : '#F8FAFC',
            padding: '20px',
            textAlign: 'center',
            gap: '10px',
            zIndex: 10,
          }}
        >
          <div style={{ fontSize: '32px' }}>⚠️</div>
          <div style={{ color: '#0F172A', fontSize: '15px', fontWeight: 700 }}>
            Document inaccessible
          </div>
          <div style={{ color: '#64748B', fontSize: '12px', maxWidth: '280px' }}>
            {erreur}
          </div>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', justifyContent: 'center', marginTop: '6px' }}>
            <button
              onClick={reessayerChargement}
              style={{
                padding: '9px 18px',
                borderRadius: '10px',
                backgroundColor: '#6B1124',
                color: '#FFFFFF',
                border: 'none',
                fontWeight: 700,
                fontSize: '12px',
                cursor: 'pointer',
              }}
            >
              🔄 Réessayer (flux frais)
            </button>
            <button
              onClick={() => {
                setModeCompatibilite(true);
                setErreur(null);
                setChargement(true);
                setTentativeKey((k) => k + 1);
              }}
              style={{
                padding: '9px 14px',
                borderRadius: '10px',
                backgroundColor: estSombre ? '#1E293B' : '#E2E8F0',
                color: estSombre ? '#F1F5F9' : '#1E293B',
                border: 'none',
                fontWeight: 700,
                fontSize: '12px',
                cursor: 'pointer',
              }}
            >
              🛡️ Mode compatibilité
            </button>
          </div>
        </div>
      )}

      {/* Barre d'outils mobile ergonomique */}
      {!chargement && !erreur && nombrePagesTotal > 0 && (
        <div
          style={{
            position: 'fixed',
            bottom: '16px',
            left: '50%',
            transform: 'translateX(-50%)',
            backgroundColor: 'rgba(15, 23, 42, 0.92)',
            color: '#FFFFFF',
            padding: '4px 8px',
            borderRadius: '26px',
            display: 'flex',
            alignItems: 'center',
            gap: '6px',
            boxShadow: '0 6px 20px rgba(0, 0, 0, 0.35)',
            zIndex: 30,
            backdropFilter: 'blur(10px)',
            border: '1px solid rgba(255, 255, 255, 0.15)',
          }}
        >
          <button
            onClick={dezoomer}
            disabled={visualZoomPercent <= 80}
            style={{
              background: 'rgba(255, 255, 255, 0.12)',
              border: 'none',
              color: visualZoomPercent <= 80 ? 'rgba(255,255,255,0.3)' : '#FFFFFF',
              width: '30px',
              height: '30px',
              borderRadius: '50%',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: '16px',
              fontWeight: 800,
            }}
            title="Dézoomer"
          >
            −
          </button>

          <button
            onClick={reinitialiserZoom}
            style={{
              background: 'none',
              border: 'none',
              color: '#FFFFFF',
              padding: '3px 8px',
              fontSize: '12px',
              fontWeight: 700,
              display: 'flex',
              alignItems: 'center',
              gap: '4px',
            }}
            title="Toucher pour réinitialiser à 100%"
          >
            <span>{pageCourante}/{nombrePagesTotal}</span>
            {visualZoomPercent !== 100 && (
              <span
                style={{
                  backgroundColor: 'rgba(56, 189, 248, 0.22)',
                  color: '#38BDF8',
                  padding: '1px 5px',
                  borderRadius: '6px',
                  fontSize: '10px',
                  fontWeight: 800,
                }}
              >
                {visualZoomPercent}%
              </span>
            )}
          </button>

          <button
            onClick={zoomer}
            disabled={visualZoomPercent >= 250}
            style={{
              background: 'rgba(255, 255, 255, 0.12)',
              border: 'none',
              color: visualZoomPercent >= 250 ? 'rgba(255,255,255,0.3)' : '#FFFFFF',
              width: '30px',
              height: '30px',
              borderRadius: '50%',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: '16px',
              fontWeight: 800,
            }}
            title="Zoomer"
          >
            +
          </button>
        </div>
      )}
      </div>
    </div>
  );
};

export default LecteurPwaMobile;

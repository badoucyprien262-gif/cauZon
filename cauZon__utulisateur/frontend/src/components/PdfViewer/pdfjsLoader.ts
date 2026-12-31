import {
  classifierErreurPwa,
  journaliserDiagnosticPwa,
  type CodeDiagnosticPwa,
} from '../../utils/diagnosticPwa';

// Moteur PDF.js auto-hébergé en local sur app.cauzon.ci (0 dépendance réseau tiers en production)
export const PDFJS_SCRIPT_SRC = '/pdf.min.js';
export const PDFJS_WORKER_SRC = '/pdf.worker.min.js';
export const PDFJS_CMAP_URL = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/2.16.105/cmaps/';

export class PdfChargementErreur extends Error {
  diagnosticCode: CodeDiagnosticPwa;
  httpStatus?: number;

  constructor(message: string, diagnosticCode: CodeDiagnosticPwa, httpStatus?: number) {
    super(message);
    this.name = 'PdfChargementErreur';
    this.diagnosticCode = diagnosticCode;
    this.httpStatus = httpStatus;
  }
}

const PDFJS_FALLBACK_SCRIPT_SRC = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/2.16.105/pdf.min.js';
const PDFJS_FALLBACK_WORKER_SRC = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/2.16.105/pdf.worker.min.js';
const PDFJS_FALLBACK2_SCRIPT_SRC = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@2.16.105/build/pdf.min.js';
const PDFJS_FALLBACK2_WORKER_SRC = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@2.16.105/build/pdf.worker.min.js';

let pdfjsPromise: Promise<any> | null = null;
let activeWorkerSrc = PDFJS_WORKER_SRC;

function injecterScriptPdfJs(src: string, workerSrc: string, timeoutMs = 9000): Promise<any> {
  return new Promise((resolve, reject) => {
    const win = window as any;
    if (win.pdfjsLib) {
      activeWorkerSrc = workerSrc;
      win.pdfjsLib.GlobalWorkerOptions.workerSrc = workerSrc;
      resolve(win.pdfjsLib);
      return;
    }

    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };

    const script = document.createElement('script');
    script.src = src;
    script.async = true;
    script.crossOrigin = 'anonymous';

    const timer = setTimeout(() => {
      finish(() => reject(new Error(`Délai dépassé lors du chargement du moteur PDF (${src}).`)));
    }, timeoutMs);

    script.onload = () => {
      finish(() => {
        if (win.pdfjsLib) {
          activeWorkerSrc = workerSrc;
          win.pdfjsLib.GlobalWorkerOptions.workerSrc = workerSrc;
          resolve(win.pdfjsLib);
        } else {
          reject(new Error('Moteur PDF.js non initialisé après chargement du script.'));
        }
      });
    };

    script.onerror = () => {
      finish(() => reject(new Error('Échec réseau lors du chargement du moteur PDF.js.')));
    };

    document.head.appendChild(script);
  });
}

/**
 * Charge dynamiquement PDF.js sur Web/PWA avec :
 * - détection immédiate d'un `<script defer>` déjà présent dans index.html (sans jamais se bloquer),
 * - timeout strict + bascule automatique vers un CDN secondaire (jsDelivr),
 * - réinitialisation de la promesse en cas d'échec pour que "Réessayer" fonctionne toujours.
 */
export function chargerPdfJs(): Promise<any> {
  if (typeof window === 'undefined') return Promise.reject(new Error('Environnement non navigateur'));

  const win = window as any;
  if (win.pdfjsLib) {
    win.pdfjsLib.GlobalWorkerOptions.workerSrc = activeWorkerSrc;
    return Promise.resolve(win.pdfjsLib);
  }

  if (pdfjsPromise) return pdfjsPromise;

  pdfjsPromise = (async () => {
    // 1. Si le script différé injecté dans index.html est déjà présent, attendre brièvement (max 4,5 s)
    const existing = document.querySelector(`script[src="${PDFJS_SCRIPT_SRC}"]`) as HTMLScriptElement | null;
    if (existing) {
      const loadedFromExisting = await new Promise<boolean>((resolve) => {
        if (win.pdfjsLib) {
          resolve(true);
          return;
        }
        let done = false;
        const finish = (ok: boolean) => {
          if (done) return;
          done = true;
          clearInterval(poll);
          clearTimeout(timer);
          resolve(ok);
        };
        const onLoad = () => finish(Boolean(win.pdfjsLib));
        const onError = () => finish(false);
        existing.addEventListener('load', onLoad, { once: true });
        existing.addEventListener('error', onError, { once: true });
        const poll = setInterval(() => {
          if (win.pdfjsLib) finish(true);
        }, 120);
        const timer = setTimeout(() => finish(Boolean(win.pdfjsLib)), 4500);
      });

      if (loadedFromExisting && win.pdfjsLib) {
        activeWorkerSrc = PDFJS_WORKER_SRC;
        win.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_SRC;
        return win.pdfjsLib;
      }
    }

    // 2. Injection prioritaire depuis /pdf.min.js (même origine, 0 dépendance CDN), puis repli CDN si dev local
    try {
      return await injecterScriptPdfJs(PDFJS_SCRIPT_SRC, PDFJS_WORKER_SRC, 6000);
    } catch (_) {
      try {
        return await injecterScriptPdfJs(PDFJS_FALLBACK_SCRIPT_SRC, PDFJS_FALLBACK_WORKER_SRC, 8000);
      } catch (__) {
        return await injecterScriptPdfJs(PDFJS_FALLBACK2_SCRIPT_SRC, PDFJS_FALLBACK2_WORKER_SRC, 9000);
      }
    }
  })().catch((err) => {
    // Toujours libérer le cache promesse en cas d'erreur pour permettre un vrai nouvel essai
    pdfjsPromise = null;
    journaliserDiagnosticPwa('pdfjs-engine', 'ENGINE_LOAD', err?.message || 'Echec chargement PDF.js');
    throw new PdfChargementErreur(
      err?.message || 'Impossible de charger le moteur de lecture PDF.',
      'ENGINE_LOAD'
    );
  });

  return pdfjsPromise;
}

export interface OptionsOuverturePdfJs {
  timeoutMs?: number;
  modeCompatibilite?: boolean;
}

/**
 * Ouvre un document PDF via PDF.js en chaîne à étages :
 * 1. Ouverture standard (sans worker sur iOS WebKit ou worker cross-origin, avec worker sur même origine).
 * 2. Repli automatique en mode compatibilité (`disableWorker: true`, `stopAtErrors: false`,
 *    `disableFontFace: true`, `isEvalSupported: false`) si le parsing échoue sur un PDF exotique.
 */
export async function ouvrirDocumentPdfJs(
  pdfjsLib: any,
  pdfBytes: Uint8Array,
  timeoutOrOptions: number | OptionsOuverturePdfJs = 14000
): Promise<any> {
  const timeoutMs =
    typeof timeoutOrOptions === 'number' ? timeoutOrOptions : timeoutOrOptions.timeoutMs ?? 14000;
  const modeCompatForce =
    typeof timeoutOrOptions === 'object' ? Boolean(timeoutOrOptions.modeCompatibilite) : false;

  const isCrossOriginWorker = (() => {
    try {
      if (typeof window === 'undefined' || !activeWorkerSrc) return true;
      return new URL(activeWorkerSrc, window.location.href).origin !== window.location.origin;
    } catch {
      return true;
    }
  })();

  const isIosWebKit =
    typeof navigator !== 'undefined' &&
    (/iPhone|iPad|iPod/i.test(navigator.userAgent || '') ||
      (/Macintosh/i.test(navigator.userAgent || '') && (navigator.maxTouchPoints || 0) > 1));

  const executerOuverture = (
    disableWorker: boolean,
    limiteMs: number,
    cloneBytes: boolean,
    compatibilite: boolean
  ): Promise<any> => {
    return new Promise((resolve, reject) => {
      let settled = false;
      const dataPayload = cloneBytes ? new Uint8Array(pdfBytes) : pdfBytes;
      const loadingTask = pdfjsLib.getDocument({
        data: dataPayload,
        cMapUrl: PDFJS_CMAP_URL,
        cMapPacked: true,
        disableWorker,
        isEvalSupported: false,
        ...(compatibilite
          ? {
              stopAtErrors: false,
              disableFontFace: true,
              disableRange: true,
              disableStream: true,
              disableAutoFetch: true,
            }
          : {}),
      });

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          loadingTask.destroy?.();
        } catch (_) {}
        reject(new PdfChargementErreur('TIMEOUT_PDFJS_OPEN', 'TIMEOUT'));
      }, limiteMs);

      loadingTask.promise
        .then((pdfDoc: any) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(pdfDoc);
        })
        .catch((err: any) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          reject(err);
        });
    });
  };

  if (modeCompatForce) {
    try {
      return await executerOuverture(true, timeoutMs, true, true);
    } catch (err: any) {
      const code = classifierErreurPwa(err);
      journaliserDiagnosticPwa('pdfjs-parse', code, err?.message || 'Echec mode compatibilite', {
        bytes: pdfBytes.byteLength,
        mode: 'compat',
      });
      if (code === 'TIMEOUT') {
        throw new PdfChargementErreur("L'analyse du PDF a pris trop de temps. Appuyez sur Réessayer.", 'TIMEOUT');
      }
      throw new PdfChargementErreur(
        "Impossible d'analyser ce fichier PDF (format endommagé ou incompatible).",
        code === 'FORMAT_PDF' ? 'FORMAT_PDF' : 'PARSE_PDF'
      );
    }
  }

  // Étape 1 : tentative nominale (worker same-origin hors iOS, sinon main-thread direct)
  try {
    if (isCrossOriginWorker || isIosWebKit) {
      return await executerOuverture(true, timeoutMs, true, false);
    }
    return await executerOuverture(false, Math.min(5000, timeoutMs), true, false);
  } catch (err: any) {
    const codeEtape1 = classifierErreurPwa(err);
    journaliserDiagnosticPwa(
      'pdfjs-parse',
      codeEtape1,
      `Passe 1 echouee (${err?.message || 'erreur'}), bascule mode compatibilite`,
      { bytes: pdfBytes.byteLength, isIosWebKit }
    );
  }

  // Étape 2 : repli sécurisé en mode compatibilité (polices tolérantes, sans worker, stopAtErrors: false)
  try {
    return await executerOuverture(true, timeoutMs, false, true);
  } catch (fallbackErr: any) {
    const codeFinal = classifierErreurPwa(fallbackErr);
    journaliserDiagnosticPwa(
      'pdfjs-parse',
      codeFinal,
      fallbackErr?.message || 'Echec parsing PDF apres repli compatibilite',
      { bytes: pdfBytes.byteLength }
    );
    if (codeFinal === 'TIMEOUT') {
      throw new PdfChargementErreur("L'analyse du PDF a pris trop de temps. Appuyez sur Réessayer.", 'TIMEOUT');
    }
    throw new PdfChargementErreur(
      "Impossible d'ouvrir ce fichier PDF (format endommagé ou incompatible).",
      codeFinal === 'FORMAT_PDF' ? 'FORMAT_PDF' : 'PARSE_PDF'
    );
  }
}

/**
 * Normalise et sécurise une URL de document PDF.
 * RÈGLE CRITIQUE : ne JAMAIS ré-encoder une URL signée (AWS SigV4 `X-Amz-Signature`,
 * `token=`, etc.), car `encodeURI(decodeURI(...))` décode les caractères RFC 3986
 * (`%21`, `%27`, `%28`, `%29`, `%2A`…) et casse instantanément la signature R2 (HTTP 403).
 */
export function normaliserUrlSecurisee(rawUrl: string): string {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (trimmed.startsWith('data:') || trimmed.startsWith('blob:')) return trimmed;
  if (
    /[?&](X-Amz-Signature|X-Amz-Algorithm|Signature|token)=/i.test(trimmed) ||
    /%[0-9A-Fa-f]{2}/.test(trimmed)
  ) {
    return trimmed;
  }
  try {
    return encodeURI(trimmed);
  } catch {
    return trimmed;
  }
}

function contientSignaturePdf(bytes: Uint8Array): boolean {
  if (!bytes || bytes.byteLength < 5) return false;
  const maxCheck = Math.min(bytes.byteLength - 4, 1024);
  for (let i = 0; i <= maxCheck; i++) {
    if (
      bytes[i] === 0x25 && // %
      bytes[i + 1] === 0x50 && // P
      bytes[i + 2] === 0x44 && // D
      bytes[i + 3] === 0x46 // F
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Extrait et normalise les octets PDF depuis une source URL, blob:, dataURI ou Uint8Array
 * avec timeout réseau maîtrisé (35 s) et erreurs explicites (CORS / réseau / timeout).
 */
export async function extrairePdfBytes(
  sourceCible: string | null,
  urlFichier: string | Uint8Array | null | undefined
): Promise<Uint8Array> {
  if (urlFichier instanceof Uint8Array) {
    return urlFichier;
  }

  const rawSource = sourceCible || (typeof urlFichier === 'string' ? urlFichier : null);
  if (!rawSource) {
    throw new Error('Aucune source PDF disponible pour ce document.');
  }

  const source = normaliserUrlSecurisee(rawSource);

  if (
    source.startsWith('data:application/pdf') ||
    (!source.startsWith('http') && !source.startsWith('blob:') && source.length > 500)
  ) {
    const clean = source.replace(/^data:application\/pdf;base64,/i, '').trim();
    const binary = atob(clean);
    const pdfData = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      pdfData[i] = binary.charCodeAt(i);
    }
    return pdfData;
  }

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timeoutId = controller ? setTimeout(() => controller.abort(), 35000) : null;

  try {
    const res = await fetch(source, {
      ...(controller ? { signal: controller.signal } : {}),
      ...(source.startsWith('http')
        ? {
            mode: 'cors' as RequestMode,
            credentials: 'omit' as RequestCredentials,
            cache: 'no-store' as RequestCache,
          }
        : {}),
    });

    if (!res.ok) {
      const code = classifierErreurPwa(null, res.status);
      journaliserDiagnosticPwa('pdf-fetch', code, `Reponse HTTP ${res.status}`, {
        status: res.status,
        url: source,
      });
      if (res.status === 403 || res.status === 401) {
        throw new PdfChargementErreur(
          `Lien de lecture expiré ou accès refusé (HTTP ${res.status}). Appuyez sur Réessayer.`,
          code,
          res.status
        );
      }
      if (res.status === 404) {
        throw new PdfChargementErreur(
          'Document introuvable sur le stockage sécurisé (HTTP 404).',
          'HTTP_404',
          404
        );
      }
      throw new PdfChargementErreur(`Erreur de téléchargement du PDF (HTTP ${res.status}).`, code, res.status);
    }

    const buf = await res.arrayBuffer();
    const bytes = new Uint8Array(buf);
    if (!contientSignaturePdf(bytes)) {
      journaliserDiagnosticPwa('pdf-fetch', 'FORMAT_PDF', 'Signature %PDF- absente du flux recu', {
        bytes: bytes.byteLength,
        contentType: res.headers.get('content-type') || '',
        url: source,
      });
      throw new PdfChargementErreur(
        'Le fichier reçu n’est pas un document PDF valide. Appuyez sur Réessayer.',
        'FORMAT_PDF'
      );
    }
    return bytes;
  } catch (err: any) {
    if (err instanceof PdfChargementErreur) {
      throw err;
    }
    if (err?.name === 'AbortError') {
      journaliserDiagnosticPwa('pdf-fetch', 'TIMEOUT', 'Delai 35s depasse sur fetch PDF', { url: source });
      throw new PdfChargementErreur(
        'Le téléchargement du PDF a dépassé le délai (connexion trop lente). Appuyez sur Réessayer.',
        'TIMEOUT'
      );
    }

    if (err instanceof TypeError) {
      const estBlob = source.startsWith('blob:');
      const code = estBlob ? 'FORMAT_PDF' : 'CORS';
      journaliserDiagnosticPwa(
        'pdf-fetch',
        code,
        estBlob ? 'Blob local revoque ou inaccessible' : 'Blocage CORS R2 ou coupure reseau sur fetch()',
        { url: source }
      );
      throw new PdfChargementErreur(
        estBlob
          ? 'La copie hors-ligne locale est expirée. Rechargement depuis le serveur...'
          : 'Téléchargement impossible (blocage CORS du stockage R2 ou coupure réseau). Vérifiez votre connexion et appuyez sur Réessayer.',
        code
      );
    }

    const code = classifierErreurPwa(err);
    journaliserDiagnosticPwa('pdf-fetch', code, err?.message || 'Erreur inattendue fetch PDF', { url: source });
    throw new PdfChargementErreur(
      err?.message || 'Le document PDF n’a pas pu être chargé (connexion instable ou fichier inaccessible).',
      code
    );
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}

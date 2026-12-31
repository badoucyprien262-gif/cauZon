// ==============================================================================
// 🩺 cauZon — Journalisation Diagnostique PWA (Zéro Exposition de Secrets)
// Fichier : src/utils/diagnosticPwa.ts
//
// - Actif uniquement en mode dev (`__DEV__`) ou diagnostic explicite
//   (`?debug_pwa=1` dans l'URL ou `localStorage.cauzon_debug_pwa = '1'`).
// - Classe les causes réelles d'échec : CORS, TIMEOUT, HTTP_401, HTTP_403,
//   HTTP_404, HTTP_5XX, FORMAT_PDF, PARSE_PDF, ENGINE_LOAD, IMAGE_LOAD, NETWORK.
// - Assainit systématiquement les URLs, tokens JWT, signatures AWS SigV4 et
//   contenus base64 avant toute sortie console.
// ==============================================================================

export type CodeDiagnosticPwa =
  | 'CORS'
  | 'TIMEOUT'
  | 'HTTP_401'
  | 'HTTP_403'
  | 'HTTP_404'
  | 'HTTP_5XX'
  | 'FORMAT_PDF'
  | 'PARSE_PDF'
  | 'ENGINE_LOAD'
  | 'IMAGE_LOAD'
  | 'NETWORK'
  | 'UNKNOWN';

export function estModeDiagnosticPwaActif(): boolean {
  if (typeof __DEV__ !== 'undefined' && __DEV__) return true;
  if (typeof window === 'undefined') return false;
  try {
    const search = window.location?.search || '';
    if (/[?&]debug_pwa=1(?:&|$)/i.test(search)) return true;
    if (window.localStorage?.getItem('cauzon_debug_pwa') === '1') return true;
  } catch (_) {}
  return false;
}

/**
 * Réduit toute URL ou chaîne sensible à une forme diagnostique sans secret
 * (ex. `https://host/chemin` sans paramètres signés, ou `data:image/jpeg;base64,[REDACTED]`).
 */
export function sanitiserUrlDiagnostic(raw?: string | null): string {
  if (!raw || typeof raw !== 'string') return '(vide)';
  const trimmed = raw.trim();
  if (!trimmed) return '(vide)';
  if (trimmed.startsWith('data:')) {
    const mime = trimmed.slice(0, Math.min(trimmed.indexOf(',') > 0 ? trimmed.indexOf(',') : 32, 48));
    return `${mime},[REDACTED:${trimmed.length}c]`;
  }
  if (trimmed.startsWith('blob:')) {
    return 'blob:[session-local]';
  }
  try {
    const parsed = new URL(trimmed);
    const hasSig =
      parsed.searchParams.has('X-Amz-Signature') ||
      parsed.searchParams.has('token') ||
      parsed.searchParams.has('Signature');
    return `${parsed.origin}${parsed.pathname}${hasSig ? '?[SIGNED_PARAMS_REDACTED]' : ''}`;
  } catch (_) {
    return trimmed
      .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]')
      .replace(/(X-Amz-Signature|X-Amz-Credential|Signature|token|apikey)=[^&\s]+/gi, '$1=[REDACTED]')
      .slice(0, 140);
  }
}

export function classifierErreurPwa(err: unknown, httpStatus?: number): CodeDiagnosticPwa {
  if (typeof httpStatus === 'number' && httpStatus > 0) {
    if (httpStatus === 401) return 'HTTP_401';
    if (httpStatus === 403) return 'HTTP_403';
    if (httpStatus === 404) return 'HTTP_404';
    if (httpStatus >= 500) return 'HTTP_5XX';
  }

  const anyErr = err as any;
  if (anyErr?.diagnosticCode) return anyErr.diagnosticCode as CodeDiagnosticPwa;

  const msg = String(anyErr?.message || anyErr || '');
  const name = String(anyErr?.name || '');

  if (name === 'AbortError' || /timeout|d[eé]lai/i.test(msg)) return 'TIMEOUT';
  if (/http\s*401|unauthenticated|session expir/i.test(msg)) return 'HTTP_401';
  if (/http\s*403|forbidden|acc[eè]s refus/i.test(msg)) return 'HTTP_403';
  if (/http\s*404|not found|introuvable/i.test(msg)) return 'HTTP_404';
  if (/http\s*5\d\d/i.test(msg)) return 'HTTP_5XX';
  if (/cors|cross-origin|blocked by/i.test(msg)) return 'CORS';
  if (/pas un document pdf|invalidpdfexception|signature pdf|format pdf|corrupted/i.test(msg) || name === 'InvalidPDFException') {
    return 'FORMAT_PDF';
  }
  if (/pdf\.js|moteur pdf/i.test(msg)) return 'ENGINE_LOAD';
  if (/failed to fetch|networkerror|load failed|connexion/i.test(msg) || err instanceof TypeError) {
    return 'CORS';
  }
  return 'UNKNOWN';
}

export function journaliserDiagnosticPwa(
  scope: string,
  code: CodeDiagnosticPwa,
  detail: string,
  meta?: Record<string, string | number | boolean | null | undefined>
): void {
  if (!estModeDiagnosticPwaActif()) return;

  const safeDetail = String(detail || '')
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]')
    .replace(/(X-Amz-Signature|X-Amz-Credential|Signature|token|apikey)=[^&\s]+/gi, '$1=[REDACTED]')
    .slice(0, 260);

  const safeMeta: Record<string, string | number | boolean | null> = {};
  if (meta) {
    for (const [k, v] of Object.entries(meta)) {
      if (v === undefined) continue;
      if (typeof v === 'string' && (/url|src|uri|key/i.test(k) || v.startsWith('http') || v.startsWith('data:'))) {
        safeMeta[k] = sanitiserUrlDiagnostic(v);
      } else {
        safeMeta[k] = v;
      }
    }
  }

  console.warn(`[cauZon PWA Diag][${scope}][${code}] ${safeDetail}`, safeMeta);
}

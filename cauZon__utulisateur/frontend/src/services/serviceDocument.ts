import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { obtenirEmpreinteAppareilPlateforme } from '../platform/storage';
import { supabase } from '../lib/supabase';
import {
  recupererUrlBlobPdf,
  telechargerEtMettreEnCachePdf,
  enregistrerPdfLocal,
  supprimerPdfLocal,
  purgerCachePdfUtilisateur,
  verifierIntegriteHorlogeHorsLigne,
} from './gestionnaireCachePdf';
import {
  demanderUrlUploadR2,
  televerserBinaireVersR2,
  obtenirAccesLectureR2,
  viderCacheR2,
} from './serviceR2';
import type {
  DocumentCourse,
  LibraryStatus,
  ShareLinkResult,
  ResolvedShareLink,
} from '../types';

export type { DocumentCourse };

const CLE_CACHE_ACCUEIL = 'cauzon_cache_feed_accueil';
const LOCAL_LIBRARY_CACHE_KEY = 'cauzon_local_library_cache';
const DOCUMENTS_IMPORTES_CACHE_KEY = 'cauzon_documents_importes_cache';

let cacheCatalogueMemoire: DocumentCourse[] | null = (() => {
  if (typeof localStorage !== 'undefined') {
    try {
      const raw = localStorage.getItem(CLE_CACHE_ACCUEIL);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed.documents) && parsed.documents.length > 0) {
          return parsed.documents;
        }
      }
    } catch (_) {}
  }
  return null;
})();

let cacheAnnoncesMemoire: any[] | null = (() => {
  if (typeof localStorage !== 'undefined') {
    try {
      const raw = localStorage.getItem(CLE_CACHE_ACCUEIL);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed.annonces)) return parsed.annonces;
      }
    } catch (_) {}
  }
  return null;
})();

let cachePromoMemoire: any | null = (() => {
  if (typeof localStorage !== 'undefined') {
    try {
      const raw = localStorage.getItem(CLE_CACHE_ACCUEIL);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed.promoConfig) return parsed.promoConfig;
      }
    } catch (_) {}
  }
  return null;
})();

let promessePrechargementAccueil: Promise<any> | null = null;

type EvenementCacheAccueil =
  | { type: 'remove'; documentId: string }
  | { type: 'invalidate' };

const ecouteursCacheAccueil = new Set<(evt: EvenementCacheAccueil) => void>();

export const abonnerCacheAccueil = (listener: (evt: EvenementCacheAccueil) => void): (() => void) => {
  ecouteursCacheAccueil.add(listener);
  return () => {
    ecouteursCacheAccueil.delete(listener);
  };
};

const notifierCacheAccueil = (evt: EvenementCacheAccueil) => {
  ecouteursCacheAccueil.forEach((fn) => {
    try {
      fn(evt);
    } catch (_) {}
  });
};

/**
 * Retire immédiatement un document supprimé du cache mémoire, du cache disque
 * (`localStorage` / `AsyncStorage`) et notifie instantanément le fil d'actualité.
 */
export const retirerDocumentDuCacheAccueil = (documentId: string): void => {
  if (!documentId) return;
  if (Array.isArray(cacheCatalogueMemoire)) {
    cacheCatalogueMemoire = cacheCatalogueMemoire.filter((d) => d?.id !== documentId);
    sauvegarderCacheAccueilDisque({
      documents: cacheCatalogueMemoire,
      annonces: cacheAnnoncesMemoire || [],
      promoConfig: cachePromoMemoire || null,
    });
  } else {
    // Mettre à jour aussi le disque même si la mémoire n'avait pas encore été hydratée
    try {
      if (typeof localStorage !== 'undefined') {
        const raw = localStorage.getItem(CLE_CACHE_ACCUEIL);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed.documents)) {
            parsed.documents = parsed.documents.filter((d: any) => d?.id !== documentId);
            localStorage.setItem(CLE_CACHE_ACCUEIL, JSON.stringify({ ...parsed, timestamp: Date.now() }));
          }
        }
      }
    } catch (_) {}
    AsyncStorage.getItem(CLE_CACHE_ACCUEIL)
      .then((raw) => {
        if (!raw) return;
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed.documents)) {
          parsed.documents = parsed.documents.filter((d: any) => d?.id !== documentId);
          return AsyncStorage.setItem(CLE_CACHE_ACCUEIL, JSON.stringify({ ...parsed, timestamp: Date.now() }));
        }
      })
      .catch(() => {});
  }
  notifierCacheAccueil({ type: 'remove', documentId });
};

/**
 * Invalide le cache du fil d'actualité (ex. juste après une nouvelle publication posteur)
 * et déclenche une revalidation réseau immédiate dans `EcranAccueil`.
 */
export const invaliderCacheAccueil = (): void => {
  cacheCatalogueMemoire = null;
  promessePrechargementAccueil = null;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(CLE_CACHE_ACCUEIL);
    }
  } catch (_) {}
  AsyncStorage.removeItem(CLE_CACHE_ACCUEIL).catch(() => {});
  notifierCacheAccueil({ type: 'invalidate' });
};

function base64ToUint8Array(base64: string): Uint8Array {
  const binaryString = atob(base64);
  const bytes = new Uint8Array(binaryString.length);
  for (let i = 0; i < binaryString.length; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  return bytes;
}

export const initialiserCacheAccueilAsync = async () => {
  if (cacheCatalogueMemoire && cacheCatalogueMemoire.length > 0) {
    return {
      documents: cacheCatalogueMemoire,
      annonces: cacheAnnoncesMemoire || [],
      promoConfig: cachePromoMemoire || null,
    };
  }
  try {
    const raw = await AsyncStorage.getItem(CLE_CACHE_ACCUEIL);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed.documents) && parsed.documents.length > 0) {
        cacheCatalogueMemoire = parsed.documents;
      }
      if (Array.isArray(parsed.annonces)) cacheAnnoncesMemoire = parsed.annonces;
      if (parsed.promoConfig) cachePromoMemoire = parsed.promoConfig;
    }
  } catch (_) {}
  return {
    documents: cacheCatalogueMemoire,
    annonces: cacheAnnoncesMemoire || [],
    promoConfig: cachePromoMemoire || null,
  };
};

const sauvegarderCacheAccueilDisque = (data: { documents: any[]; annonces: any[]; promoConfig: any }) => {
  try {
    const payload = JSON.stringify({ ...data, timestamp: Date.now() });
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(CLE_CACHE_ACCUEIL, payload);
      } catch (_) {}
    }
    AsyncStorage.setItem(CLE_CACHE_ACCUEIL, payload).catch(() => {});
  } catch (_) {}
};

export const getCacheAccueilInstantane = () => ({
  documents: cacheCatalogueMemoire,
  annonces: cacheAnnoncesMemoire,
  promoConfig: cachePromoMemoire,
});

export const prechargerDonneesAccueil = async (): Promise<{
  documents: DocumentCourse[];
  annonces: any[];
  promoConfig: any;
}> => {
  if (promessePrechargementAccueil) return promessePrechargementAccueil;

  promessePrechargementAccueil = (async () => {
    if (!cacheCatalogueMemoire || cacheCatalogueMemoire.length === 0) {
      await initialiserCacheAccueilAsync();
    }

    const aDesDonneesEnCache = Boolean(cacheCatalogueMemoire && cacheCatalogueMemoire.length > 0);

    const revaliderDepuisReseau = async () => {
      try {
        const timeoutReseau = new Promise((_, reject) =>
          setTimeout(() => reject(new Error('Timeout préchargement')), 2500)
        );
        const requetes = Promise.allSettled([
          fetchCatalogueDocuments(true),
          fetchAnnoncesActives(),
          supabase.from('settings').select('value').eq('key', 'global_config').maybeSingle(),
        ]);

        const [docs, annonces, promoRes] = (await Promise.race([requetes, timeoutReseau])) as any;
        if (docs?.status === 'fulfilled' && Array.isArray(docs.value)) {
          cacheCatalogueMemoire = docs.value;
        }
        if (annonces?.status === 'fulfilled' && Array.isArray(annonces.value)) {
          cacheAnnoncesMemoire = annonces.value;
        }
        if (promoRes?.status === 'fulfilled' && !promoRes.value.error && promoRes.value.data?.value) {
          cachePromoMemoire = promoRes.value.data.value;
        }

        if (cacheCatalogueMemoire) {
          sauvegarderCacheAccueilDisque({
            documents: cacheCatalogueMemoire,
            annonces: cacheAnnoncesMemoire || [],
            promoConfig: cachePromoMemoire || null,
          });
        }
      } catch (_) {}
    };

    if (aDesDonneesEnCache) {
      revaliderDepuisReseau().catch(() => {});
      return {
        documents: cacheCatalogueMemoire || [],
        annonces: cacheAnnoncesMemoire || [],
        promoConfig: cachePromoMemoire || null,
      };
    }

    if (Platform.OS === 'web' && typeof navigator !== 'undefined' && !navigator.onLine) {
      return {
        documents: cacheCatalogueMemoire || [],
        annonces: cacheAnnoncesMemoire || [],
        promoConfig: cachePromoMemoire || null,
      };
    }

    await revaliderDepuisReseau();
    return {
      documents: cacheCatalogueMemoire || [],
      annonces: cacheAnnoncesMemoire || [],
      promoConfig: cachePromoMemoire || null,
    };
  })();

  return promessePrechargementAccueil;
};

/**
 * Récupère le fil d'actualité via la RPC serveur `get_user_feed` :
 * - Renvoie uniquement les documents publiés et non supprimés (`deleted_at IS NULL`)
 * - Exclut automatiquement côté serveur tous les documents présents dans `user_library_items`
 */
export const fetchCatalogueDocuments = async (
  forceRefresh: boolean = false,
  page: number = 0,
  pageSize: number = 20,
  category?: string | null
): Promise<DocumentCourse[]> => {
  if (!forceRefresh && page === 0 && !category && cacheCatalogueMemoire && cacheCatalogueMemoire.length > 0) {
    return cacheCatalogueMemoire;
  }

  try {
    const rpcPromise = supabase.rpc('get_user_feed', {
      p_search: null,
      p_category: category && category.toLowerCase() !== 'tout' ? category : null,
      p_limit: pageSize,
      p_offset: page * pageSize,
    });
    const timeoutPromise = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('TIMEOUT_CATALOGUE_FEED')), 10000)
    );

    const { data, error } = (await Promise.race([rpcPromise, timeoutPromise])) as any;

    if (error) throw error;
    const resultat = (data || []) as DocumentCourse[];

    if (page === 0 && !category) {
      cacheCatalogueMemoire = resultat;
      sauvegarderCacheAccueilDisque({
        documents: resultat,
        annonces: cacheAnnoncesMemoire || [],
        promoConfig: cachePromoMemoire || null,
      });
    }

    return resultat;
  } catch (error: any) {
    console.error('ERREUR CHARGEMENT CATALOGUE (get_user_feed) :', error?.message || error);
    return cacheCatalogueMemoire || [];
  }
};

/**
 * Recherche serveur via `get_user_feed` (exclut automatiquement les docs déjà en bibliothèque)
 * avec timeout strict de 10 s pour ne jamais rester bloqué sur PWA.
 */
export const rechercherDocuments = async (
  recherche: string,
  category?: string | null
): Promise<DocumentCourse[]> => {
  try {
    const termeNettoye = recherche ? recherche.replace(/#/g, '').trim() : '';
    const rpcPromise = supabase.rpc('get_user_feed', {
      p_search: termeNettoye || null,
      p_category: category && category.toLowerCase() !== 'tout' ? category : null,
      p_limit: 50,
      p_offset: 0,
    });
    const timeoutPromise = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('TIMEOUT_RECHERCHE_DOCS')), 10000)
    );

    const { data, error } = (await Promise.race([rpcPromise, timeoutPromise])) as any;

    if (error) throw error;
    return (data || []) as DocumentCourse[];
  } catch (error: any) {
    console.error('Erreur recherche documents :', error?.message);
    return [];
  }
};

/**
 * Mappe un document Supabase (snake_case) vers le modèle frontend (camelCase)
 */
export const mapperDbDocVersDocument = (dbDoc: any): any => {
  const pagesGratuites = dbDoc.pages_gratuites ?? dbDoc.limite_apercu_pages ?? 2;
  const rawType = (dbDoc.limite_apercu_type || 'page').toLowerCase().trim();
  let parsedType: 'page' | 'pourcentage' | 'fluide' | 'neutre' = 'page';
  let parsedVal = dbDoc.limite_apercu_valeur ?? pagesGratuites;

  if (rawType.startsWith('fluide:') || rawType.startsWith('neutre:')) {
    parsedType = 'fluide';
    const dec = parseFloat(rawType.split(':')[1]);
    if (!isNaN(dec)) parsedVal = dec;
  } else if (rawType === 'fluide' || rawType === 'neutre') {
    parsedType = 'fluide';
  } else if (rawType === 'pourcentage') {
    parsedType = 'pourcentage';
  }

  return {
    id: dbDoc.id,
    titre: dbDoc.titre || dbDoc.custom_title || 'Document cauZon',
    categorie: dbDoc.categorie || dbDoc.folder_name || 'Général',
    estCertifie: dbDoc.est_certifie ?? false,
    estPretHorsLigne: dbDoc.est_pret_hors_ligne ?? false,
    prix: Number(dbDoc.prix ?? 200),
    estVerrouille: dbDoc.est_verrouille ?? true,
    nombrePages: dbDoc.nombre_pages || dbDoc.page_count || dbDoc.nombrePages || 1,
    pagesGratuites,
    tailleMo: Number(dbDoc.taille_mo ?? 1.5),
    limiteApercuPages: pagesGratuites,
    limiteApercuType: parsedType,
    limiteApercuValeur: parsedVal,
    description: dbDoc.description ?? '',
    tags: dbDoc.tags ?? '',
    cheminLocal: dbDoc.cheminLocal ?? dbDoc.local_uri ?? '',
    local_uri: dbDoc.local_uri ?? '',
    file_path: dbDoc.file_path ?? dbDoc.file_key ?? '',
    file_key: dbDoc.file_key ?? dbDoc.personal_file_key ?? dbDoc.file_path ?? '',
    storage_provider: (() => {
      if (dbDoc.storage_provider === 'supabase' || dbDoc.storage_provider === 'r2') {
        return dbDoc.storage_provider;
      }
      const cleBrute = String(dbDoc.file_key ?? dbDoc.personal_file_key ?? dbDoc.file_path ?? '').trim();
      if (/^https?:\/\//i.test(cleBrute)) return 'supabase';
      if (
        cleBrute.startsWith('documents/') ||
        cleBrute.startsWith('cours/') ||
        cleBrute.startsWith('posteurs/') ||
        cleBrute.startsWith('personal/')
      ) {
        return 'r2';
      }
      return cleBrute ? 'supabase' : 'r2';
    })(),
    nature_publication: dbDoc.nature_publication === 'benevole' ? 'benevole' : 'commercial',
    downloads_count: Number(dbDoc.downloads_count ?? 0),
    coverUrl: dbDoc.cover_url ?? dbDoc.coverUrl ?? '',
    statut: dbDoc.status === 'inactif' || dbDoc.status === 'deleted' ? 'inactif' : 'actif',
    status: dbDoc.status ?? 'published',
    deleted_at: dbDoc.deleted_at ?? null,
    author_id: dbDoc.author_id ?? null,
    author_pseudo: dbDoc.author_pseudo ?? null,
    author_avatar_url: dbDoc.author_avatar_url ?? null,
    authorPseudo: dbDoc.author_pseudo ?? null,
    authorAvatarUrl: dbDoc.author_avatar_url ?? null,
    library_item_id: dbDoc.library_item_id ?? undefined,
    library_type: dbDoc.library_type ?? undefined,
    source_type: dbDoc.source_type ?? undefined,
    expires_at: dbDoc.expires_at ?? null,
    is_vip_consultation: dbDoc.library_type === 'vip' || dbDoc.is_vip_consultation === true,
    estImporte: dbDoc.source_type === 'personal_import' || dbDoc.est_importe === true,
    date_ajout: dbDoc.date_ajout ?? dbDoc.created_at ?? undefined,
    dateAjout: dbDoc.date_ajout ?? dbDoc.created_at ?? undefined,
  };
};

export interface EvenementRealtimeDocument {
  eventType: 'INSERT' | 'UPDATE' | 'DELETE';
  record: any;
  oldRecord?: any;
}

export interface OptionsSouscriptionDocuments {
  onChangementCatalogue?: () => void;
  onChangementAnnonces?: () => void;
  onDocumentPatch?: (evt: EvenementRealtimeDocument) => void;
  debounceMs?: number;
}

/**
 * Canal Supabase Realtime ciblé et debouncé (APK & Web/PWA) :
 * - Patch optimiste 0 ms sur `documents` (compteur `downloads_count`, retrait `deleted_at`/`status`)
 * - Rafraîchissement catalogue debouncé (450 ms) sans rafales réseau
 * - Nettoyage strict des timers et du canal au démontage
 */
export const souscrireChangementsDocuments = (
  onChangementOuOptions: (() => void) | OptionsSouscriptionDocuments
) => {
  const opts: OptionsSouscriptionDocuments =
    typeof onChangementOuOptions === 'function'
      ? { onChangementCatalogue: onChangementOuOptions, onChangementAnnonces: onChangementOuOptions }
      : onChangementOuOptions;

  const delayMs = opts.debounceMs ?? 450;
  let timerCatalogue: ReturnType<typeof setTimeout> | null = null;
  let timerAnnonces: ReturnType<typeof setTimeout> | null = null;
  let estDetruit = false;

  const planifierCatalogue = () => {
    if (estDetruit || !opts.onChangementCatalogue) return;
    if (timerCatalogue) clearTimeout(timerCatalogue);
    timerCatalogue = setTimeout(() => {
      timerCatalogue = null;
      if (!estDetruit) opts.onChangementCatalogue?.();
    }, delayMs);
  };

  const planifierAnnonces = () => {
    if (estDetruit || !opts.onChangementAnnonces) return;
    if (timerAnnonces) clearTimeout(timerAnnonces);
    timerAnnonces = setTimeout(() => {
      timerAnnonces = null;
      if (!estDetruit) opts.onChangementAnnonces?.();
    }, delayMs);
  };

  const channel = supabase
    .channel(`cauzon-documents-realtime-${Math.random().toString(36).slice(2, 8)}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'documents' }, (payload: any) => {
      if (estDetruit) return;
      const evtType = String(payload?.eventType || 'UPDATE').toUpperCase() as 'INSERT' | 'UPDATE' | 'DELETE';
      if (opts.onDocumentPatch) {
        try {
          opts.onDocumentPatch({
            eventType: evtType,
            record: payload?.new ?? null,
            oldRecord: payload?.old ?? null,
          });
        } catch (_) {}
      }
      // Sur INSERT ou changement structurel, revalider le feed debouncé ; sur simple incrément
      // de downloads_count, le patch optimiste suffit et une revalidation légère suit en douceur.
      planifierCatalogue();
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'annonces_bannieres' }, planifierAnnonces)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'settings' }, planifierAnnonces)
    .subscribe();

  return () => {
    estDetruit = true;
    if (timerCatalogue) clearTimeout(timerCatalogue);
    if (timerAnnonces) clearTimeout(timerAnnonces);
    supabase.removeChannel(channel);
  };
};

/**
 * Empreinte unique stable de l'appareil (utilisée pour la limite stricte à 2 appareils).
 */
export const getDeviceId = async (): Promise<string> => {
  return obtenirEmpreinteAppareilPlateforme();
};

/**
 * Désactivation temporaire (Soft Delete) du compte utilisateur + purge caches locaux.
 */
export const desactiverCompteUtilisateur = async (): Promise<{ success: boolean; message: string }> => {
  try {
    const { data: { user } } = await supabase.auth.getUser();
    if (user?.id) {
      await supabase
        .from('profiles')
        .update({
          est_actif: false,
          desactive_le: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq('id', user.id);
    }

    const clesAPurger = [
      'CAUZON_PHOTO_PROFIL',
      'CAUZON_NOM_UTILISATEUR',
      'cauzon_local_library_cache',
      'cauzon_documents_importes_cache',
      'cauzon_storage_status',
      'cauzon_vip_status',
      'cauzon_user_session',
      '@cauzon_docs_debloques',
      'CAUZON_PUSH_TOKEN',
    ];
    await AsyncStorage.multiRemove(clesAPurger).catch(() => {});

    if (Platform.OS === 'web' && typeof window !== 'undefined' && window.localStorage) {
      try {
        clesAPurger.forEach((cle) => window.localStorage.removeItem(cle));
      } catch (_) {}
    }

    await supabase.auth.signOut().catch(() => {});
    return {
      success: true,
      message: 'Votre compte a été désactivé avec succès. Vous pourrez le réactiver à tout moment en vous reconnectant avec Google.',
    };
  } catch (err: any) {
    return { success: false, message: err?.message || 'Échec de la désactivation du compte.' };
  }
};

export const supprimerCompteUtilisateur = desactiverCompteUtilisateur;

// ─── Caches locaux Bibliothèque & Coffre-fort ────────────────────────────────

export const chargerDocumentsImportes = async (): Promise<DocumentCourse[]> => {
  try {
    let cached = await AsyncStorage.getItem(DOCUMENTS_IMPORTES_CACHE_KEY);
    if (!cached && Platform.OS === 'web' && typeof window !== 'undefined' && window.localStorage) {
      cached = window.localStorage.getItem(DOCUMENTS_IMPORTES_CACHE_KEY);
    }
    return cached ? JSON.parse(cached) : [];
  } catch (_) {
    return [];
  }
};

export const sauvegarderDocumentsImportes = async (documents: DocumentCourse[]) => {
  try {
    const json = JSON.stringify(documents);
    await AsyncStorage.setItem(DOCUMENTS_IMPORTES_CACHE_KEY, json);
    if (Platform.OS === 'web' && typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(DOCUMENTS_IMPORTES_CACHE_KEY, json);
    }
  } catch (_) {}
};

export const sauvegarderBibliothequeLocale = async (documents: DocumentCourse[]) => {
  try {
    const json = JSON.stringify(documents);
    await AsyncStorage.setItem(LOCAL_LIBRARY_CACHE_KEY, json);
    if (Platform.OS === 'web' && typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(LOCAL_LIBRARY_CACHE_KEY, json);
    }
  } catch (_) {}
};

export const chargerBibliothequeLocale = async (): Promise<DocumentCourse[]> => {
  try {
    let cached = await AsyncStorage.getItem(LOCAL_LIBRARY_CACHE_KEY);
    if (!cached && Platform.OS === 'web' && typeof window !== 'undefined' && window.localStorage) {
      cached = window.localStorage.getItem(LOCAL_LIBRARY_CACHE_KEY);
    }
    return cached ? JSON.parse(cached) : [];
  } catch (_) {
    return [];
  }
};

export const DOSSIER_DOCS_PERSISTANTS = FileSystem.documentDirectory
  ? `${FileSystem.documentDirectory}cauzon_docs/`
  : '';
export const DOSSIER_VAULT = FileSystem.documentDirectory
  ? `${FileSystem.documentDirectory}cauzon_vault/`
  : '';

export const assurerDossierCoffreFort = async (): Promise<string> => {
  if (Platform.OS === 'web' || !DOSSIER_VAULT) return '';
  const info = await FileSystem.getInfoAsync(DOSSIER_VAULT);
  if (!info.exists) {
    await FileSystem.makeDirectoryAsync(DOSSIER_VAULT, { intermediates: true });
  }
  return DOSSIER_VAULT;
};

export const normaliserCheminFichier = (chemin: string): string => {
  if (!chemin) return '';
  if (
    chemin.startsWith('file://') ||
    chemin.startsWith('http://') ||
    chemin.startsWith('https://') ||
    chemin.startsWith('blob:') ||
    chemin.startsWith('data:')
  ) {
    return chemin;
  }
  return chemin.startsWith('/') ? `file://${chemin}` : chemin;
};

export const verifierFichierLocalExiste = async (uri: string): Promise<boolean> => {
  if (!uri) return false;
  if (Platform.OS === 'web') return uri.startsWith('blob:') || uri.startsWith('data:');
  try {
    const cheminNormalise = normaliserCheminFichier(uri);
    const info = await FileSystem.getInfoAsync(cheminNormalise);
    return Boolean(info && info.exists && (info.size === undefined || info.size > 0));
  } catch (_) {
    return false;
  }
};

export const stockerDansCoffreFortLocal = async (
  sourceUri: string,
  idDoc: string
): Promise<string> => {
  if (Platform.OS === 'web' || !DOSSIER_VAULT) return sourceUri;
  await assurerDossierCoffreFort();
  const cleanId = idDoc.replace(/[^a-zA-Z0-9._-]/g, '_');
  const dest = `${DOSSIER_VAULT}${cleanId.endsWith('.pdf') ? cleanId : `${cleanId}.pdf`}`;
  if (sourceUri === dest) return dest;
  await FileSystem.copyAsync({ from: sourceUri, to: dest });
  return dest;
};

export const copierFichierVersDossierPersistant = stockerDansCoffreFortLocal;

export const retrouverFichierDansSandbox = async (nomOuId: string): Promise<string | null> => {
  if (Platform.OS === 'web' || !nomOuId) return null;
  const clean = nomOuId.replace(/[^a-zA-Z0-9._-]/g, '_').toLowerCase();
  for (const dir of [DOSSIER_VAULT, DOSSIER_DOCS_PERSISTANTS]) {
    if (!dir) continue;
    try {
      const info = await FileSystem.getInfoAsync(dir);
      if (!info.exists) continue;
      const files = await FileSystem.readDirectoryAsync(dir);
      const match = files.find((f) => f.toLowerCase().includes(clean));
      if (match) return `${dir}${match}`;
    } catch (_) {}
  }
  return null;
};

const vaultDownloadsEnCours = new Set<string>();

function getDossierVaultUtilisateur(userId?: string | null): string {
  if (!DOSSIER_VAULT) return '';
  const safeUser = (userId || '').trim().replace(/[^a-zA-Z0-9._-]/g, '_');
  return safeUser ? `${DOSSIER_VAULT}${safeUser}/` : DOSSIER_VAULT;
}

async function assurerDossierVaultUtilisateur(userId?: string | null): Promise<string> {
  const dir = getDossierVaultUtilisateur(userId);
  if (Platform.OS === 'web' || !dir) return '';
  try {
    await assurerDossierCoffreFort();
    const info = await FileSystem.getInfoAsync(dir);
    if (!info.exists) {
      await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
    }
  } catch (_) {}
  return dir;
}

export const telechargerFichierVersDossierPersistant = async (
  urlDistante: string,
  idUniqueOuNom?: string,
  userId?: string | null
): Promise<string | null> => {
  if (Platform.OS === 'web' || !DOSSIER_VAULT || !urlDistante) return urlDistante || null;
  const dir = await assurerDossierVaultUtilisateur(userId);
  const cleanName = (idUniqueOuNom || `doc_${Date.now()}`)
    .replace(/\.pdf$/i, '')
    .replace(/[^a-zA-Z0-9._-]/g, '_');
  const ext = userId ? '.czv' : '.pdf';
  const targetPath = `${dir}${cleanName}${ext}`;
  const partPath = `${targetPath}.part`;
  try {
    await FileSystem.deleteAsync(partPath, { idempotent: true }).catch(() => {});
    const res = await FileSystem.downloadAsync(urlDistante, partPath);
    if (res.status !== 200) {
      await FileSystem.deleteAsync(partPath, { idempotent: true }).catch(() => {});
      return null;
    }
    const info = await FileSystem.getInfoAsync(partPath);
    if (!info.exists || (info.size !== undefined && info.size < 64)) {
      await FileSystem.deleteAsync(partPath, { idempotent: true }).catch(() => {});
      return null;
    }
    await FileSystem.deleteAsync(targetPath, { idempotent: true }).catch(() => {});
    await FileSystem.moveAsync({ from: partPath, to: targetPath });
    return targetPath;
  } catch (_) {
    await FileSystem.deleteAsync(partPath, { idempotent: true }).catch(() => {});
    return null;
  }
};

export const restaurerDansVaultEnArrierePlan = (
  urlDistante: string,
  docId: string,
  userId?: string | null
): void => {
  if (Platform.OS === 'web' || !DOSSIER_VAULT || !userId || !urlDistante.startsWith('http')) return;
  const dedupKey = `${userId}:${docId}`;
  if (vaultDownloadsEnCours.has(dedupKey)) return;
  vaultDownloadsEnCours.add(dedupKey);

  (async () => {
    const dir = await assurerDossierVaultUtilisateur(userId);
    const cleanId = docId.replace(/\.pdf$/i, '').replace(/[^a-zA-Z0-9._-]/g, '_');
    const target = `${dir}${cleanId}.czv`;
    const partPath = `${target}.part`;
    try {
      const check = await FileSystem.getInfoAsync(target);
      if (check.exists && check.size && check.size > 64) return;
      await FileSystem.deleteAsync(partPath, { idempotent: true }).catch(() => {});
      const res = await FileSystem.downloadAsync(urlDistante, partPath);
      if (res.status !== 200) {
        await FileSystem.deleteAsync(partPath, { idempotent: true }).catch(() => {});
        return;
      }
      const partInfo = await FileSystem.getInfoAsync(partPath);
      if (!partInfo.exists || (partInfo.size !== undefined && partInfo.size < 64)) {
        await FileSystem.deleteAsync(partPath, { idempotent: true }).catch(() => {});
        return;
      }
      await FileSystem.deleteAsync(target, { idempotent: true }).catch(() => {});
      await FileSystem.moveAsync({ from: partPath, to: target });
    } catch (_) {
      await FileSystem.deleteAsync(partPath, { idempotent: true }).catch(() => {});
    } finally {
      vaultDownloadsEnCours.delete(dedupKey);
    }
  })();
};

export const supprimerCopieLocaleDocument = async (
  docId: string,
  userId?: string | null
): Promise<void> => {
  if (!docId) return;
  sourceCacheMemoire.delete(docId);
  if (userId) sourceCacheMemoire.delete(`${userId}:${docId}`);
  if (Platform.OS === 'web') {
    await supprimerPdfLocal(docId, userId).catch(() => {});
    return;
  }
  if (!DOSSIER_VAULT) return;
  const cleanId = docId.replace(/\.pdf$/i, '').replace(/[^a-zA-Z0-9._-]/g, '_');
  const candidates = [
    `${DOSSIER_VAULT}${cleanId}.pdf`,
    `${DOSSIER_VAULT}${cleanId}.czv`,
  ];
  if (userId) {
    const dir = getDossierVaultUtilisateur(userId);
    candidates.push(`${dir}${cleanId}.czv`, `${dir}${cleanId}.pdf`);
  }
  for (const target of candidates) {
    await FileSystem.deleteAsync(target, { idempotent: true }).catch(() => {});
    await FileSystem.deleteAsync(`${target}.part`, { idempotent: true }).catch(() => {});
  }
};

/**
 * Purge l'ensemble des fichiers PDF en cache local (mémoire, URLs R2, IndexedDB Web,
 * coffre natif Android/iOS) pour un utilisateur donné ou pour tous les comptes.
 */
export const purgerStockageLocalPdfUtilisateur = async (userId?: string | null): Promise<void> => {
  viderCacheSourcesPdf();
  viderCacheR2();

  if (Platform.OS === 'web') {
    await purgerCachePdfUtilisateur(userId).catch(() => {});
    return;
  }

  if (!DOSSIER_VAULT) return;
  try {
    if (userId) {
      const userDir = getDossierVaultUtilisateur(userId);
      await FileSystem.deleteAsync(userDir, { idempotent: true }).catch(() => {});
      // Supprimer aussi tout éventuel fichier legacy non scopé à la racine de cauzon_vault/
      const info = await FileSystem.getInfoAsync(DOSSIER_VAULT);
      if (info.exists) {
        const entries = await FileSystem.readDirectoryAsync(DOSSIER_VAULT);
        for (const entry of entries) {
          if (entry.endsWith('.pdf') || entry.endsWith('.czv') || entry.endsWith('.part')) {
            await FileSystem.deleteAsync(`${DOSSIER_VAULT}${entry}`, { idempotent: true }).catch(() => {});
          }
        }
      }
    } else {
      await FileSystem.deleteAsync(DOSSIER_VAULT, { idempotent: true }).catch(() => {});
    }
  } catch (_) {}
};

export const getCleCacheDocument = (doc: {
  id?: string;
  library_item_id?: string;
  file_key?: string;
  file_path?: string;
  est_importe?: boolean;
  estImporte?: boolean;
  source_type?: string;
}): string => {
  const isPersonal =
    doc.source_type === 'personal_import' || Boolean(doc.est_importe || doc.estImporte);
  if (isPersonal) {
    return doc.library_item_id || doc.id || doc.file_key || doc.file_path || '';
  }
  return doc.id || doc.library_item_id || doc.file_key || doc.file_path || '';
};

// ─── Bibliothèque unifiée (`public.user_library_items`) ──────────────────────

/**
 * Récupère l'état consolidé bibliothèque + VIP + quotas via la RPC `get_user_library_status`.
 */
export const fetchStatutBibliotheque = async (): Promise<LibraryStatus | null> => {
  try {
    const { data, error } = await supabase.rpc('get_user_library_status');
    if (error || !data) return null;
    return data as LibraryStatus;
  } catch (_) {
    return null;
  }
};

/**
 * Charge la bibliothèque unifiée depuis `public.user_library_items` (Permanente + VIP + Imports perso).
 * Garantit la règle d'immunité 4.3 : les documents catalogue soft-deleted restent lisibles.
 */
export const fetchMesDocuments = async (): Promise<DocumentCourse[]> => {
  if (Platform.OS === 'web' && typeof navigator !== 'undefined' && !navigator.onLine) {
    return await chargerBibliothequeLocale();
  }

  try {
    const sessionRes = await Promise.race([
      supabase.auth.getSession(),
      new Promise<{ data: { session: null } }>((resolve) =>
        setTimeout(() => resolve({ data: { session: null } }), 2500)
      ),
    ]).catch(() => ({ data: { session: null } }));
    const user = sessionRes?.data?.session?.user;
    if (!user?.id) {
      return [];
    }

    const { data: items, error } = await supabase
      .from('user_library_items')
      .select(
        `
        id,
        document_id,
        library_type,
        source_type,
        abonnement_id,
        expires_at,
        montant_paye,
        custom_title,
        folder_name,
        personal_file_key,
        file_size_bytes,
        page_count,
        created_at,
        documents (
          id, titre, categorie, description, tags, prix,
          est_certifie, est_verrouille, nombre_pages, pages_gratuites,
          limite_apercu_pages, limite_apercu_type, limite_apercu_valeur,
          taille_mo, file_path, file_key, storage_provider,
          nature_publication, downloads_count, cover_url, status,
          deleted_at, author_id, author_pseudo, author_avatar_url
        )
      `
      )
      .eq('user_id', user.id)
      .order('created_at', { ascending: false });

    if (error) throw error;

    const resultats: DocumentCourse[] = [];
    const importsSeuls: DocumentCourse[] = [];

    for (const item of (items || []) as any[]) {
      if (item.source_type === 'personal_import') {
        const tailleMo = item.file_size_bytes
          ? parseFloat((Number(item.file_size_bytes) / (1024 * 1024)).toFixed(2))
          : 1.0;

        const docPerso: DocumentCourse = {
          id: item.id,
          library_item_id: item.id,
          titre: item.custom_title || 'Document Personnel',
          categorie: item.folder_name || 'Documents Personnels',
          description: 'Document PDF personnel importé dans votre bibliothèque permanente cauZon.',
          prix: 0,
          est_certifie: false,
          est_verrouille: false,
          nombre_pages: item.page_count || 1,
          pages_gratuites: item.page_count || 1,
          limite_apercu_pages: item.page_count || 1,
          limite_apercu_type: 'page',
          limite_apercu_valeur: item.page_count || 1,
          taille_mo: tailleMo,
          file_path: item.personal_file_key || '',
          file_key: item.personal_file_key || '',
          storage_provider: 'r2',
          status: 'published',
          library_type: 'permanent',
          source_type: 'personal_import',
          expires_at: null,
          is_vip_consultation: false,
          est_importe: true,
          date_ajout: item.created_at,
        };
        resultats.push(docPerso);
        importsSeuls.push(docPerso);
      } else if (item.documents) {
        const d = item.documents;
        const isVip = item.library_type === 'vip';
        const docCat: DocumentCourse = {
          id: d.id,
          library_item_id: item.id,
          titre: d.titre,
          categorie: d.categorie || 'Général',
          description: d.description || '',
          tags: d.tags || '',
          prix: Number(d.prix ?? 200),
          est_certifie: Boolean(d.est_certifie),
          est_verrouille: false,
          nombre_pages: d.nombre_pages || 1,
          pages_gratuites: d.pages_gratuites ?? d.limite_apercu_pages ?? 2,
          limite_apercu_pages: d.pages_gratuites ?? d.limite_apercu_pages ?? 2,
          limite_apercu_type: d.limite_apercu_type || 'page',
          limite_apercu_valeur: d.limite_apercu_valeur ?? d.pages_gratuites ?? 2,
          taille_mo: Number(d.taille_mo ?? 1.5),
          file_path: d.file_path || d.file_key || '',
          file_key: d.file_key || d.file_path || '',
          storage_provider: d.storage_provider || 'r2',
          nature_publication: d.nature_publication === 'benevole' ? 'benevole' : 'commercial',
          downloads_count: Number(d.downloads_count ?? 0),
          cover_url: d.cover_url || null,
          coverUrl: d.cover_url || undefined,
          status: d.status || 'published',
          deleted_at: d.deleted_at || null,
          author_id: d.author_id || null,
          author_pseudo: d.author_pseudo || null,
          author_avatar_url: d.author_avatar_url || null,
          library_type: isVip ? 'vip' : 'permanent',
          source_type: item.source_type || (isVip ? 'vip_acquisition' : 'purchase_200'),
          expires_at: item.expires_at || null,
          is_vip_consultation: isVip,
          est_importe: false,
          date_ajout: item.created_at,
        };
        resultats.push(docCat);
      }
    }

    await sauvegarderDocumentsImportes(importsSeuls).catch(() => {});
    await sauvegarderBibliothequeLocale(resultats).catch(() => {});
    return resultats;
  } catch (error: any) {
    console.warn('Repli cache local bibliothèque :', error?.message);
    return await chargerBibliothequeLocale();
  }
};

/**
 * Acquiert un document sous abonnement VIP (1 crédit sur 10, valable 30 jours)
 * exclusivement via la RPC atomique serveur `acquerir_document_vip`.
 */
export const acquerirDocumentVIP = async (
  documentId: string
): Promise<{
  success: boolean;
  code?: string;
  message: string;
  documentsRestants?: number;
  proposeExtension?: boolean;
  partPosteurCreditee?: number;
}> => {
  try {
    const { data, error } = await supabase.rpc('acquerir_document_vip', {
      p_document_id: documentId,
    });

    if (error) {
      return {
        success: false,
        message: error.message || "Impossible d'acquérir ce document avec votre abonnement VIP.",
      };
    }

    return {
      success: Boolean(data?.success),
      code: data?.code,
      message: data?.message || 'Document ajouté à votre bibliothèque VIP.',
      documentsRestants: data?.acquisitions_restantes,
      proposeExtension: Boolean(data?.propose_extension),
      partPosteurCreditee:
        typeof data?.part_posteur_creditee === 'number' ? data.part_posteur_creditee : undefined,
    };
  } catch (err: any) {
    return {
      success: false,
      message: err?.message || "Erreur lors de l'acquisition VIP.",
    };
  }
};

/**
 * Importe un PDF personnel dans Cloudflare R2 privé (réservé VIP actif + quota bibliothèque)
 * puis l'enregistre dans `user_library_items` via la RPC `importer_document_personnel`.
 */
export const televerserDocumentCloud = async (params: {
  fileUri: string;
  fileName: string;
  fileSize?: number;
  customTitle: string;
  selectedFolder: string;
  nombrePages?: number;
}): Promise<{
  success: boolean;
  code?: string;
  proposeExtension?: boolean;
  document?: DocumentCourse;
  message: string;
}> => {
  try {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      return {
        success: false,
        code: 'UNAUTHENTICATED',
        message: 'Connectez-vous avec votre compte Google pour importer un PDF personnel.',
      };
    }

    // 1. Préparer le binaire & compter les pages
    let uploadBody: Blob | Uint8Array;
    let sizeBytes = params.fileSize || 0;
    let pagesCount = params.nombrePages || 1;
    let localCachePath = '';

    if (Platform.OS === 'web') {
      const resp = await fetch(params.fileUri);
      const arrayBuf = await resp.arrayBuffer();
      sizeBytes = sizeBytes || arrayBuf.byteLength;
      uploadBody = new Blob([arrayBuf], { type: 'application/pdf' });
      try {
        const pdfLib = await import('pdf-lib').catch(() => null);
        const PDFDocumentClass = pdfLib?.PDFDocument || (pdfLib as any)?.default?.PDFDocument;
        if (PDFDocumentClass) {
          const pdfDoc = await PDFDocumentClass.load(arrayBuf, { ignoreEncryption: true });
          pagesCount = Math.max(1, pdfDoc.getPageCount());
        }
      } catch (_) {}
    } else {
      localCachePath = await stockerDansCoffreFortLocal(params.fileUri, `personal_${Date.now()}`);
      const base64 = await FileSystem.readAsStringAsync(localCachePath, {
        encoding: FileSystem.EncodingType.Base64,
      });
      const bytes = base64ToUint8Array(base64);
      sizeBytes = sizeBytes || bytes.byteLength;
      uploadBody = bytes;
      try {
        const pdfLib = await import('pdf-lib').catch(() => null);
        const PDFDocumentClass = pdfLib?.PDFDocument || (pdfLib as any)?.default?.PDFDocument;
        if (PDFDocumentClass) {
          const pdfDoc = await PDFDocumentClass.load(bytes, { ignoreEncryption: true });
          pagesCount = Math.max(1, pdfDoc.getPageCount());
        }
      } catch (_) {}
    }

    // 2. Demander une URL PUT pré-signée à `r2-signed-url` (vérifie VIP actif + quota bibliothèque côté serveur)
    const presign = await demanderUrlUploadR2({
      purpose: 'personal_import',
      fileName: params.fileName,
      fileSizeBytes: sizeBytes,
    });

    if (!presign.success || !presign.uploadUrl || !presign.fileKey) {
      return {
        success: false,
        code: presign.code,
        proposeExtension: presign.code === 'LIBRARY_QUOTA_REACHED',
        message: presign.error || "Import refusé par le serveur (vérifiez votre abonnement VIP et votre quota).",
      };
    }

    // 3. Envoyer le binaire PDF directement sur R2 privé (avec repli serveur Web si bloqué CORS)
    const putRes = await televerserBinaireVersR2(presign.uploadUrl, uploadBody, {
      fileKey: presign.fileKey,
      proxyUploadSupported: presign.proxyUploadSupported,
      proxyMaxBytes: presign.proxyMaxBytes,
    });
    if (!putRes.success) {
      return {
        success: false,
        message: putRes.error || 'Échec du téléversement du PDF vers Cloudflare R2.',
      };
    }

    // 4. Enregistrer atomiquement dans `user_library_items` via RPC `importer_document_personnel`
    const { data: rpcRes, error: rpcErr } = await supabase.rpc('importer_document_personnel', {
      p_title: params.customTitle.trim(),
      p_personal_file_key: presign.fileKey,
      p_folder_name: params.selectedFolder.trim() || 'Documents Personnels',
      p_file_size_bytes: sizeBytes,
      p_page_count: pagesCount,
    });

    if (rpcErr || !rpcRes?.success) {
      return {
        success: false,
        code: rpcRes?.code,
        proposeExtension: Boolean(rpcRes?.propose_extension),
        message: rpcRes?.message || rpcErr?.message || "Impossible d'enregistrer le document personnel.",
      };
    }

    const itemId = rpcRes.item_id as string;
    const tailleMo = parseFloat((sizeBytes / (1024 * 1024)).toFixed(2));

    if (Platform.OS === 'web' && uploadBody instanceof Blob) {
      enregistrerPdfLocal(itemId, uploadBody, params.customTitle, user.id).catch(() => {});
    }

    const nouveauDoc: DocumentCourse = {
      id: itemId,
      library_item_id: itemId,
      titre: params.customTitle.trim(),
      categorie: params.selectedFolder.trim() || 'Documents Personnels',
      description: 'Document PDF personnel importé dans votre bibliothèque permanente cauZon.',
      prix: 0,
      est_certifie: false,
      est_verrouille: false,
      nombre_pages: pagesCount,
      pages_gratuites: pagesCount,
      limite_apercu_pages: pagesCount,
      limite_apercu_type: 'page',
      limite_apercu_valeur: pagesCount,
      taille_mo: tailleMo,
      file_path: presign.fileKey,
      file_key: presign.fileKey,
      storage_provider: 'r2',
      local_uri: localCachePath,
      cheminLocal: localCachePath,
      status: 'published',
      library_type: 'permanent',
      source_type: 'personal_import',
      expires_at: null,
      is_vip_consultation: false,
      est_importe: true,
      date_ajout: new Date().toISOString(),
    };

    return {
      success: true,
      document: nouveauDoc,
      message: rpcRes.message || `"${params.customTitle}" a été importé dans votre bibliothèque permanente.`,
    };
  } catch (err: any) {
    return {
      success: false,
      message: err?.message || "Erreur inattendue lors de l'import du PDF personnel.",
    };
  }
};

/**
 * Supprime un élément de la bibliothèque utilisateur via RPC `supprimer_document_bibliotheque`.
 * Respecte les Conditions 1 & 2 du cycle de vie (`reappears_in_feed`).
 */
export const supprimerDocumentLocal = async (
  libraryItemIdOrDocId: string
): Promise<{
  success: boolean;
  message: string;
  reappears_in_feed?: boolean;
  source_type?: string;
}> => {
  try {
    const { data: { user } } = await supabase.auth.getUser();
    let targetItemId = libraryItemIdOrDocId;

    // Si l'appelant a passé un document_id catalogue au lieu du library_item_id, résoudre l'item id
    if (user?.id) {
      const { data: matchByItem } = await supabase
        .from('user_library_items')
        .select('id')
        .eq('user_id', user.id)
        .eq('id', libraryItemIdOrDocId)
        .maybeSingle();

      if (!matchByItem) {
        const { data: matchByDoc } = await supabase
          .from('user_library_items')
          .select('id')
          .eq('user_id', user.id)
          .eq('document_id', libraryItemIdOrDocId)
          .maybeSingle();
        if (matchByDoc?.id) targetItemId = matchByDoc.id;
      }
    }

    const { data: rpcRes, error: rpcErr } = await supabase.rpc('supprimer_document_bibliotheque', {
      p_item_id: targetItemId,
    });

    if (rpcErr || !rpcRes?.success) {
      return {
        success: false,
        message: rpcRes?.message || rpcErr?.message || 'Impossible de supprimer ce document de la bibliothèque.',
      };
    }

    // Nettoyage des copies locales (coffre privé + cache)
    await supprimerCopieLocaleDocument(libraryItemIdOrDocId);
    if (targetItemId && targetItemId !== libraryItemIdOrDocId) {
      await supprimerCopieLocaleDocument(targetItemId);
    }
    if (rpcRes.document_id && rpcRes.document_id !== libraryItemIdOrDocId) {
      await supprimerCopieLocaleDocument(rpcRes.document_id);
    }

    const cachedDocs = await chargerBibliothequeLocale();
    await sauvegarderBibliothequeLocale(
      cachedDocs.filter((d) => d.id !== libraryItemIdOrDocId && d.library_item_id !== targetItemId)
    );
    const docsImp = await chargerDocumentsImportes();
    await sauvegarderDocumentsImportes(
      docsImp.filter((d) => d.id !== libraryItemIdOrDocId && d.library_item_id !== targetItemId)
    );

    if (rpcRes.reappears_in_feed) {
      cacheCatalogueMemoire = null;
    }

    return {
      success: true,
      reappears_in_feed: Boolean(rpcRes.reappears_in_feed),
      source_type: rpcRes.source_type,
      message: rpcRes.message || 'Document retiré de votre bibliothèque.',
    };
  } catch (err: any) {
    return {
      success: false,
      message: err?.message || 'Impossible de retirer ce document pour le moment.',
    };
  }
};

/**
 * Supprime plusieurs documents de la bibliothèque en une seule opération.
 */
export const supprimerDocumentsBibliothequeLot = async (
  itemIds: string[],
  docIdsToPurge: string[] = []
): Promise<{
  success: boolean;
  deleted_count?: number;
  reappear_in_catalog_count?: number;
  permanently_removed_count?: number;
  message: string;
}> => {
  try {
    const uniqueItemIds = Array.from(new Set(itemIds.filter(Boolean)));
    if (uniqueItemIds.length === 0) {
      return { success: false, message: 'Aucun document sélectionné.' };
    }

    const { data: rpcRes, error: rpcErr } = await supabase.rpc('supprimer_documents_bibliotheque_lot', {
      p_item_ids: uniqueItemIds,
    });

    if (rpcErr || !rpcRes?.success) {
      return {
        success: false,
        message: rpcRes?.message || rpcErr?.message || 'Impossible de supprimer la sélection pour le moment.',
      };
    }

    const allPurgeIds = Array.from(new Set([...uniqueItemIds, ...docIdsToPurge.filter(Boolean)]));
    await Promise.all(allPurgeIds.map((id) => supprimerCopieLocaleDocument(id).catch(() => {})));

    const itemSet = new Set(uniqueItemIds);
    const docSet = new Set(docIdsToPurge);
    const cachedDocs = await chargerBibliothequeLocale();
    await sauvegarderBibliothequeLocale(
      cachedDocs.filter((d) => !itemSet.has(d.library_item_id || '') && !docSet.has(d.id))
    );
    const docsImp = await chargerDocumentsImportes();
    await sauvegarderDocumentsImportes(
      docsImp.filter((d) => !itemSet.has(d.library_item_id || '') && !docSet.has(d.id))
    );

    if (Number(rpcRes.reappear_in_catalog_count || 0) > 0) {
      cacheCatalogueMemoire = null;
    }

    return {
      success: true,
      deleted_count: Number(rpcRes.deleted_count || 0),
      reappear_in_catalog_count: Number(rpcRes.reappear_in_catalog_count || 0),
      permanently_removed_count: Number(rpcRes.permanently_removed_count || 0),
      message: rpcRes.message || `${rpcRes.deleted_count || uniqueItemIds.length} document(s) retiré(s) de votre bibliothèque.`,
    };
  } catch (_) {
    return {
      success: false,
      message: 'Connexion insuffisante pour supprimer ces documents. Réessayez.',
    };
  }
};

// ─── Résolution PDF sécurisée (Cache local → R2 privé `r2-signed-url` → legacy) ─

export const sourceCacheMemoire = new Map<
  string,
  { source: string; isLocal: boolean; timestamp: number; accessLevel?: string; freePages?: number | null }
>();
const DUREE_CACHE_SOURCE_MS = 10 * 60 * 1000;

export const viderCacheSourcesPdf = (): void => {
  sourceCacheMemoire.clear();
};

export const preparerSourceEnArrierePlan = (doc: any): void => {
  if (!doc) return;
  const docId = doc.library_item_id || doc.id || doc.file_key || doc.file_path;
  if (!docId) return;
  const enCache = sourceCacheMemoire.get(docId);
  if (enCache && Date.now() - enCache.timestamp < DUREE_CACHE_SOURCE_MS) return;
  resoudreSourcePdf(doc).catch(() => {});
};

export const getDocumentPdfUrl = (filePath: string): string => {
  if (!filePath) return '';
  const clean = filePath.trim();
  if (
    clean.startsWith('http://') ||
    clean.startsWith('https://') ||
    clean.startsWith('file://') ||
    clean.startsWith('blob:') ||
    clean.startsWith('data:')
  ) {
    return clean;
  }
  const normalizedPath = clean.replace(/^\/+/, '').replace(/^cours-documents\//i, '');
  const { data } = supabase.storage.from('cours-documents').getPublicUrl(normalizedPath);
  return data.publicUrl;
};

export const resoudreSourcePdf = async (document: {
  id?: string;
  library_item_id?: string;
  titre?: string;
  file_key?: string;
  file_path?: string;
  storage_provider?: 'r2' | 'supabase';
  cheminLocal?: string;
  local_uri?: string;
  cloud_path?: string;
  est_importe?: boolean;
  estImporte?: boolean;
  source_type?: string;
  library_type?: 'permanent' | 'vip';
  expires_at?: string | null;
  hasActiveVip?: boolean;
  author_id?: string | null;
  currentUserId?: string | null;
}): Promise<{
  uri: string;
  isLocal: boolean;
  estPret: boolean;
  accessLevel?: 'full' | 'preview';
  freePages?: number | null;
  codeErreur?: string;
  messageErreur?: string;
}> => {
  const isOwnerAuthor = Boolean(document.author_id && document.currentUserId && document.author_id === document.currentUserId);
  const isVipItemExpired =
    !isOwnerAuthor &&
    document.library_type === 'vip' &&
    !document.hasActiveVip &&
    (!document.expires_at || new Date(document.expires_at).getTime() <= Date.now());

  // Garde stricte : un document VIP expiré n'est JAMAIS lisible (et sa copie locale est immédiatement purgée)
  const cacheId = getCleCacheDocument(document);
  if (isVipItemExpired) {
    if (cacheId) {
      supprimerCopieLocaleDocument(cacheId, document.currentUserId).catch(() => {});
    }
    return {
      uri: '',
      isLocal: false,
      estPret: false,
      codeErreur: 'VIP_EXPIRED',
      messageErreur:
        "Votre Pass VIP a expiré. Renouvelez votre Pass VIP (1 000 FCFA / mois) ou achetez ce document à l'acte (200 FCFA) pour continuer la lecture.",
    };
  }

  // Garde anti-recul d'horloge hors-ligne pour les documents VIP
  if (!isOwnerAuthor && document.library_type === 'vip' && document.expires_at) {
    const horloge = await verifierIntegriteHorlogeHorsLigne();
    const expMs = new Date(document.expires_at).getTime();
    if (horloge.clockRolledBack || horloge.trustedNowMs >= expMs) {
      if (cacheId) {
        supprimerCopieLocaleDocument(cacheId, document.currentUserId).catch(() => {});
      }
      return {
        uri: '',
        isLocal: false,
        estPret: false,
        codeErreur: horloge.clockRolledBack ? 'CLOCK_TAMPERED' : 'VIP_EXPIRED',
        messageErreur: horloge.clockRolledBack
          ? "L'heure de votre appareil semble déréglée. Reconnectez-vous à Internet pour vérifier votre Pass VIP."
          : "Votre Pass VIP a expiré. Renouvelez votre Pass VIP (1 000 FCFA / mois) ou achetez ce document à l'acte (200 FCFA).",
      };
    }
  }

  const cacheScopeKey = cacheId ? `${document.currentUserId || 'anon'}:${cacheId}` : '';

  const cachedL1 = cacheScopeKey ? sourceCacheMemoire.get(cacheScopeKey) : undefined;
  if (cachedL1 && Date.now() - cachedL1.timestamp < DUREE_CACHE_SOURCE_MS && cachedL1.source) {
    return {
      uri: cachedL1.source,
      isLocal: cachedL1.isLocal,
      estPret: true,
      accessLevel: cachedL1.accessLevel as any,
      freePages: cachedL1.freePages,
    };
  }

  // Isolation stricte : on ne sert jamais un fichier hors-ligne local à un visiteur anonyme
  // ou à un utilisateur qui n'a pas de droit d'accès acquis sur ce document.
  const autoriseCacheLocal = Boolean(
    document.currentUserId &&
      (isOwnerAuthor ||
        document.library_type === 'permanent' ||
        (document.library_type === 'vip' && !isVipItemExpired) ||
        document.source_type === 'personal_import' ||
        document.est_importe ||
        document.estImporte)
  );

  // 1. Espace privé local cloisonné par `userId` : lecture instantanée uniquement si le compte courant détient le document
  if (autoriseCacheLocal && document.currentUserId && Platform.OS !== 'web') {
    if (cacheId && DOSSIER_VAULT) {
      const userVaultDir = getDossierVaultUtilisateur(document.currentUserId);
      const cleanDocId = cacheId.replace(/\.pdf$/i, '').replace(/[^a-zA-Z0-9._-]/g, '_');
      const vaultFileCzv = `${userVaultDir}${cleanDocId}.czv`;
      if (await verifierFichierLocalExiste(vaultFileCzv)) {
        if (cacheScopeKey) sourceCacheMemoire.set(cacheScopeKey, { source: vaultFileCzv, isLocal: true, timestamp: Date.now(), accessLevel: 'full' });
        return { uri: vaultFileCzv, isLocal: true, estPret: true, accessLevel: 'full' };
      }
    }
    for (const candidate of [document.local_uri, document.cheminLocal].filter(Boolean) as string[]) {
      if (candidate.startsWith('http://') || candidate.startsWith('https://')) continue;
      const norm = normaliserCheminFichier(candidate);
      if (await verifierFichierLocalExiste(norm)) {
        if (cacheScopeKey) sourceCacheMemoire.set(cacheScopeKey, { source: norm, isLocal: true, timestamp: Date.now(), accessLevel: 'full' });
        return { uri: norm, isLocal: true, estPret: true, accessLevel: 'full' };
      }
    }
  } else if (Platform.OS === 'web') {
    if (autoriseCacheLocal && document.currentUserId && cacheId) {
      try {
        const blobUrl = await recupererUrlBlobPdf(cacheId, document.currentUserId);
        if (blobUrl) {
          if (cacheScopeKey) sourceCacheMemoire.set(cacheScopeKey, { source: blobUrl, isLocal: true, timestamp: Date.now(), accessLevel: 'full' });
          return { uri: blobUrl, isLocal: true, estPret: true, accessLevel: 'full' };
        }
      } catch (_) {}
    }
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      return {
        uri: '',
        isLocal: false,
        estPret: false,
        codeErreur: 'OFFLINE_NOT_READY',
        messageErreur:
          'Ce document nécessite une première ouverture avec connexion pour être disponible hors-ligne.',
      };
    }
  }

  // 2. Résolution sécurisée
  const isPersonal =
    document.source_type === 'personal_import' ||
    Boolean(document.est_importe || document.estImporte) ||
    Boolean(document.file_key?.startsWith('personal/'));

  const r2Key = (document.file_key || document.file_path || document.cloud_path || '').trim();

  // Anciens documents stockés avec une URL publique directe (ex. Supabase Storage historique) :
  // ne pas passer par `r2-signed-url` qui rejette les URL `http(s)://` avec HTTP 400.
  if (!isPersonal && /^https?:\/\//i.test(r2Key)) {
    if (cacheScopeKey) {
      sourceCacheMemoire.set(cacheScopeKey, { source: r2Key, isLocal: false, timestamp: Date.now() });
    }
    return { uri: r2Key, isLocal: false, estPret: true };
  }

  const hasR2Prefix =
    r2Key.startsWith('documents/') ||
    r2Key.startsWith('cours/') ||
    r2Key.startsWith('posteurs/') ||
    r2Key.startsWith('personal/');

  const shouldUseR2 =
    isPersonal ||
    (document.storage_provider !== 'supabase' && (document.storage_provider === 'r2' || hasR2Prefix));

  let derniereErreurR2: { code?: string; error?: string } | null = null;

  if (shouldUseR2) {
    const r2Res = await obtenirAccesLectureR2({
      fileKey: r2Key || undefined,
      documentId: isPersonal ? undefined : document.id,
      libraryItemId: isPersonal ? (document.library_item_id || document.id) : undefined,
    });

    if (r2Res.success && r2Res.signedUrl) {
      if (cacheScopeKey) {
        sourceCacheMemoire.set(cacheScopeKey, {
          source: r2Res.signedUrl,
          isLocal: false,
          timestamp: Date.now(),
          accessLevel: r2Res.accessLevel,
          freePages: r2Res.freePages,
        });
      }
      // Sur natif uniquement : restauration silencieuse dans le vault.
      // Sur Web/iOS, la mise en cache IndexedDB est différée après le 1er affichage dans EcranLecteurDocument
      // pour éviter de saturer la bande passante avec deux téléchargements simultanés du même PDF.
      if (r2Res.accessLevel === 'full' && document.currentUserId && cacheId && (document.library_type || isPersonal || isOwnerAuthor)) {
        if (Platform.OS !== 'web') {
          restaurerDansVaultEnArrierePlan(r2Res.signedUrl, cacheId, document.currentUserId);
        }
      }
      return {
        uri: r2Res.signedUrl,
        isLocal: false,
        estPret: true,
        accessLevel: r2Res.accessLevel,
        freePages: r2Res.freePages,
      };
    }

    derniereErreurR2 = { code: r2Res.code, error: r2Res.error };

    if (r2Res.code === 'DEVICE_REVOKED' || r2Res.code === 'ACCOUNT_BANNED') {
      purgerStockageLocalPdfUtilisateur(document.currentUserId).catch(() => {});
    }

    if (
      r2Res.code === 'DEVICE_REVOKED' ||
      r2Res.code === 'DEVICE_NOT_ACTIVE' ||
      r2Res.code === 'ACCOUNT_BANNED' ||
      r2Res.code === 'FORBIDDEN'
    ) {
      return {
        uri: '',
        isLocal: false,
        estPret: false,
        codeErreur: r2Res.code,
        messageErreur: r2Res.error || 'Accès refusé à ce document.',
      };
    }
  }

  // Repli propre pour les documents historiques hébergés sur Supabase Storage (`cours-documents`)
  // (y compris si la migration avait posé `storage_provider = 'r2'` par défaut sur un ancien `file_path`)
  const peutTenterSupabaseLegacy =
    !isPersonal &&
    Boolean(r2Key) &&
    (document.storage_provider === 'supabase' ||
      !hasR2Prefix ||
      derniereErreurR2?.code === 'HTTP_400' ||
      derniereErreurR2?.code === 'HTTP_404');

  if (peutTenterSupabaseLegacy) {
    const publicUrl = getDocumentPdfUrl(r2Key);
    if (publicUrl) {
      if (cacheScopeKey) sourceCacheMemoire.set(cacheScopeKey, { source: publicUrl, isLocal: false, timestamp: Date.now() });
      if (Platform.OS !== 'web' && autoriseCacheLocal && document.currentUserId && cacheId) {
        restaurerDansVaultEnArrierePlan(publicUrl, cacheId, document.currentUserId);
      }
      return { uri: publicUrl, isLocal: false, estPret: true };
    }
  }

  return {
    uri: '',
    isLocal: false,
    estPret: false,
    codeErreur: derniereErreurR2?.code || 'NETWORK_ERROR',
    messageErreur:
      derniereErreurR2?.error ||
      'Connexion insuffisante pour ouvrir ce document. Réessayez dès que votre réseau sera stable.',
  };
};

// ─── Liens de partage courts et rassurants (`https://cauzon.ci/c/<code>`) ────

const SHARE_BASE_URL = (
  process.env.EXPO_PUBLIC_SHARE_BASE_URL || 'https://cauzon.ci'
).replace(/\/+$/, '');

export const genererLienPartageDocument = async (documentId: string): Promise<ShareLinkResult> => {
  try {
    const { data, error } = await supabase.rpc('generer_lien_partage', {
      p_document_id: documentId,
    });
    if (error || !data) {
      return {
        success: false,
        message: error?.message || 'Impossible de générer le lien de partage.',
      };
    }
    const shortCode = data.short_code || data.token || undefined;
    const sharePath =
      data.share_path ||
      (shortCode ? `/c/${shortCode}` : undefined);
    return {
      success: Boolean(data.success),
      code: data.code,
      short_code: shortCode,
      message: data.message,
      token: shortCode,
      share_path: sharePath,
      share_url: sharePath ? `${SHARE_BASE_URL}${sharePath}` : undefined,
      rotated_previous: Boolean(data.rotated_previous),
    };
  } catch (err: any) {
    return { success: false, message: err?.message || 'Erreur lors de la génération du lien.' };
  }
};

const SHARE_PREVIEW_WARM_BASE = 'https://app.cauzon.ci/api/share-preview';

/**
 * Pré-réchauffe silencieusement le cache Edge Vercel de `api/share-preview` et la couverture R2
 * dès la génération d'un lien `/c/<code>` afin que WhatsApp affiche la vignette instantanément
 * même en cas d'envoi rapide (ne bloque jamais l'ouverture du partage au-delà de `maxWaitMs`).
 */
export const prechaufferApercuPartage = async (
  shortCode?: string | null,
  options?: { batchCount?: number; coverUrl?: string | null; maxWaitMs?: number }
): Promise<void> => {
  const cleanCode = (shortCode || '').trim();
  if (!cleanCode) return;

  const batchSuffix =
    options?.batchCount && options.batchCount > 1
      ? `&n=${Math.min(50, Math.floor(options.batchCount))}`
      : '';
  const previewAppUrl = `${SHARE_PREVIEW_WARM_BASE}?code=${encodeURIComponent(cleanCode)}&from=site${batchSuffix}`;
  const previewSiteUrl = `${SHARE_BASE_URL}/c/${encodeURIComponent(cleanCode)}?preview=1${batchSuffix}`;
  const coverUrl =
    typeof options?.coverUrl === 'string' && /^https:\/\//i.test(options.coverUrl.trim())
      ? options.coverUrl.trim()
      : null;

  const warmPromise = Promise.allSettled([
    fetch(previewAppUrl, {
      method: 'GET',
      headers: { 'x-cauzon-warm': '1' },
    }).catch(() => {}),
    fetch(previewSiteUrl, {
      method: 'GET',
      ...(Platform.OS === 'web' ? { mode: 'no-cors' as RequestMode } : {}),
    }).catch(() => {}),
    coverUrl
      ? fetch(coverUrl, {
          method: Platform.OS === 'web' ? 'GET' : 'HEAD',
          ...(Platform.OS === 'web' ? { mode: 'no-cors' as RequestMode } : {}),
        }).catch(() => {})
      : Promise.resolve(),
  ]);

  const maxWaitMs = Math.max(0, options?.maxWaitMs ?? 650);
  if (maxWaitMs === 0) return;

  await Promise.race([
    warmPromise.then(() => undefined),
    new Promise<void>((resolve) => setTimeout(resolve, maxWaitMs)),
  ]);
};

export const resoudreLienPartageDocument = async (token: string): Promise<ResolvedShareLink> => {
  try {
    const cleanToken = (token || '').trim();
    if (!cleanToken) {
      return { success: false, code: 'INVALID_TOKEN', message: 'Lien de partage invalide.' };
    }

    const { data, error } = await supabase.rpc('resoudre_lien_partage', {
      p_token: cleanToken,
    });

    if (error || !data) {
      return {
        success: false,
        code: 'INVALID_TOKEN',
        message: error?.message || 'Lien de partage introuvable ou expiré.',
      };
    }

    const estValide = Boolean(data.success ?? data.valid);
    if (!estValide || !data.document) {
      return {
        success: false,
        code: data.code || data.reason || 'LINK_REVOKED',
        message: data.message || 'Ce lien de partage a expiré ou a été remplacé par un nouveau lien.',
      };
    }

    return {
      success: true,
      document: data.document as DocumentCourse,
    };
  } catch (err: any) {
    return {
      success: false,
      code: 'NETWORK_ERROR',
      message: err?.message || "Impossible d'ouvrir ce lien de partage.",
    };
  }
};

export const exporterDocumentVersTelephone = async (_document: any): Promise<{ success: boolean; message: string }> => ({
  success: false,
  message:
    "L'exportation des documents hors de l'application est interdite afin de protéger les droits d'auteur.",
});

export const exporterDocumentVersAppareil = exporterDocumentVersTelephone;

export const fetchAnnoncesActives = async (forceRefresh: boolean = false): Promise<any[]> => {
  if (!forceRefresh && cacheAnnoncesMemoire && cacheAnnoncesMemoire.length > 0) {
    return cacheAnnoncesMemoire;
  }
  try {
    const { data, error } = await supabase
      .from('annonces_bannieres')
      .select('*')
      .neq('statut', 'inactif')
      .order('created_at', { ascending: false });

    if (error) throw error;
    const now = Date.now();
    const resultats = (data || []).filter((b: any) => {
      if (b.statut === 'inactif') return false;
      if (b.date_fin) {
        const expTime = new Date(b.date_fin).getTime();
        if (!isNaN(expTime) && expTime < now) return false;
      }
      return true;
    });
    cacheAnnoncesMemoire = resultats;
    return resultats;
  } catch (_) {
    return cacheAnnoncesMemoire || [];
  }
};

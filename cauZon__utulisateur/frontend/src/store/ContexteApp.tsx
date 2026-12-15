import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { Linking, Platform, useColorScheme, AppState } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import NetInfo from '@react-native-community/netinfo';
import { couleursClair, couleursSombre } from '../theme/couleurs';
import {
  fetchMesDocuments,
  fetchStatutBibliotheque,
  chargerBibliothequeLocale,
  chargerDocumentsImportes,
  viderCacheSourcesPdf,
  purgerStockageLocalPdfUtilisateur,
} from '../services/serviceDocument';
import {
  enregistrerHorodatageServeurFiable,
  verifierIntegriteHorlogeHorsLigne,
} from '../services/gestionnaireCachePdf';
import {
  connexionAvecGoogle,
  deconnexionAuth,
  synchroniserProfilGoogle,
  gererUrlRetourAuth,
  enregistrerOuVerifierAppareil,
  dissocierAppareilUtilisateur,
} from '../services/serviceAuth';
import {
  verifierEtRenouvelerPushToken,
  synchroniserNotificationsManquees,
} from '../services/serviceNotifications';
import { verifierConnexionReseauRapide, avecTimeoutSecurise } from '../services/serviceReseau';
import { supabase } from '../lib/supabase';
import ToastNotification, { ToastType } from '../components/ToastNotification';
import type { DeviceVerificationResult, LibraryStatus } from '../types';

const STORAGE_KEY_PHOTO = 'CAUZON_PHOTO_PROFIL';
const STORAGE_KEY_NOM = 'CAUZON_NOM_UTILISATEUR';
export const STORAGE_KEY_THEME = '@cauzon_theme_preference';

export type PreferenceTheme = 'clair' | 'sombre' | 'systeme';

export interface ToastOptions {
  type?: ToastType;
  titre?: string;
  message: string;
  dureeMs?: number;
  actionLabel?: string;
  onActionPress?: () => void;
}

interface AppContextType {
  docsDebloquesIds: string[];
  permanentDocIds: string[];
  vipActiveDocIds: string[];
  vipExpiredDocIds: string[];
  setDocsDebloquesIds: React.Dispatch<React.SetStateAction<string[]>>;
  acquisitions: any[];
  setAcquisitions: React.Dispatch<React.SetStateAction<any[]>>;
  documentsImportes: any[];
  setDocumentsImportes: React.Dispatch<React.SetStateAction<any[]>>;
  libraryStatus: LibraryStatus | null;
  ongletBibliothequeDemande: 'permanent' | 'vip' | null;
  demanderOngletBibliotheque: (tab: 'permanent' | 'vip' | null) => void;
  utilisateur: any | null;
  setUtilisateur: React.Dispatch<React.SetStateAction<any | null>>;
  debloquerDocument: (id: string) => void;
  desactiverCompte: () => Promise<{ success: boolean; message: string }>;
  couleurs: typeof couleursClair;
  modeTheme: 'light' | 'dark';
  preferenceTheme: PreferenceTheme;
  themeCharge: boolean;
  definirPreferenceTheme: (pref: PreferenceTheme) => Promise<void>;
  basculerTheme: () => void;
  afficherToast: (
    optionsOrMessage: ToastOptions | string,
    titre?: string,
    type?: ToastType,
    dureeMs?: number
  ) => void;
  masquerToast: () => void;
  aAccesVip: boolean;
  nomUtilisateur: string;
  setNomUtilisateur: React.Dispatch<React.SetStateAction<string>>;
  emailUtilisateur: string;
  photoProfil: string;
  definirPhotoProfilLocale: (avatarUrl: string) => void;
  estConnecteGoogle: boolean;
  connexionGoogle: (customRedirectUrl?: string) => Promise<{ success: boolean; error?: string }>;
  deconnexion: () => Promise<void>;
  mettreAJourProfil: (nom: string, photo: string) => Promise<void>;
  estVip: boolean;
  aStockageEtendu: boolean;
  limiteStockage: number;
  chargementStockage: boolean;
  aReponseNonLue: boolean;
  marquerCommentairesCommeLus: () => void;
  estAbonneVIP: boolean;
  dateExpirationAbonnement: string | null;
  vipExpireAt: string | null;
  creditsAbonnementRestants: number;
  abonnementActif: any | null;
  actualiserAbonnement: () => Promise<void>;
  rafraichirDroitsUtilisateur: () => Promise<void>;
  rafraichirBibliotheque: () => Promise<void>;
  chargementVip: boolean;
  retirerDocumentDebloque: (id: string) => void;
  // Limite stricte 2 appareils max + cooldown 7 jours
  appareilBloque: boolean;
  infoBlocageAppareil: DeviceVerificationResult | null;
  appareilCourantId: string | null;
  verifierAppareil: () => Promise<DeviceVerificationResult>;
  dissocierAppareil: (deviceId: string) => Promise<{
    success: boolean;
    code?: string;
    message: string;
    revocations_used_7d?: number;
    revocations_limit_7d?: number;
    revocations_remaining_7d?: number;
    can_revoke_now?: boolean;
    next_revocation_available_at?: string | null;
  }>;
  // Modération / Suspension
  estSuspendu: boolean;
  dateFinSuspension: string | null;
  motifSuspension: string | null;
  estEnLigne: boolean;
  chargementAuth: boolean;
  setChargementAuth: (val: boolean) => void;
  sessionVerifiee: boolean;
}

const ContexteApp = createContext<AppContextType | undefined>(undefined);

export const FournisseurApp: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [docsDebloquesIds, setDocsDebloquesIds] = useState<string[]>([]);
  const [permanentDocIds, setPermanentDocIds] = useState<string[]>([]);
  const [vipActiveDocIds, setVipActiveDocIds] = useState<string[]>([]);
  const [vipExpiredDocIds, setVipExpiredDocIds] = useState<string[]>([]);
  const [acquisitions, setAcquisitions] = useState<any[]>([]);
  const [documentsImportes, setDocumentsImportes] = useState<any[]>([]);
  const [libraryStatus, setLibraryStatus] = useState<LibraryStatus | null>(null);
  const [ongletBibliothequeDemande, setOngletBibliothequeDemande] = useState<'permanent' | 'vip' | null>(null);
  const [utilisateur, setUtilisateur] = useState<any | null>(null);
  const [nomUtilisateur, setNomUtilisateur] = useState<string>('Étudiant cauZon');
  const [emailUtilisateur, setEmailUtilisateur] = useState<string>('');
  const [photoProfil, setPhotoProfil] = useState<string>('avatar-1');
  const [estConnecteGoogle, setEstConnecteGoogle] = useState<boolean>(false);

  const [estVip, setEstVip] = useState<boolean>(false);
  const [estAbonneVIP, setEstAbonneVIP] = useState<boolean>(false);
  const [aStockageEtendu, setAStockageEtendu] = useState<boolean>(false);
  const [limiteStockage, setLimiteStockage] = useState<number>(21);
  const [dateExpirationAbonnement, setDateExpirationAbonnement] = useState<string | null>(null);
  const [vipExpireAt, setVipExpireAt] = useState<string | null>(null);
  const [creditsAbonnementRestants, setCreditsAbonnementRestants] = useState<number>(0);
  const [abonnementActif, setAbonnementActif] = useState<any | null>(null);
  const [chargementVip, setChargementVip] = useState<boolean>(true);
  const [chargementStockage, setChargementStockage] = useState<boolean>(true);

  // Limite stricte 2 appareils max
  const [appareilBloque, setAppareilBloque] = useState<boolean>(false);
  const [infoBlocageAppareil, setInfoBlocageAppareil] = useState<DeviceVerificationResult | null>(null);
  const [appareilCourantId, setAppareilCourantId] = useState<string | null>(null);

  // Modération
  const [estSuspendu, setEstSuspendu] = useState<boolean>(false);
  const [dateFinSuspension, setDateFinSuspension] = useState<string | null>(null);
  const [motifSuspension, setMotifSuspension] = useState<string | null>(null);
  const [aReponseNonLue, setAReponseNonLue] = useState<boolean>(false);

  // Thème
  const systemColorScheme = useColorScheme();
  const [themeCharge, setThemeCharge] = useState<boolean>(false);
  const [preferenceTheme, setPreferenceTheme] = useState<PreferenceTheme>(() => {
    if (Platform.OS === 'web' && typeof window !== 'undefined' && window.localStorage) {
      try {
        const saved = window.localStorage.getItem(STORAGE_KEY_THEME) as PreferenceTheme | null;
        if (saved === 'clair' || saved === 'sombre' || saved === 'systeme') return saved;
      } catch (_) {}
    }
    return 'systeme';
  });

  const modeTheme: 'light' | 'dark' =
    preferenceTheme === 'clair'
      ? 'light'
      : preferenceTheme === 'sombre'
      ? 'dark'
      : systemColorScheme === 'dark'
      ? 'dark'
      : 'light';

  // Toast
  const [toastState, setToastState] = useState<{
    visible: boolean;
    type: ToastType;
    titre?: string;
    message: string;
    dureeMs?: number;
    actionLabel?: string;
    onActionPress?: () => void;
  }>({
    visible: false,
    type: 'succes',
    message: '',
    dureeMs: 3600,
  });

  const afficherToast = useCallback(
    (optionsOrMessage: ToastOptions | string, titre?: string, type?: ToastType, dureeMs?: number) => {
      if (typeof optionsOrMessage === 'string') {
        const typeNorm = (
          type === 'success' ? 'succes' : type === 'error' ? 'erreur' : type
        ) as 'succes' | 'erreur' | 'info';
        setToastState({
          visible: true,
          message: optionsOrMessage,
          titre,
          type: typeNorm || 'succes',
          dureeMs: dureeMs || 3600,
          actionLabel: undefined,
          onActionPress: undefined,
        });
      } else {
        const typeNorm = (
          optionsOrMessage.type === 'success'
            ? 'succes'
            : optionsOrMessage.type === 'error'
            ? 'erreur'
            : optionsOrMessage.type
        ) as 'succes' | 'erreur' | 'info';
        setToastState({
          visible: true,
          type: typeNorm || 'succes',
          titre: optionsOrMessage.titre,
          message: optionsOrMessage.message,
          dureeMs: optionsOrMessage.dureeMs || 3600,
          actionLabel: optionsOrMessage.actionLabel,
          onActionPress: optionsOrMessage.onActionPress,
        });
      }
    },
    []
  );

  const masquerToast = useCallback(() => {
    setToastState((prev) => ({ ...prev, visible: false }));
  }, []);

  const definirPreferenceTheme = async (nouvellePref: PreferenceTheme) => {
    setPreferenceTheme(nouvellePref);
    try {
      await AsyncStorage.setItem(STORAGE_KEY_THEME, nouvellePref);
      if (Platform.OS === 'web' && typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(STORAGE_KEY_THEME, nouvellePref);
      }
    } catch (_) {}
  };

  const basculerTheme = () => {
    definirPreferenceTheme(modeTheme === 'dark' ? 'clair' : 'sombre');
  };

  const [estEnLigne, setEstEnLigne] = useState<boolean>(() => {
    if (Platform.OS === 'web' && typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean') {
      return navigator.onLine;
    }
    return true;
  });

  const [chargementAuth, setChargementAuth] = useState<boolean>(false);
  const [sessionVerifiee, setSessionVerifiee] = useState<boolean>(false);

  // ── Vérification stricte de l'appareil (max 2 actifs par compte) ───────────
  const verifierAppareil = useCallback(async (): Promise<DeviceVerificationResult> => {
    const res = await enregistrerOuVerifierAppareil();
    if (!res.allowed && (res.code === 'DEVICE_LIMIT_REACHED' || res.code === 'DEVICE_REVOKED')) {
      setAppareilBloque(true);
      setInfoBlocageAppareil(res);
      setAppareilCourantId(null);
      if (res.code === 'DEVICE_REVOKED') {
        purgerStockageLocalPdfUtilisateur(dernierUidRef.current).catch(() => {});
      }
    } else if (res.allowed) {
      setAppareilBloque(false);
      setInfoBlocageAppareil(null);
      if (res.device_id) setAppareilCourantId(res.device_id);
    }
    return res;
  }, []);

  const dissocierAppareil = useCallback(
    async (deviceId: string) => {
      const res = await dissocierAppareilUtilisateur(deviceId);
      if (res.success) {
        // Ré-enregistrer immédiatement l'appareil courant si l'utilisateur était sur l'écran de blocage
        await verifierAppareil();
      }
      return res;
    },
    [verifierAppareil]
  );

  // ── Chargement du statut VIP, quotas et profil depuis Supabase (source unique de vérité) ──
  const chargerStatutVIP = useCallback(async () => {
    setChargementVip(true);
    setChargementStockage(true);
    try {
      // Lecture locale instantanée de la session (évite un aller-retour HTTP /auth/v1/user redondant)
      const { data: { session } } = await avecTimeoutSecurise(
        supabase.auth.getSession(),
        2500,
        { data: { session: null } } as any
      );
      const user = session?.user;
      if (!user) {
        setEstVip(false);
        setEstAbonneVIP(false);
        setVipExpireAt(null);
        setDateExpirationAbonnement(null);
        setCreditsAbonnementRestants(0);
        setAbonnementActif(null);
        setLimiteStockage(21);
        setAStockageEtendu(false);
        setLibraryStatus(null);
        return;
      }

      const [profRes, libStat, aboRes] = await Promise.all([
        supabase
          .from('profiles')
          .select('username, nom_complet, avatar_url, email, role, library_quota_limit, is_banned, banned_until, ban_reason, est_actif')
          .eq('id', user.id)
          .maybeSingle(),
        fetchStatutBibliotheque(),
        supabase
          .from('abonnements_etudiants')
          .select('*')
          .eq('user_id', user.id)
          .eq('statut', 'actif')
          .gt('date_fin', new Date().toISOString())
          .order('date_fin', { ascending: false })
          .limit(1)
          .maybeSingle(),
      ]);

      const profil = profRes.data;
      if (profil) {
        if (profil.avatar_url) {
          setPhotoProfil(profil.avatar_url);
          AsyncStorage.setItem(STORAGE_KEY_PHOTO, profil.avatar_url).catch(() => {});
        }
        const nom = profil.nom_complet || profil.username;
        if (nom) {
          setNomUtilisateur(nom);
          AsyncStorage.setItem(STORAGE_KEY_NOM, nom).catch(() => {});
        }
        if (profil.email) setEmailUtilisateur(profil.email);

        // Modération
        const isBanned = Boolean(profil.is_banned);
        const bannedUntilISO = profil.banned_until ?? null;
        const suspendu = isBanned && (!bannedUntilISO || new Date(bannedUntilISO).getTime() > Date.now());
        setEstSuspendu(suspendu);
        if (suspendu) {
          purgerStockageLocalPdfUtilisateur(user.id).catch(() => {});
        }
        enregistrerHorodatageServeurFiable(Date.now()).catch(() => {});
        setDateFinSuspension(
          bannedUntilISO
            ? new Date(bannedUntilISO).toLocaleDateString('fr-FR') +
                ' à ' +
                new Date(bannedUntilISO).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })
            : 'Définitif'
        );
        setMotifSuspension(profil.ban_reason || 'Non-respect des règles de la plateforme');
      }

      if (libStat) {
        setLibraryStatus(libStat);
      }

      const abo = aboRes.data || null;
      const vipActif = Boolean(libStat?.has_active_vip || abo);
      const expireAtISO = libStat?.vip_expires_at || abo?.date_fin || null;
      const restantsDepuisAbo = abo
        ? Math.max(0, Number(abo.quota_documents_autorises ?? 10) - Number(abo.acquisitions_utilisees ?? 0))
        : 0;
      const restants = libStat?.has_active_vip
        ? Math.max(0, Number(libStat.vip_acquisitions_remaining ?? restantsDepuisAbo))
        : restantsDepuisAbo;
      const quotaLib = libStat?.library_quota_limit ?? profil?.library_quota_limit ?? 21;

      setEstVip(vipActif);
      setEstAbonneVIP(vipActif);
      setVipExpireAt(expireAtISO);
      setDateExpirationAbonnement(expireAtISO ? new Date(expireAtISO).toLocaleDateString('fr-FR') : null);
      setCreditsAbonnementRestants(restants);
      setAbonnementActif(abo);
      setLimiteStockage(quotaLib);
      setAStockageEtendu(quotaLib > 21);

      AsyncStorage.setItem(
        'cauzon_vip_status',
        JSON.stringify({
          user_id: user.id,
          has_vip_pass: vipActif,
          vip_expiration_date: expireAtISO,
          date_affichage: expireAtISO ? new Date(expireAtISO).toLocaleDateString('fr-FR') : null,
          vip_acquisitions_remaining: restants,
        })
      ).catch(() => {});

      AsyncStorage.setItem(
        'cauzon_storage_status',
        JSON.stringify({
          user_id: user.id,
          has_extended_storage: quotaLib > 21,
          storage_limit: quotaLib,
        })
      ).catch(() => {});
    } catch (err: any) {
      console.warn('Note chargement statut VIP/profil :', err?.message);
    } finally {
      setChargementVip(false);
      setChargementStockage(false);
    }
  }, []);

  const classerIdsBibliotheque = useCallback((docs: any[]) => {
    const now = Date.now();
    const permIds: string[] = [];
    const vipActIds: string[] = [];
    const vipExpIds: string[] = [];

    for (const d of docs) {
      if (!d?.id) continue;
      if (d.library_type === 'permanent' || d.source_type === 'personal_import' || d.est_importe) {
        permIds.push(d.id);
      } else if (d.library_type === 'vip' || d.is_vip_consultation) {
        const estActif = Boolean(d.expires_at && new Date(d.expires_at).getTime() > now);
        if (estActif) {
          vipActIds.push(d.id);
        } else {
          vipExpIds.push(d.id);
        }
      } else {
        permIds.push(d.id);
      }
    }

    const uniquePerm = Array.from(new Set(permIds));
    const uniqueVipAct = Array.from(new Set(vipActIds));
    const uniqueVipExp = Array.from(new Set(vipExpIds));
    const uniqueActifs = Array.from(new Set([...uniquePerm, ...uniqueVipAct]));

    setPermanentDocIds(uniquePerm);
    setVipActiveDocIds(uniqueVipAct);
    setVipExpiredDocIds(uniqueVipExp);
    setDocsDebloquesIds(uniqueActifs);
    AsyncStorage.setItem('@cauzon_docs_debloques', JSON.stringify(uniqueActifs)).catch(() => {});
  }, []);

  // ── Chargement de la bibliothèque unifiée (`user_library_items`) ───────────
  const chargerAcquisitionsReelles = useCallback(async () => {
    try {
      const docs = await fetchMesDocuments();
      const imports = docs.filter((d) => d.source_type === 'personal_import' || d.est_importe);
      const catalogueItems = docs.filter((d) => d.source_type !== 'personal_import' && !d.est_importe);

      setAcquisitions(catalogueItems);
      setDocumentsImportes(imports);
      classerIdsBibliotheque(docs);
    } catch (_) {
      const local = await chargerBibliothequeLocale();
      const imp = await chargerDocumentsImportes();
      setAcquisitions(local.filter((d) => !d.est_importe));
      setDocumentsImportes(imp);
      classerIdsBibliotheque([...local, ...imp]);
    }
  }, [classerIdsBibliotheque]);

  const rafraichirDroitsUtilisateur = useCallback(async () => {
    await Promise.all([chargerStatutVIP(), chargerAcquisitionsReelles()]);
  }, [chargerStatutVIP, chargerAcquisitionsReelles]);

  const CLES_SESSION_UTILISATEUR = [
    STORAGE_KEY_PHOTO,
    STORAGE_KEY_NOM,
    'cauzon_user_session',
    'cauzon_vip_status',
    'cauzon_storage_status',
    'cauzon_local_library_cache',
    'cauzon_documents_importes_cache',
    '@cauzon_docs_debloques',
    'CAUZON_PUSH_TOKEN',
  ];

  const purgerCachesSessionUtilisateur = useCallback(async (userIdToPurge?: string | null) => {
    viderCacheSourcesPdf();
    await purgerStockageLocalPdfUtilisateur(userIdToPurge).catch(() => {});
    await AsyncStorage.multiRemove(CLES_SESSION_UTILISATEUR).catch(() => {});
    if (Platform.OS === 'web' && typeof window !== 'undefined' && window.localStorage) {
      try {
        CLES_SESSION_UTILISATEUR.forEach((cle) => window.localStorage.removeItem(cle));
      } catch (_) {}
    }
  }, []);

  const reinitialiserEtatAnonyme = useCallback(
    (purgerCache: boolean, userIdToPurge?: string | null) => {
      setEstConnecteGoogle(false);
      setUtilisateur(null);
      setEmailUtilisateur('');
      setNomUtilisateur('Étudiant cauZon');
      setPhotoProfil('avatar-1');
      setEstVip(false);
      setEstAbonneVIP(false);
      setDateExpirationAbonnement(null);
      setVipExpireAt(null);
      setCreditsAbonnementRestants(0);
      setAbonnementActif(null);
      setAStockageEtendu(false);
      setLimiteStockage(21);
      setLibraryStatus(null);
      setDocsDebloquesIds([]);
      setPermanentDocIds([]);
      setVipActiveDocIds([]);
      setVipExpiredDocIds([]);
      setAcquisitions([]);
      setDocumentsImportes([]);
      setAppareilBloque(false);
      setInfoBlocageAppareil(null);
      setAppareilCourantId(null);
      setEstSuspendu(false);
      setDateFinSuspension(null);
      setMotifSuspension(null);
      if (purgerCache) {
        purgerCachesSessionUtilisateur(userIdToPurge).catch(() => {});
      }
    },
    [purgerCachesSessionUtilisateur]
  );

  const chargerThemeLocal = async () => {
    try {
      const savedTheme = (await AsyncStorage.getItem(STORAGE_KEY_THEME)) as PreferenceTheme | null;
      if (savedTheme === 'clair' || savedTheme === 'sombre' || savedTheme === 'systeme') {
        setPreferenceTheme(savedTheme);
      }
    } catch (_) {}
    setThemeCharge(true);
  };

  /**
   * Restaure le profil local UNIQUEMENT en mode hors-ligne vérifié et uniquement
   * si les caches locaux correspondent strictement au même `user_id`.
   * En ligne, `supabase.auth.getSession()` est l'unique source de vérité.
   */
  const chargerProfilLocalHorsLigne = async () => {
    try {
      const stored = await AsyncStorage.multiGet([
        STORAGE_KEY_PHOTO,
        STORAGE_KEY_NOM,
        'cauzon_vip_status',
        'cauzon_storage_status',
        'cauzon_user_session',
      ]);
      const photo = stored[0][1];
      const nom = stored[1][1];
      const savedUser = stored[4]?.[1];

      let cachedUserId: string | null = null;
      if (savedUser) {
        try {
          const userObj = JSON.parse(savedUser);
          if (userObj?.id) {
            cachedUserId = String(userObj.id);
            setUtilisateur(userObj);
            setEstConnecteGoogle(true);
            if (userObj.email) setEmailUtilisateur(userObj.email);
            if (photo) setPhotoProfil(photo);
            if (nom) setNomUtilisateur(nom);
          }
        } catch (_) {}
      }

      if (!cachedUserId) {
        reinitialiserEtatAnonyme(false);
        return;
      }

      if (stored[2][1]) {
        try {
          const vipCache = JSON.parse(stored[2][1]);
          const horloge = await verifierIntegriteHorlogeHorsLigne();
          if (vipCache.user_id === cachedUserId && vipCache.has_vip_pass && vipCache.vip_expiration_date) {
            const isActif =
              !horloge.clockRolledBack &&
              horloge.trustedNowMs <= new Date(vipCache.vip_expiration_date).getTime();
            setEstVip(isActif);
            setEstAbonneVIP(isActif);
            setVipExpireAt(vipCache.vip_expiration_date);
            if (isActif) {
              setDateExpirationAbonnement(vipCache.date_affichage || null);
              if (typeof vipCache.vip_acquisitions_remaining === 'number' && !isNaN(vipCache.vip_acquisitions_remaining)) {
                setCreditsAbonnementRestants(Math.max(0, vipCache.vip_acquisitions_remaining));
              }
            }
          }
        } catch (_) {}
      }

      if (stored[3][1]) {
        try {
          const stCache = JSON.parse(stored[3][1]);
          if (stCache.user_id === cachedUserId) {
            const lim = Number(stCache.storage_limit) >= 21 ? Number(stCache.storage_limit) : 21;
            setLimiteStockage(lim);
            setAStockageEtendu(lim > 21);
          }
        } catch (_) {}
      }

      const cachedIdsStr = await AsyncStorage.getItem('@cauzon_docs_debloques');
      if (cachedIdsStr) {
        const cachedIds = JSON.parse(cachedIdsStr);
        if (Array.isArray(cachedIds)) setDocsDebloquesIds(cachedIds);
      }
    } catch (_) {}
  };

  // ── Initialisation globale & écouteur Auth ─────────────────────────────────
  const initialiserDoneRef = useRef(false);
  const dernierUidRef = useRef<string | null>(null);
  useEffect(() => {
    if (initialiserDoneRef.current) return;
    initialiserDoneRef.current = true;

    let linkSubscription: { remove: () => void } | null = null;
    let authSubscription: { unsubscribe: () => void } | null = null;
    let heartbeatInterval: any = null;
    let unsubscribeNetInfo: (() => void) | null = null;
    let appStateSubscription: any = null;

    const watchdogTimer = setTimeout(() => {
      setChargementAuth(false);
      setSessionVerifiee(true);
    }, 4000);

    let sessionSyncEnCours: Promise<void> | null = null;
    let dernierRefreshAppActiveMs = 0;

    const appliquerSessionActive = async (user: any) => {
      if (!user?.id) return;
      // Si changement de compte sur le même appareil, purger immédiatement tout état et cache PDF de l'ancien compte
      if (dernierUidRef.current && dernierUidRef.current !== user.id) {
        reinitialiserEtatAnonyme(true, dernierUidRef.current);
      }
      dernierUidRef.current = user.id;

      setEstConnecteGoogle(true);
      if (user.email) setEmailUtilisateur(user.email);
      setUtilisateur(user);
      AsyncStorage.setItem('cauzon_user_session', JSON.stringify(user)).catch(() => {});

      const meta = user.user_metadata || {};
      const nomG = meta.full_name || meta.name || meta.given_name || user.email?.split('@')[0] || 'Étudiant cauZon';
      setNomUtilisateur(nomG);
      const photoG = meta.avatar_url || meta.picture;
      if (photoG) setPhotoProfil(photoG);

      setChargementAuth(false);
      setSessionVerifiee(true);

      // Déduplication + exécution parallèle non bloquante (au lieu de 21,5 s en série)
      if (sessionSyncEnCours) return;
      sessionSyncEnCours = (async () => {
        try {
          const [, devCheck] = await Promise.all([
            avecTimeoutSecurise(synchroniserProfilGoogle(user), 3500, undefined).catch(() => {}),
            avecTimeoutSecurise(verifierAppareil(), 6000, {
              allowed: true,
              code: 'TIMEOUT_RETRY',
            } as DeviceVerificationResult).catch(
              () => ({ allowed: true, code: 'TIMEOUT_RETRY' } as DeviceVerificationResult)
            ),
            avecTimeoutSecurise(chargerStatutVIP(), 5000, undefined).catch(() => {}),
            avecTimeoutSecurise(chargerAcquisitionsReelles(), 5000, undefined).catch(() => {}),
          ]);
          if (devCheck?.code === 'TIMEOUT_RETRY') {
            setTimeout(() => {
              verifierAppareil().catch(() => {});
            }, 5000);
          }
          verifierEtRenouvelerPushToken().catch(() => {});
        } finally {
          sessionSyncEnCours = null;
        }
      })();
      await sessionSyncEnCours;
    };

    const initialiserApplication = async () => {
      try {
        await chargerThemeLocal();
        let connecte = true;
        try {
          connecte = await verifierConnexionReseauRapide();
        } catch (_) {}
        setEstEnLigne(connecte);

        if (!connecte) {
          await chargerProfilLocalHorsLigne();
          const docsLocaux = await chargerBibliothequeLocale();
          setAcquisitions(docsLocaux.filter((d) => !d.est_importe));
          setDocumentsImportes(docsLocaux.filter((d) => d.est_importe));
          classerIdsBibliotheque(docsLocaux);
          setChargementVip(false);
          setChargementStockage(false);
          setChargementAuth(false);
          setSessionVerifiee(true);
          return;
        }

        // Deep Links Auth (Android / iOS)
        const handleDeepLink = async ({ url }: { url: string }) => {
          if (url && (url.includes('access_token=') || url.includes('code='))) {
            setChargementAuth(true);
            try {
              const ok = await gererUrlRetourAuth(url);
              if (ok) {
                const { data: { session } } = await supabase.auth.getSession();
                if (session?.user) await appliquerSessionActive(session.user);
              }
            } finally {
              setChargementAuth(false);
              setSessionVerifiee(true);
            }
          }
        };
        linkSubscription = Linking.addEventListener('url', handleDeepLink);
        Linking.getInitialURL().then((u) => {
          if (u) handleDeepLink({ url: u });
        });

        // OAuth retour Web
        if (Platform.OS === 'web' && typeof window !== 'undefined' && window.location) {
          const currentUrl = window.location.href || '';
          const storedUrl = window.sessionStorage?.getItem('cauzon_oauth_redirect_url');
          const hasAuthParams =
            currentUrl.includes('access_token=') || currentUrl.includes('code=') || currentUrl.includes('error=');
          const authUrl = storedUrl || (hasAuthParams ? currentUrl : null);

          if (authUrl) {
            setChargementAuth(true);
            try {
              window.sessionStorage?.removeItem('cauzon_oauth_redirect_url');
              if (window.history?.replaceState) {
                window.history.replaceState({}, document.title || '', window.location.origin + window.location.pathname);
              }
            } catch (_) {}
            await gererUrlRetourAuth(authUrl);
          }
        }

        const { data: { session } } = await avecTimeoutSecurise(
          supabase.auth.getSession(),
          2500,
          { data: { session: null } } as any
        );

        if (session?.user) {
          await appliquerSessionActive(session.user);
        } else {
          // Aucune session active : isolation totale (zéro héritage VIP, profil ou bibliothèque d'un compte antérieur)
          dernierUidRef.current = null;
          reinitialiserEtatAnonyme(true);
          setChargementVip(false);
          setChargementStockage(false);
          setChargementAuth(false);
          setSessionVerifiee(true);
        }

        synchroniserNotificationsManquees({
          afficherToast: (opts) => afficherToast(opts.message, opts.titre, opts.type as any, opts.dureeMs),
        }).catch(() => {});

        // Toujours différer les requêtes Supabase hors du callback synchrone onAuthStateChange
        // (recommandation officielle Supabase Auth — zéro deadlock sur Web / iOS Safari).
        const authSubRes = supabase.auth.onAuthStateChange((event, nextSession) => {
          if ((event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED') && nextSession?.user) {
            const nextUser = nextSession.user;
            setTimeout(() => {
              appliquerSessionActive(nextUser).catch(() => {});
            }, 0);
          } else if (event === 'SIGNED_OUT') {
            const ancienUid = dernierUidRef.current;
            dernierUidRef.current = null;
            reinitialiserEtatAnonyme(true, ancienUid);
            setChargementAuth(false);
            setSessionVerifiee(true);
          }
        });
        authSubscription = authSubRes?.data?.subscription ?? null;

        heartbeatInterval = setInterval(() => {
          supabase.auth.getSession().catch(() => {});
        }, 15 * 60 * 1000);
      } finally {
        clearTimeout(watchdogTimer);
        setChargementVip(false);
        setChargementStockage(false);
        setChargementAuth(false);
        setSessionVerifiee(true);
      }
    };

    initialiserApplication();

    let etaitConnecte =
      Platform.OS === 'web' && typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean'
        ? navigator.onLine
        : true;
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      // Sur Web/PWA, s'appuyer exclusivement sur les événements natifs du navigateur
      // (évite les faux basculements hors-ligne de NetInfo sur PWA installée).
      const handleOnlineWeb = () => {
        setEstEnLigne(true);
        if (!etaitConnecte) {
          verifierAppareil().catch(() => {});
          rafraichirDroitsUtilisateur().catch(() => {});
        }
        etaitConnecte = true;
      };
      const handleOfflineWeb = () => {
        setEstEnLigne(false);
        etaitConnecte = false;
      };
      window.addEventListener('online', handleOnlineWeb);
      window.addEventListener('offline', handleOfflineWeb);
      unsubscribeNetInfo = () => {
        window.removeEventListener('online', handleOnlineWeb);
        window.removeEventListener('offline', handleOfflineWeb);
      };
    } else {
      try {
        unsubscribeNetInfo = NetInfo.addEventListener((state) => {
          const connecteActuel = state.isConnected !== false && state.isInternetReachable !== false;
          setEstEnLigne(connecteActuel);
          if (connecteActuel && !etaitConnecte) {
            verifierAppareil().catch(() => {});
            rafraichirDroitsUtilisateur().catch(() => {});
          }
          etaitConnecte = connecteActuel;
        });
      } catch (_) {}
    }

    try {
      appStateSubscription = AppState.addEventListener('change', (nextState) => {
        if (nextState === 'active') {
          const now = Date.now();
          if (now - dernierRefreshAppActiveMs < 60_000) return;
          dernierRefreshAppActiveMs = now;
          verifierAppareil().catch(() => {});
          rafraichirDroitsUtilisateur().catch(() => {});
        }
      });
    } catch (_) {}

    return () => {
      clearTimeout(watchdogTimer);
      linkSubscription?.remove();
      authSubscription?.unsubscribe();
      if (heartbeatInterval) clearInterval(heartbeatInterval);
      unsubscribeNetInfo?.();
      appStateSubscription?.remove?.();
    };
  }, [afficherToast, chargerAcquisitionsReelles, chargerStatutVIP, rafraichirDroitsUtilisateur, verifierAppareil]);

  // ── 📡 Canal Supabase Realtime ACTIF (.subscribe()) filtré strictement par user_id ──
  useEffect(() => {
    const uid = utilisateur?.id;
    if (!uid) return;

    const channel = supabase
      .channel(`cauzon-user-realtime-${uid}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'user_devices', filter: `user_id=eq.${uid}` },
        () => {
          verifierAppareil().catch(() => {});
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'profiles', filter: `id=eq.${uid}` },
        () => {
          chargerStatutVIP().catch(() => {});
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'user_library_items', filter: `user_id=eq.${uid}` },
        () => {
          chargerAcquisitionsReelles().catch(() => {});
          chargerStatutVIP().catch(() => {});
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'abonnements_etudiants', filter: `user_id=eq.${uid}` },
        () => {
          chargerStatutVIP().catch(() => {});
          chargerAcquisitionsReelles().catch(() => {});
        }
      )
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'payment_intents', filter: `user_id=eq.${uid}` },
        (payload: any) => {
          if (payload?.new?.statut === 'succeeded') {
            rafraichirDroitsUtilisateur().catch(() => {});
          }
        }
      )
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'feedbacks', filter: `user_id=eq.${uid}` },
        () => {
          setAReponseNonLue(true);
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [utilisateur?.id, verifierAppareil, chargerStatutVIP, chargerAcquisitionsReelles, rafraichirDroitsUtilisateur]);

  const debloquerDocument = (id: string) => {
    setDocsDebloquesIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
    chargerAcquisitionsReelles().catch(() => {});
  };

  const retirerDocumentDebloque = (id: string) => {
    setDocsDebloquesIds((prev) => prev.filter((dId) => dId !== id));
    setAcquisitions((prev) => prev.filter((d) => d.id !== id && d.library_item_id !== id));
    setDocumentsImportes((prev) => prev.filter((d) => d.id !== id && d.library_item_id !== id));
    chargerStatutVIP().catch(() => {});
  };

  const marquerCommentairesCommeLus = () => setAReponseNonLue(false);

  const definirPhotoProfilLocale = useCallback((avatarUrl: string) => {
    setPhotoProfil(avatarUrl);
    AsyncStorage.setItem(STORAGE_KEY_PHOTO, avatarUrl).catch(() => {});
  }, []);

  const mettreAJourProfil = async (nom: string, photo: string) => {
    setNomUtilisateur(nom);
    setPhotoProfil(photo);
    await AsyncStorage.multiSet([
      [STORAGE_KEY_NOM, nom],
      [STORAGE_KEY_PHOTO, photo],
    ]).catch(() => {});

    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (user) {
        await supabase
          .from('profiles')
          .update({
            username: nom,
            nom_complet: nom,
            avatar_url: photo,
            updated_at: new Date().toISOString(),
          })
          .eq('id', user.id);
      }
    } catch (_) {}
  };

  const connexionGoogle = async (customRedirectUrl?: string) => {
    try {
      setChargementAuth(true);
      const res = await connexionAvecGoogle(customRedirectUrl);
      if (!res.success) setChargementAuth(false);
      return res;
    } catch (_) {
      setChargementAuth(false);
      return { success: false, error: 'Erreur inattendue de connexion' };
    }
  };

  const deconnexion = async () => {
    const ancienUid = dernierUidRef.current || utilisateur?.id || null;
    dernierUidRef.current = null;
    reinitialiserEtatAnonyme(false);
    await deconnexionAuth().catch(() => {});
    await purgerCachesSessionUtilisateur(ancienUid);
  };

  const desactiverCompte = async (): Promise<{ success: boolean; message: string }> => {
    await deconnexion();
    const { desactiverCompteUtilisateur } = await import('../services/serviceDocument');
    return await desactiverCompteUtilisateur();
  };

  const couleurs = modeTheme === 'light' ? couleursClair : couleursSombre;
  const aAccesVip = Boolean(estVip || estAbonneVIP);

  return (
    <ContexteApp.Provider
      value={{
        docsDebloquesIds,
        permanentDocIds,
        vipActiveDocIds,
        vipExpiredDocIds,
        setDocsDebloquesIds,
        acquisitions,
        setAcquisitions,
        documentsImportes,
        setDocumentsImportes,
        libraryStatus,
        ongletBibliothequeDemande,
        demanderOngletBibliotheque: setOngletBibliothequeDemande,
        utilisateur,
        setUtilisateur,
        debloquerDocument,
        desactiverCompte,
        couleurs,
        modeTheme,
        preferenceTheme,
        themeCharge,
        definirPreferenceTheme,
        basculerTheme,
        afficherToast,
        masquerToast,
        aAccesVip,
        nomUtilisateur,
        setNomUtilisateur,
        emailUtilisateur,
        photoProfil,
        definirPhotoProfilLocale,
        estConnecteGoogle,
        connexionGoogle,
        deconnexion,
        mettreAJourProfil,
        estVip,
        aStockageEtendu,
        limiteStockage,
        chargementStockage,
        aReponseNonLue,
        marquerCommentairesCommeLus,
        estAbonneVIP,
        dateExpirationAbonnement,
        vipExpireAt,
        creditsAbonnementRestants,
        abonnementActif,
        actualiserAbonnement: chargerStatutVIP,
        rafraichirDroitsUtilisateur,
        rafraichirBibliotheque: chargerAcquisitionsReelles,
        chargementVip,
        retirerDocumentDebloque,
        appareilBloque,
        infoBlocageAppareil,
        appareilCourantId,
        verifierAppareil,
        dissocierAppareil,
        estSuspendu,
        dateFinSuspension,
        motifSuspension,
        estEnLigne,
        chargementAuth,
        setChargementAuth,
        sessionVerifiee,
      }}
    >
      {children}
      <ToastNotification
        visible={toastState.visible}
        type={toastState.type}
        titre={toastState.titre}
        message={toastState.message}
        dureeMs={toastState.dureeMs}
        actionLabel={toastState.actionLabel}
        onActionPress={toastState.onActionPress}
        onFermer={masquerToast}
      />
    </ContexteApp.Provider>
  );
};

export const useApp = () => {
  const contexte = useContext(ContexteApp);
  if (!contexte) {
    throw new Error("useApp doit être utilisé au sein d'un FournisseurApp");
  }
  return contexte;
};

export { ContexteApp };

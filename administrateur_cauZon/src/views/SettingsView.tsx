import React, { useState, useEffect, useCallback } from 'react';
import { Search, Shield, ShieldOff, CreditCard, Save, RefreshCw, Bell, Send, Zap, User, CheckCircle2, XCircle, Radar } from 'lucide-react';
import type { ProfileRow, TransactionRow, GlobalConfig, BanDuration, DocumentRow, AdminPayoutRequest } from '../types';
import { banUser, unbanUser, setPosterLock, formatErrorMessage } from '../services/serviceUsers';
import {
  saveConfig,
  fetchDemandesRetraitAdmin,
  verifierRetraitS2SAdmin,
  finaliserRetraitAdmin,
} from '../services/serviceSettings';
import { sendRemotePushNotification, fetchRegisteredPushTokens } from '../services/servicePushNotifications';

interface SettingsViewProps {
  profiles: ProfileRow[];
  setProfiles: React.Dispatch<React.SetStateAction<ProfileRow[]>>;
  documents?: DocumentRow[];
  transactions: TransactionRow[];
  revenue: number;
  netCauzon?: number;
  revenueCours?: number;
  revenueVip?: number;
  revenueStockage?: number;
  revenuePosteur?: number;
  partsPosteursDues?: number;
  soldeDuPosteurs?: number;
  countCours?: number;
  countVip?: number;
  countStockage?: number;
  transactionsCount: number;
  config: GlobalConfig | null;
  setConfig: React.Dispatch<React.SetStateAction<GlobalConfig | null>>;
  darkMode: boolean;
  onReload: () => void;
  subTab?: 'users' | 'finance' | 'config' | 'payouts';
  setSubTab?: (tab: 'users' | 'finance' | 'config' | 'payouts') => void;
}

const DEFAULT_CONFIG: GlobalConfig = {
  defaultPrice: 200,
  vipPrice: 1000,
  storageExtensionPrice: 1500,
  alertBannerText: '',
  bannerImageUrl: '',
  bannerRedirectUrl: '',
};

type SubTab = 'users' | 'finance' | 'config' | 'payouts';

export function SettingsView({
  profiles,
  setProfiles,
  documents = [],
  transactions,
  revenue,
  netCauzon = 0,
  revenueCours: propRevenueCours = 0,
  revenueVip: propRevenueVip = 0,
  revenueStockage: propRevenueStockage = 0,
  revenuePosteur: propRevenuePosteur = 0,
  partsPosteursDues: propPartsPosteursDues = 0,
  soldeDuPosteurs: propSoldeDuPosteurs = 0,
  countCours: propCountCours = 0,
  countVip: propCountVip = 0,
  countStockage: propCountStockage = 0,
  transactionsCount,
  config,
  setConfig,
  darkMode,
  onReload,
  subTab: propSubTab,
  setSubTab: propSetSubTab
}: SettingsViewProps) {
  const [internalSubTab, setInternalSubTab] = useState<SubTab>('config');
  const subTab = propSubTab ?? internalSubTab;
  const setSubTab = propSetSubTab ?? setInternalSubTab;
  const [userSearch, setUserSearch] = useState('');
  const [localConfig, setLocalConfig] = useState<GlobalConfig>(config ?? DEFAULT_CONFIG);
  const [savingConfig, setSavingConfig] = useState(false);

  // Ban modal
  const [banTarget, setBanTarget] = useState<ProfileRow | null>(null);
  const [banDuration, setBanDuration] = useState<BanDuration>('3d');
  const [banReason, setBanReason] = useState('');
  const [processingUser, setProcessingUser] = useState<string | null>(null);

  // ─── États du panneau Retraits Posteurs (réconciliation FeexPay) ──────
  const [payouts, setPayouts] = useState<AdminPayoutRequest[]>([]);
  const [loadingPayouts, setLoadingPayouts] = useState(false);
  const [payoutFilter, setPayoutFilter] = useState<'tous' | 'en_traitement' | 'en_attente' | 'valide' | 'rejete'>('tous');
  const [payoutSearch, setPayoutSearch] = useState('');
  const [processingPayoutId, setProcessingPayoutId] = useState<string | null>(null);
  const [payoutBanner, setPayoutBanner] = useState<{ type: 'success' | 'info' | 'error'; message: string } | null>(null);
  const [finalizeModal, setFinalizeModal] = useState<{
    payout: AdminPayoutRequest;
    mode: 'valide' | 'rejete';
  } | null>(null);
  const [finalizeRefInput, setFinalizeRefInput] = useState('');
  const [finalizeMotifInput, setFinalizeMotifInput] = useState('');

  const loadPayouts = useCallback(async () => {
    setLoadingPayouts(true);
    try {
      const list = await fetchDemandesRetraitAdmin();
      setPayouts(list);
    } catch (err) {
      setPayoutBanner({ type: 'error', message: `Erreur chargement retraits : ${formatErrorMessage(err)}` });
    } finally {
      setLoadingPayouts(false);
    }
  }, []);

  useEffect(() => {
    if (subTab === 'payouts') {
      loadPayouts();
    }
  }, [subTab, loadPayouts]);

  const handleVerifyPayoutS2S = async (req: AdminPayoutRequest) => {
    setProcessingPayoutId(req.id);
    setPayoutBanner(null);
    try {
      const res = await verifierRetraitS2SAdmin(req.id, true);
      setPayoutBanner({
        type: !res.success ? 'error' : res.finalized ? 'success' : 'info',
        message: res.message,
      });
      await loadPayouts();
      if (res.finalized) onReload();
    } catch (err) {
      setPayoutBanner({ type: 'error', message: formatErrorMessage(err) });
    } finally {
      setProcessingPayoutId(null);
    }
  };

  const handleConfirmManualFinalize = async () => {
    if (!finalizeModal) return;
    const { payout, mode } = finalizeModal;
    if (mode === 'rejete' && !finalizeMotifInput.trim()) return;

    setProcessingPayoutId(payout.id);
    setPayoutBanner(null);
    try {
      const res = await finaliserRetraitAdmin({
        demandeId: payout.id,
        succes: mode === 'valide',
        referencePayout: mode === 'valide' ? finalizeRefInput : undefined,
        motif: mode === 'rejete' ? finalizeMotifInput : undefined,
      });
      setPayoutBanner({
        type: res.success ? 'success' : 'error',
        message: res.message,
      });
      if (res.success) {
        setFinalizeModal(null);
        setFinalizeRefInput('');
        setFinalizeMotifInput('');
        await loadPayouts();
        onReload();
      }
    } catch (err) {
      setPayoutBanner({ type: 'error', message: formatErrorMessage(err) });
    } finally {
      setProcessingPayoutId(null);
    }
  };

  const textColor = darkMode ? '#FAF6EB' : '#1F2937';
  const subText = darkMode ? '#9CA3AF' : '#6B7280';
  const border = darkMode ? '#2D1220' : '#E5E7EB';
  const cardBg = darkMode ? '#1e1e1e' : '#FFFFFF';
  const inputBg = darkMode ? '#121212' : '#F9FAFB';

  // ─── États du panneau Notifications Push ──────────────────
  const [pushTitle, setPushTitle] = useState('');
  const [pushBody, setPushBody] = useState('');
  const [pushRoute, setPushRoute] = useState<'Catalogue' | 'Bibliotheque' | 'Abonnement' | 'document'>('Catalogue');
  const [pushDocId, setPushDocId] = useState('');
  const [pushCible, setPushCible] = useState<'tous' | 'non_abonnes' | 'abonnes'>('tous');
  const [sendingPush, setSendingPush] = useState(false);
  const [pushResult, setPushResult] = useState<{ success: boolean; message: string } | null>(null);
  const [pushTokenCount, setPushTokenCount] = useState<number | null>(null);
  const [loadingTokenCount, setLoadingTokenCount] = useState(false);

  const handleFetchTokenCount = async (targetCible: 'tous' | 'non_abonnes' | 'abonnes' = pushCible) => {
    setLoadingTokenCount(true);
    try {
      const tokens = await fetchRegisteredPushTokens(targetCible);
      setPushTokenCount(tokens.length);
    } catch {
      setPushTokenCount(0);
    } finally {
      setLoadingTokenCount(false);
    }
  };

  const handleSendPush = async () => {
    if (!pushTitle.trim() || !pushBody.trim()) {
      setPushResult({ success: false, message: 'Le titre et le corps du message sont obligatoires.' });
      return;
    }
    if (pushRoute === 'document' && !pushDocId) {
      setPushResult({ success: false, message: 'Veuillez sélectionner le document cible à ouvrir.' });
      return;
    }

    setSendingPush(true);
    setPushResult(null);
    try {
      const targetDoc = documents.find(d => d.id === pushDocId);
      const effectiveRoute = pushRoute === 'document' ? 'Bibliotheque' : pushRoute;
      const effectiveDocId = pushRoute === 'document' ? pushDocId : undefined;

      const result = await sendRemotePushNotification({
        title: pushTitle.trim(),
        body: pushBody.trim(),
        document_id: effectiveDocId,
        route: effectiveRoute,
        cible: pushCible,
        data: {
          source: 'admin_panel',
          type: 'diffusion_directe',
          route: effectiveRoute,
          document_id: effectiveDocId,
          doc_titre: targetDoc?.titre || undefined,
        },
      });

      if (result.success && result.sentCount > 0) {
        setPushResult({
          success: true,
          message: `✅ ${result.sentCount} notification(s) push transmise(s) avec succès aux appareils actifs !`,
        });
        setPushTitle('');
        setPushBody('');
        handleFetchTokenCount(pushCible);
      } else {
        setPushResult({
          success: false,
          message: result.message || '⚠️ Aucun appareil trouvé pour ce ciblage.',
        });
      }
    } catch (e: unknown) {
      setPushResult({ success: false, message: `❌ ${formatErrorMessage(e)}` });
    } finally {
      setSendingPush(false);
    }
  };


  const filteredProfiles = profiles.filter(p =>
    !userSearch ||
    (p.username ?? '').toLowerCase().includes(userSearch.toLowerCase()) ||
    (p.nom_complet ?? '').toLowerCase().includes(userSearch.toLowerCase()) ||
    (p.email ?? '').toLowerCase().includes(userSearch.toLowerCase()) ||
    p.id.toLowerCase().includes(userSearch.toLowerCase())
  );

  const handleBan = async () => {
    if (!banTarget || !banReason.trim()) { alert('Motif obligatoire.'); return; }
    setProcessingUser(banTarget.id);
    try {
      await banUser(banTarget.id, banDuration, banReason);
      setProfiles(prev => prev.map(p => p.id === banTarget.id ? { ...p, is_banned: true, ban_reason: banReason } : p));
      setBanTarget(null); setBanReason('');
      alert('✅ Utilisateur suspendu via admin_set_user_ban.');
    } catch (e: unknown) { alert('Erreur : ' + formatErrorMessage(e)); }
    finally { setProcessingUser(null); }
  };

  const handleUnban = async (profile: ProfileRow) => {
    if (!window.confirm(`Lever la suspension pour ${profile.username ?? profile.id} ?`)) return;
    setProcessingUser(profile.id);
    try {
      await unbanUser(profile.id);
      setProfiles(prev => prev.map(p => p.id === profile.id ? { ...p, is_banned: false, banned_until: null, ban_reason: null } : p));
      alert('✅ Suspension levée.');
    } catch (e: unknown) { alert('Erreur : ' + formatErrorMessage(e)); }
    finally { setProcessingUser(null); }
  };

  const handleTogglePosterLock = async (profile: ProfileRow) => {
    const willLock = !profile.est_posteur_bloque;
    let motif: string | undefined;
    if (willLock) {
      const saisie = window.prompt(
        `Motif du blocage de l'espace posteur pour ${profile.username ?? profile.id} (ses cours déjà acquis en bibliothèque resteront accessibles) :`,
        'Vérification de conformité des publications'
      );
      if (saisie === null) return;
      motif = saisie.trim() || 'Blocage administratif de l’espace posteur.';
    } else {
      if (!window.confirm(`Débloquer l'espace posteur de ${profile.username ?? profile.id} (publications et retraits) ?`)) return;
    }

    setProcessingUser(profile.id);
    try {
      const msg = await setPosterLock(profile.id, willLock, motif);
      setProfiles(prev =>
        prev.map(p =>
          p.id === profile.id
            ? { ...p, est_posteur_bloque: willLock, motif_blocage_posteur: willLock ? (motif || null) : null }
            : p
        )
      );
      alert(`✅ ${msg}`);
    } catch (e: unknown) {
      alert('Erreur : ' + formatErrorMessage(e));
    } finally {
      setProcessingUser(null);
    }
  };

  const handleSaveConfig = async () => {
    setSavingConfig(true);
    try {
      await saveConfig(localConfig);
      setConfig(localConfig);
      alert('✅ Configuration sauvegardée.');
    } catch (e: unknown) { alert('Erreur : ' + formatErrorMessage(e)); }
    finally { setSavingConfig(false); }
  };

  const SUB_TABS: { id: SubTab; label: string; icon: string }[] = [
    { id: 'config', label: 'Configuration', icon: '⚙️' },
    { id: 'users', label: 'Utilisateurs', icon: '👥' },
    { id: 'finance', label: 'Audit Financier', icon: '💰' },
  ];

  return (
    <div style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: '20px', paddingBottom: '80px' }}>
      <div style={{ width: '100%', display: 'flex', justifyContent: 'flex-end', alignItems: 'center' }}>
        <button onClick={onReload} style={{ padding: '8px 14px', border: `1px solid ${border}`, borderRadius: '8px', background: 'none', color: subText, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '6px', fontWeight: 600, fontSize: '12px' }}>
          <RefreshCw size={14} /> Actualiser les données
        </button>
      </div>

      {/* Config tab */}
      {subTab === 'config' && (
        <div style={{ backgroundColor: cardBg, border: `1px solid ${border}`, borderRadius: '14px', padding: '24px', display: 'flex', flexDirection: 'column', gap: '20px' }}>
          <h2 style={{ color: textColor, fontWeight: 700, fontSize: '17px', margin: 0 }}>⚙️ Configuration Globale</h2>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '16px' }}>
            {[
              { label: 'Prix par défaut (FCFA)', field: 'defaultPrice', type: 'number' },
              { label: 'Prix Pass VIP (FCFA)', field: 'vipPrice', type: 'number' },
              { label: 'Extension Stockage (FCFA)', field: 'storageExtensionPrice', type: 'number' },
            ].map(({ label, field, type }) => (
              <div key={field}>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: subText, marginBottom: '6px', textTransform: 'uppercase', letterSpacing: '0.5px' }}>{label}</label>
                <input type={type} value={(localConfig as unknown as Record<string, unknown>)[field] as number} onChange={e => setLocalConfig(p => ({ ...p, [field]: Number(e.target.value) }))}
                  style={{ width: '100%', padding: '10px 14px', borderRadius: '8px', border: `1px solid ${border}`, backgroundColor: inputBg, color: textColor, fontSize: '14px', outline: 'none', boxSizing: 'border-box' }} />
              </div>
            ))}
          </div>
          <div>
            <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: subText, marginBottom: '6px', textTransform: 'uppercase', letterSpacing: '0.5px' }}>Message de bannière globale</label>
            <input value={localConfig.alertBannerText} onChange={e => setLocalConfig(p => ({ ...p, alertBannerText: e.target.value }))} placeholder="Ex: Nouvelle mise à jour disponible ! 🎉"
              style={{ width: '100%', padding: '10px 14px', borderRadius: '8px', border: `1px solid ${border}`, backgroundColor: inputBg, color: textColor, fontSize: '14px', outline: 'none', boxSizing: 'border-box' }} />
          </div>
          <button onClick={handleSaveConfig} disabled={savingConfig} style={{ alignSelf: 'flex-start', padding: '12px 24px', backgroundColor: savingConfig ? '#4B5563' : '#6B1124', color: '#FAF6EB', border: 'none', borderRadius: '8px', fontWeight: 700, cursor: savingConfig ? 'wait' : 'pointer', fontSize: '14px', display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Save size={16} /> {savingConfig ? 'Sauvegarde…' : 'Sauvegarder la configuration'}
          </button>
        </div>
      )}
      {/* ── Panneau Notifications Push (toujours visible dans le tab config) ── */}
      {subTab === 'config' && (
        <div style={{ backgroundColor: cardBg, border: `1px solid ${border}`, borderRadius: '14px', padding: '24px', display: 'flex', flexDirection: 'column', gap: '18px' }}>
          {/* Header du panneau */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <h2 style={{ color: textColor, fontWeight: 700, fontSize: '17px', margin: 0, display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Bell size={18} color="#6B1124" /> Notifications Push Distantes
            </h2>
            <button onClick={() => handleFetchTokenCount(pushCible)} disabled={loadingTokenCount}
              style={{ padding: '6px 14px', border: `1px solid ${border}`, borderRadius: '8px', background: 'none', color: subText, cursor: 'pointer', fontSize: '12px', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '6px' }}>
              <RefreshCw size={12} /> {loadingTokenCount ? 'Vérification…' : (pushTokenCount !== null ? `${pushTokenCount} appareil(s) ciblés` : 'Vérifier les appareils')}
            </button>
          </div>

          {/* Description & Badge FlashScore */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <p style={{ margin: 0, fontSize: '13px', color: subText, lineHeight: 1.6 }}>
              Envoyez une <strong style={{ color: textColor }}>notification push prioritaire</strong> sur tous les téléphones des étudiants — même si l'application est <strong style={{ color: textColor }}>totalement fermée (mode Killed)</strong>. La notification s'affiche en bannière Heads-Up sur l'écran verrouillé avec son et vibration.
            </p>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', padding: '6px 12px', borderRadius: '8px', backgroundColor: darkMode ? '#1e0d16' : '#FFF1F2', border: '1px solid #FDA4AF', width: 'fit-content' }}>
              <Zap size={14} color="#E11D48" />
              <span style={{ fontSize: '12px', fontWeight: 700, color: '#BE123C' }}>Mode FlashScore Actif : Haute priorité (FCM v1 / Expo) • Réveil en arrière-plan garanti</span>
            </div>
          </div>

          {/* Formulaire */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
            <div>
              <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: subText, marginBottom: '6px', textTransform: 'uppercase', letterSpacing: '0.5px' }}>Titre de la notification *</label>
              <input
                value={pushTitle}
                onChange={e => setPushTitle(e.target.value)}
                placeholder="Ex: 📣 Nouveau document disponible !"
                maxLength={65}
                style={{ width: '100%', padding: '10px 14px', borderRadius: '8px', border: `1px solid ${border}`, backgroundColor: inputBg, color: textColor, fontSize: '14px', outline: 'none', boxSizing: 'border-box' }}
              />
              <span style={{ fontSize: '11px', color: subText }}>{pushTitle.length}/65 caractères</span>
            </div>
            <div>
              <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, color: subText, marginBottom: '6px', textTransform: 'uppercase', letterSpacing: '0.5px' }}>Corps du message *</label>
              <textarea
                value={pushBody}
                onChange={e => setPushBody(e.target.value)}
                placeholder="Ex: Le document « Mathématiques L1 – Examen 2025 » vient d'être ajouté au catalogue."
                maxLength={200}
                rows={3}
                style={{ width: '100%', padding: '10px 14px', borderRadius: '8px', border: `1px solid ${border}`, backgroundColor: inputBg, color: textColor, fontSize: '14px', outline: 'none', resize: 'vertical', lineHeight: 1.5, boxSizing: 'border-box' }}
              />
              <span style={{ fontSize: '11px', color: subText }}>{pushBody.length}/200 caractères</span>
            </div>

            {/* Sélecteurs de ciblage et Deep Link */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '14px', padding: '14px', backgroundColor: darkMode ? '#150a0e' : '#F9FAFB', borderRadius: '10px', border: `1px solid ${border}` }}>
              <div>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, color: textColor, marginBottom: '6px' }}>
                  🎯 Ciblage des destinataires
                </label>
                <select
                  value={pushCible}
                  onChange={e => {
                    const newCible = e.target.value as 'tous' | 'non_abonnes' | 'abonnes';
                    setPushCible(newCible);
                    handleFetchTokenCount(newCible);
                  }}
                  style={{ width: '100%', padding: '9px 12px', borderRadius: '8px', border: `1px solid ${border}`, backgroundColor: inputBg, color: textColor, fontSize: '13px', outline: 'none' }}
                >
                  <option value="tous">👥 Tous les utilisateurs</option>
                  <option value="non_abonnes">🆓 Non abonnés uniquement</option>
                  <option value="abonnes">👑 Abonnés VIP uniquement</option>
                </select>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, color: textColor, marginBottom: '6px' }}>
                  🔗 Action au clic (Deep Link)
                </label>
                <select
                  value={pushRoute}
                  onChange={e => {
                    const val = e.target.value as 'Catalogue' | 'Bibliotheque' | 'Abonnement' | 'document';
                    setPushRoute(val);
                    if (val !== 'document') setPushDocId('');
                  }}
                  style={{ width: '100%', padding: '9px 12px', borderRadius: '8px', border: `1px solid ${border}`, backgroundColor: inputBg, color: textColor, fontSize: '13px', outline: 'none' }}
                >
                  <option value="Catalogue">🏪 Ouvrir le Catalogue des cours</option>
                  <option value="Bibliotheque">📚 Ouvrir la Bibliothèque personnelle</option>
                  <option value="Abonnement">👑 Ouvrir la page Offre VIP</option>
                  <option value="document">📄 Ouvrir un document précis…</option>
                </select>
              </div>

              {pushRoute === 'document' && (
                <div style={{ gridColumn: '1 / -1' }}>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, color: textColor, marginBottom: '6px' }}>
                    📑 Document à ouvrir à l'arrivée *
                  </label>
                  <select
                    value={pushDocId}
                    onChange={e => setPushDocId(e.target.value)}
                    style={{ width: '100%', padding: '9px 12px', borderRadius: '8px', border: `2px solid ${pushDocId ? '#6B1124' : '#E74C3C'}`, backgroundColor: inputBg, color: textColor, fontSize: '13px', outline: 'none' }}
                  >
                    <option value="">-- Sélectionnez un document ({documents.length} disponibles) --</option>
                    {documents.map(d => (
                      <option key={d.id} value={d.id}>
                        {d.titre || 'Document sans titre'} ({d.categorie || 'Général'})
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>
          </div>

          {/* Résultat de l'envoi */}
          {pushResult && (
            <div style={{ padding: '12px 16px', borderRadius: '8px', backgroundColor: pushResult.success ? '#D1FAE5' : '#FEE2E2', border: `1px solid ${pushResult.success ? '#6EE7B7' : '#FCA5A5'}` }}>
              <p style={{ margin: 0, fontSize: '13px', fontWeight: 700, color: pushResult.success ? '#065F46' : '#991B1B' }}>
                {pushResult.success ? '✅' : '❌'} {pushResult.message}
              </p>
            </div>
          )}

          {/* Bouton d'envoi */}
          <button
            onClick={handleSendPush}
            disabled={sendingPush || !pushTitle.trim() || !pushBody.trim() || (pushRoute === 'document' && !pushDocId)}
            style={{
              alignSelf: 'flex-start', padding: '12px 24px',
              backgroundColor: (sendingPush || !pushTitle.trim() || !pushBody.trim() || (pushRoute === 'document' && !pushDocId)) ? '#4B5563' : '#6B1124',
              color: '#FAF6EB', border: 'none', borderRadius: '8px', fontWeight: 700,
              cursor: (sendingPush || !pushTitle.trim() || !pushBody.trim() || (pushRoute === 'document' && !pushDocId)) ? 'not-allowed' : 'pointer',
              fontSize: '14px', display: 'flex', alignItems: 'center', gap: '8px',
              opacity: (sendingPush || !pushTitle.trim() || !pushBody.trim() || (pushRoute === 'document' && !pushDocId)) ? 0.6 : 1,
            }}>
            <Send size={16} /> {sendingPush ? 'Transmission en cours…' : '📡 Diffuser la notification push'}
          </button>
        </div>
      )}

      {/* Users tab */}
      {subTab === 'users' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          <div style={{ position: 'relative' }}>
            <Search size={15} style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', color: subText }} />
            <input value={userSearch} onChange={e => setUserSearch(e.target.value)} placeholder="Rechercher par nom, email ou ID…"
              style={{ width: '100%', padding: '10px 12px 10px 36px', borderRadius: '8px', border: `1px solid ${border}`, backgroundColor: inputBg, color: textColor, fontSize: '14px', outline: 'none', boxSizing: 'border-box' }} />
          </div>
          <div style={{ backgroundColor: cardBg, border: `1px solid ${border}`, borderRadius: '14px', overflow: 'hidden' }}>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
                <thead>
                  <tr style={{ backgroundColor: darkMode ? '#150a0e' : '#F9FAFB' }}>
                    {['Utilisateur & Email', 'Appareils', 'Pass VIP', 'Quota Bibliothèque', 'Statut', 'Modération'].map(h => (
                      <th key={h} style={{ padding: '12px 16px', textAlign: 'left', color: subText, fontWeight: 600, fontSize: '12px', textTransform: 'uppercase', letterSpacing: '0.4px', whiteSpace: 'nowrap' }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {filteredProfiles.length === 0 ? (
                    <tr>
                      <td colSpan={6} style={{ padding: '30px', textAlign: 'center', color: subText }}>
                        Aucun utilisateur trouvé.
                      </td>
                    </tr>
                  ) : (
                    filteredProfiles.map(p => {
                      const hasAvatarImg = Boolean(p.avatar_url && (p.avatar_url.startsWith('http') || p.avatar_url.startsWith('data:')));
                      const nomAffiche = p.nom_complet || p.username || (p.email ? p.email.split('@')[0] : `Étudiant (${p.id.substring(0, 6)})`);
                      const quota = p.library_quota_limit ?? 21;
                      const devCount = p.active_devices_count ?? 0;
                      return (
                        <tr key={p.id} style={{ borderTop: `1px solid ${border}`, opacity: processingUser === p.id ? 0.5 : 1 }}>
                          <td style={{ padding: '12px 16px' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                              {hasAvatarImg ? (
                                <img
                                  src={p.avatar_url!}
                                  alt={nomAffiche}
                                  onError={(e) => {
                                    (e.target as HTMLElement).style.display = 'none';
                                  }}
                                  style={{ width: '38px', height: '38px', borderRadius: '50%', objectFit: 'cover', border: '1.5px solid #6B1124', flexShrink: 0, backgroundColor: '#FAF6EB' }}
                                />
                              ) : (
                                <div style={{ width: '38px', height: '38px', borderRadius: '50%', backgroundColor: darkMode ? '#2B0E17' : '#FCE7ED', border: '1px solid #FDA4AF', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#6B1124', flexShrink: 0 }}>
                                  <User size={18} color="#6B1124" />
                                </div>
                              )}
                              <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                                <span style={{ fontWeight: 700, color: textColor, fontSize: '13px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                  {nomAffiche} {p.role === 'admin' ? '🛡️' : ''}
                                </span>
                                {p.email ? (
                                  <span style={{ fontSize: '11px', color: '#6B1124', fontWeight: 600 }}>
                                    ✉️ {p.email}
                                  </span>
                                ) : (
                                  <span style={{ fontSize: '11px', color: subText, opacity: 0.7 }}>
                                    {p.id.substring(0, 12)}…
                                  </span>
                                )}
                              </div>
                            </div>
                          </td>
                          <td style={{ padding: '12px 16px', fontSize: '12px', fontWeight: 700, color: devCount >= 2 ? '#D97706' : subText }}>
                            📱 {devCount} / 2
                          </td>
                          <td style={{ padding: '12px 16px' }}>
                            {p.has_vip_pass ? (
                              <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', padding: '3px 10px', borderRadius: '20px', fontSize: '11px', fontWeight: 800, backgroundColor: '#6B1124', color: '#FAF6EB', width: 'fit-content' }}>
                                  👑 VIP Actif
                                </span>
                                {p.vip_expiration_date && (
                                  <span style={{ fontSize: '10px', color: subText }}>
                                    Expire le {new Date(p.vip_expiration_date).toLocaleDateString('fr-FR')}
                                  </span>
                                )}
                              </div>
                            ) : (
                              <span style={{ color: subText, fontSize: '12px' }}>—</span>
                            )}
                          </td>
                          <td style={{ padding: '12px 16px' }}>
                            <span style={{ color: quota > 21 ? '#10B981' : textColor, fontWeight: quota > 21 ? 700 : 500, fontSize: '12px' }}>
                              📦 {quota} docs
                            </span>
                          </td>
                          <td style={{ padding: '12px 16px' }}>
                            {p.is_banned ? (
                              <span style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '4px',
                                padding: '4px 10px',
                                borderRadius: '20px',
                                fontSize: '11px',
                                fontWeight: 700,
                                backgroundColor: '#FEE2E2',
                                color: '#991B1B',
                                border: '1px solid #F87171'
                              }}>
                                🚫 Suspendu
                              </span>
                            ) : p.est_actif === false ? (
                              <span style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '4px',
                                padding: '4px 10px',
                                borderRadius: '20px',
                                fontSize: '11px',
                                fontWeight: 700,
                                backgroundColor: '#FEF2F2',
                                color: '#DC2626',
                                border: '1px solid #FCA5A5'
                              }}>
                                🔴 Désactivé
                              </span>
                            ) : (
                              <span style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '4px',
                                padding: '4px 10px',
                                borderRadius: '20px',
                                fontSize: '11px',
                                fontWeight: 700,
                                backgroundColor: '#ECFDF5',
                                color: '#047857',
                                border: '1px solid #A7F3D0'
                              }}>
                                🟢 Actif
                              </span>
                            )}
                          </td>
                          <td style={{ padding: '12px 16px' }}>
                            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                              {p.role !== 'admin' && (
                                p.is_banned ? (
                                  <button onClick={() => handleUnban(p)} disabled={processingUser === p.id} title="Lever suspension" style={{ padding: '5px 10px', borderRadius: '6px', border: '1px solid #10B981', background: 'none', color: '#10B981', cursor: 'pointer', fontSize: '12px', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '4px' }}>
                                    <ShieldOff size={12} /> Débannir
                                  </button>
                                ) : (
                                  <button onClick={() => { setBanTarget(p); setBanDuration('3d'); setBanReason(''); }} disabled={processingUser === p.id} title="Suspendre" style={{ padding: '5px 10px', borderRadius: '6px', border: `1px solid ${border}`, background: 'none', color: '#6B1124', cursor: 'pointer', fontSize: '12px', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '4px' }}>
                                    <Shield size={12} color="#6B1124" /> Suspendre
                                  </button>
                                )
                              )}
                              {p.role !== 'admin' && (p.est_posteur_actif || p.est_posteur_bloque) && (
                                <button
                                  onClick={() => handleTogglePosterLock(p)}
                                  disabled={processingUser === p.id}
                                  title={
                                    p.est_posteur_bloque
                                      ? `Débloquer l'espace posteur (${p.motif_blocage_posteur || 'bloqué'})`
                                      : "Bloquer les publications et retraits de ce posteur (sans toucher à sa bibliothèque)"
                                  }
                                  style={{
                                    padding: '5px 10px',
                                    borderRadius: '6px',
                                    border: `1px solid ${p.est_posteur_bloque ? '#10B981' : '#D97706'}`,
                                    background: p.est_posteur_bloque ? 'rgba(16,185,129,0.08)' : 'rgba(217,119,6,0.08)',
                                    color: p.est_posteur_bloque ? '#059669' : '#B45309',
                                    cursor: 'pointer',
                                    fontSize: '12px',
                                    fontWeight: 600,
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: '4px',
                                  }}
                                >
                                  {p.est_posteur_bloque ? '🔓 Débloquer posteur' : '🔒 Bloquer posteur'}
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Finance tab */}
      {subTab === 'finance' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '16px' }}>
            <div style={{ backgroundColor: cardBg, border: `1px solid ${border}`, borderRadius: '12px', padding: '18px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '8px' }}>
                <CreditCard size={18} color="#10B981" />
                <span style={{ fontSize: '11px', fontWeight: 700, color: subText, textTransform: 'uppercase', letterSpacing: '0.5px' }}>CA Brut / Net cauZon</span>
              </div>
              <p style={{ fontSize: '22px', fontWeight: 800, color: '#10B981', margin: 0 }}>{revenue.toLocaleString('fr-FR')} FCFA</p>
              <span style={{ fontSize: '11px', color: subText }}>Net propre : {netCauzon.toLocaleString('fr-FR')} F · {transactionsCount} flux</span>
            </div>

            <div style={{ backgroundColor: cardBg, border: `1px solid ${border}`, borderRadius: '12px', padding: '18px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '8px' }}>
                <span style={{ fontSize: '16px' }}>📚</span>
                <span style={{ fontSize: '11px', fontWeight: 700, color: subText, textTransform: 'uppercase', letterSpacing: '0.5px' }}>Cours à l'acte (200F)</span>
              </div>
              <p style={{ fontSize: '22px', fontWeight: 800, color: '#3B82F6', margin: 0 }}>{(propRevenueCours ?? 0).toLocaleString('fr-FR')} FCFA</p>
              <span style={{ fontSize: '11px', color: subText }}>{propCountCours ?? 0} document(s) acheté(s)</span>
            </div>

            <div style={{ backgroundColor: cardBg, border: `1px solid ${border}`, borderRadius: '12px', padding: '18px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '8px' }}>
                <span style={{ fontSize: '16px' }}>👑</span>
                <span style={{ fontSize: '11px', fontWeight: 700, color: subText, textTransform: 'uppercase', letterSpacing: '0.5px' }}>Abonnement VIP (1 000F)</span>
              </div>
              <p style={{ fontSize: '22px', fontWeight: 800, color: '#6B1124', margin: 0 }}>{(propRevenueVip ?? 0).toLocaleString('fr-FR')} FCFA</p>
              <span style={{ fontSize: '11px', color: subText }}>{propCountVip ?? 0} abonnement(s)</span>
            </div>

            <div style={{ backgroundColor: cardBg, border: `1px solid ${border}`, borderRadius: '12px', padding: '18px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '8px' }}>
                <span style={{ fontSize: '16px' }}>📦</span>
                <span style={{ fontSize: '11px', fontWeight: 700, color: subText, textTransform: 'uppercase', letterSpacing: '0.5px' }}>Extensions (1 500F)</span>
              </div>
              <p style={{ fontSize: '22px', fontWeight: 800, color: '#10B981', margin: 0 }}>{((propRevenueStockage ?? 0) + (propRevenuePosteur ?? 0)).toLocaleString('fr-FR')} FCFA</p>
              <span style={{ fontSize: '11px', color: subText }}>Biblio : {(propRevenueStockage ?? 0).toLocaleString('fr-FR')} F · Posteur : {(propRevenuePosteur ?? 0).toLocaleString('fr-FR')} F</span>
            </div>

            <div style={{ backgroundColor: cardBg, border: `1px solid ${border}`, borderRadius: '12px', padding: '18px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '8px' }}>
                <span style={{ fontSize: '16px' }}>💼</span>
                <span style={{ fontSize: '11px', fontWeight: 700, color: subText, textTransform: 'uppercase', letterSpacing: '0.5px' }}>Solde dû aux Posteurs</span>
              </div>
              <p style={{ fontSize: '22px', fontWeight: 800, color: '#D97706', margin: 0 }}>{(propSoldeDuPosteurs ?? 0).toLocaleString('fr-FR')} FCFA</p>
              <span style={{ fontSize: '11px', color: subText }}>Total cumulé : {(propPartsPosteursDues ?? 0).toLocaleString('fr-FR')} F</span>
            </div>
          </div>
          <div style={{ backgroundColor: cardBg, border: `1px solid ${border}`, borderRadius: '14px', overflow: 'hidden' }}>
            <div style={{ padding: '16px 20px', borderBottom: `1px solid ${border}`, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <h3 style={{ margin: 0, fontSize: '15px', fontWeight: 700, color: textColor }}>Journal d'Audit Financier</h3>
                <span style={{ fontSize: '12px', color: subText }}>Historique détaillé de toutes les transactions et acquisitions</span>
              </div>
              <span style={{ fontSize: '12px', fontWeight: 700, color: '#10B981', backgroundColor: 'rgba(16, 185, 129, 0.1)', padding: '4px 10px', borderRadius: '12px' }}>
                {transactions.length} flux comptabilisés
              </span>
            </div>
            {transactions.length === 0 ? (
              <div style={{ padding: '40px', textAlign: 'center', color: subText }}>
                <p>Aucune transaction enregistrée</p>
              </div>
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
                  <thead>
                    <tr style={{ backgroundColor: darkMode ? '#150a0e' : '#F9FAFB' }}>
                      {['Date & Heure', 'Acheteur', 'Désignation du Service', 'Montant', 'Moyen de paiement', 'Statut'].map(h => (
                        <th key={h} style={{ padding: '12px 16px', textAlign: 'left', color: subText, fontWeight: 600, fontSize: '11px', textTransform: 'uppercase', letterSpacing: '0.4px', whiteSpace: 'nowrap' }}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {transactions.map((tx, i) => (
                      <tr key={i} style={{ borderTop: `1px solid ${border}` }}>
                        <td style={{ padding: '12px 16px', color: subText, whiteSpace: 'nowrap', fontSize: '12px' }}>
                          {tx.date}
                        </td>
                        <td style={{ padding: '12px 16px' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                            {tx.userAvatar ? (
                              <img src={tx.userAvatar} alt="" style={{ width: '28px', height: '28px', borderRadius: '50%', objectFit: 'cover', flexShrink: 0 }} />
                            ) : (
                              <div style={{ width: '28px', height: '28px', borderRadius: '50%', backgroundColor: '#6B1124', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#FAF6EB', fontWeight: 800, fontSize: '11px', flexShrink: 0 }}>
                                {(tx.userName || '?')[0].toUpperCase()}
                              </div>
                            )}
                            <div style={{ display: 'flex', flexDirection: 'column' }}>
                              <span style={{ fontWeight: 700, color: textColor, fontSize: '13px' }}>
                                {tx.userName || 'Étudiant cauZon'}
                              </span>
                              {tx.userEmail && (
                                <span style={{ fontSize: '11px', color: subText }}>
                                  {tx.userEmail}
                                </span>
                              )}
                            </div>
                          </div>
                        </td>
                        <td style={{ padding: '12px 16px', color: textColor, fontWeight: 600, fontSize: '13px' }}>
                          {tx.doc}
                        </td>
                        <td style={{ padding: '12px 16px', fontWeight: 800, color: '#10B981', whiteSpace: 'nowrap', fontSize: '13px' }}>
                          {tx.price}
                        </td>
                        <td style={{ padding: '12px 16px', color: textColor, fontWeight: 600, fontSize: '12px' }}>
                          {tx.method}
                        </td>
                        <td style={{ padding: '12px 16px' }}>
                          <span style={{ padding: '4px 10px', borderRadius: '20px', fontSize: '11px', fontWeight: 700, backgroundColor: tx.status === 'Complété' ? '#D1FAE5' : '#FEF3C7', color: tx.status === 'Complété' ? '#065F46' : '#92400E' }}>
                            {tx.status}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Payouts reconciliation tab */}
      {subTab === 'payouts' && (() => {
        const filteredPayouts = payouts.filter((r) => {
          if (payoutFilter !== 'tous' && r.statut !== payoutFilter) return false;
          if (!payoutSearch.trim()) return true;
          const q = payoutSearch.toLowerCase();
          return (
            r.posteur_nom.toLowerCase().includes(q) ||
            (r.posteur_email || '').toLowerCase().includes(q) ||
            r.operateur.toLowerCase().includes(q) ||
            (r.reference_feexpay_payout || '').toLowerCase().includes(q) ||
            r.idempotency_key.toLowerCase().includes(q)
          );
        });

        const enCoursList = payouts.filter((r) => r.statut === 'en_traitement' || r.statut === 'en_attente');
        const validesList = payouts.filter((r) => r.statut === 'valide');
        const rejetesList = payouts.filter((r) => r.statut === 'rejete');
        const totalNetEnCours = enCoursList.reduce((acc, r) => acc + r.montant_net, 0);
        const totalNetValide = validesList.reduce((acc, r) => acc + r.montant_net, 0);
        const totalFraisPosteurs = validesList.reduce((acc, r) => acc + r.payout_fee_poster_borne, 0);

        const badgeStatut = (statut: string) => {
          if (statut === 'valide') return { bg: '#D1FAE5', fg: '#065F46', label: '✅ Validé' };
          if (statut === 'rejete') return { bg: '#FEE2E2', fg: '#991B1B', label: '❌ Rejeté' };
          if (statut === 'en_traitement') return { bg: '#FFEDD5', fg: '#9A3412', label: '⏳ En traitement' };
          return { bg: '#FEF3C7', fg: '#92400E', label: '🕒 En attente' };
        };

        return (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '16px' }}>
              <div style={{ backgroundColor: cardBg, border: `1px solid ${enCoursList.length > 0 ? '#D97706' : border}`, borderRadius: '12px', padding: '18px' }}>
                <span style={{ fontSize: '11px', fontWeight: 700, color: subText, textTransform: 'uppercase', letterSpacing: '0.5px' }}>⏳ À réconcilier</span>
                <p style={{ fontSize: '22px', fontWeight: 800, color: '#D97706', margin: '6px 0 2px' }}>{enCoursList.length} demande(s)</p>
                <span style={{ fontSize: '11px', color: subText }}>{totalNetEnCours.toLocaleString('fr-FR')} FCFA net en attente</span>
              </div>
              <div style={{ backgroundColor: cardBg, border: `1px solid ${border}`, borderRadius: '12px', padding: '18px' }}>
                <span style={{ fontSize: '11px', fontWeight: 700, color: subText, textTransform: 'uppercase', letterSpacing: '0.5px' }}>✅ Retraits validés</span>
                <p style={{ fontSize: '22px', fontWeight: 800, color: '#10B981', margin: '6px 0 2px' }}>{totalNetValide.toLocaleString('fr-FR')} FCFA</p>
                <span style={{ fontSize: '11px', color: subText }}>{validesList.length} virement(s) confirmé(s)</span>
              </div>
              <div style={{ backgroundColor: cardBg, border: `1px solid ${border}`, borderRadius: '12px', padding: '18px' }}>
                <span style={{ fontSize: '11px', fontWeight: 700, color: subText, textTransform: 'uppercase', letterSpacing: '0.5px' }}>🧾 Frais payout (posteur)</span>
                <p style={{ fontSize: '22px', fontWeight: 800, color: '#3B82F6', margin: '6px 0 2px' }}>{totalFraisPosteurs.toLocaleString('fr-FR')} FCFA</p>
                <span style={{ fontSize: '11px', color: subText }}>Frais supportés plateforme : 0 FCFA</span>
              </div>
              <div style={{ backgroundColor: cardBg, border: `1px solid ${border}`, borderRadius: '12px', padding: '18px' }}>
                <span style={{ fontSize: '11px', fontWeight: 700, color: subText, textTransform: 'uppercase', letterSpacing: '0.5px' }}>❌ Rejetés & recrédités</span>
                <p style={{ fontSize: '22px', fontWeight: 800, color: '#EF4444', margin: '6px 0 2px' }}>{rejetesList.length} demande(s)</p>
                <span style={{ fontSize: '11px', color: subText }}>Recrédit atomique sur wallet</span>
              </div>
            </div>

            {payoutBanner && (
              <div style={{
                padding: '12px 16px',
                borderRadius: '10px',
                fontSize: '13px',
                fontWeight: 600,
                backgroundColor:
                  payoutBanner.type === 'success'
                    ? 'rgba(16,185,129,0.12)'
                    : payoutBanner.type === 'error'
                    ? 'rgba(239,68,68,0.12)'
                    : 'rgba(59,130,246,0.12)',
                color:
                  payoutBanner.type === 'success'
                    ? '#059669'
                    : payoutBanner.type === 'error'
                    ? '#DC2626'
                    : '#2563EB',
                border: `1px solid ${
                  payoutBanner.type === 'success'
                    ? 'rgba(16,185,129,0.35)'
                    : payoutBanner.type === 'error'
                    ? 'rgba(239,68,68,0.35)'
                    : 'rgba(59,130,246,0.35)'
                }`,
              }}>
                {payoutBanner.message}
              </div>
            )}

            <div style={{ backgroundColor: cardBg, border: `1px solid ${border}`, borderRadius: '14px', overflow: 'hidden' }}>
              <div style={{ padding: '16px 20px', borderBottom: `1px solid ${border}`, display: 'flex', flexWrap: 'wrap', gap: '12px', justifyContent: 'space-between', alignItems: 'center' }}>
                <div>
                  <h3 style={{ margin: 0, fontSize: '15px', fontWeight: 700, color: textColor }}>Suivi & Réconciliation des Retraits Posteurs</h3>
                  <span style={{ fontSize: '12px', color: subText }}>Vérification S2S FeexPay, validation manuelle ou rejet avec recrédit du portefeuille</span>
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
                  <div style={{ position: 'relative' }}>
                    <Search size={14} color={subText} style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)' }} />
                    <input
                      type="text"
                      value={payoutSearch}
                      onChange={(e) => setPayoutSearch(e.target.value)}
                      placeholder="Posteur, opérateur, réf…"
                      style={{ padding: '7px 12px 7px 30px', borderRadius: '8px', border: `1px solid ${border}`, backgroundColor: inputBg, color: textColor, fontSize: '12px', outline: 'none' }}
                    />
                  </div>
                  <div style={{ display: 'flex', gap: '4px', flexWrap: 'wrap' }}>
                    {([
                      { id: 'tous', label: 'Tous' },
                      { id: 'en_traitement', label: 'En traitement' },
                      { id: 'en_attente', label: 'En attente' },
                      { id: 'valide', label: 'Validés' },
                      { id: 'rejete', label: 'Rejetés' },
                    ] as const).map((f) => (
                      <button
                        key={f.id}
                        onClick={() => setPayoutFilter(f.id)}
                        style={{
                          padding: '6px 10px',
                          borderRadius: '8px',
                          border: `1px solid ${payoutFilter === f.id ? '#6B1124' : border}`,
                          backgroundColor: payoutFilter === f.id ? '#6B1124' : 'transparent',
                          color: payoutFilter === f.id ? '#FAF6EB' : subText,
                          fontSize: '11px',
                          fontWeight: 700,
                          cursor: 'pointer',
                        }}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                  <button
                    onClick={loadPayouts}
                    disabled={loadingPayouts}
                    style={{ padding: '6px 12px', borderRadius: '8px', border: `1px solid ${border}`, backgroundColor: 'transparent', color: textColor, fontSize: '12px', fontWeight: 600, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '5px' }}
                  >
                    <RefreshCw size={13} /> {loadingPayouts ? 'Chargement…' : 'Actualiser'}
                  </button>
                </div>
              </div>

              {loadingPayouts && payouts.length === 0 ? (
                <div style={{ padding: '40px', textAlign: 'center', color: subText }}>Chargement des demandes de retrait…</div>
              ) : filteredPayouts.length === 0 ? (
                <div style={{ padding: '40px', textAlign: 'center', color: subText }}>Aucune demande de retrait pour ce filtre.</div>
              ) : (
                <div style={{ overflowX: 'auto' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
                    <thead>
                      <tr style={{ backgroundColor: darkMode ? '#150a0e' : '#F9FAFB' }}>
                        {['Date', 'Posteur', 'Net / Frais / Total', 'Opérateur & Réf.', 'Statut', 'Actions S2S / Clôture'].map((h) => (
                          <th key={h} style={{ padding: '12px 14px', textAlign: 'left', color: subText, fontWeight: 600, fontSize: '11px', textTransform: 'uppercase', letterSpacing: '0.4px', whiteSpace: 'nowrap' }}>{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {filteredPayouts.map((req) => {
                        const st = badgeStatut(req.statut);
                        const isOpen = req.statut === 'en_traitement' || req.statut === 'en_attente';
                        const isBusy = processingPayoutId === req.id;
                        return (
                          <tr key={req.id} style={{ borderTop: `1px solid ${border}` }}>
                            <td style={{ padding: '12px 14px', color: subText, fontSize: '12px', whiteSpace: 'nowrap' }}>
                              <div>{new Date(req.created_at).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })}</div>
                              {req.traite_le && (
                                <div style={{ fontSize: '10px', opacity: 0.8 }}>
                                  Traité : {new Date(req.traite_le).toLocaleDateString('fr-FR')}
                                </div>
                              )}
                            </td>
                            <td style={{ padding: '12px 14px' }}>
                              <div style={{ fontWeight: 700, color: textColor }}>{req.posteur_nom}</div>
                              {req.posteur_email && <div style={{ fontSize: '11px', color: subText }}>{req.posteur_email}</div>}
                            </td>
                            <td style={{ padding: '12px 14px', whiteSpace: 'nowrap' }}>
                              <div style={{ fontWeight: 800, color: '#10B981' }}>{req.montant_net.toLocaleString('fr-FR')} FCFA net</div>
                              <div style={{ fontSize: '11px', color: subText }}>
                                Frais : {req.payout_fee_poster_borne.toLocaleString('fr-FR')} F · Débité : {req.montant.toLocaleString('fr-FR')} F
                              </div>
                            </td>
                            <td style={{ padding: '12px 14px', fontSize: '12px' }}>
                              <div style={{ fontWeight: 700, color: textColor }}>{req.operateur}</div>
                              <div style={{ fontSize: '11px', color: subText, fontFamily: 'monospace' }}>
                                {req.reference_feexpay_payout || 'Réf. FeexPay absente'}
                              </div>
                            </td>
                            <td style={{ padding: '12px 14px' }}>
                              <span style={{ padding: '4px 10px', borderRadius: '20px', fontSize: '11px', fontWeight: 700, backgroundColor: st.bg, color: st.fg, whiteSpace: 'nowrap' }}>
                                {st.label}
                              </span>
                              {req.motif_rejet && (
                                <div style={{ fontSize: '11px', color: '#EF4444', marginTop: '4px', maxWidth: '220px' }}>
                                  {req.motif_rejet}
                                </div>
                              )}
                            </td>
                            <td style={{ padding: '12px 14px' }}>
                              {isOpen ? (
                                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                                  <button
                                    onClick={() => handleVerifyPayoutS2S(req)}
                                    disabled={isBusy}
                                    title="Interroger l'API FeexPay S2S"
                                    style={{ padding: '5px 9px', borderRadius: '6px', border: '1px solid #3B82F6', backgroundColor: 'rgba(59,130,246,0.08)', color: '#2563EB', cursor: isBusy ? 'wait' : 'pointer', fontSize: '11px', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '4px' }}
                                  >
                                    <Radar size={12} /> {isBusy ? '…' : 'Vérifier S2S'}
                                  </button>
                                  <button
                                    onClick={() => {
                                      setFinalizeModal({ payout: req, mode: 'valide' });
                                      setFinalizeRefInput(req.reference_feexpay_payout || '');
                                      setFinalizeMotifInput('');
                                    }}
                                    disabled={isBusy}
                                    style={{ padding: '5px 9px', borderRadius: '6px', border: '1px solid #10B981', backgroundColor: 'rgba(16,185,129,0.08)', color: '#059669', cursor: isBusy ? 'wait' : 'pointer', fontSize: '11px', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '4px' }}
                                  >
                                    <CheckCircle2 size={12} /> Valider
                                  </button>
                                  <button
                                    onClick={() => {
                                      setFinalizeModal({ payout: req, mode: 'rejete' });
                                      setFinalizeRefInput('');
                                      setFinalizeMotifInput('');
                                    }}
                                    disabled={isBusy}
                                    style={{ padding: '5px 9px', borderRadius: '6px', border: '1px solid #EF4444', backgroundColor: 'rgba(239,68,68,0.08)', color: '#DC2626', cursor: isBusy ? 'wait' : 'pointer', fontSize: '11px', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '4px' }}
                                  >
                                    <XCircle size={12} /> Rejeter
                                  </button>
                                </div>
                              ) : (
                                <span style={{ fontSize: '11px', color: subText }}>Clôturée</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        );
      })()}

      {/* Manual Payout Finalize / Reject Modal */}
      {finalizeModal && (
        <div style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(0,0,0,0.7)', zIndex: 200, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '24px' }}>
          <div style={{ width: '100%', maxWidth: '460px', backgroundColor: cardBg, borderRadius: '14px', overflow: 'hidden' }}>
            <div style={{ padding: '18px 24px', backgroundColor: finalizeModal.mode === 'valide' ? '#065F46' : '#991B1B', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h2 style={{ color: '#FFFFFF', margin: 0, fontSize: '16px', fontWeight: 700 }}>
                {finalizeModal.mode === 'valide' ? '✅ Valider manuellement le retrait' : '❌ Rejeter et recréditer le posteur'}
              </h2>
              <button onClick={() => setFinalizeModal(null)} style={{ background: 'none', border: 'none', color: '#FFFFFF', cursor: 'pointer', fontSize: '20px' }}>×</button>
            </div>
            <div style={{ padding: '22px 24px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <div style={{ fontSize: '13px', color: textColor, lineHeight: 1.5 }}>
                Posteur : <strong>{finalizeModal.payout.posteur_nom}</strong><br />
                Montant net : <strong>{finalizeModal.payout.montant_net.toLocaleString('fr-FR')} FCFA</strong> (+ {finalizeModal.payout.payout_fee_poster_borne.toLocaleString('fr-FR')} F frais = {finalizeModal.payout.montant.toLocaleString('fr-FR')} F débités)<br />
                Opérateur : <strong>{finalizeModal.payout.operateur}</strong>
              </div>
              {finalizeModal.mode === 'valide' ? (
                <div>
                  <label style={{ display: 'block', fontWeight: 600, color: textColor, fontSize: '13px', marginBottom: '6px' }}>
                    Référence FeexPay (optionnel)
                  </label>
                  <input
                    type="text"
                    value={finalizeRefInput}
                    onChange={(e) => setFinalizeRefInput(e.target.value)}
                    placeholder="Ex: fxp_payout_..."
                    style={{ width: '100%', padding: '10px 12px', borderRadius: '8px', border: `1px solid ${border}`, backgroundColor: inputBg, color: textColor, fontSize: '13px', outline: 'none', boxSizing: 'border-box' }}
                  />
                  <p style={{ fontSize: '11px', color: subText, marginTop: '6px', marginBottom: 0 }}>
                    Confirmez uniquement après avoir vérifié sur votre tableau de bord FeexPay que le virement a bien été exécuté.
                  </p>
                </div>
              ) : (
                <div>
                  <label style={{ display: 'block', fontWeight: 600, color: textColor, fontSize: '13px', marginBottom: '6px' }}>
                    Motif du rejet <span style={{ color: '#EF4444' }}>*</span>
                  </label>
                  <textarea
                    value={finalizeMotifInput}
                    onChange={(e) => setFinalizeMotifInput(e.target.value)}
                    placeholder="Ex: Virement confirmé échoué sur le tableau de bord FeexPay"
                    rows={3}
                    style={{ width: '100%', padding: '10px 12px', borderRadius: '8px', border: `1px solid ${border}`, backgroundColor: inputBg, color: textColor, fontSize: '13px', outline: 'none', resize: 'vertical', boxSizing: 'border-box' }}
                  />
                  <p style={{ fontSize: '11px', color: '#D97706', marginTop: '6px', marginBottom: 0 }}>
                    ⚠️ Cette action recrédite immédiatement {finalizeModal.payout.montant.toLocaleString('fr-FR')} FCFA sur le portefeuille du posteur. Vérifiez d&apos;abord que le virement n&apos;est pas parti côté FeexPay.
                  </p>
                </div>
              )}
              <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end', marginTop: '4px' }}>
                <button
                  onClick={() => setFinalizeModal(null)}
                  style={{ padding: '9px 18px', border: `1px solid ${border}`, borderRadius: '8px', background: 'none', color: subText, cursor: 'pointer', fontWeight: 600, fontSize: '13px' }}
                >
                  Annuler
                </button>
                <button
                  onClick={handleConfirmManualFinalize}
                  disabled={processingPayoutId === finalizeModal.payout.id || (finalizeModal.mode === 'rejete' && !finalizeMotifInput.trim())}
                  style={{
                    padding: '9px 18px',
                    backgroundColor: finalizeModal.mode === 'valide' ? '#10B981' : '#EF4444',
                    color: '#FFFFFF',
                    border: 'none',
                    borderRadius: '8px',
                    fontWeight: 700,
                    cursor: processingPayoutId === finalizeModal.payout.id || (finalizeModal.mode === 'rejete' && !finalizeMotifInput.trim()) ? 'not-allowed' : 'pointer',
                    fontSize: '13px',
                    opacity: processingPayoutId === finalizeModal.payout.id || (finalizeModal.mode === 'rejete' && !finalizeMotifInput.trim()) ? 0.6 : 1,
                  }}
                >
                  {processingPayoutId === finalizeModal.payout.id
                    ? 'Traitement…'
                    : finalizeModal.mode === 'valide'
                    ? 'Confirmer la validation'
                    : 'Confirmer le rejet & recrédit'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Ban Modal */}
      {banTarget && (
        <div style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(0,0,0,0.7)', zIndex: 200, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '24px' }}>
          <div style={{ width: '100%', maxWidth: '440px', backgroundColor: cardBg, borderRadius: '14px', overflow: 'hidden' }}>
            <div style={{ padding: '20px 24px', backgroundColor: '#92400E', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h2 style={{ color: '#FEF3C7', margin: 0, fontSize: '17px', fontWeight: 700 }}>🚫 Suspendre l'utilisateur</h2>
              <button onClick={() => setBanTarget(null)} style={{ background: 'none', border: 'none', color: '#FEF3C7', cursor: 'pointer', fontSize: '20px' }}>×</button>
            </div>
            <div style={{ padding: '24px', display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <p style={{ color: textColor, fontSize: '14px', margin: 0 }}>Suspendre <strong>{banTarget.username ?? banTarget.id}</strong></p>
              <div>
                <label style={{ display: 'block', fontWeight: 600, color: textColor, fontSize: '13px', marginBottom: '8px' }}>Durée</label>
                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                  {(['1d', '3d', '7d', '14d', '30d', 'permanent'] as BanDuration[]).map(d => (
                    <button key={d} onClick={() => setBanDuration(d)} style={{ padding: '6px 12px', borderRadius: '6px', border: `1px solid ${banDuration === d ? '#E74C3C' : border}`, backgroundColor: banDuration === d ? '#E74C3C' : 'transparent', color: banDuration === d ? '#FFF' : subText, fontWeight: 600, cursor: 'pointer', fontSize: '12px' }}>
                      {d}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <label style={{ display: 'block', fontWeight: 600, color: textColor, fontSize: '13px', marginBottom: '6px' }}>Motif <span style={{ color: '#E74C3C' }}>*</span></label>
                <textarea value={banReason} onChange={e => setBanReason(e.target.value)} placeholder="Expliquez la raison de la suspension…" rows={3}
                  style={{ width: '100%', padding: '10px 14px', borderRadius: '8px', border: `1px solid ${border}`, backgroundColor: inputBg, color: textColor, fontSize: '14px', outline: 'none', resize: 'vertical', boxSizing: 'border-box' }} />
              </div>
              <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end' }}>
                <button onClick={() => setBanTarget(null)} style={{ padding: '10px 20px', border: `1px solid ${border}`, borderRadius: '8px', background: 'none', color: subText, cursor: 'pointer', fontWeight: 600, fontSize: '14px' }}>Annuler</button>
                <button onClick={handleBan} disabled={!banReason.trim()} style={{ padding: '10px 20px', backgroundColor: !banReason.trim() ? '#4B5563' : '#E74C3C', color: '#FFF', border: 'none', borderRadius: '8px', fontWeight: 700, cursor: !banReason.trim() ? 'not-allowed' : 'pointer', fontSize: '14px', opacity: !banReason.trim() ? 0.6 : 1 }}>
                  Confirmer la suspension
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

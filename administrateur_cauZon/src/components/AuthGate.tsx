import React, { useState } from 'react';
import { ShieldCheck, ArrowRight, Mail, Lock, AlertCircle } from 'lucide-react';
import { supabase } from '../lib/supabase';

interface AuthGateProps {
  onAuthenticated: (adminEmail: string) => void;
  darkMode: boolean;
  externalError?: string | null;
}

export function AuthGate({ onAuthenticated, darkMode, externalError }: AuthGateProps) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [authError, setAuthError] = useState('');

  const verifierRoleAdmin = async (userId: string, userEmail: string): Promise<boolean> => {
    const { data: profile, error } = await supabase
      .from('profiles')
      .select('role, est_actif, is_banned')
      .eq('id', userId)
      .maybeSingle();

    if (error || !profile) {
      await supabase.auth.signOut();
      setAuthError("Impossible de vérifier les droits administrateur de ce compte.");
      return false;
    }

    if (profile.role !== 'admin') {
      await supabase.auth.signOut();
      setAuthError("Accès refusé : ce compte n'a pas le rôle administrateur (role = 'admin').");
      return false;
    }

    if (profile.est_actif === false || profile.is_banned) {
      await supabase.auth.signOut();
      setAuthError("Ce compte administrateur est désactivé ou suspendu.");
      return false;
    }

    onAuthenticated(userEmail);
    return true;
  };

  const handleEmailLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !password) return;

    setLoading(true);
    setAuthError('');
    try {
      const { data, error } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
      });

      if (error) {
        setAuthError(error.message || 'Identifiants invalides.');
        return;
      }

      if (data.user) {
        await verifierRoleAdmin(data.user.id, data.user.email || email.trim());
      }
    } catch (err: unknown) {
      setAuthError(err instanceof Error ? err.message : 'Erreur de connexion Supabase.');
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleLogin = async () => {
    setLoading(true);
    setAuthError('');
    try {
      const { error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: window.location.origin,
          queryParams: { prompt: 'select_account' },
        },
      });
      if (error) {
        setAuthError(error.message || 'Impossible de lancer la connexion Google.');
        setLoading(false);
      }
    } catch (err: unknown) {
      setAuthError(err instanceof Error ? err.message : 'Erreur OAuth Google.');
      setLoading(false);
    }
  };

  const bg = darkMode ? '#121212' : '#F3F4F6';
  const cardBg = darkMode ? '#1e1e1e' : '#FFFFFF';
  const textColor = darkMode ? '#FFFFFF' : '#1F2937';
  const subText = darkMode ? '#9CA3AF' : '#6B7280';
  const borderColor = darkMode ? '#27272A' : '#D1D5DB';
  const inputBg = darkMode ? '#121212' : '#FFFFFF';

  const displayedError = authError || externalError;

  return (
    <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: '100vh', backgroundColor: bg, fontFamily: 'Inter, sans-serif', padding: '16px' }}>
      <div style={{ width: '100%', maxWidth: '430px', padding: '38px', backgroundColor: cardBg, borderRadius: '18px', boxShadow: '0 10px 30px rgba(0,0,0,0.22)', border: `1px solid ${borderColor}` }}>
        <div style={{ textAlign: 'center', marginBottom: '28px' }}>
          <span style={{ display: 'inline-flex', padding: '12px', backgroundColor: '#6B1124', borderRadius: '12px', marginBottom: '14px', color: '#FFFFFF' }}>
            <ShieldCheck size={32} />
          </span>
          <h2 style={{ fontSize: '25px', color: '#6B1124', fontFamily: 'Outfit, sans-serif', fontWeight: 800, margin: 0 }}>
            cauZon Admin Panel
          </h2>
          <p style={{ fontSize: '13.5px', color: subText, marginTop: '6px' }}>
            Authentification Supabase sécurisée • Rôle <code>admin</code> requis
          </p>
        </div>

        {displayedError && (
          <div style={{
            display: 'flex', alignItems: 'flex-start', gap: '8px',
            backgroundColor: 'rgba(239, 68, 68, 0.1)', border: '1px solid rgba(239, 68, 68, 0.3)',
            color: '#DC2626', padding: '11px 13px', borderRadius: '10px', fontSize: '12.5px', fontWeight: 600,
            marginBottom: '18px', lineHeight: 1.45,
          }}>
            <AlertCircle size={16} style={{ flexShrink: 0, marginTop: '1px' }} />
            <span>{displayedError}</span>
          </div>
        )}

        <button
          type="button"
          onClick={handleGoogleLogin}
          disabled={loading}
          style={{
            width: '100%', padding: '13px', backgroundColor: darkMode ? '#27272A' : '#FFFFFF',
            color: textColor, border: `1px solid ${borderColor}`, borderRadius: '10px',
            fontWeight: 700, fontSize: '14px', cursor: loading ? 'wait' : 'pointer',
            display: 'flex', justifyContent: 'center', alignItems: 'center', gap: '10px',
            marginBottom: '18px', boxShadow: '0 1px 3px rgba(0,0,0,0.08)',
          }}
        >
          <span style={{ fontWeight: 900, color: '#EA4335', fontSize: '16px' }}>G</span>
          Continuer avec le compte Google Admin
        </button>

        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '18px' }}>
          <div style={{ flex: 1, height: '1px', backgroundColor: borderColor }} />
          <span style={{ fontSize: '11px', color: subText, fontWeight: 600, textTransform: 'uppercase' }}>ou par email</span>
          <div style={{ flex: 1, height: '1px', backgroundColor: borderColor }} />
        </div>

        <form onSubmit={handleEmailLogin} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
          <div>
            <label style={{ display: 'block', fontSize: '11.5px', fontWeight: 700, textTransform: 'uppercase', color: textColor, marginBottom: '6px', letterSpacing: '0.5px' }}>
              Adresse email administrateur
            </label>
            <div style={{ position: 'relative' }}>
              <Mail size={16} style={{ position: 'absolute', left: '13px', top: '50%', transform: 'translateY(-50%)', color: subText }} />
              <input
                type="email"
                placeholder="admin@cauzon.ci"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                style={{ width: '100%', padding: '12px 14px 12px 38px', borderRadius: '8px', border: `1px solid ${borderColor}`, backgroundColor: inputBg, color: textColor, fontSize: '14px', outline: 'none', boxSizing: 'border-box' }}
                required
              />
            </div>
          </div>

          <div>
            <label style={{ display: 'block', fontSize: '11.5px', fontWeight: 700, textTransform: 'uppercase', color: textColor, marginBottom: '6px', letterSpacing: '0.5px' }}>
              Mot de passe
            </label>
            <div style={{ position: 'relative' }}>
              <Lock size={16} style={{ position: 'absolute', left: '13px', top: '50%', transform: 'translateY(-50%)', color: subText }} />
              <input
                type="password"
                placeholder="••••••••"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                style={{ width: '100%', padding: '12px 14px 12px 38px', borderRadius: '8px', border: `1px solid ${borderColor}`, backgroundColor: inputBg, color: textColor, fontSize: '14px', outline: 'none', boxSizing: 'border-box' }}
                required
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={loading}
            style={{
              width: '100%', padding: '13px', marginTop: '6px',
              backgroundColor: loading ? '#4B5563' : '#6B1124', color: '#FFFFFF',
              border: 'none', borderRadius: '10px', fontWeight: 800, fontSize: '14.5px',
              cursor: loading ? 'wait' : 'pointer',
              display: 'flex', justifyContent: 'center', alignItems: 'center', gap: '8px',
            }}
          >
            {loading ? 'Vérification des droits…' : <>Se connecter <ArrowRight size={17} /></>}
          </button>
        </form>
      </div>
    </div>
  );
}

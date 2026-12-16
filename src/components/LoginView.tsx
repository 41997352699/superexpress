import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Moon, Sun } from 'lucide-react';
import { getRedirectResult, signInWithPopup, signInWithRedirect } from 'firebase/auth';
import { auth, googleAuthProvider } from '../lib/firebase';
import { apiFetch, setStoredToken } from '../utils/api';
import { isNativeApp } from '../utils/nativeBridge';
import { unlockAudioContext, requestNotificationPermission } from '../utils/audio';
import { maskCnpj, maskCpf, maskPhone, maskRg } from '../utils/masks';
import {
  flushOfflineRegistrations,
  getOfflineRegistrations,
  isNetworkOfflineError,
  queueOfflineRegistration,
} from '../utils/offlineQueue';
import AppFooter from './AppFooter';
import PasswordInput from './PasswordInput';
import { PWAInstallButton } from './PWAControls';
import SearchableSelect from './SearchableSelect';
import type { AppSettings, PaymentMethod, UserProfile } from '../types';

interface LoginViewProps {
  dark: boolean;
  onToggleDark: () => void;
  publicInfo: Partial<AppSettings> | null;
  forcedMessage?: string;
  onLoginSuccess: (user: UserProfile, settings: AppSettings) => void;
}

export default function LoginView({
  dark,
  onToggleDark,
  publicInfo,
  forcedMessage = '',
  onLoginSuccess,
}: LoginViewProps) {
  const [mode, setMode] = useState<'login' | 'register' | 'forgot'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  // Forgot password fields
  const [forgotStep, setForgotStep] = useState<'request' | 'reset'>('request');
  const [resetCode, setResetCode] = useState('');
  const [resetNewPassword, setResetNewPassword] = useState('');
  const [resetConfirmPassword, setResetConfirmPassword] = useState('');

  // Registration fields
  const [regRole, setRegRole] = useState<'client' | 'courier'>('client');
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');
  const [neighborhood, setNeighborhood] = useState('');
  const [city, setCity] = useState('Curitiba');
  const [cpf, setCpf] = useState('');
  const [cnpj, setCnpj] = useState('');
  const [rg, setRg] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('dinheiro');
  const [plate, setPlate] = useState('');
  const [vehicleModel, setVehicleModel] = useState('');

  const [loading, setLoading] = useState(false);
  const submittingRegRef = useRef(false);
  const [error, setError] = useState('');
  const [successMsg, setSuccessMsg] = useState('');
  const [accountChoices, setAccountChoices] = useState<
    Array<{
      id: number;
      role: 'client' | 'courier' | 'admin';
      full_name: string;
      registration_number: string;
      approval_status: string;
    }>
  >([]);
  const [offlineRegCount, setOfflineRegCount] = useState<number>(
    () => getOfflineRegistrations().length
  );

  useEffect(() => {
    const syncPendingRegs = async () => {
      const res = await flushOfflineRegistrations();
      setOfflineRegCount(getOfflineRegistrations().length);
      if (res.syncedCount > 0) {
        setSuccessMsg(
          `Conexão restaurada! ${res.messages.join(' · ') || 'Cadastro salvo offline enviado com sucesso!'}`
        );
      }
    };
    syncPendingRegs().catch(() => {});
    window.addEventListener('online', syncPendingRegs);

    getRedirectResult(auth)
      .then(async (cred) => {
        if (!cred?.user) return;
        const idToken = await cred.user.getIdToken();
        const data = await apiFetch<{
          token: string;
          user: UserProfile;
          settings: AppSettings;
        }>('/api/auth/firebase', {
          method: 'POST',
          body: JSON.stringify({ idToken, role: 'client' }),
        });
        setStoredToken(data.token);
        onLoginSuccess(data.user, data.settings);
      })
      .catch(() => {});

    return () => window.removeEventListener('online', syncPendingRegs);
  }, []);

  async function submitLoginWithRole(accountRole?: 'client' | 'courier') {
    setError('');
    setSuccessMsg('');
    setLoading(true);
    unlockAudioContext();
    requestNotificationPermission().catch(() => {});

    try {
      const data = await apiFetch<{
        requires_account_choice?: boolean;
        accounts?: Array<{
          id: number;
          role: 'client' | 'courier' | 'admin';
          full_name: string;
          registration_number: string;
          approval_status: string;
        }>;
        token?: string;
        user?: UserProfile;
        settings?: AppSettings;
      }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify(
          accountRole ? { email, password, account_role: accountRole } : { email, password }
        ),
      });
      if (data.requires_account_choice && Array.isArray(data.accounts)) {
        setAccountChoices(data.accounts);
        return;
      }
      if (data.token && data.user && data.settings) {
        setAccountChoices([]);
        setStoredToken(data.token);
        onLoginSuccess(data.user, data.settings);
      }
    } catch (err: any) {
      setError(err.message || 'Erro ao entrar.');
    } finally {
      setLoading(false);
    }
  }

  async function handleLogin(e: FormEvent) {
    e.preventDefault();
    await submitLoginWithRole();
  }

  async function handleRegister(e: FormEvent) {
    e.preventDefault();
    if (submittingRegRef.current) return;
    submittingRegRef.current = true;
    setError('');
    setSuccessMsg('');
    setLoading(true);

    const payload = {
      role: regRole,
      email,
      password,
      full_name: fullName,
      phone,
      address,
      neighborhood,
      city,
      cpf,
      cnpj,
      rg,
      payment_method: paymentMethod,
      plate,
      vehicle_model: vehicleModel,
    };

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      queueOfflineRegistration(payload);
      setOfflineRegCount(getOfflineRegistrations().length);
      setSuccessMsg(
        'Sem conexão: cadastro salvo localmente e será enviado automaticamente quando a internet voltar!'
      );
      setPassword('');
      setMode('login');
      setLoading(false);
      submittingRegRef.current = false;
      return;
    }

    try {
      const data = await apiFetch<{ message: string; registration_number: string }>(
        '/api/auth/register',
        {
          method: 'POST',
          body: JSON.stringify(payload),
        }
      );
      setSuccessMsg(
        `${data.message} Número de cadastro gerado: ${data.registration_number}.`
      );
      setPassword('');
      setMode('login');
    } catch (err: any) {
      if (isNetworkOfflineError(err)) {
        queueOfflineRegistration(payload);
        setOfflineRegCount(getOfflineRegistrations().length);
        setSuccessMsg(
          'Sem conexão: cadastro salvo localmente e será enviado automaticamente quando a internet voltar!'
        );
        setPassword('');
        setMode('login');
      } else {
        setError(err.message || 'Não foi possível concluir o cadastro.');
      }
    } finally {
      setLoading(false);
      submittingRegRef.current = false;
    }
  }

  async function handleForgotRequest(e: FormEvent) {
    e.preventDefault();
    setError('');
    setSuccessMsg('');
    setLoading(true);
    try {
      const data = await apiFetch<{ message: string }>('/api/auth/forgot-password', {
        method: 'POST',
        body: JSON.stringify({ email }),
      });
      setSuccessMsg(data.message);
      setForgotStep('reset');
    } catch (err: any) {
      setError(err.message || 'Erro ao solicitar código.');
    } finally {
      setLoading(false);
    }
  }

  async function handleResetPassword(e: FormEvent) {
    e.preventDefault();
    setError('');
    setSuccessMsg('');
    if (resetNewPassword !== resetConfirmPassword) {
      setError('As novas senhas não coincidem.');
      return;
    }
    setLoading(true);
    try {
      const data = await apiFetch<{ message: string }>('/api/auth/reset-password', {
        method: 'POST',
        body: JSON.stringify({
          email,
          code: resetCode.trim(),
          new_password: resetNewPassword,
        }),
      });
      setSuccessMsg(data.message);
      setResetCode('');
      setResetNewPassword('');
      setResetConfirmPassword('');
      setForgotStep('request');
      setMode('login');
    } catch (err: any) {
      setError(err.message || 'Erro ao redefinir senha.');
    } finally {
      setLoading(false);
    }
  }


  async function handleGoogleLogin() {
    setError('');
    setSuccessMsg('');
    setLoading(true);
    unlockAudioContext();
    requestNotificationPermission().catch(() => {});

    try {
      if (isNativeApp()) {
        await signInWithRedirect(auth, googleAuthProvider);
        return;
      }
      const cred = await signInWithPopup(auth, googleAuthProvider);
      const idToken = await cred.user.getIdToken();
      const data = await apiFetch<{
        token: string;
        user: UserProfile;
        settings: AppSettings;
      }>('/api/auth/firebase', {
        method: 'POST',
        body: JSON.stringify({
          idToken,
          role: mode === 'register' ? regRole : 'client',
        }),
      });
      setStoredToken(data.token);
      onLoginSuccess(data.user, data.settings);
    } catch (err: any) {
      if (err?.code === 'auth/popup-closed-by-user' || err?.code === 'auth/cancelled-popup-request') {
        setError('Login com Google cancelado.');
      } else if (err?.code === 'auth/popup-blocked') {
        await signInWithRedirect(auth, googleAuthProvider).catch(() => {
          setError('Pop-up bloqueado. Entre com seu e-mail e senha acima.');
        });
      } else if (err?.data?.approval_status === 'pending' && err?.data?.registration_number) {
        setSuccessMsg(err.message);
        setMode('login');
      } else if (isNativeApp()) {
        setError(
          'Login com Google restrito neste WebView nativo. Use seu E-mail e Senha acima.'
        );
      } else {
        setError(err?.message || 'Não foi possível entrar com o Google.');
      }
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen flex flex-col bg-zinc-50 dark:bg-zinc-950">
      <header className="border-b border-zinc-800 bg-zinc-950 text-white">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <img
              src="/src/assets/images/brand_express_logo_1795625096035.jpg"
              alt="Logo Motoboy"
              referrerPolicy="no-referrer"
              className="w-9 h-9 rounded-lg object-cover border border-orange-500/50"
            />
            <span className="font-display font-bold text-lg tracking-tight text-white whitespace-nowrap">
              Motoboy
            </span>
          </div>

          <div className="flex items-center gap-2">
            <PWAInstallButton compact />
            <button
              type="button"
              onClick={onToggleDark}
              aria-label="Alternar tema"
              className="p-2 rounded-lg border border-zinc-700 bg-zinc-900 text-zinc-200 hover:bg-zinc-800"
            >
              {dark ? <Sun className="w-4 h-4 text-orange-400" /> : <Moon className="w-4 h-4 text-purple-300" />}
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-[1200px] w-full mx-auto px-4 sm:px-6 py-8 sm:py-12 grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch">
        {/* Cover Image Panel */}
        <div className="lg:col-span-6 relative rounded-2xl overflow-hidden border border-zinc-200 dark:border-zinc-800 bg-zinc-950 min-h-[260px] lg:min-h-[560px]">
          <img
            src="/src/assets/images/login_courier_hero_1795698353450.jpg"
            alt="Motoboy em Curitiba"
            referrerPolicy="no-referrer"
            className="w-full h-full object-cover"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-zinc-950/95 via-purple-950/35 to-transparent flex flex-col justify-end p-6 sm:p-8">
            <span className="inline-block w-fit mb-2 px-2.5 py-0.5 rounded-md bg-purple-700/90 text-white text-xs font-bold tracking-wide">
              MOTOBOY
            </span>
            <h1 className="font-display text-2xl sm:text-3xl font-bold text-white leading-tight max-w-md text-balance">
              Entregas expressas com agilidade e controle total.
            </h1>
            <p className="text-sm text-zinc-200 mt-2 max-w-md">
              Solicite corridas com preço exato por bairro, acompanhe em tempo real no OpenStreetMap e receba comprovação com foto e nome de quem recebeu.
            </p>
          </div>
        </div>

        {/* Auth Form Card */}
        <div className="lg:col-span-6 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-2xl p-6 sm:p-8 flex flex-col justify-between shadow-sm">
          <div>
            <div className="flex items-center gap-1 p-1 bg-zinc-950 rounded-xl mb-6">
              <button
                type="button"
                onClick={() => {
                  setMode('login');
                  setError('');
                  setAccountChoices([]);
                }}
                className={`flex-1 py-2 text-sm font-semibold rounded-lg transition-colors whitespace-nowrap ${
                  mode === 'login'
                    ? 'bg-orange-600 text-white shadow-sm'
                    : 'text-zinc-300 hover:text-white'
                }`}
              >
                Entrar
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('register');
                  setError('');
                  setSuccessMsg('');
                  setAccountChoices([]);
                }}
                className={`flex-1 py-2 text-sm font-semibold rounded-lg transition-colors whitespace-nowrap ${
                  mode === 'register'
                    ? 'bg-orange-600 text-white shadow-sm'
                    : 'text-zinc-300 hover:text-white'
                }`}
              >
                Solicitar Cadastro
              </button>
            </div>

            {offlineRegCount > 0 && (
              <div className="mb-4 rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/60 px-4 py-3 text-xs sm:text-sm text-amber-900 dark:text-amber-200 font-medium">
                {offlineRegCount} cadastro(s) salvo(s) localmente — aguardando conexão para sincronizar automaticamente.
              </div>
            )}

            {(error || forcedMessage) && (
              <div className="mb-4 rounded-lg border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/60 px-4 py-3 text-sm text-red-700 dark:text-red-300">
                {error || forcedMessage}
              </div>
            )}

            {successMsg && (
              <div className="mb-4 rounded-lg border border-blue-300 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/60 px-4 py-3 text-sm text-blue-800 dark:text-blue-200">
                {successMsg}
              </div>
            )}

            {mode === 'login' ? (
              <form onSubmit={handleLogin} className="space-y-4">
                <div>
                  <label className="block text-sm font-semibold text-purple-900 dark:text-purple-300 mb-1">
                    E-mail
                  </label>
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => {
                      setEmail(e.target.value);
                      if (accountChoices.length > 0) setAccountChoices([]);
                    }}
                    placeholder="seu@email.com.br"
                    className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-orange-500"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="block text-sm font-semibold text-purple-900 dark:text-purple-300">
                      Senha
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setMode('forgot');
                        setForgotStep('request');
                        setError('');
                        setSuccessMsg('');
                        setAccountChoices([]);
                      }}
                      className="text-xs font-semibold text-orange-600 hover:text-orange-700 hover:underline"
                    >
                      Esqueci minha senha
                    </button>
                  </div>
                  <PasswordInput
                    required
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      if (accountChoices.length > 0) setAccountChoices([]);
                    }}
                    placeholder="Digite sua senha"
                    className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-orange-500"
                  />
                </div>

                {accountChoices.length > 1 && (
                  <div className="rounded-xl border border-purple-300 dark:border-purple-800 bg-purple-50 dark:bg-purple-950/50 p-3.5 space-y-2">
                    <div className="text-xs font-bold text-purple-950 dark:text-purple-100">
                      Este e-mail possui mais de uma conta. Escolha em qual deseja entrar:
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {accountChoices.map((acc) => {
                        const roleLabel =
                          acc.role === 'courier'
                            ? '🛵 Entrar como Motoboy'
                            : acc.role === 'client'
                            ? '👤 Entrar como Cliente'
                            : '🖥️ Central';
                        return (
                          <button
                            key={acc.id}
                            type="button"
                            disabled={loading}
                            onClick={() =>
                              submitLoginWithRole(acc.role === 'courier' ? 'courier' : 'client')
                            }
                            className="text-left px-3 py-2.5 rounded-lg border border-purple-400 dark:border-purple-700 bg-white dark:bg-zinc-900 hover:bg-purple-100 dark:hover:bg-purple-900/60 transition-colors"
                          >
                            <div className="text-xs font-bold text-purple-950 dark:text-white">
                              {roleLabel}
                            </div>
                            <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                              {acc.registration_number} ·{' '}
                              {acc.approval_status === 'approved'
                                ? 'Aprovado'
                                : acc.approval_status === 'pending'
                                ? 'Aguardando aprovação'
                                : 'Recusado'}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full py-2.5 px-4 rounded-lg bg-orange-600 hover:bg-orange-700 text-white font-semibold text-sm transition-colors disabled:opacity-50"
                >
                  {loading ? 'Entrando...' : 'Entrar no Sistema'}
                </button>

                <button
                  type="button"
                  disabled={loading}
                  onClick={handleGoogleLogin}
                  className="w-full py-2.5 px-4 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 hover:bg-zinc-50 dark:hover:bg-zinc-800 text-zinc-800 dark:text-zinc-100 font-semibold text-sm transition-colors flex items-center justify-center gap-2 disabled:opacity-50"
                >
                  <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                    <path
                      fill="#4285F4"
                      d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
                    />
                    <path
                      fill="#34A853"
                      d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
                    />
                    <path
                      fill="#FBBC05"
                      d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
                    />
                    <path
                      fill="#EA4335"
                      d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
                    />
                  </svg>
                  Entrar com Google
                </button>
              </form>
            ) : mode === 'forgot' ? (
              forgotStep === 'request' ? (
                <form onSubmit={handleForgotRequest} className="space-y-4">
                  <div className="text-sm text-zinc-600 dark:text-zinc-300">
                    Informe o e-mail do seu cadastro para receber um código de 6 dígitos e criar uma nova senha.
                  </div>
                  <div>
                    <label className="block text-sm font-semibold text-purple-900 dark:text-purple-300 mb-1">
                      E-mail cadastrado
                    </label>
                    <input
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="seu@email.com.br"
                      className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-orange-500"
                    />
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setMode('login');
                        setError('');
                      }}
                      className="px-4 py-2.5 rounded-lg border border-zinc-300 dark:border-zinc-700 text-sm font-semibold"
                    >
                      Voltar
                    </button>
                    <button
                      type="submit"
                      disabled={loading}
                      className="flex-1 py-2.5 px-4 rounded-lg bg-orange-600 hover:bg-orange-700 text-white font-semibold text-sm disabled:opacity-50"
                    >
                      {loading ? 'Enviando...' : 'Enviar código no e-mail'}
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() => setForgotStep('reset')}
                    className="text-xs text-blue-600 dark:text-blue-400 hover:underline"
                  >
                    Já recebi o código
                  </button>
                </form>
              ) : (
                <form onSubmit={handleResetPassword} className="space-y-4">
                  <div>
                    <label className="block text-xs font-semibold text-purple-900 dark:text-purple-300 mb-1">
                      E-mail
                    </label>
                    <input
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      className="w-full px-3.5 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-purple-900 dark:text-purple-300 mb-1">
                      Código recebido no e-mail (6 dígitos)
                    </label>
                    <input
                      type="text"
                      required
                      maxLength={6}
                      inputMode="numeric"
                      value={resetCode}
                      onChange={(e) => setResetCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      placeholder="000000"
                      className="w-full px-3.5 py-2 text-sm font-mono tracking-widest rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-purple-900 dark:text-purple-300 mb-1">
                      Nova senha (mín. 6 caracteres)
                    </label>
                    <PasswordInput
                      required
                      minLength={6}
                      value={resetNewPassword}
                      onChange={(e) => setResetNewPassword(e.target.value)}
                      placeholder="Digite a nova senha"
                      className="w-full px-3.5 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-purple-900 dark:text-purple-300 mb-1">
                      Confirmar nova senha
                    </label>
                    <PasswordInput
                      required
                      minLength={6}
                      value={resetConfirmPassword}
                      onChange={(e) => setResetConfirmPassword(e.target.value)}
                      placeholder="Repita a nova senha"
                      className="w-full px-3.5 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                    />
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setForgotStep('request');
                        setError('');
                      }}
                      className="px-4 py-2.5 rounded-lg border border-zinc-300 dark:border-zinc-700 text-sm font-semibold"
                    >
                      Voltar
                    </button>
                    <button
                      type="submit"
                      disabled={loading}
                      className="flex-1 py-2.5 px-4 rounded-lg bg-orange-600 hover:bg-orange-700 text-white font-semibold text-sm disabled:opacity-50"
                    >
                      {loading ? 'Salvando...' : 'Criar Nova Senha'}
                    </button>
                  </div>
                </form>
              )
            ) : (
              <form onSubmit={handleRegister} className="space-y-3">
                <div className="flex items-center gap-2 p-1 bg-zinc-950 rounded-lg">
                  <button
                    type="button"
                    onClick={() => setRegRole('client')}
                    className={`flex-1 py-1.5 text-xs font-semibold rounded-md transition-colors ${
                      regRole === 'client'
                        ? 'bg-purple-700 text-white shadow-sm'
                        : 'text-zinc-300 hover:text-white'
                    }`}
                  >
                    Sou Cliente / Empresa
                  </button>
                  <button
                    type="button"
                    onClick={() => setRegRole('courier')}
                    className={`flex-1 py-1.5 text-xs font-semibold rounded-md transition-colors ${
                      regRole === 'courier'
                        ? 'bg-purple-700 text-white shadow-sm'
                        : 'text-zinc-300 hover:text-white'
                    }`}
                  >
                    Sou Motoboy
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <input
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder={regRole === 'client' ? 'Nome ou Razão Social' : 'Nome completo'}
                    className="px-3 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-orange-500"
                  />
                  <input
                    type="tel"
                    required
                    value={phone}
                    onChange={(e) => setPhone(maskPhone(e.target.value))}
                    placeholder="(41) 99999-1234"
                    className="px-3 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-orange-500"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="E-mail para login"
                    className="px-3 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-orange-500"
                  />
                  <PasswordInput
                    required
                    minLength={6}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Senha (mín. 6 dígitos)"
                    className="w-full px-3 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-orange-500"
                  />
                </div>

                <input
                  type="text"
                  required={regRole === 'client'}
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  placeholder={
                    regRole === 'client'
                      ? 'Endereço completo (Rua e Número — origem das corridas) *'
                      : 'Endereço completo (Rua e Número)'
                  }
                  className="w-full px-3 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-orange-500"
                />

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <input
                    type="text"
                    required={regRole === 'client'}
                    value={neighborhood}
                    onChange={(e) => setNeighborhood(e.target.value)}
                    placeholder={regRole === 'client' ? 'Bairro (ex: Boa Vista) *' : 'Bairro'}
                    className="px-3 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-orange-500"
                  />
                  <input
                    type="text"
                    required={regRole === 'client'}
                    value={city}
                    onChange={(e) => setCity(e.target.value)}
                    placeholder="Cidade (ex: Curitiba)"
                    className="px-3 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-orange-500"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <input
                    type="text"
                    value={cpf}
                    onChange={(e) => setCpf(maskCpf(e.target.value))}
                    placeholder="CPF (123.456.789-09)"
                    className="px-3 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-orange-500"
                  />
                  <input
                    type="text"
                    value={rg}
                    onChange={(e) => setRg(maskRg(e.target.value))}
                    placeholder="RG (12.345.678-9)"
                    className="px-3 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-orange-500"
                  />
                  <input
                    type="text"
                    value={cnpj}
                    onChange={(e) => setCnpj(maskCnpj(e.target.value))}
                    placeholder="CNPJ (12.345.678/0001-99)"
                    className="px-3 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-orange-500"
                  />
                </div>

                {regRole === 'client' ? (
                  <div>
                    <label className="block text-xs font-semibold text-purple-900 dark:text-purple-300 mb-1">
                      Forma de pagamento
                    </label>
                    <SearchableSelect
                      value={paymentMethod}
                      onChange={(val) => setPaymentMethod(val as PaymentMethod)}
                      allowClear={false}
                      placeholder="Selecione a forma de pagamento..."
                      options={[
                        { value: 'dinheiro', label: 'Dinheiro' },
                        { value: 'pix', label: 'Pix' },
                      ]}
                    />
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <input
                      type="text"
                      value={plate}
                      onChange={(e) => setPlate(e.target.value.toUpperCase())}
                      placeholder="Placa da moto (opcional)"
                      className="px-3 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-orange-500"
                    />
                    <input
                      type="text"
                      value={vehicleModel}
                      onChange={(e) => setVehicleModel(e.target.value)}
                      placeholder="Modelo da moto"
                      className="px-3 py-2 text-sm rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 focus:outline-none focus:ring-2 focus:ring-orange-500"
                    />
                  </div>
                )}

                <p className="text-xs text-blue-700 dark:text-blue-300 bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800 rounded-lg px-3 py-2">
                  Seu cadastro fica aguardando aprovação da Central. Pedidos recusados são limpos após 30 minutos para novo envio.
                </p>

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full py-2.5 px-4 rounded-lg bg-orange-600 hover:bg-orange-700 text-white font-semibold text-sm transition-colors disabled:opacity-50"
                >
                  {loading ? 'Enviando...' : 'Enviar Pedido de Cadastro'}
                </button>
              </form>
            )}
          </div>
        </div>
      </main>

      <AppFooter settings={publicInfo} />
    </div>
  );
}

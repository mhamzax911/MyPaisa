import React, { useState } from 'react';
import { useFinancials } from '../state/FinancialContext';
import { useModalBack } from '../lib/modalStack';
import {
  User,
  AtSign,
  Mail,
  Lock,
  Camera,
  Check,
  ShieldCheck,
  RefreshCw,
  LogOut,
  Sparkles,
  X,
  UserPlus,
  LogIn,

  Send,
  CheckCircle2
} from 'lucide-react';

const PRESET_AVATARS = [
  'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=150&auto=format&fit=crop&q=80',
  'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=150&auto=format&fit=crop&q=80',
  'https://images.unsplash.com/photo-1494790108377-be9c29b29330?w=150&auto=format&fit=crop&q=80',
  'https://images.unsplash.com/photo-1500648767791-00dcc994a43e?w=150&auto=format&fit=crop&q=80',
  'https://images.unsplash.com/photo-1522075469751-3a6694fb2f61?w=150&auto=format&fit=crop&q=80',
  'https://images.unsplash.com/photo-1573496359142-b8d87734a5a2?w=150&auto=format&fit=crop&q=80'
];

export const AuthModal: React.FC = () => {
  const {
    userProfile,
    isDark,
    savedAccounts,
    signUpAccount,
    signInAccount,
    accountRequiresPin,
    signOutAccount,
    isAuthModalOpen,
    setIsAuthModalOpen
  } = useFinancials();

  const [mode, setMode] = useState<'signin' | 'signup'>('signup');

  // PIN challenge when switching to a profile that has a PIN set.
  const [pinAccount, setPinAccount] = useState<string | null>(null);
  const [switchPin, setSwitchPin] = useState('');
  const [switchBusy, setSwitchBusy] = useState(false);
  const [switchError, setSwitchError] = useState('');

  // Form State
  const [name, setName] = useState('');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [avatarUrl, setAvatarUrl] = useState(PRESET_AVATARS[0]);
  const [customAvatarInput, setCustomAvatarInput] = useState('');
  
  // Profile creation state (no email verification exists — see handleCreateProfile).
  const [isCreating, setIsCreating] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');

  // P2 hardware Back: when the profile-PIN challenge is showing, Back
  // returns to the account list first; otherwise it closes the modal.
  useModalBack(isAuthModalOpen, () => {
    if (pinAccount) {
      setPinAccount(null);
      setSwitchPin('');
      setSwitchError('');
      return true;
    }
    setIsAuthModalOpen(false);
    return true;
  });

  if (!isAuthModalOpen) return null;

  const handleSignIn = async (usernameToLogin: string, pin?: string) => {
    setErrorMsg('');
    setSwitchError('');
    const success = await signInAccount(usernameToLogin, pin);
    if (success) {
      setSuccessMsg(`Signed in as @${usernameToLogin}`);
      setPinAccount(null);
      setSwitchPin('');
      setTimeout(() => {
        setSuccessMsg('');
        setIsAuthModalOpen(false);
      }, 1000);
    } else if (pin !== undefined) {
      setSwitchError('Incorrect PIN. Try again.');
    } else {
      setErrorMsg('Account not found. Please create a new account.');
    }
  };

  const handleAccountClick = (usernameToLogin: string) => {
    setErrorMsg('');
    setSwitchError('');
    // Profiles with a PIN set require that PIN before the switch
    // completes — tapping the name alone never switches anymore.
    if (accountRequiresPin(usernameToLogin)) {
      setPinAccount(usernameToLogin);
      setSwitchPin('');
      return;
    }
    void handleSignIn(usernameToLogin);
  };

  const handlePinSwitch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pinAccount || !/^\d{4}$/.test(switchPin)) {
      setSwitchError('Enter the 4-digit PIN for this profile.');
      return;
    }
    setSwitchBusy(true);
    try {
      await handleSignIn(pinAccount, switchPin);
    } finally {
      setSwitchBusy(false);
    }
  };
  /**
   * Create a local profile.
   *
   * HONESTY NOTE: profiles are local to this device. An earlier build
   * generated a verification code in the browser, displayed it on screen,
   * accepted a hard-coded bypass, and reported "synced" without sending
   * anything anywhere. That fake verification was removed: no email is
   * sent and nothing is synced. The email address is stored only so the
   * Settings screen can pre-fill it when you email yourself a backup.
   */
  const handleCreateProfile = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');

    if (!name.trim()) {
      setErrorMsg('Please enter your display name.');
      return;
    }
    if (!username.trim()) {
      setErrorMsg('Please choose a username.');
      return;
    }
    if (email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setErrorMsg('That email address does not look valid.');
      return;
    }
    if (savedAccounts.some((a) => a.username.toLowerCase() === username.trim().toLowerCase())) {
      setErrorMsg('That username already exists on this device.');
      return;
    }

    const cleanUsername = username.toLowerCase().replace(/[^a-z0-9_]/g, '');
    signUpAccount({
      name: name.trim(),
      username: cleanUsername,
      email: email.trim(),
      avatarUrl: customAvatarInput.trim() || avatarUrl,
    });

    setSuccessMsg(`Profile @${cleanUsername} created on this device.`);
    setTimeout(() => {
      setSuccessMsg('');
      setIsAuthModalOpen(false);
    }, 1100);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-md p-4 animate-in fade-in duration-200"
      style={{ paddingTop: 'max(1rem, env(safe-area-inset-top))', paddingBottom: 'max(1rem, env(safe-area-inset-bottom))' }}
    >
      <div
        className={`max-h-[calc(100dvh-2rem)] w-full max-w-lg overflow-y-auto rounded-[2.5rem] border shadow-2xl transition-all ${
          isDark
            ? 'bg-[#131316] border-zinc-800 text-zinc-100'
            : 'bg-[#F8FAFC] border-slate-200 text-slate-800 shadow-xl'
        }`}
      >
        {/* Header */}
        <div className={`p-6 pb-4 border-b flex items-center justify-between ${
          isDark ? 'border-zinc-800/80 bg-zinc-900/50' : 'border-slate-200/80 bg-white/80'
        }`}>
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center text-emerald-500 font-bold">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-base font-bold tracking-tight">Device Profile</h3>
              <p className="text-xs text-zinc-500">Local profiles stored on this device only. All profiles share one ledger — switching profiles does not separate your records.</p>
            </div>
          </div>
          <button
            onClick={() => setIsAuthModalOpen(false)}
            className={`p-2 rounded-xl transition-colors ${
              isDark ? 'hover:bg-zinc-800 text-zinc-400' : 'hover:bg-slate-200 text-slate-500'
            }`}
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="p-6 flex flex-col gap-5">
          {/* Active Account Banner */}
          {userProfile.isLoggedIn && (
            <div className={`p-4 rounded-2xl border flex items-center justify-between ${
              isDark ? 'bg-emerald-950/30 border-emerald-500/30 text-emerald-300' : 'bg-emerald-50 border-emerald-200 text-emerald-900'
            }`}>
              <div className="flex items-center gap-3">
                {userProfile.avatarUrl ? (
                  <img
                    src={userProfile.avatarUrl}
                    alt={userProfile.name}
                    className="h-11 w-11 rounded-full object-cover border-2 border-emerald-500"
                  />
                ) : (
                  <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border-2 border-emerald-500 bg-zinc-800 text-zinc-400">
                    <User className="h-5 w-5" />
                  </span>
                )}
                <div>
                  <div className="flex items-center gap-1.5">
                    <span className="font-bold text-sm">{userProfile.name}</span>
                    <span className="text-xs opacity-75 font-mono">@{userProfile.username || 'alex_rivers'}</span>
                  </div>
                  {userProfile.email && (
                    <p className="text-[11px] opacity-80 flex items-center gap-1">
                      <Mail className="h-3 w-3 text-emerald-500" />
                      Email: {userProfile.email} (not verified — stored only to pre-fill backups)
                    </p>
                  )}
                </div>
              </div>
              <button
                onClick={() => signOutAccount()}
                className="p-2 rounded-xl bg-rose-500/10 hover:bg-rose-500/20 text-rose-500 transition-colors"
                title="Sign Out"
              >
                <LogOut className="h-4 w-4" />
              </button>
            </div>
          )}

          {/* Mode Switcher */}
          <div className={`grid grid-cols-2 p-1 rounded-2xl border ${
            isDark ? 'bg-zinc-900 border-zinc-800' : 'bg-slate-200/70 border-slate-300/50'
          }`}>
            <button
              onClick={() => setMode('signup')}
              className={`py-2 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-2 ${
                mode === 'signup'
                  ? 'bg-emerald-500 text-white shadow-md'
                  : isDark ? 'text-zinc-400 hover:text-zinc-200' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <UserPlus className="h-4 w-4" />
              Create Profile
            </button>
            <button
              onClick={() => setMode('signin')}
              className={`py-2 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-2 ${
                mode === 'signin'
                  ? 'bg-emerald-500 text-white shadow-md'
                  : isDark ? 'text-zinc-400 hover:text-zinc-200' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <LogIn className="h-4 w-4" />
              Sign In ({savedAccounts.length})
            </button>
          </div>

          {errorMsg && (
            <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-500 text-xs font-medium text-center">
              {errorMsg}
            </div>
          )}

          {successMsg && (
            <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-500 text-xs font-bold text-center flex items-center justify-center gap-2">
              <Check className="h-4 w-4" />
              {successMsg}
            </div>
          )}

          {/* Sign Up Form */}
          {mode === 'signup' ? (
              <form onSubmit={handleCreateProfile} className="flex flex-col gap-4">
                {/* Display Name */}
                <div>
                  <label className="text-xs font-semibold text-zinc-500 mb-1 block">Display Name *</label>
                  <div className="relative">
                    <User className="absolute left-3.5 top-3 h-4 w-4 text-zinc-400" />
                    <input autoCapitalize="sentences" spellCheck={true} inputMode="text" autoComplete="name" enterKeyHint="next"
                      type="text"
                      required
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="e.g. Alex Rivers"
                      className={`w-full pl-10 pr-4 py-2.5 text-sm rounded-xl border outline-none transition-all ${
                        isDark
                          ? 'bg-zinc-900/80 border-zinc-800 text-white focus:border-emerald-500'
                          : 'bg-white border-slate-300 text-slate-900 focus:border-emerald-500'
                      }`}
                    />
                  </div>
                </div>

                {/* Unique Username */}
                <div>
                  <label className="text-xs font-semibold text-zinc-500 mb-1 block">Username *</label>
                  <div className="relative">
                    <AtSign className="absolute left-3.5 top-3 h-4 w-4 text-zinc-400" />
                    <input autoCapitalize="none" spellCheck={true} inputMode="text" autoComplete="username" enterKeyHint="next"
                      type="text"
                      required
                      value={username}
                      onChange={(e) => setUsername(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ''))}
                      placeholder="e.g. alex_rivers"
                      className={`w-full pl-10 pr-4 py-2.5 text-sm rounded-xl border outline-none transition-all ${
                        isDark
                          ? 'bg-zinc-900/80 border-zinc-800 text-white focus:border-emerald-500'
                          : 'bg-white border-slate-300 text-slate-900 focus:border-emerald-500'
                      }`}
                    />
                  </div>
                </div>

                {/* Email input (optional, never verified) */}
                <div>
                  <label className="text-xs font-semibold text-zinc-500 mb-1 block">Email Address (optional, used to pre-fill backups)</label>
                  <div className="relative">
                    <Mail className="absolute left-3.5 top-3 h-4 w-4 text-zinc-400" />
                    <input inputMode="email" autoComplete="email" autoCapitalize="none" enterKeyHint="next"
                      type="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="you@example.com"
                      className={`w-full pl-10 pr-4 py-2.5 text-sm rounded-xl border outline-none transition-all ${
                        isDark
                          ? 'bg-zinc-900/80 border-zinc-800 text-white focus:border-emerald-500'
                          : 'bg-white border-slate-300 text-slate-900 focus:border-emerald-500'
                      }`}
                    />
                  </div>
                </div>

                {/* Avatar Selector */}
                <div>
                  <label className="text-xs font-semibold text-zinc-500 mb-2 block">Select Profile Avatar</label>
                  <div className="flex items-center gap-2 mb-2">
                    {PRESET_AVATARS.map((url, idx) => (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => {
                          setAvatarUrl(url);
                          setCustomAvatarInput('');
                        }}
                        className={`relative h-9 w-9 rounded-full overflow-hidden border-2 transition-transform hover:scale-105 ${
                          avatarUrl === url && !customAvatarInput ? 'border-emerald-500 scale-110 ring-2 ring-emerald-500/30' : 'border-transparent opacity-70'
                        }`}
                      >
                        <img src={url} alt={`Avatar ${idx}`} className="h-full w-full object-cover" />
                      </button>
                    ))}
                  </div>
                </div>

                {/* Submit to create the profile (local only — no email is sent) */}
                <button
                  type="submit"
                  disabled={isCreating}
                  className="mt-2 w-full py-3.5 rounded-2xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white font-bold text-sm shadow-lg shadow-emerald-500/20 transition-all active:scale-[0.98] flex items-center justify-center gap-2"
                >
                  {isCreating ? (
                    <RefreshCw className="h-4 w-4 animate-spin" />
                  ) : (
                    <Send className="h-4 w-4" />
                  )}
                  {isCreating ? 'Creating...' : 'Create Profile'}
                </button>
              </form>
          ) : (
            /* Sign In List */
            <div className="flex flex-col gap-3 max-h-[320px] overflow-y-auto pr-1">
              {pinAccount && (
                <form
                  onSubmit={handlePinSwitch}
                  className={`p-4 rounded-2xl border ${isDark ? 'bg-zinc-900/80 border-zinc-800' : 'bg-white border-slate-200 shadow-xs'}`}
                >
                  <p className="text-xs font-bold">
                    Enter the PIN for @{pinAccount} to switch to this profile.
                  </p>
                  {switchError && <p className="mt-2 text-xs font-medium text-rose-500">{switchError}</p>}
                  <div className="mt-3 flex gap-2">
                    <input
                      type="password"
                      inputMode="numeric"
                      maxLength={4}
                      autoFocus
                      value={switchPin}
                      onChange={(e) => setSwitchPin(e.target.value.replace(/\D/g, ''))}
                      placeholder="4-digit PIN"
                      className={`min-w-0 flex-1 rounded-xl border px-3.5 py-2.5 text-center text-sm tracking-[0.4em] outline-none ${
                        isDark
                          ? 'border-zinc-800 bg-zinc-900 text-white placeholder-zinc-600 focus:border-emerald-500'
                          : 'border-slate-300 bg-slate-50 text-slate-900 placeholder-slate-400 focus:border-emerald-500'
                      }`}
                    />
                    <button
                      type="submit"
                      disabled={switchBusy}
                      className="rounded-xl bg-emerald-500 px-4 py-2.5 text-xs font-bold text-white disabled:opacity-50"
                    >
                      {switchBusy ? 'Checking...' : 'Switch'}
                    </button>
                    <button
                      type="button"
                      onClick={() => { setPinAccount(null); setSwitchPin(''); setSwitchError(''); }}
                      className={`rounded-xl border px-4 py-2.5 text-xs font-bold ${isDark ? 'border-zinc-800 text-zinc-300' : 'border-slate-300 text-slate-600'}`}
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              )}
              {savedAccounts.length === 0 ? (
                <div className="p-6 text-center text-xs text-zinc-500">
                  No profiles saved yet on this device. Use Create Profile to add one.
                </div>
              ) : (
                savedAccounts.map((acc) => (
                  <div
                    key={acc.id}
                    onClick={() => handleAccountClick(acc.username)}
                    className={`p-4 rounded-2xl border flex items-center justify-between cursor-pointer transition-all hover:scale-[1.01] ${
                      userProfile.username === acc.username
                        ? 'bg-emerald-500/10 border-emerald-500/40 text-emerald-400'
                        : isDark
                        ? 'bg-zinc-900/80 border-zinc-800 hover:border-zinc-700'
                        : 'bg-white border-slate-200 hover:border-slate-300 shadow-xs'
                    }`}
                  >
                    <div className="flex items-center gap-3">
                      <img src={acc.avatarUrl} alt={acc.name} className="h-10 w-10 rounded-full object-cover border border-emerald-500/30" />
                      <div>
                        <span className="font-bold text-sm block">{acc.name}</span>
                        <span className="text-xs text-zinc-500 font-mono">@{acc.username} • {acc.email}</span>
                      </div>
                    </div>

                    {userProfile.username === acc.username ? (
                      <span className="text-xs font-bold text-emerald-500 flex items-center gap-1">
                        <Check className="h-4 w-4" /> Active
                      </span>
                    ) : accountRequiresPin(acc.username) ? (
                      <span className="text-xs font-medium text-amber-500 flex items-center gap-1">
                        <Lock className="h-3.5 w-3.5" /> PIN required
                      </span>
                    ) : (
                      <span className="text-xs font-medium text-indigo-500 hover:underline">
                        Switch Account →
                      </span>
                    )}
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};


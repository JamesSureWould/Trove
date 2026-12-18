import { FormEvent, useState } from 'react';
import { Eye, EyeOff, Loader2, Lock, Unlock } from 'lucide-react';

interface LockScreenProps {
  isUnlocking: boolean;
  errorMessage: string | null;
  onUnlock: (secret: string) => Promise<void>;
}

export function LockScreen({
  isUnlocking,
  errorMessage,
  onUnlock,
}: LockScreenProps) {
  const [secret, setSecret] = useState('');
  const [showSecret, setShowSecret] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!secret.trim() || isUnlocking) return;
    await onUnlock(secret);
    setSecret('');
  };

  return (
    <div className="flex h-screen w-screen items-center justify-center bg-zinc-950 px-6 text-zinc-100">
      <div className="w-full max-w-sm rounded-2xl border border-zinc-800/90 bg-zinc-900/60 p-7 shadow-2xl">
        <div className="mb-6 flex flex-col items-center text-center">
          <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-xl border border-zinc-800 bg-zinc-950 text-rose-500">
            <Lock className="h-5 w-5" />
          </div>
          <h1 className="text-lg font-bold tracking-tight text-zinc-100">
            Trove Locked
          </h1>
          <p className="mt-1 text-xs text-zinc-500">
            Enter your PIN or password to access the local media archive.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <label
              htmlFor="trove-unlock-input"
              className="block text-xs font-medium text-zinc-400"
            >
              PIN or Password
            </label>
            <div className="relative">
              <input
                id="trove-unlock-input"
                type={showSecret ? 'text' : 'password'}
                autoFocus
                autoComplete="current-password"
                value={secret}
                onChange={(e) => setSecret(e.target.value)}
                placeholder="Enter PIN or password"
                className="h-10 w-full rounded-lg border border-zinc-800 bg-zinc-950 pl-3.5 pr-10 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-rose-500/70 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setShowSecret((prev) => !prev)}
                aria-label={showSecret ? 'Hide PIN or password' : 'Show PIN or password'}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-zinc-500 hover:text-zinc-200 transition-colors"
              >
                {showSecret ? (
                  <EyeOff className="h-4 w-4" />
                ) : (
                  <Eye className="h-4 w-4" />
                )}
              </button>
            </div>
          </div>

          {errorMessage && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
              {errorMessage}
            </div>
          )}

          <button
            type="submit"
            disabled={isUnlocking || !secret.trim()}
            className="flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-rose-600 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50 transition-colors"
          >
            {isUnlocking ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Unlock className="h-4 w-4" />
            )}
            <span>{isUnlocking ? 'Verifying…' : 'Unlock Archive'}</span>
          </button>
        </form>
      </div>
    </div>
  );
}

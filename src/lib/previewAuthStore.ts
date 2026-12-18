import type { AuthPinUpdatePayload, AuthStatus } from '@/src/types/api';

const LOCK_STORAGE_KEY = 'trove_preview_pin_lock_v1';
const UNLOCKED_SESSION_KEY = 'trove_preview_pin_unlocked_v1';

interface StoredLockConfig {
  enabled: boolean;
  salt: string;
  hashHex: string;
}

function loadConfig(): StoredLockConfig | null {
  try {
    const raw = window.localStorage.getItem(LOCK_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredLockConfig>;
    if (typeof parsed.enabled !== 'boolean') return null;
    return {
      enabled: parsed.enabled,
      salt: String(parsed.salt ?? ''),
      hashHex: String(parsed.hashHex ?? ''),
    };
  } catch {
    return null;
  }
}

function saveConfig(cfg: StoredLockConfig): void {
  try {
    window.localStorage.setItem(LOCK_STORAGE_KEY, JSON.stringify(cfg));
  } catch {
    // Ignore restricted browser storage
  }
}

function randomHex(byteLen: number): string {
  const bytes = new Uint8Array(byteLen);
  window.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

async function sha256Hex(input: string): Promise<string> {
  const encoded = new TextEncoder().encode(input);
  const digest = await window.crypto.subtle.digest('SHA-256', encoded);
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, '0')
  ).join('');
}

function isSessionUnlocked(): boolean {
  try {
    return window.sessionStorage.getItem(UNLOCKED_SESSION_KEY) === '1';
  } catch {
    return false;
  }
}

function setSessionUnlocked(unlocked: boolean): void {
  try {
    if (unlocked) {
      window.sessionStorage.setItem(UNLOCKED_SESSION_KEY, '1');
    } else {
      window.sessionStorage.removeItem(UNLOCKED_SESSION_KEY);
    }
  } catch {
    // Ignore restricted sessionStorage
  }
}

export const previewAuthStore = {
  getStatus(): AuthStatus {
    const cfg = loadConfig();
    if (!cfg || !cfg.enabled) {
      return { enabled: false, locked: false };
    }
    return { enabled: true, locked: !isSessionUnlocked() };
  },

  async unlock(secret: string): Promise<AuthStatus> {
    const cfg = loadConfig();
    if (!cfg || !cfg.enabled) {
      return { enabled: false, locked: false };
    }
    const candidateHash = await sha256Hex(`${cfg.salt}:${secret}`);
    if (candidateHash !== cfg.hashHex) {
      throw new Error('Incorrect PIN or password.');
    }
    setSessionUnlocked(true);
    return { enabled: true, locked: false };
  },

  lock(): AuthStatus {
    const cfg = loadConfig();
    setSessionUnlocked(false);
    return { enabled: Boolean(cfg?.enabled), locked: Boolean(cfg?.enabled) };
  },

  async updatePin(payload: AuthPinUpdatePayload): Promise<AuthStatus> {
    const cfg = loadConfig();
    if (cfg?.enabled) {
      if (payload.current_secret) {
        const currentHash = await sha256Hex(`${cfg.salt}:${payload.current_secret}`);
        if (currentHash !== cfg.hashHex) {
          throw new Error('Current PIN or password is incorrect.');
        }
      } else if (!isSessionUnlocked()) {
        throw new Error('Unlock the app or provide the current PIN/password first.');
      }
    }

    if (!payload.enabled) {
      saveConfig({ enabled: false, salt: '', hashHex: '' });
      setSessionUnlocked(false);
      return { enabled: false, locked: false };
    }

    if (!payload.new_secret || payload.new_secret.length < 4) {
      throw new Error('PIN or password must be at least 4 characters.');
    }

    const salt = randomHex(16);
    const hashHex = await sha256Hex(`${salt}:${payload.new_secret}`);
    saveConfig({ enabled: true, salt, hashHex });
    setSessionUnlocked(true);
    return { enabled: true, locked: false };
  },
};

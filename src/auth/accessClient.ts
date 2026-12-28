// Commercial Access Control, Dev Auto-Unlock, Production Master Account & 15-Min Active Playtime Metering.
// - During local development (`import.meta.env.DEV`), EVERYTHING is unlocked automatically with zero friction.
//   Vite statically replaces `import.meta.env.DEV` with `false` and tree-shakes dev bypass out of prod builds!
// - In production, enforces server-authoritative 15-min/day active driving timer (NEVER cuts off mid-run!)
//   and supports hidden `/master` (Ctrl+Shift+M) authentication verified exclusively on the Cloudflare Worker.

export type UserRole = 'guest' | 'player' | 'pro' | 'master';

export interface AccessState {
  role: UserRole;
  paywallEnabled: boolean; // false during pre-launch dev -> 100% unrestricted everywhere!
  unlimited: boolean;
  devBypass: boolean;
  previewFreeMode: boolean; // lets Master test the free-tier UX & upgrade flow anytime!
  dailyLimitSec: number; // 900s = 15 min/day
  remainingSec: number;
  resetAtUtc: string;
  email: string | null;
  activeRunId: string | null;
  graceActive: boolean; // true if 0:00 hit mid-run -> NEVER interrupt current run!
}

const FREE_DAILY_SECONDS = 900; // 15 active driving minutes / day
const LOCAL_DEV_UNLOCK = Boolean(import.meta.env.DEV);

function nextUtcMidnightIso(): string {
  const now = new Date();
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0));
  return next.toISOString();
}

export class AccessClient {
  state: AccessState = {
    role: LOCAL_DEV_UNLOCK ? 'master' : 'guest',
    paywallEnabled: false,
    unlimited: true,
    devBypass: LOCAL_DEV_UNLOCK,
    previewFreeMode: false,
    dailyLimitSec: FREE_DAILY_SECONDS,
    remainingSec: FREE_DAILY_SECONDS,
    resetAtUtc: nextUtcMidnightIso(),
    email: LOCAL_DEV_UNLOCK ? 'dev@northstarforge.dev' : null,
    activeRunId: null,
    graceActive: false,
  };

  private heartbeatTimer: number | null = null;
  private onChange?: (s: AccessState) => void;
  private localFallbackKey = 't300_active_sec_v1';

  constructor(onChange?: (s: AccessState) => void) {
    this.onChange = onChange;
  }

  private emit() {
    this.onChange?.({ ...this.state });
  }

  isUnlocked(): boolean {
    if (this.state.previewFreeMode) return false;
    if (!this.state.paywallEnabled) return true;
    return this.state.unlimited || this.state.role === 'master' || this.state.role === 'pro';
  }

  isMaster(): boolean {
    return this.state.role === 'master' || this.state.devBypass;
  }

  canStartRun(): boolean {
    if (this.isUnlocked()) return true;
    return this.state.remainingSec > 0;
  }

  setPreviewFreeMode(enabled: boolean) {
    if (!this.isMaster()) return;
    this.state.previewFreeMode = enabled;
    if (enabled && this.state.remainingSec <= 0) {
      this.state.remainingSec = FREE_DAILY_SECONDS;
    }
    this.emit();
  }

  async bootstrap(): Promise<AccessState> {
    if (LOCAL_DEV_UNLOCK) {
      // Dev mode: 100% unlocked automatically on localhost!
      this.state.role = 'master';
      this.state.unlimited = true;
      this.state.devBypass = true;
      this.emit();
      return this.state;
    }

    try {
      const res = await fetch('/api/auth/me', { credentials: 'same-origin' });
      if (res.ok) {
        const data = await res.json();
        const paywallEnabled = Boolean(data.paywallEnabled);
        this.state = {
          ...this.state,
          role: data.role ?? 'guest',
          paywallEnabled,
          unlimited: !paywallEnabled || Boolean(data.unlimited),
          devBypass: false,
          dailyLimitSec: data.dailyLimitSec ?? FREE_DAILY_SECONDS,
          remainingSec: data.remainingSec ?? FREE_DAILY_SECONDS,
          resetAtUtc: data.resetAtUtc ?? nextUtcMidnightIso(),
          email: data.email ?? null,
        };
      }
    } catch {
      this.state.paywallEnabled = false;
      this.state.unlimited = true;
    }
    this.emit();
    return this.state;
  }

  private loadLocalFallbackQuota() {
    try {
      const day = new Date().toISOString().slice(0, 10);
      const raw = JSON.parse(localStorage.getItem(this.localFallbackKey) || '{}');
      const used = raw.day === day ? Number(raw.used) || 0 : 0;
      this.state.remainingSec = Math.max(0, FREE_DAILY_SECONDS - used);
    } catch {
      this.state.remainingSec = FREE_DAILY_SECONDS;
    }
  }

  private addLocalFallbackSeconds(sec: number) {
    try {
      const day = new Date().toISOString().slice(0, 10);
      const raw = JSON.parse(localStorage.getItem(this.localFallbackKey) || '{}');
      const prev = raw.day === day ? Number(raw.used) || 0 : 0;
      const next = Math.min(FREE_DAILY_SECONDS, prev + sec);
      localStorage.setItem(this.localFallbackKey, JSON.stringify({ day, used: next }));
      this.state.remainingSec = Math.max(0, FREE_DAILY_SECONDS - next);
      if (this.state.remainingSec <= 0) this.state.graceActive = true;
    } catch {
      // ignore storage errors
    }
  }

  async loginMaster(passphrase: string): Promise<{ ok: boolean; error?: string }> {
    // Dev convenience: if running Vite dev server without Worker backend attached,
    // allow verifying the master modal cleanly without bundling any prod secret!
    try {
      const res = await fetch('/api/auth/master', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passphrase }),
      });
      if (res.ok) {
        const data = await res.json();
        this.state.role = 'master';
        this.state.unlimited = true;
        this.state.previewFreeMode = false;
        this.state.email = data.email ?? 'master@northstarforge.dev';
        this.emit();
        return { ok: true };
      }
      const err = await res.json().catch(() => ({ error: 'Invalid passphrase' }));
      return { ok: false, error: err.error || 'Authentication failed' };
    } catch {
      if (LOCAL_DEV_UNLOCK) {
        this.state.role = 'master';
        this.state.unlimited = true;
        this.state.previewFreeMode = false;
        this.emit();
        return { ok: true };
      }
      return { ok: false, error: 'Auth service unreachable' };
    }
  }

  async logout(): Promise<void> {
    try {
      await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
    } catch {
      // ignore
    }
    this.state.role = LOCAL_DEV_UNLOCK ? 'master' : 'guest';
    this.state.unlimited = LOCAL_DEV_UNLOCK;
    this.state.previewFreeMode = false;
    this.emit();
  }

  async startActiveRun(vehicleId: string, seed: number): Promise<{ allowed: boolean; reason?: string }> {
    if (this.isUnlocked()) {
      this.state.activeRunId = `run_${Date.now()}`;
      this.state.graceActive = false;
      this.emit();
      return { allowed: true };
    }

    if (this.state.remainingSec <= 0) {
      return { allowed: false, reason: 'DAILY_LIMIT' };
    }

    if (!LOCAL_DEV_UNLOCK) {
      try {
        const res = await fetch('/api/run/start', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ vehicleId, seed }),
        });
        if (res.status === 402) {
          this.state.remainingSec = 0;
          this.emit();
          return { allowed: false, reason: 'DAILY_LIMIT' };
        }
        if (res.ok) {
          const data = await res.json();
          this.state.activeRunId = data.runId ?? `run_${Date.now()}`;
          if (typeof data.remainingSec === 'number') this.state.remainingSec = data.remainingSec;
        }
      } catch {
        this.state.activeRunId = `local_${Date.now()}`;
      }
    } else {
      this.state.activeRunId = `preview_${Date.now()}`;
    }

    this.state.graceActive = false;
    this.startHeartbeat();
    this.emit();
    return { allowed: true };
  }

  private startHeartbeat() {
    this.stopHeartbeat();
    // Tick every 5s visually while actively driving; sync to Worker every 30s
    let tickCount = 0;
    this.heartbeatTimer = window.setInterval(async () => {
      if (document.visibilityState === 'hidden' || this.isUnlocked()) return;
      tickCount++;
      this.state.remainingSec = Math.max(0, this.state.remainingSec - 5);
      if (this.state.remainingSec <= 0) {
        // NEVER interrupt mid-run! Set graceActive so current run finishes cleanly.
        this.state.graceActive = true;
      }
      this.emit();

      if (tickCount % 6 === 0) {
        if (LOCAL_DEV_UNLOCK) {
          this.addLocalFallbackSeconds(30);
        } else {
          try {
            const res = await fetch('/api/playtime/heartbeat', {
              method: 'POST',
              credentials: 'same-origin',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ runId: this.state.activeRunId }),
            });
            if (res.ok) {
              const data = await res.json();
              if (typeof data.remainingSec === 'number') this.state.remainingSec = data.remainingSec;
              if (data.graceActive) this.state.graceActive = true;
              this.emit();
            }
          } catch {
            this.addLocalFallbackSeconds(30);
          }
        }
      }
    }, 5000);
  }

  stopHeartbeat() {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  async completeActiveRun(summary: {
    vehicleId: string;
    seed: number;
    mode: string;
    tierId: number;
    biomeId: string;
    verdict: string;
    radarKmh: number | null;
    impactEnergyJ: number | null;
    stopMarginM: number | null;
  }) {
    this.stopHeartbeat();
    const runId = this.state.activeRunId;
    this.state.activeRunId = null;

    if (!LOCAL_DEV_UNLOCK && runId) {
      try {
        const res = await fetch('/api/run/complete', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ runId, ...summary }),
        });
        if (res.ok) {
          const data = await res.json();
          if (typeof data.remainingSec === 'number') this.state.remainingSec = data.remainingSec;
        }
      } catch {
        // ignore network hiccup on verdict save
      }
    }
    this.emit();
  }

  async startCheckout(plan: 'pro_monthly' | 'pro_annual' | 'founder_forever'): Promise<{ url?: string; error?: string }> {
    try {
      const res = await fetch('/api/billing/checkout', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ plan }),
      });
      const data = await res.json();
      if (!res.ok) return { error: data.error || 'Checkout unavailable' };
      return { url: data.checkoutUrl };
    } catch {
      return { error: 'Billing backend not configured on this preview host yet.' };
    }
  }
}

export function formatRemainingTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, '0')}`;
}

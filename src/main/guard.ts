// Brute-force protection for the phone server once it's reachable from the internet (Cloudflare Tunnel): too many
// wrong tokens or pairing codes from one address locks that address out for a while, and a flood from everywhere
// locks out everyone who isn't already paired. Paired phones with a good token are never slowed down.
export interface GuardOptions { perIp: number; ipWindowMs: number; ipLockMs: number; global: number; globalWindowMs: number; globalLockMs: number }
export const GUARD_DEFAULTS: GuardOptions = { perIp: 10, ipWindowMs: 15 * 60_000, ipLockMs: 15 * 60_000, global: 200, globalWindowMs: 60 * 60_000, globalLockMs: 60 * 60_000 };

export class Guard {
  private fails = new Map<string, number[]>();
  private locked = new Map<string, number>();
  private all: number[] = [];
  private allLockedUntil = 0;
  constructor(private o: GuardOptions = GUARD_DEFAULTS, private now: () => number = Date.now) {}

  /** Seconds to wait before this address may try again (0 = go ahead). */
  blocked(ip: string): number {
    const t = this.now();
    const until = Math.max(this.locked.get(ip) ?? 0, this.allLockedUntil);
    return until > t ? Math.ceil((until - t) / 1000) : 0;
  }

  /** A wrong token or pairing code from this address. Returns true if it is now locked out. */
  fail(ip: string): boolean {
    const t = this.now();
    const list = (this.fails.get(ip) ?? []).filter((x) => t - x < this.o.ipWindowMs);
    list.push(t);
    this.fails.set(ip, list);
    this.all = this.all.filter((x) => t - x < this.o.globalWindowMs);
    this.all.push(t);
    if (this.all.length >= this.o.global) this.allLockedUntil = t + this.o.globalLockMs;
    if (list.length >= this.o.perIp) { this.locked.set(ip, t + this.o.ipLockMs); this.fails.delete(ip); return true; }
    if (this.fails.size > 5000) this.prune(t);
    return this.allLockedUntil > t;
  }

  /** A good token: that address's mistakes are forgiven. */
  ok(ip: string) { this.fails.delete(ip); }

  private prune(t: number) {
    for (const [k, v] of this.fails) if (!v.some((x) => t - x < this.o.ipWindowMs)) this.fails.delete(k);
    for (const [k, v] of this.locked) if (v <= t) this.locked.delete(k);
  }
}

/** Who is asking: the real phone's address as Cloudflare or Tailscale report it, else the socket's. */
export function clientIp(headers: Record<string, string | string[] | undefined>, remote: string | undefined): string {
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.split(',')[0].trim();
  return one(headers['cf-connecting-ip']) || one(headers['x-forwarded-for']) || remote || 'unknown';
}

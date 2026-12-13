/**
 * Configuration for CGM ingestion — provider limits, retry policy, and operational knobs.
 *
 * Provider-specific limits live here (not hard-coded in the orchestrator) so retention/cadence can
 * be tuned per provider. Operational knobs read from Convex environment variables with safe defaults,
 * so batch size / lease duration / concurrency can be changed without a code edit.
 */
import type { Provider, ProviderLimits, RetryConfig } from "./core";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export const PROVIDER_LIMITS: Record<Provider, ProviderLimits> = {
  // Dexcom Share: accepts minutes (≤1440) + maxCount; retains ~24h.
  dexcom: {
    cadenceMinutes: 5,
    maxCount: 288, // 24h at 5-min cadence
    maxWindowMinutes: 1440,
    supportsWindow: true,
    initialBackfillCount: 288,
    reconcileIntervalMs: 6 * HOUR,
  },
  // LibreLink Up: `/graph` returns a fixed recent window (no minutes/count); ~12h of history.
  libre: {
    cadenceMinutes: 5,
    maxCount: 300,
    maxWindowMinutes: 720,
    supportsWindow: false,
    initialBackfillCount: 300,
    reconcileIntervalMs: 6 * HOUR,
  },
};

export const RETRY_CONFIG: RetryConfig = {
  baseBackoffMs: 5 * MINUTE,
  maxBackoffMs: 60 * MINUTE,
  rateLimitBackoffMs: 15 * MINUTE,
  terminalRecheckMs: 6 * HOUR,
};

function envInt(name: string, fallback: number): number {
  const raw = typeof process !== "undefined" ? process.env?.[name] : undefined;
  if (!raw) return fallback;
  const n = parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function envStr(name: string, fallback: string): string {
  const raw = typeof process !== "undefined" ? process.env?.[name]?.trim() : undefined;
  return raw || fallback;
}

/**
 * LibreLinkUp client identity — what makes Abbott accept us as the official app. These are the three
 * values Abbott periodically breaks (minimum-version bumps, product checks), so they are env-var
 * config, not constants: a Convex env change fixes prod without a code deploy.
 * Keep in sync with `artifacts/api-server/internal/libre-link-login.ts` (same names via Vercel env).
 */
export const libreLluConfig = {
  get product(): string {
    return envStr("LIBRE_LLU_PRODUCT", "llu.ios");
  },
  get version(): string {
    return envStr("LIBRE_LLU_VERSION", "4.16.0");
  },
  get userAgent(): string {
    return envStr(
      "LIBRE_LLU_USER_AGENT",
      "Mozilla/5.0 (iPhone; CPU OS 17_4.1 like Mac OS X) AppleWebKit/536.26 (KHTML, like Gecko) Version/17.4.1 Mobile/10A5355d Safari/8536.25",
    );
  },
  /**
   * Hard cap on each LibreLinkUp request. Dexcom and Libre users share the same sync batches, so a
   * hung LibreLinkUp call must never hold up Dexcom users in the same or later batches.
   */
  get requestTimeoutMs(): number {
    return envInt("LIBRE_REQUEST_TIMEOUT_MS", 15_000);
  },
};

/**
 * Dexcom Share request cap — same role as `libreLluConfig.requestTimeoutMs`: a hung Dexcom call
 * must never park an ingest lane for the whole action. 15s is ~5× the observed p99; a timeout maps
 * to `network_timeout` and backs off like any transient failure.
 */
export const dexcomShareConfig = {
  get requestTimeoutMs(): number {
    return envInt("DEXCOM_REQUEST_TIMEOUT_MS", 15_000);
  },
};

/**
 * Operational knobs (Convex env vars, with defaults).
 *
 * Capacity envelope (per shard): the cron fires every minute and each connection becomes due every
 * `cadenceMinutes` (5), so the ceiling is `batchLimit × 5` connections before per-user freshness
 * stretches past tolerance. At the defaults (batchLimit 40) that is 200 connections per shard —
 * ~12× today's active connections and ~4× the 3×-families growth target. Worst-case run wall time
 * (every request hitting its 15s timeout) exceeds the lease, which is fine by design: leases +
 * `generation` guards make overlapping runs safe, and the success path is 1–3s per connection.
 * The dispatcher records utilization in `cgmIngestHealth` each run and warns in the Convex logs at
 * ≥60% of ceiling; past that, raise `CGM_INGEST_BATCH_LIMIT` or add a shard (see `crons.ts`).
 */
export const ingestConfig = {
  /** Max connections processed per dispatcher run (bounded workload). */
  get batchLimit(): number {
    return envInt("CGM_INGEST_BATCH_LIMIT", 40);
  },
  /** Max pre-existing connections seeded into the work queue per run. */
  get seedLimit(): number {
    return envInt("CGM_INGEST_SEED_LIMIT", 50);
  },
  /** Lease duration. Shorter than the cron interval so a crashed worker's lease recovers next run. */
  get leaseMs(): number {
    return envInt("CGM_INGEST_LEASE_MS", 2 * MINUTE);
  },
  /** In-run concurrency per provider lane: 8 → a worst-case full lane is 5 waves of parallel fetches. */
  get concurrency(): number {
    return envInt("CGM_INGEST_CONCURRENCY", 8);
  },
  /**
   * Minimum spacing between client-triggered expedited syncs for a connection. Repeated AppState
   * events / tab mounts within this window reuse canonical data instead of hitting the provider.
   */
  get expeditedMinIntervalMs(): number {
    return envInt("CGM_EXPEDITED_MIN_INTERVAL_MS", 60_000);
  },
};

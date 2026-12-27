import type { NextFunction, Request, RequestHandler, Response } from "express"
import z from "zod"

export type RateLimitResult = {
  allowed: boolean
  limit: number
  remaining: number
  resetSeconds: number
  retryAfterSeconds: number
}

export interface RateLimitStore {
  consume(key: string, limit: number, windowMs: number): Promise<RateLimitResult>
  close?: () => Promise<void> | void
}

/**
 * Atomic fixed-window rate limiter stored as a Redis Hash:
 *   Key: rate_limit:project:<user-email>
 *   Field: hits (integer)
 *   Expiration: window_ms (60,000 ms)
 *
 * Uses a single Lua script so read, limit check, increment, and expiration
 * execute atomically across multiple backend instances without race conditions.
 */
export const RATE_LIMIT_LUA_SCRIPT = `
local key = KEYS[1]
local limit = tonumber(ARGV[1])
local window_ms = tonumber(ARGV[2])

local pttl = redis.call("PTTL", key)
if pttl < 0 then
  redis.call("HSET", key, "hits", 1)
  redis.call("PEXPIRE", key, window_ms)
  return { 1, window_ms, 1 }
end

local current = tonumber(redis.call("HGET", key, "hits") or "0")
if current >= limit then
  return { current, pttl, 0 }
end

local hits = redis.call("HINCRBY", key, "hits", 1)
return { hits, pttl, 1 }
`

function toRateLimitResult(
  hits: number,
  pttlMs: number,
  allowed: boolean,
  limit: number,
): RateLimitResult {
  const safePttlMs = Math.max(0, pttlMs)
  const resetSeconds = Math.max(0, Math.ceil(safePttlMs / 1000))
  const retryAfterSeconds = allowed ? 0 : Math.max(1, resetSeconds)
  const remaining = allowed ? Math.max(0, limit - hits) : 0

  return {
    allowed,
    limit,
    remaining,
    resetSeconds,
    retryAfterSeconds,
  }
}

export interface RedisEvalClient {
  eval(
    script: string,
    numkeys: number,
    ...args: Array<string | number>
  ): Promise<unknown>
  quit(): Promise<unknown>
}

export class RedisRateLimitStore implements RateLimitStore {
  private readonly client: RedisEvalClient

  constructor(client: RedisEvalClient) {
    this.client = client
  }

  async consume(key: string, limit: number, windowMs: number): Promise<RateLimitResult> {
    const rawResult = await this.client.eval(
      RATE_LIMIT_LUA_SCRIPT,
      1,
      key,
      String(limit),
      String(windowMs),
    )

    if (!Array.isArray(rawResult) || rawResult.length < 3) {
      throw new Error("Unexpected response from Redis rate limiter script")
    }

    const hits = Number(rawResult[0])
    const pttlMs = Number(rawResult[1])
    const allowed = Number(rawResult[2]) === 1

    if (!Number.isFinite(hits) || !Number.isFinite(pttlMs)) {
      throw new Error("Invalid numeric values returned from Redis rate limiter")
    }

    return toRateLimitResult(hits, pttlMs, allowed, limit)
  }

  async close(): Promise<void> {
    await this.client.quit()
  }
}

type MemoryBucket = {
  hits: number
  expiresAt: number
}

/**
 * Single-instance in-memory Map fallback used only when Redis is not configured.
 * Limitation: counters are not shared across multiple backend instances or restarts.
 */
export class InMemoryRateLimitStore implements RateLimitStore {
  private readonly buckets = new Map<string, MemoryBucket>()
  private readonly now: () => number
  private readonly cleanupTimer: ReturnType<typeof setInterval> | null

  constructor(options?: { now?: () => number; cleanupIntervalMs?: number }) {
    this.now = options?.now ?? Date.now
    const cleanupIntervalMs = options?.cleanupIntervalMs ?? 60_000
    if (cleanupIntervalMs > 0) {
      this.cleanupTimer = setInterval(() => this.pruneExpired(), cleanupIntervalMs)
      this.cleanupTimer.unref()
    } else {
      this.cleanupTimer = null
    }
  }

  async consume(key: string, limit: number, windowMs: number): Promise<RateLimitResult> {
    const currentTime = this.now()
    const existing = this.buckets.get(key)

    if (!existing || existing.expiresAt <= currentTime) {
      this.buckets.set(key, {
        hits: 1,
        expiresAt: currentTime + windowMs,
      })
      return toRateLimitResult(1, windowMs, true, limit)
    }

    const pttlMs = existing.expiresAt - currentTime
    if (existing.hits >= limit) {
      return toRateLimitResult(existing.hits, pttlMs, false, limit)
    }

    existing.hits += 1
    return toRateLimitResult(existing.hits, pttlMs, true, limit)
  }

  pruneExpired(): number {
    const currentTime = this.now()
    let removed = 0
    for (const [key, bucket] of this.buckets.entries()) {
      if (bucket.expiresAt <= currentTime) {
        this.buckets.delete(key)
        removed += 1
      }
    }
    return removed
  }

  get size(): number {
    return this.buckets.size
  }

  close(): void {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer)
    }
    this.buckets.clear()
  }
}

const EmailSchema = z.email().max(254)

type RequestWithUser = Request & {
  user?: {
    email?: unknown
  }
}

/**
 * Extracts a normalized email identifier for rate limiting.
 * Prefers authenticated user email (req.user.email) when present so an
 * authenticated caller cannot spoof req.body.email to bypass their quota;
 * falls back to validated req.body.email for public form submissions.
 * Returns null if no valid email is present (never counts against another user).
 */
export function extractProjectUserEmail(req: Request): string | null {
  const userEmail = (req as RequestWithUser).user?.email
  const candidate =
    typeof userEmail === "string"
      ? userEmail
      : typeof req.body?.email === "string"
        ? req.body.email
        : null

  if (!candidate) {
    return null
  }

  const parsed = EmailSchema.safeParse(candidate.trim().toLowerCase())
  return parsed.success ? parsed.data : null
}

export type RateLimiterOptions = {
  prefix: string
  limit: number
  windowSeconds: number
  store: RateLimitStore
  getIdentifier: (req: Request) => string | null
}

export function createRateLimiter(options: RateLimiterOptions): RequestHandler {
  const { prefix, limit, windowSeconds, store, getIdentifier } = options
  const windowMs = windowSeconds * 1000

  return async (req: Request, res: Response, next: NextFunction) => {
    const identifier = getIdentifier(req)
    if (!identifier) {
      // Unauthenticated/invalid-payload requests without an email identifier do not
      // consume any user's quota; downstream validation handles 400/401 responses.
      return next()
    }

    const key = `rate_limit:${prefix}:${identifier}`

    try {
      const result = await store.consume(key, limit, windowMs)

      res.setHeader("RateLimit-Limit", String(result.limit))
      res.setHeader("RateLimit-Remaining", String(result.remaining))
      res.setHeader("RateLimit-Reset", String(result.resetSeconds))

      if (!result.allowed) {
        res.setHeader("Retry-After", String(result.retryAfterSeconds))
        return res.status(429).json({
          success: false,
          message: "Too many requests. Please try again after some time.",
          limit: result.limit,
          remaining: 0,
          retryAfter: result.retryAfterSeconds,
        })
      }

      return next()
    } catch (error) {
      // Fail-closed: never allow requests through if the configured store errors.
      const reason = error instanceof Error ? error.message : "Unknown store error"
      console.error("Rate limiter unavailable (fail-closed):", reason)
      return res.status(503).json({
        success: false,
        message: "Service temporarily unavailable. Please try again shortly.",
      })
    }
  }
}

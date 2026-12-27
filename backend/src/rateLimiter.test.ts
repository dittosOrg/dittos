import { describe, expect, test } from "bun:test"
import express from "express"
import type { Server } from "node:http"
import { createApp, createDefaultProjectRateLimitStore } from "./app.ts"
import {
  createRateLimiter,
  extractProjectUserEmail,
  InMemoryRateLimitStore,
  RATE_LIMIT_LUA_SCRIPT,
  RedisRateLimitStore,
  type RateLimitStore,
} from "./rateLimiter.ts"
import { createRedisClient } from "./redis.ts"

const VALID_PAYLOAD = {
  name: "Alice Example",
  email: "alice@example.com",
  service: "web",
  timeline: "asap",
  brief: "Build a scalable SaaS dashboard.",
} as const

async function withServer(
  app: express.Express,
  run: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const server = await new Promise<Server>((resolve) => {
    const started = app.listen(0, "127.0.0.1", () => resolve(started))
  })

  try {
    const address = server.address()
    if (!address || typeof address === "string") {
      throw new Error("Unexpected server address")
    }
    await run(`http://127.0.0.1:${address.port}`)
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()))
    })
  }
}

async function postProject(baseUrl: string, body: Record<string, unknown>) {
  return fetch(`${baseUrl}/project`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
}

/**
 * In-process atomic Redis simulator for testing RedisRateLimitStore without an
 * external Redis server while verifying exact key, field, and Lua script arguments.
 */
function createFakeRedisClient(now: () => number) {
  const hashes = new Map<string, { hits: number; expiresAt: number }>()
  const recordedCalls: Array<{ key: string; limit: string; windowMs: string }> = []

  return {
    hashes,
    recordedCalls,
    async eval(
      script: string,
      numKeys: number,
      ...args: Array<string | number>
    ): Promise<[number, number, number]> {
      expect(script).toBe(RATE_LIMIT_LUA_SCRIPT)
      expect(numKeys).toBe(1)
      const key = String(args[0])
      const limitArg = String(args[1])
      const windowMsArg = String(args[2])
      recordedCalls.push({ key, limit: limitArg, windowMs: windowMsArg })

      const limit = Number(limitArg)
      const windowMs = Number(windowMsArg)
      const currentTime = now()
      const existing = hashes.get(key)

      if (!existing || existing.expiresAt <= currentTime) {
        hashes.set(key, { hits: 1, expiresAt: currentTime + windowMs })
        return [1, windowMs, 1]
      }

      const pttl = existing.expiresAt - currentTime
      if (existing.hits >= limit) {
        return [existing.hits, pttl, 0]
      }

      existing.hits += 1
      return [existing.hits, pttl, 1]
    },
    async quit() {
      return "OK" as const
    },
  }
}

describe("POST /project rate limiter", () => {
  test("scenarios 1-8: allows 5 requests, blocks 6th with 429, resets after 60s, isolates per email (InMemoryRateLimitStore)", async () => {
    let nowMs = 1_000_000
    const store = new InMemoryRateLimitStore({
      now: () => nowMs,
      cleanupIntervalMs: 0,
    })
    let emailsSent = 0
    const app = createApp({
      projectRateLimitStore: store,
      sendEmail: async () => {
        emailsSent += 1
      },
    })

    await withServer(app, async (baseUrl) => {
      // Scenarios 1-5: First 5 requests are allowed (HTTP 202 from existing controller).
      for (let attempt = 1; attempt <= 5; attempt++) {
        const res = await postProject(baseUrl, { ...VALID_PAYLOAD })
        expect(res.status).toBe(202)
        expect(res.headers.get("RateLimit-Limit")).toBe("5")
        expect(res.headers.get("RateLimit-Remaining")).toBe(String(5 - attempt))
        expect(res.headers.get("RateLimit-Reset")).toBe("60")
        expect(res.headers.get("Retry-After")).toBeNull()
      }
      expect(emailsSent).toBe(5)

      // Scenario 6: 6th request within 60 seconds is blocked with HTTP 429.
      nowMs += 30_000 // 30s elapsed, 30s remaining
      const blockedRes = await postProject(baseUrl, {
        ...VALID_PAYLOAD,
        email: "ALICE@EXAMPLE.COM", // case-insensitive same user
      })
      expect(blockedRes.status).toBe(429)
      expect(blockedRes.headers.get("RateLimit-Limit")).toBe("5")
      expect(blockedRes.headers.get("RateLimit-Remaining")).toBe("0")
      expect(blockedRes.headers.get("RateLimit-Reset")).toBe("30")
      expect(blockedRes.headers.get("Retry-After")).toBe("30")

      const blockedBody = await blockedRes.json()
      expect(blockedBody).toEqual({
        success: false,
        message: "Too many requests. Please try again after some time.",
        limit: 5,
        remaining: 0,
        retryAfter: 30,
      })
      expect(emailsSent).toBe(5)

      // Scenario 8: Different email address has an independent rate limit.
      const userBRes = await postProject(baseUrl, {
        ...VALID_PAYLOAD,
        email: "bob@example.com",
      })
      expect(userBRes.status).toBe(202)
      expect(userBRes.headers.get("RateLimit-Limit")).toBe("5")
      expect(userBRes.headers.get("RateLimit-Remaining")).toBe("4")
      expect(emailsSent).toBe(6)

      // Scenario 7: After 60 seconds, Alice's request is allowed again.
      nowMs += 30_001 // 60.001s total elapsed since Alice's first request
      const resetRes = await postProject(baseUrl, { ...VALID_PAYLOAD })
      expect(resetRes.status).toBe(202)
      expect(resetRes.headers.get("RateLimit-Limit")).toBe("5")
      expect(resetRes.headers.get("RateLimit-Remaining")).toBe("4")
      expect(resetRes.headers.get("RateLimit-Reset")).toBe("60")
      expect(emailsSent).toBe(7)
    })

    store.close()
  })

  test("scenario 9: multiple simultaneous requests never allow more than 5 (InMemory & Redis stores)", async () => {
    const nowMs = 5_000_000
    const fakeRedis = createFakeRedisClient(() => nowMs)
    const stores: Array<{ name: string; store: RateLimitStore }> = [
      {
        name: "InMemoryRateLimitStore",
        store: new InMemoryRateLimitStore({ now: () => nowMs, cleanupIntervalMs: 0 }),
      },
      {
        name: "RedisRateLimitStore",
        store: new RedisRateLimitStore(fakeRedis),
      },
    ]

    for (const { store } of stores) {
      let emailsSent = 0
      const app = createApp({
        projectRateLimitStore: store,
        sendEmail: async () => {
          emailsSent += 1
        },
      })

      await withServer(app, async (baseUrl) => {
        const responses = await Promise.all(
          Array.from({ length: 15 }, () =>
            postProject(baseUrl, {
              ...VALID_PAYLOAD,
              email: "concurrent@example.com",
            }),
          ),
        )

        const statuses = responses.map((r) => r.status)
        const allowedCount = statuses.filter((s) => s === 202).length
        const blockedCount = statuses.filter((s) => s === 429).length

        expect(allowedCount).toBe(5)
        expect(blockedCount).toBe(10)
        expect(emailsSent).toBe(5)
      })

      await store.close?.()
    }

    expect(fakeRedis.recordedCalls[0]).toEqual({
      key: "rate_limit:project:concurrent@example.com",
      limit: "5",
      windowMs: "60000",
    })
  })

  test("RedisRateLimitStore enforces 60s window and reset via Lua script", async () => {
    let nowMs = 10_000_000
    const fakeRedis = createFakeRedisClient(() => nowMs)
    const store = new RedisRateLimitStore(fakeRedis)
    const app = createApp({
      projectRateLimitStore: store,
      sendEmail: async () => {},
    })

    await withServer(app, async (baseUrl) => {
      for (let i = 1; i <= 5; i++) {
        const res = await postProject(baseUrl, { ...VALID_PAYLOAD })
        expect(res.status).toBe(202)
      }

      nowMs += 45_000
      const blocked = await postProject(baseUrl, { ...VALID_PAYLOAD })
      expect(blocked.status).toBe(429)
      expect(await blocked.json()).toEqual({
        success: false,
        message: "Too many requests. Please try again after some time.",
        limit: 5,
        remaining: 0,
        retryAfter: 15,
      })

      nowMs += 15_000
      const afterReset = await postProject(baseUrl, { ...VALID_PAYLOAD })
      expect(afterReset.status).toBe(202)
      expect(afterReset.headers.get("RateLimit-Remaining")).toBe("4")
    })
  })

  test("scenario 10a: falls back to InMemoryRateLimitStore when REDIS_URL is unset", () => {
    const store = createDefaultProjectRateLimitStore({})
    expect(store).toBeInstanceOf(InMemoryRateLimitStore)
    store.close?.()
  })

  test("scenario 10b: fails closed (HTTP 503) when Redis is configured but unavailable", async () => {
    const client = createRedisClient({
      REDIS_URL: "redis://127.0.0.1:63999",
    })
    const store = new RedisRateLimitStore(client)
    let emailsSent = 0
    const app = createApp({
      projectRateLimitStore: store,
      sendEmail: async () => {
        emailsSent += 1
      },
    })

    await withServer(app, async (baseUrl) => {
      const res = await postProject(baseUrl, { ...VALID_PAYLOAD })
      expect(res.status).toBe(503)
      expect(await res.json()).toEqual({
        success: false,
        message: "Service temporarily unavailable. Please try again shortly.",
      })
      expect(emailsSent).toBe(0)
    })

    client.disconnect()
  })

  test("does not apply /project email rate limiter globally to GET / while applying IP limiter above routes", async () => {
    const store = new InMemoryRateLimitStore({ cleanupIntervalMs: 0 })
    const app = createApp({
      projectRateLimitStore: store,
      sendEmail: async () => {},
    })

    await withServer(app, async (baseUrl) => {
      for (let i = 0; i < 10; i++) {
        const res = await fetch(`${baseUrl}/`)
        expect(res.status).toBe(200)
        expect(await res.text()).toBe("Live")
        expect(res.headers.get("RateLimit-Limit")).toBeNull()
        expect(res.headers.get("RateLimit-Policy")).toContain("q=100; w=900")
        expect(res.headers.get("RateLimit")).toContain("r=")
        expect(res.headers.get("X-RateLimit-Limit")).toBeNull()
      }
    })

    store.close()
  })

  test("express-rate-limit above routes enforces IP limit across requests", async () => {
    const store = new InMemoryRateLimitStore({ cleanupIntervalMs: 0 })
    const app = createApp({
      projectRateLimitStore: store,
      ipRateLimitMax: 3,
      sendEmail: async () => {},
    })

    await withServer(app, async (baseUrl) => {
      for (let i = 1; i <= 3; i++) {
        const res = await fetch(`${baseUrl}/`)
        expect(res.status).toBe(200)
      }

      const blocked = await fetch(`${baseUrl}/`)
      expect(blocked.status).toBe(429)
    })

    store.close()
  })

  test("unauthenticated/invalid-email requests do not consume another user's quota", async () => {
    const store = new InMemoryRateLimitStore({ cleanupIntervalMs: 0 })
    const app = createApp({
      projectRateLimitStore: store,
      sendEmail: async () => {},
    })

    await withServer(app, async (baseUrl) => {
      for (let i = 0; i < 8; i++) {
        const invalidRes = await postProject(baseUrl, {
          name: "Bad",
          email: "not-an-email",
          service: "web",
          timeline: "asap",
          brief: "hello",
        })
        expect(invalidRes.status).toBe(400)
      }

      const validRes = await postProject(baseUrl, { ...VALID_PAYLOAD })
      expect(validRes.status).toBe(202)
      expect(validRes.headers.get("RateLimit-Remaining")).toBe("4")
    })

    store.close()
  })

  test("prefers authenticated req.user.email over req.body.email when auth middleware is present", async () => {
    const store = new InMemoryRateLimitStore({ cleanupIntervalMs: 0 })
    const app = express()
    app.use(express.json())
    app.use((req, _res, next) => {
      ;(req as express.Request & { user?: { email: string } }).user = {
        email: "auth-user@example.com",
      }
      next()
    })
    app.post(
      "/project",
      createRateLimiter({
        prefix: "project",
        limit: 5,
        windowSeconds: 60,
        store,
        getIdentifier: extractProjectUserEmail,
      }),
      (_req, res) => res.status(200).json({ ok: true }),
    )

    await withServer(app, async (baseUrl) => {
      for (let i = 1; i <= 5; i++) {
        // Attempt to spoof a different req.body.email on every request
        const res = await postProject(baseUrl, {
          ...VALID_PAYLOAD,
          email: `spoof-${i}@example.com`,
        })
        expect(res.status).toBe(200)
      }

      const blocked = await postProject(baseUrl, {
        ...VALID_PAYLOAD,
        email: "spoof-6@example.com",
      })
      expect(blocked.status).toBe(429)
    })

    store.close()
  })

  test("InMemoryRateLimitStore prunes expired entries to prevent memory leaks", async () => {
    let nowMs = 1000
    const store = new InMemoryRateLimitStore({
      now: () => nowMs,
      cleanupIntervalMs: 0,
    })

    await store.consume("rate_limit:project:one@example.com", 5, 60_000)
    await store.consume("rate_limit:project:two@example.com", 5, 60_000)
    expect(store.size).toBe(2)

    nowMs += 60_001
    const pruned = store.pruneExpired()
    expect(pruned).toBe(2)
    expect(store.size).toBe(0)

    store.close()
  })
})

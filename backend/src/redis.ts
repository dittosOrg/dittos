import Redis, { type RedisOptions } from "ioredis"

export function isRedisConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.REDIS_URL?.trim() || env.REDIS_HOST?.trim())
}

function buildRedisOptions(env: NodeJS.ProcessEnv): RedisOptions {
  const port = Number(env.REDIS_PORT ?? 6379)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("REDIS_PORT must be a valid port number")
  }

  const baseOptions: RedisOptions = {
    // Defer TCP/TLS connection until first command (serverless cold-start friendly)
    // while bounding connect/command latency so unavailable Redis fails closed fast.
    lazyConnect: true,
    maxRetriesPerRequest: 1,
    connectTimeout: 2000,
    commandTimeout: 2500,
    retryStrategy(times) {
      return Math.min(times * 150, 2000)
    },
  }

  if (env.REDIS_TLS === "true" || env.REDIS_URL?.trim().startsWith("rediss://")) {
    baseOptions.tls = {}
  }

  if (!env.REDIS_URL?.trim()) {
    baseOptions.host = env.REDIS_HOST?.trim()
    baseOptions.port = port
    if (env.REDIS_PASSWORD) {
      baseOptions.password = env.REDIS_PASSWORD
    }
  }

  return baseOptions
}

export function createRedisClient(env: NodeJS.ProcessEnv = process.env): Redis {
  const options = buildRedisOptions(env)
  const redisUrl = env.REDIS_URL?.trim()
  const client = redisUrl ? new Redis(redisUrl, options) : new Redis(options)

  client.on("error", (error) => {
    // Log only the error message to avoid leaking connection URLs or credentials.
    console.error("Redis client error:", error.message)
  })

  return client
}

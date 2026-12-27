import express, { type Express } from "express"
import cors from "cors"
import { rateLimit, type Store as ExpressRateLimitStore } from "express-rate-limit"
import { RedisStore, type RedisReply } from "rate-limit-redis"
import type Redis from "ioredis"
import z from "zod"
import { sendProjectEmail, type ProjectInquiry } from "./email.ts"
import {
  createRateLimiter,
  extractProjectUserEmail,
  InMemoryRateLimitStore,
  RedisRateLimitStore,
  type RateLimitStore,
} from "./rateLimiter.ts"
import { createRedisClient, isRedisConfigured } from "./redis.ts"

const PostProjectSchema = z.object({
  name: z.string().trim().min(1).max(120),
  email: z.email().max(254),
  service: z.enum(["web", "devops", "ai", "systems", "audit"]),
  timeline: z.enum(["asap", "month", "quarter", "exploring"]),
  brief: z.string().trim().min(1).max(10_000),
})

const serviceLabels: Record<z.infer<typeof PostProjectSchema>["service"], string> = {
  web: "Web & Product Engineering",
  devops: "DevOps & Cloud Infrastructure",
  ai: "AI & Workflow Automation",
  systems: "Desktop & Systems Software",
  audit: "Architecture Audit / Consulting",
}

const timelineLabels: Record<z.infer<typeof PostProjectSchema>["timeline"], string> = {
  asap: "Immediately",
  month: "Within 1 month",
  quarter: "This quarter",
  exploring: "Just exploring",
}

export function createDefaultProjectRateLimitStore(
  env: NodeJS.ProcessEnv = process.env,
  redisClient?: Redis,
): RateLimitStore {
  if (redisClient || isRedisConfigured(env)) {
    return new RedisRateLimitStore(redisClient ?? createRedisClient(env))
  }

  console.warn(
    "Redis is not configured (REDIS_URL/REDIS_HOST unset); using single-instance in-memory rate limiter fallback for /project.",
  )
  return new InMemoryRateLimitStore()
}

export type CreateAppOptions = {
  sendEmail?: (project: ProjectInquiry) => Promise<void>
  projectRateLimitStore?: RateLimitStore
  redisClient?: Redis
  ipRateLimitStore?: ExpressRateLimitStore
  ipRateLimitMax?: number
}

export function createApp(options: CreateAppOptions = {}): Express {
  const app = express()
  const sendEmail = options.sendEmail ?? sendProjectEmail
  const sharedRedisClient =
    options.redisClient ??
    (!options.projectRateLimitStore && isRedisConfigured() ? createRedisClient() : undefined)

  const projectRateLimitStore =
    options.projectRateLimitStore ??
    createDefaultProjectRateLimitStore(process.env, sharedRedisClient)

  const projectRateLimiter = createRateLimiter({
    prefix: "project",
    limit: 5,
    windowSeconds: 60,
    store: projectRateLimitStore,
    getIdentifier: extractProjectUserEmail,
  })

  const ipStore =
    options.ipRateLimitStore ??
    (sharedRedisClient
      ? new RedisStore({
          prefix: "rl:ip:",
          sendCommand: (command: string, ...args: string[]) =>
            sharedRedisClient.call(command, ...args) as Promise<RedisReply>,
        })
      : undefined)

  app.set("trust proxy", 1)
  app.use(express.json({ limit: "16kb" }))
  app.use(express.urlencoded({ extended: false, limit: "16kb" }))
  app.use(
    cors({
      origin: process.env.FRONTEND_URL || false,
      methods: "POST",
    }),
  )

  const limiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    limit: options.ipRateLimitMax ?? 100, // Limit each IP to 100 requests per `window` (here, per 15 minutes).
    standardHeaders: "draft-8", // draft-6: `RateLimit-*` headers; draft-7 & draft-8: combined `RateLimit` header
    legacyHeaders: false, // Disable the `X-RateLimit-*` headers.
    ipv6Subnet: 56, // Set to 60 or 64 to be less aggressive, or 52 or 48 to be more aggressive
    passOnStoreError: true, // Let per-route fail-closed limiter handle Redis outages cleanly.
    ...(ipStore ? { store: ipStore } : {}),
  })

  // Apply the IP rate limiting middleware to all requests above app routes.
  app.use(limiter)

  app.get("/", (_req, res) => res.status(200).send("Live"))

  app.post("/project", projectRateLimiter, async (req, res) => {
    const parsedBody = PostProjectSchema.safeParse(req.body)
    if (!parsedBody.success) {
      return res.status(400).json({
        message: "Please provide a valid name, email, service, timeline, and project brief.",
      })
    }

    const project = parsedBody.data
    try {
      await sendEmail({
        name: project.name,
        email: project.email,
        service: serviceLabels[project.service],
        timeline: timelineLabels[project.timeline],
        brief: project.brief,
      })
    } catch (error) {
      console.error("Project email delivery failed:", error)
      return res.status(503).json({
        message: "We couldn't send your project details right now. Please try again shortly.",
      })
    }

    return res
      .status(202)
      .json({ message: "Your project details have been sent. We'll be in touch soon." })
  })

  return app
}

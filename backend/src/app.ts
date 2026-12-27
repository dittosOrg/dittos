import express, { type Express } from "express"
import cors from "cors"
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
): RateLimitStore {
  if (isRedisConfigured(env)) {
    return new RedisRateLimitStore(createRedisClient(env))
  }

  console.warn(
    "Redis is not configured (REDIS_URL/REDIS_HOST unset); using single-instance in-memory rate limiter fallback for /project.",
  )
  return new InMemoryRateLimitStore()
}

export type CreateAppOptions = {
  sendEmail?: (project: ProjectInquiry) => Promise<void>
  projectRateLimitStore?: RateLimitStore
}

export function createApp(options: CreateAppOptions = {}): Express {
  const app = express()
  const sendEmail = options.sendEmail ?? sendProjectEmail
  const projectRateLimitStore =
    options.projectRateLimitStore ?? createDefaultProjectRateLimitStore()

  const projectRateLimiter = createRateLimiter({
    prefix: "project",
    limit: 5,
    windowSeconds: 60,
    store: projectRateLimitStore,
    getIdentifier: extractProjectUserEmail,
  })

  app.use(express.json({ limit: "16kb" }))
  app.use(express.urlencoded({ extended: false, limit: "16kb" }))
  app.use(
    cors({
      origin: process.env.FRONTEND_URL || false,
      methods: "POST",
    }),
  )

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

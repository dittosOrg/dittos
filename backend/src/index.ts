<<<<<<< HEAD
import { createApp, createDefaultProjectRateLimitStore } from "./app.ts"
import { createRedisClient, isRedisConfigured } from "./redis.ts"
=======
import express from "express"
import cors from "cors"
import z from "zod"
import { sendProjectEmail } from "./email.ts"
import { rateLimit } from "express-rate-limit";
import { RedisStore } from "rate-limit-redis";
import { createClient } from "redis";


>>>>>>> 416cd816880d4e8ae792d7e80f85742c0012e46b

const redisClient = isRedisConfigured() ? createRedisClient() : undefined
const projectRateLimitStore = createDefaultProjectRateLimitStore(process.env, redisClient)
const app = createApp({ projectRateLimitStore, redisClient })

<<<<<<< HEAD
if (process.env.VERCEL !== "1") {
  const port = Number(process.env.PORT ?? 3000)
  const server = app.listen(port, "0.0.0.0", () => {
    console.log(`Dittos backend listening on port ${port}`)
  })

  async function shutdown() {
    await projectRateLimitStore.close?.()
    server.close(() => process.exit(0))
=======

const redisClient = createClient({
  url: process.env.REDIS_URL || "redis://127.0.0.1:6379",
});
redisClient.on("error", (err) => console.error("Redis client error:", err));
await redisClient.connect();


app.use(express.json({ limit: "16kb" }))
app.use(express.urlencoded({ extended: false, limit: "16kb" }))
app.use(cors({
  origin: process.env.FRONTEND_URL || false,
  methods: "POST",
}))

app.get("/", (_req, res) => res.status(200).send("Live"))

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

const apiLimiter = rateLimit({
  windowMs: 1 * 60 * 1000, // 15 minutes
  limit: 5, // Max requests per window
  standardHeaders: "draft-8", // Combined RateLimit header
  legacyHeaders: false,
  store: new RedisStore({
    sendCommand: (...args) => redisClient.sendCommand(args),
  }),
});

app.use(apiLimiter)
app.post("/project", async (req, res) => {
  const parsedBody = PostProjectSchema.safeParse(req.body)
  if (!parsedBody.success) {
    return res.status(400).json({
      message: "Please provide a valid name, email, service, timeline, and project brief.",
    })
>>>>>>> 416cd816880d4e8ae792d7e80f85742c0012e46b
  }

  process.on("SIGINT", shutdown)
  process.on("SIGTERM", shutdown)
}

export default app

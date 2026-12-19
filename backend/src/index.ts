import express from "express"
import cors from "cors"
import z from "zod"
import { sendProjectEmail } from "./email.ts"

const app = express()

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

app.post("/project", async (req, res) => {
  const parsedBody = PostProjectSchema.safeParse(req.body)
  if (!parsedBody.success) {
    return res.status(400).json({
      message: "Please provide a valid name, email, service, timeline, and project brief.",
    })
  }

  const project = parsedBody.data
  try {
    await sendProjectEmail({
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

  return res.status(202).json({ message: "Your project details have been sent. We'll be in touch soon." })
})

const port = Number(process.env.PORT ?? 3000)
app.listen(port, "0.0.0.0", () => {
  console.log(`Dittos backend listening on port ${port}`)
})

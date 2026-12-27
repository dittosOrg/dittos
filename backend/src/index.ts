import { createApp, createDefaultProjectRateLimitStore } from "./app.ts"

const projectRateLimitStore = createDefaultProjectRateLimitStore()
const app = createApp({ projectRateLimitStore })

const port = Number(process.env.PORT ?? 3000)
const server = app.listen(port, "0.0.0.0", () => {
  console.log(`Dittos backend listening on port ${port}`)
})

async function shutdown() {
  await projectRateLimitStore.close?.()
  server.close(() => process.exit(0))
}

process.on("SIGINT", shutdown)
process.on("SIGTERM", shutdown)

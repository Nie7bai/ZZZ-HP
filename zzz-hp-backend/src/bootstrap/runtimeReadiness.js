/** Readiness tracks the existing startup task without changing the health probe. */
export function createRuntimeReadiness({ initializeSchema, probeDatabase }) {
  let schemaReady = false

  return {
    async initialize() {
      await initializeSchema()
      schemaReady = true
    },
    async handle(_req, res) {
      if (schemaReady) {
        try {
          await probeDatabase()
        } catch {
          return res.status(503).json({ code: 503, message: 'not ready' })
        }
        return res.status(200).json({ code: 200, message: 'ready' })
      }
      return res.status(503).json({ code: 503, message: 'not ready' })
    },
  }
}

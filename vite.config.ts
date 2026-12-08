import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import fs from 'node:fs'
import path from 'node:path'

const CLOUD_DB_FILE = path.resolve(process.cwd(), '.cloud-db.json')
const LIVE_LOCATION_TTL_MS = 15 * 60 * 1000
const liveLocationsStore = new Map<string, {
  id: string
  congregationId: string
  conductorId: string
  conductorName: string
  lat: number
  lng: number
  accuracy: number | null
  heading: number | null
  slotId: string | null
  territoryId: string | null
  territoryName: string | null
  updatedAt: string
}>()

function pruneExpiredLiveLocations() {
  const now = Date.now()
  for (const [key, entry] of liveLocationsStore.entries()) {
    const ts = Date.parse(entry.updatedAt || '')
    if (!Number.isFinite(ts) || now - ts > LIVE_LOCATION_TTL_MS) {
      liveLocationsStore.delete(key)
    }
  }
}

export default defineConfig({
  base: './',
  plugins: [
    react(),
    tailwindcss(),
    {
      name: 'territorios-cloud-sync-api',
      configureServer(server) {
        server.middlewares.use('/api/live-locations', (req, res) => {
          res.setHeader('Content-Type', 'application/json')
          res.setHeader('Cache-Control', 'no-store')
          pruneExpiredLiveLocations()
          const reqUrl = new URL(req.url || '/', 'http://localhost')

          if (req.method === 'GET') {
            const congId = reqUrl.searchParams.get('congregationId') || 'main'
            const slotId = reqUrl.searchParams.get('slotId')
            const terrRaw = reqUrl.searchParams.get('territoryIds') || ''
            const terrSet = new Set(
              terrRaw
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean)
            )
            const hasScope = Boolean(slotId || terrSet.size > 0)
            const list = Array.from(liveLocationsStore.values()).filter((entry) => {
              if ((entry.congregationId || 'main') !== congId) return false
              if (!hasScope) return true
              return (
                Boolean(slotId && entry.slotId === slotId) ||
                Boolean(entry.territoryId && terrSet.has(entry.territoryId))
              )
            })
            res.statusCode = 200
            res.end(JSON.stringify(list))
            return
          }

          if (req.method === 'POST') {
            const MAX_BODY_BYTES = 64 * 1024
            let body = ''
            let tooLarge = false
            req.on('error', () => {
              if (!res.headersSent) {
                res.statusCode = 400
                res.end(JSON.stringify({ ok: false }))
              }
            })
            req.on('data', (chunk) => {
              if (tooLarge) return
              body += chunk
              if (Buffer.byteLength(body, 'utf-8') > MAX_BODY_BYTES) {
                tooLarge = true
                res.statusCode = 413
                res.end(JSON.stringify({ ok: false, error: 'Payload too large' }))
                req.destroy()
              }
            })
            req.on('end', () => {
              if (tooLarge) return
              try {
                const parsed = JSON.parse(body)
                if (
                  !parsed ||
                  typeof parsed.conductorId !== 'string' ||
                  !Number.isFinite(parsed.lat) ||
                  !Number.isFinite(parsed.lng)
                ) {
                  res.statusCode = 400
                  res.end(JSON.stringify({ ok: false }))
                  return
                }
                const congregationId = String(parsed.congregationId || 'main').trim() || 'main'
                const id =
                  typeof parsed.id === 'string' && parsed.id
                    ? parsed.id
                    : `${congregationId}:${parsed.conductorId}`
                liveLocationsStore.set(id, {
                  id,
                  congregationId,
                  conductorId: parsed.conductorId,
                  conductorName: String(parsed.conductorName || 'Conductor'),
                  lat: parsed.lat,
                  lng: parsed.lng,
                  accuracy: typeof parsed.accuracy === 'number' ? parsed.accuracy : null,
                  heading: typeof parsed.heading === 'number' ? parsed.heading : null,
                  slotId: parsed.slotId ? String(parsed.slotId) : null,
                  territoryId: parsed.territoryId ? String(parsed.territoryId) : null,
                  territoryName: parsed.territoryName ? String(parsed.territoryName) : null,
                  updatedAt: new Date().toISOString(),
                })
                res.statusCode = 200
                res.end(JSON.stringify({ ok: true }))
              } catch {
                res.statusCode = 400
                res.end(JSON.stringify({ ok: false }))
              }
            })
            return
          }

          if (req.method === 'DELETE') {
            const id = reqUrl.searchParams.get('id')
            if (id) {
              liveLocationsStore.delete(id)
            }
            res.statusCode = 200
            res.end(JSON.stringify({ ok: true }))
            return
          }

          res.statusCode = 405
          res.end(JSON.stringify({ error: 'Method not allowed' }))
        })

        server.middlewares.use('/api/publisher-state', (req, res) => {
          res.setHeader('Content-Type', 'application/json')
          res.setHeader('Cache-Control', 'no-store')
          if (req.method !== 'GET' || !fs.existsSync(CLOUD_DB_FILE)) {
            res.statusCode = 200
            res.end('null')
            return
          }
          try {
            const reqUrl = new URL(req.url || '/', 'http://localhost')
            const fullDb = JSON.parse(fs.readFileSync(CLOUD_DB_FILE, 'utf-8'))
            const slotId = reqUrl.searchParams.get('grupo') || reqUrl.searchParams.get('salida')
            const terrId = reqUrl.searchParams.get('territorio')
            const slot = slotId
              ? (fullDb.schedule || []).find((s: { id?: string }) => s.id === slotId)
              : undefined
            const allowedIds = new Set<string>(
              slot?.territoryIds || (terrId ? [terrId] : [])
            )
            const scoped = {
              ...fullDb,
              adminPin: '',
              conductors: [],
              s13History: [],
              pushNotifications: [],
              customLocations: [],
              schedule: slot ? [slot] : [],
              territories: (fullDb.territories || []).filter((t: { id: string }) => allowedIds.has(t.id)),
              blocks: (fullDb.blocks || []).filter((b: { territoryId: string }) => allowedIds.has(b.territoryId)),
              housePoints: (fullDb.housePoints || []).filter((h: { territoryId: string }) => allowedIds.has(h.territoryId)),
            }
            res.statusCode = 200
            res.end(JSON.stringify(scoped))
          } catch {
            res.statusCode = 200
            res.end('null')
          }
        })

        server.middlewares.use('/api/cloud-state', (req, res) => {
          res.setHeader('Content-Type', 'application/json')
          res.setHeader('Cache-Control', 'no-store')

          if (req.method === 'GET') {
            if (fs.existsSync(CLOUD_DB_FILE)) {
              try {
                const raw = fs.readFileSync(CLOUD_DB_FILE, 'utf-8')
                res.statusCode = 200
                res.end(raw)
                return
              } catch {
                res.statusCode = 200
                res.end('null')
                return
              }
            }
            res.statusCode = 200
            res.end('null')
            return
          }

          if (req.method === 'POST') {
            let body = ''
            req.on('error', () => {
              if (!res.headersSent) {
                res.statusCode = 400
                res.end(JSON.stringify({ ok: false }))
              }
            })
            req.on('data', (chunk) => {
              body += chunk
            })
            req.on('end', () => {
              try {
                JSON.parse(body)
                const tmpFile = `${CLOUD_DB_FILE}.tmp`
                fs.writeFileSync(tmpFile, body, 'utf-8')
                fs.renameSync(tmpFile, CLOUD_DB_FILE)
                res.statusCode = 200
                res.end(JSON.stringify({ ok: true }))
              } catch {
                res.statusCode = 400
                res.end(JSON.stringify({ ok: false }))
              }
            })
            return
          }

          res.statusCode = 405
          res.end(JSON.stringify({ error: 'Method not allowed' }))
        })
      },
    },
  ],
  server: {
    host: true,
    port: 5173,
  },
})

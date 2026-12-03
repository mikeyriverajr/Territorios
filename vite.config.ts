import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import fs from 'node:fs'
import path from 'node:path'

const CLOUD_DB_FILE = path.resolve(process.cwd(), '.cloud-db.json')

export default defineConfig({
  base: './',
  plugins: [
    react(),
    tailwindcss(),
    {
      name: 'territorios-cloud-sync-api',
      configureServer(server) {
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

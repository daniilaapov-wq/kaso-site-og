import { createServer } from 'node:http'
import { mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const [major, minor] = process.versions.node.split('.').map(Number)
if (major < 22 || (major === 22 && minor < 13) || (major === 23 && minor < 4)) {
  console.error('Use Node.js 24 LTS (or 22.13+ LTS) to run KASO.')
  process.exit(1)
}
let port = Number(process.env.PORT ?? 8787)
if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid PORT')

process.chdir(fileURLToPath(new URL('.', import.meta.url)))
await import('./build.mjs')
const { default: worker } = await import('./dist/server/index.js')
const { openLocalDatabase } = await import('./local-db.mjs')
mkdirSync('.local', { recursive: true })
const { DB } = openLocalDatabase('.local/kaso.sqlite')

const hosts = new Set()
const server = createServer(async (req, res) => {
  const { host, origin } = req.headers
  const base = 'http://' + host
  if (!hosts.has(host) || (origin && origin !== base) || !req.url.startsWith('/')) {
    return res.writeHead(403).end()
  }
  try {
    const init = { method: req.method, headers: req.headers }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const chunks = []
      let size = 0
      for await (const chunk of req) {
        size += chunk.length
        if (size > 1024 * 1024) return res.writeHead(413).end()
        chunks.push(chunk)
      }
      init.body = Buffer.concat(chunks)
    }
    const response = await worker.fetch(new Request(base + req.url, init), { DB })
    for (const [name, value] of response.headers) {
      // Only the loopback HTTP server needs non-HTTPS cookies.
      if (name === 'set-cookie') res.appendHeader(name, value.replace(/;\s*Secure\b/i, ''))
      else res.setHeader(name, value)
    }
    const body = req.method === 'HEAD' ? undefined : Buffer.from(await response.arrayBuffer())
    res.writeHead(response.status).end(body)
  } catch (error) {
    console.error(error.message)
    res.writeHead(500).end('Local server error')
  }
})

server.on('error', error => {
  if (error.code === 'EADDRINUSE' && !process.env.PORT && port < 8797) {
    console.warn('Port ' + port + ' is busy, trying ' + (port + 1))
    server.listen(++port, '127.0.0.1')
    return
  }
  console.error(error.code === 'EADDRINUSE'
    ? 'Port ' + port + ' is busy. Stop the other server or choose another PORT.'
    : error.message)
  process.exitCode = 1
})
server.on('listening', () => {
  for (const name of ['127.0.0.1', 'localhost']) {
    hosts.add(new URL('http://' + name + ':' + port).host)
  }
  console.log('KASO: http://127.0.0.1:' + port + '/  (Ctrl+C to stop)')
})
server.listen(port, '127.0.0.1')

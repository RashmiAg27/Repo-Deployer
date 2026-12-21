// Integration test: build events are tied to a deployment and missed events are recovered.
//
// Runs the real api-server and the real build-server/script.js against a real Redis.
// Only the AWS SDK clients are stubbed (no credentials needed). A fake build prints
// logs over a few seconds; the client drops mid-build, reconnects from its last event id,
// and must end up with exactly what is stored in the Redis Stream.
//
// Prereqs:  Redis on localhost:6379  (docker run -d --rm -p 6379:6379 redis:7)
//           npm install in api-server, build-server and frontend-nextjs
// Run:      node tests/replay.test.js

const { spawn } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')
const assert = require('assert')

const ROOT = path.join(__dirname, '..')
const { io } = require(path.join(ROOT, 'frontend-nextjs/node_modules/socket.io-client'))
const Redis = require(path.join(ROOT, 'api-server/node_modules/ioredis'))

const DEP = `test-${Date.now()}`
const sleep = ms => new Promise(r => setTimeout(r, ms))
const cmpId = (a, b) => { const [x, y] = a.split('-').map(Number), [p, q] = b.split('-').map(Number); return x - p || y - q }

// Temp workspace: stub for AWS clients + a copy of the real build script with a fake project
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'replay-test-'))
fs.writeFileSync(path.join(tmp, 'stub.js'), `
const Module = require('module'); const o = Module._load
Module._load = function (r, ...a) {
  if (r === '@aws-sdk/client-ecs') return { ECSClient: class { send() {} }, RunTaskCommand: class {} }
  if (r === '@aws-sdk/client-s3') return { S3Client: class { async send() {} }, PutObjectCommand: class {} }
  return o.call(this, r, ...a)
}`)
fs.copyFileSync(path.join(ROOT, 'build-server/script.js'), path.join(tmp, 'script.js'))
fs.mkdirSync(path.join(tmp, 'output'))
fs.writeFileSync(path.join(tmp, 'output/package.json'), JSON.stringify({ name: 'fake', version: '1.0.0', scripts: { build: 'node build.js' } }))
fs.writeFileSync(path.join(tmp, 'output/build.js'), `
const fs = require('fs'); let i = 0
const t = setInterval(() => {
  console.log('build step ' + (++i))
  if (i === 24) { clearInterval(t); fs.mkdirSync('dist', { recursive: true }); fs.writeFileSync('dist/index.html', 'hi') }
}, 250)`)

const procs = []
const start = (args, opts) => { const p = spawn('node', args, { stdio: 'ignore', ...opts }); procs.push(p) }

async function subscribe(into, lastEventId) {
  const s = io('http://localhost:9002', { forceNew: true })
  s.on('message', m => { const e = JSON.parse(m); if (e.id) into.set(e.id, e) })
  await new Promise(r => s.on('connect', r))
  s.emit('subscribe', { deploymentId: DEP, lastEventId })
  return s
}

async function main() {
  const redis = new Redis()
  await redis.ping() // fails fast if Redis isn't running

  start(['-r', path.join(tmp, 'stub.js'), 'index.js'], { cwd: path.join(ROOT, 'api-server') })
  await sleep(1500)

  const received = new Map()
  let socket = await subscribe(received)
  start(['-r', path.join(tmp, 'stub.js'), 'script.js'], {
    cwd: tmp,
    env: { ...process.env, PROJECT_ID: 'demo', DEPLOYMENT_ID: DEP, NODE_PATH: path.join(ROOT, 'build-server/node_modules') },
  })
  for (let i = 0; i < 60 && received.size < 5; i++) await sleep(500) // wait until the build is mid-run

  const seenBeforeDrop = received.size
  assert(seenBeforeDrop >= 5, 'client should receive live events before the drop')
  const lastSeen = [...received.keys()].sort(cmpId).pop()
  socket.disconnect() // simulate dropped connection / refresh
  await sleep(2500)   // build keeps emitting while the client is offline

  socket = await subscribe(received, lastSeen) // resume from last seen id
  await sleep(6000)                            // build finishes

  const stored = (await redis.xrange(`stream:logs:${DEP}`, '-', '+')).map(([id, f]) => ({ id, type: f[1] }))
  const ids = stored.map(e => e.id)
  const got = [...received.keys()].sort(cmpId)

  assert(ids.length > seenBeforeDrop, 'events should have been produced while the client was offline')
  assert.deepStrictEqual(got, ids, 'after reconnect the client must hold every stored event, in order, no duplicates')
  assert.strictEqual(stored.at(-1).type, 'done', 'build should finish with a done event')
  console.log(`PASS reconnect: ${got.length}/${ids.length} events recovered (${seenBeforeDrop} seen before drop)`)

  const refreshed = new Map()
  const s2 = await subscribe(refreshed) // page refresh: no last id
  await sleep(1000)
  assert.deepStrictEqual([...refreshed.keys()].sort(cmpId), ids, 'a fresh client must get the full history')
  console.log(`PASS refresh: full replay of ${ids.length} events`)

  assert((await redis.ttl(`stream:logs:${DEP}`)) > 0, 'stream should expire after the build')
  console.log('PASS stream TTL set')

  await redis.del(`stream:logs:${DEP}`)
  redis.disconnect(); socket.disconnect(); s2.disconnect()
}

main()
  .then(() => cleanup(0))
  .catch(err => { console.error('FAIL', err.message); cleanup(1) })

function cleanup(code) {
  procs.forEach(p => { try { p.kill() } catch {} })
  fs.rmSync(tmp, { recursive: true, force: true })
  process.exit(code)
}

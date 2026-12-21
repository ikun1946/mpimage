import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const EXE = join(ROOT, 'release', 'win-unpacked', '画境.exe')
assertPackagedRuntime()
const port = await freePort()
const runDir = await mkdtemp(join(ROOT, 'release', 'packaged-smoke-'))
const dataDir = join(runDir, 'data')
await mkdir(runDir, { recursive: true })
await writeFile(join(runDir, 'config.env'), [
  'HOST=127.0.0.1',
  `PORT=${port}`,
  'MAGPIE_BASE_URL=http://127.0.0.1:3425',
  'AUTO_UPDATE=off',
  'UPDATE_CHECK_DISABLED=1',
  'LOG_LEVEL=info',
  '',
].join('\n'))

const child = spawn(EXE, [], {
  env: {
    ...process.env,
    HUAJING_DATA_DIR: runDir,
    HUAJING_DESKTOP_SMOKE: '9000',
  },
  stdio: 'ignore',
  windowsHide: true,
})

let exited = false
child.once('exit', () => { exited = true })

try {
  await waitFor(async () => {
    if (exited) throw new Error('打包应用在服务就绪前退出')
    const response = await fetch(`http://127.0.0.1:${port}/api/auth/status`, {
      signal: AbortSignal.timeout(1500),
    })
    return response.ok
  }, 25_000)

  const auth = await fetch(`http://127.0.0.1:${port}/api/auth/status`).then(response => response.json())
  const galleryResponse = await fetch(`http://127.0.0.1:${port}/api/gallery/status`)
  const dbPath = join(dataDir, 'gallery.db')
  const dbStat = await stat(dbPath)

  assert.equal(typeof auth.needsSetup, 'boolean')
  assert.equal(galleryResponse.status, 401)
  assert.ok(dbStat.size > 0)

  await waitFor(() => Promise.resolve(exited), 20_000)
  assert.equal(child.exitCode, 0, `打包应用退出码 ${child.exitCode}`)

  const log = await readFile(join(runDir, 'logs', 'desktop.log'), 'utf8')
  assert.match(log, /主服务已启动/)
  assert.match(log, /桌面端退出/)

  console.log(JSON.stringify({
    runDir,
    port,
    galleryDbBytes: dbStat.size,
    exitCode: child.exitCode,
  }, null, 2))
  console.log('✓ 打包运行：主服务启动，gallery.db 初始化，未登录画廊接口返回 401，应用正常退出')
} finally {
  if (!exited) {
    if (process.platform === 'win32' && child.pid) {
      spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true })
    } else {
      child.kill('SIGKILL')
    }
  }
}

async function freePort() {
  const server = createServer()
  await new Promise((resolveListen, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolveListen)
  })
  const address = server.address()
  const value = typeof address === 'object' && address ? address.port : 0
  await new Promise(resolveClose => server.close(resolveClose))
  assert.ok(value > 0)
  return value
}

function assertPackagedRuntime() {
  const serverDir = join(ROOT, 'release', 'win-unpacked', 'resources', 'app-server', 'server')
  const code = `
    const { createRequire } = require('node:module');
    const path = require('node:path');
    const req = createRequire(path.join(process.argv[1], 'package.json'));
    const sharp = req('sharp');
    const wasm = req.resolve('sql.js/dist/sql-wasm.wasm');
    (async () => {
      const input = await sharp({
        create: { width: 8, height: 6, channels: 4, background: { r: 20, g: 80, b: 140, alpha: 1 } }
      }).png().toBuffer();
      const output = await sharp(input).resize(4, 3).webp({ quality: 80 }).toBuffer();
      const meta = await sharp(output).metadata();
      console.log(JSON.stringify({
        node: process.versions.node,
        sharpFormat: meta.format,
        width: meta.width,
        height: meta.height,
        wasm
      }));
    })().catch(error => { console.error(error); process.exit(1); });
  `
  const result = spawnSync(EXE, ['-e', code, serverDir], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    encoding: 'utf8',
    timeout: 15_000,
    windowsHide: true,
  })
  assert.equal(result.status, 0, `${result.stderr || result.stdout}`)
  const line = String(result.stdout || '').trim().split(/\r?\n/).pop() || '{}'
  const runtime = JSON.parse(line)
  assert.equal(runtime.sharpFormat, 'webp')
  assert.equal(runtime.width, 4)
  assert.equal(runtime.height, 3)
  assert.match(runtime.wasm, /sql-wasm\.wasm$/)
}

async function waitFor(check, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    if (await check().catch(() => false)) return
    if (Date.now() >= deadline) throw new Error(`等待超时（${timeoutMs}ms）`)
    await new Promise(resolveDelay => setTimeout(resolveDelay, 250))
  }
}

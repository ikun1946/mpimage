/**
 * 自由创作新工作台 UI 端到端测试（本地模拟上游，不消耗真实额度）：
 * 胶囊参数选择同步到原生 select 与生成请求、模型不支持透明背景时隐藏背景胶囊、
 * 风格胶囊打开新建弹窗并套用前缀、内联 AI 改写面板在输入框内展开、
 * 点击图片进入详情视图并从详情页重跑、批量入口已移除、深色模式正常。
 */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { deflateSync } from 'node:zlib'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const OUT_DIR = join(ROOT, 'release', 'studio-tests')
const CHROME = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
const PASSWORD = 'studio-test-123'
const MOCK_BASE_IMAGE = validPng(1600, 900)

const imageRequests = []
const mock = createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/v1/models') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({
      data: [
        { id: 'ai-studio/gemini-3-pro-image', kind: 'image', display_name: 'Nano Pro' },
        { id: 'codex/gpt-image-2', kind: 'image', display_name: 'Codex 纯图模型' },
      ],
    }))
    return
  }
  if (req.method === 'POST' && req.url === '/v1/images/generations') {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = JSON.parse(raw || '{}')
    imageRequests.push(body)
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ data: [{ b64_json: MOCK_BASE_IMAGE.toString('base64') }], model: body.model }))
    return
  }
  if (req.method === 'POST' && req.url === '/v1/chat/completions') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({
      choices: [{ message: { role: 'assistant', content: '雨后清晨的草原公路，空气通透，柔和侧逆光，广角低机位' } }],
      model: 'mock-text',
    }))
    return
  }
  res.writeHead(404).end()
})
await new Promise(r => mock.listen(0, '127.0.0.1', r))
const mockBase = `http://127.0.0.1:${mock.address().port}`

const runDir = join(OUT_DIR, `ui-${Date.now()}`)
const dataDir = join(runDir, 'data')
await mkdir(dataDir, { recursive: true })
const port = await freePort()
const app = spawn(process.execPath, [join(ROOT, 'server', 'dist', 'main.js')], {
  cwd: ROOT,
  env: {
    ...process.env,
    HOST: '127.0.0.1',
    PORT: String(port),
    MAGPIE_BASE_URL: mockBase,
    MAGPIE_IMAGE_MODEL: 'ai-studio/gemini-3-pro-image',
    ADMIN_SETUP_KEY: 'studio-setup-key',
    USER_DATABASE_PATH: join(runDir, 'users.json'),
    USAGE_DATABASE_PATH: join(runDir, 'usage.json'),
    PROJECT_DATABASE_PATH: join(runDir, 'projects.json'),
    STORAGE_DIR: join(runDir, 'generated'),
    DATA_DIR: dataDir,
    LOG_DIR: join(runDir, 'logs'),
    STYLE_LIBRARY_PATH: join(runDir, 'styles'),
    UPDATE_CHECK_DISABLED: '1',
    SESSION_SECRET: 'studio-ui',
    SHUTDOWN_TOKEN: 'shutdown',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let serverLog = ''
app.stdout.on('data', c => { serverLog += c })
app.stderr.on('data', c => { serverLog += c })

const base = `http://127.0.0.1:${port}`
let chrome
let ws
let nextId = 0
const pending = new Map()
const runtimeErrors = []

try {
  await waitFor(async () => (await fetch(`${base}/api/health`)).ok, 20_000)
  await fetch(`${base}/api/auth/setup`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ setupKey: 'studio-setup-key', username: 'admin', displayName: '测试管理员', password: PASSWORD }),
  })

  const profile = join(runDir, 'chrome-profile')
  await mkdir(profile, { recursive: true })
  chrome = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    `--user-data-dir=${profile}`, '--remote-debugging-port=0', 'about:blank',
  ], { stdio: 'ignore' })
  const devToolsPort = await waitForDevTools(profile)
  const target = await fetch(`http://127.0.0.1:${devToolsPort}/json/new?${encodeURIComponent('about:blank')}`, { method: 'PUT' }).then(r => r.json())
  ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise(r => ws.addEventListener('open', r, { once: true }))
  ws.addEventListener('message', ev => {
    const msg = JSON.parse(ev.data)
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg.error ? Promise.reject(new Error(msg.error.message)) : msg.result); pending.delete(msg.id); return }
    if (msg.method === 'Runtime.exceptionThrown') runtimeErrors.push(msg.params.exceptionDetails?.exception?.description || msg.params.exceptionDetails?.text)
  })
  await cdp('Runtime.enable')
  await cdp('Page.enable')
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1476, height: 860, deviceScaleFactor: 1, mobile: false })

  await cdp('Page.navigate', { url: `${base}/login.html` })
  await waitForPage(() => evalJs(`document.readyState === 'complete' && Boolean(document.querySelector('#username'))`))
  await evalJs(`document.querySelector('#username').value = 'admin'; document.querySelector('#password').value = ${JSON.stringify(PASSWORD)}; document.querySelector('#login-submit').click(); true`)
  await waitForPage(() => evalJs(`location.pathname === '/batch.html' && document.querySelectorAll('#free-model option').length >= 1`), 20_000)
  await new Promise(r => setTimeout(r, 800))

  // 1. 批量入口与批量 DOM 已移除
  const shell = await evalJs(`({
    modeSwitch: Boolean(document.querySelector('.mode-switch')),
    sideRail: Boolean(document.querySelector('.side-rail')),
    dropzone: Boolean(document.querySelector('#dropzone')),
    assetModal: Boolean(document.querySelector('#asset-modal')),
    activeTabFree: document.querySelector('#tab-free')?.getAttribute('aria-selected') === 'true',
  })`)
  assert.deepEqual(shell, { modeSwitch: false, sideRail: false, dropzone: false, assetModal: false, activeTabFree: true })

  await shot('01-studio-empty.png')

  // 2. 胶囊选模型、比例、清晰度、张数、背景
  await clickStudioModel('codex/gpt-image-2')
  await clickStudioPill('ratio')
  await evalJs(`document.querySelector('[data-set-ratio="16:9"]').click(); true`)
  // 切到 Gemini 测 2K 档位，再切回 Codex 测透明背景
  await clickStudioModel('ai-studio/gemini-3-pro-image')
  await clickStudioPill('res')
  await waitForPage(() => evalJs(`Boolean(document.querySelector('[data-set-res="2K"]'))`))
  await evalJs(`document.querySelector('[data-set-res="2K"]').click(); true`)
  await clickStudioModel('codex/gpt-image-2')
  await clickStudioPill('count')
  await evalJs(`document.querySelector('[data-set-count="2"]').click(); true`)
  await clickStudioPill('bg')
  await evalJs(`document.querySelector('[data-set-bg="transparent"]').click(); true`)
  assert.equal(await evalJs(`document.querySelector('#free-ratio').value`), '16:9')
  assert.equal(await evalJs(`document.querySelector('#free-image-count').value`), '2')

  // 3. 切到不支持背景的 Gemini 时背景胶囊隐藏，切回 Codex 再显示
  await clickStudioModel('ai-studio/gemini-3-pro-image')
  assert.equal(await evalJs(`Boolean(document.querySelector('[data-studio-pop="bg"]'))`), false)
  await clickStudioModel('codex/gpt-image-2')
  assert.equal(await evalJs(`Boolean(document.querySelector('[data-studio-pop="bg"]'))`), true)
  await clickStudioPill('bg')
  await evalJs(`document.querySelector('[data-set-bg="opaque"]').click(); true`)

  // 4. 风格弹窗：新建并选中
  await clickStudioPill('style')
  await evalJs(`document.querySelector('[data-new-style]').click(); true`)
  await waitForPage(() => evalJs(`document.querySelector('#free-style-modal').classList.contains('visible')`))
  await evalJs(`
    document.querySelector('#free-style-name').value = '清透 CG';
    document.querySelector('#free-style-desc').value = '清透写实 CG 光影，干净色彩';
    document.querySelector('#free-style-form').requestSubmit();
    true
  `)
  await waitForPage(() => evalJs(`!document.querySelector('#free-style-modal').classList.contains('visible')`))
  assert.equal(await evalJs(`document.querySelector('#free-style').value !== ''`), true)

  // 5. 输入提示词并生成 2 张
  await evalJs(`
    const input = document.querySelector('#free-prompt');
    input.value = '傍晚的草原公路，电影感光线';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    true
  `)
  await shot('02-studio-filled.png')
  await evalJs(`document.querySelector('#free-form').requestSubmit(); true`)
  await waitForPage(() => evalJs(`document.querySelectorAll('#studio-grid .studio-card[data-studio-url]').length >= 2`), 20_000)
  assert.ok(imageRequests.length >= 1)
  assert.match(imageRequests.at(-1).prompt, /【风格指令｜最高优先级】/)
  assert.match(imageRequests.at(-1).prompt, /傍晚的草原公路/)
  assert.match(imageRequests.at(-1).prompt, /画面比例 16:9/)

  // 6. 内联 AI 改写面板在输入框内展开
  await evalJs(`document.querySelector('[data-studio-action="revise"]').click(); true`)
  const reviseState = await evalJs(`({
    hidden: document.querySelector('#free-revise').hidden,
    insideComposer: Boolean(document.querySelector('#free-revise').closest('#free-prompt-shell')),
  })`)
  assert.equal(reviseState.insideComposer, true)
  if (!reviseState.hidden) {
    await shot('03-studio-revise.png')
    await evalJs(`document.querySelector('#free-revise-close').click(); true`)
  }

  // 7. 点击网格进入详情视图，详情页重跑生效
  await evalJs(`document.querySelector('#studio-grid .studio-card[data-studio-url]').click(); true`)
  await waitForPage(() => evalJs(`!document.querySelector('#studio-detail').hidden`))
  assert.equal(await evalJs(`document.querySelectorAll('#studio-detail-strip .studio-strip-thumb').length >= 2`), true)
  await shot('04-studio-detail.png')
  const beforeReqCount = imageRequests.length
  await evalJs(`document.querySelector('#studio-action-rerun').click(); true`)
  await waitForPage(async () => imageRequests.length > beforeReqCount && await evalJs(`!document.querySelector('#free-submit').disabled`), 20_000)
  assert.equal(await evalJs(`document.querySelector('#studio-detail').hidden`), true)
  await new Promise(r => setTimeout(r, 500))
  await shot('05-studio-grid-filled.png')

  // 8. 深色模式切换
  await evalJs(`document.querySelector('#studio-theme-toggle').click(); true`)
  await new Promise(r => setTimeout(r, 200))
  assert.equal(await evalJs(`document.documentElement.dataset.theme`), 'dark')
  await shot('06-studio-dark.png')

  assert.deepEqual(runtimeErrors, [], '页面不应有未捕获异常：' + runtimeErrors.join(' | '))
  console.log('✓ 批量入口、资产弹窗、导入与侧边栏已移除')
  console.log('✓ 参数胶囊驱动真实 select、生成请求携带比例/张数与风格前缀')
  console.log('✓ 模型背景能力联动显隐正常，自由创作风格新建与套用正常')
  console.log('✓ 内联 AI 改写面板挂载于新输入框内')
  console.log('✓ 点击图片进入详情视图，详情页重跑与深色主题正常')
  console.log(`测试截图与产物：${runDir}`)
} finally {
  try { await fetch(`${base}/api/shutdown`, { method: 'POST', headers: { 'x-shutdown-token': 'shutdown' } }) } catch {}
  try { ws?.close() } catch {}
  setTimeout(() => {
    if (chrome && !chrome.killed) chrome.kill()
    if (!app.killed) app.kill()
  }, 400).unref()
  mock.close()
}

async function clickStudioPill(key) {
  await waitForPage(() => evalJs(`Boolean(document.querySelector('[data-studio-pop="${key}"]'))`), 4000)
  await evalJs(`document.querySelector('[data-studio-pop="${key}"]').click(); true`)
  await new Promise(r => setTimeout(r, 80))
}
async function clickStudioModel(id) {
  await clickStudioPill('model')
  await evalJs(`document.querySelector('[data-set-model="${id}"]').click(); true`)
  await new Promise(r => setTimeout(r, 120))
}
async function shot(name) {
  const data = await cdp('Page.captureScreenshot', { format: 'png' })
  await writeFile(join(runDir, name), Buffer.from(data.data, 'base64'))
}
async function evalJs(expression) {
  const res = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text)
  return res.result?.value
}
function cdp(method, params = {}) {
  const id = ++nextId
  return new Promise(resolvePromise => {
    pending.set(id, resolvePromise)
    ws.send(JSON.stringify({ id, method, params }))
  })
}
async function waitForPage(check, timeoutMs = 12_000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try { if (await check()) return } catch {}
    await new Promise(r => setTimeout(r, 150))
  }
  throw new Error('页面等待超时')
}
async function waitFor(fn, timeoutMs = 20_000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (await fn().catch(() => false)) return
    await new Promise(r => setTimeout(r, 200))
  }
  throw new Error('服务启动超时：' + serverLog.slice(-600))
}
async function waitForDevTools(profile) {
  const file = join(profile, 'DevToolsActivePort')
  const start = Date.now()
  while (Date.now() - start < 15_000) {
    try {
      const [p] = (await readFile(file, 'utf8')).trim().split(/\r?\n/)
      if (Number(p)) return Number(p)
    } catch {}
    await new Promise(r => setTimeout(r, 100))
  }
  throw new Error('Chrome DevTools 启动超时')
}
async function freePort() {
  const srv = createServer()
  await new Promise(r => srv.listen(0, '127.0.0.1', r))
  const p = srv.address().port
  await new Promise(r => srv.close(r))
  return p
}
function validPng(width, height) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    return c >>> 0
  })
  const crc32 = buf => {
    let c = 0xffffffff
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8)
    return (c ^ 0xffffffff) >>> 0
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length)
    const td = Buffer.concat([Buffer.from(type), data])
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td))
    return Buffer.concat([len, td, crc])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8; ihdr[9] = 2
  const rowLen = 1 + width * 3
  const raw = Buffer.alloc(rowLen * height)
  for (let y = 0; y < height; y++) {
    raw[y * rowLen] = 0
    for (let x = 0; x < width; x++) {
      const o = y * rowLen + 1 + x * 3
      raw[o] = 90 + Math.floor((x / width) * 80)
      raw[o + 1] = 140 + Math.floor((y / height) * 70)
      raw[o + 2] = 110 + Math.floor((x / width) * 60)
    }
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

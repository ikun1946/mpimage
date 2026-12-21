import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { deflateSync } from 'node:zlib'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const OUT = join(ROOT, 'release', 'gallery-tests', `ui-${Date.now()}`)
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
const PASSWORD = 'gallery-ui-test'
const IMAGE = pngBuffer(64, 36)
await mkdir(OUT, { recursive: true })

const mock = createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/v1/models') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ data: [] }))
    return
  }
  res.writeHead(404).end()
})
await new Promise(listen => mock.listen(0, '127.0.0.1', listen))
const mockBase = `http://127.0.0.1:${mock.address().port}`

const storageDir = join(OUT, 'generated')
await mkdir(join(storageDir, '场景'), { recursive: true })
await mkdir(join(OUT, 'data'), { recursive: true })
await writeFile(join(storageDir, '场景', '画廊测试图-64x36.png'), IMAGE)
await writeFile(join(OUT, 'usage.json'), JSON.stringify({
  entries: [{
    id: 'gallery-ui-usage',
    userId: '',
    username: 'admin',
    displayName: '测试管理员',
    source: 'free',
    category: '场景',
    name: '画廊测试图',
    ratio: '16:9',
    resolution: 'auto',
    model: 'gallery-ui-model',
    width: 64,
    height: 36,
    bytes: IMAGE.length,
    prompt: '画廊页面测试提示词，湖泊与远山，清晨薄雾',
    durationMs: 1200,
    relativePath: '场景/画廊测试图-64x36.png',
    tokensInput: 20,
    tokensOutput: 10,
    tokensSource: 'estimated',
    createdAt: new Date().toISOString(),
  }],
}, null, 2))

const port = await freePort()
const app = spawn(process.execPath, [join(ROOT, 'server', 'dist', 'main.js')], {
  cwd: ROOT,
  env: {
    ...process.env,
    HOST: '127.0.0.1',
    PORT: String(port),
    MAGPIE_BASE_URL: mockBase,
    ADMIN_SETUP_KEY: 'gallery-ui-setup',
    USER_DATABASE_PATH: join(OUT, 'users.json'),
    USAGE_DATABASE_PATH: join(OUT, 'usage.json'),
    PROJECT_DATABASE_PATH: join(OUT, 'projects.json'),
    STORAGE_DIR: storageDir,
    DATA_DIR: join(OUT, 'data'),
    LOG_DIR: join(OUT, 'logs'),
    STYLE_LIBRARY_PATH: join(OUT, 'styles'),
    UPDATE_CHECK_DISABLED: '1',
    SESSION_SECRET: 'gallery-ui-probe',
    SHUTDOWN_TOKEN: 'shutdown',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let serverOutput = ''
app.stdout.on('data', chunk => { serverOutput += chunk })
app.stderr.on('data', chunk => { serverOutput += chunk })
const base = `http://127.0.0.1:${port}`

let chrome
let ws
let nextId = 0
const pending = new Map()
const consoleErrors = []

try {
  await waitFor(async () => (await fetch(`${base}/api/health`)).ok, 20_000, () => serverOutput)
  await fetch(`${base}/api/auth/setup`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      setupKey: 'gallery-ui-setup',
      username: 'admin',
      displayName: '测试管理员',
      password: PASSWORD,
    }),
  })
  await waitFor(async () => {
    const status = await fetch(`${base}/api/gallery/status`, {
      headers: { cookie: await loginCookie() },
    }).then(response => response.json())
    return status.stats?.total >= 1 && !status.indexer?.running
  }, 15_000, () => serverOutput)

  const profile = join(OUT, 'chrome-profile')
  await mkdir(profile, { recursive: true })
  chrome = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    `--user-data-dir=${profile}`, '--remote-debugging-port=0', 'about:blank',
  ], { stdio: 'ignore' })
  const devPort = await waitForDevTools(profile)
  const target = await fetch(`http://127.0.0.1:${devPort}/json/new?${encodeURIComponent('about:blank')}`, {
    method: 'PUT',
  }).then(response => response.json())
  ws = await connectCdp(target.webSocketDebuggerUrl)
  await cdp('Page.enable')
  await cdp('Runtime.enable')
  await cdp('Log.enable')
  ws.addEventListener('message', event => {
    const message = JSON.parse(String(event.data))
    if (message.method === 'Runtime.exceptionThrown') {
      consoleErrors.push(message.params?.exceptionDetails?.text || '页面脚本异常')
    }
  })
  await cdp('Emulation.setDeviceMetricsOverride', {
    width: 1280,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  })
  await cdp('Page.navigate', { url: `${base}/login.html` })
  await waitForPage(() => evalJs(`document.readyState === 'complete' && Boolean(document.querySelector('#username'))`))
  await evalJs(`fetch('/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ username: 'admin', password: ${JSON.stringify(PASSWORD)} }),
  }).then(response => response.status)`)
  await cdp('Page.navigate', { url: `${base}/gallery.html` })
  await waitForPage(() => evalJs(`document.readyState === 'complete' && document.querySelectorAll('.gallery-card').length === 1`))

  const shell = await evalJs(`(() => ({
    title: document.querySelector('#gallery-title')?.textContent,
    total: document.querySelector('#gallery-total')?.textContent,
    cards: document.querySelectorAll('.gallery-card').length,
    categoryText: document.querySelector('#gallery-categories')?.textContent || '',
    overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
    hasHorizontalOverflow: document.documentElement.scrollWidth - window.innerWidth,
    toTopHidden: document.querySelector('#gallery-to-top').hidden,
  }))()`)
  assert.equal(shell.title, '生成画廊')
  assert.equal(shell.total, '1')
  assert.equal(shell.cards, 1)
  assert.match(shell.categoryText, /场景环境/)
  assert.equal(shell.overflow, false)
  assert.equal(shell.toTopHidden, true)

  await evalJs(`document.querySelector('.gallery-card').click(); true`)
  await waitForPage(() => evalJs(`!document.querySelector('#gallery-modal').hidden`))
  await waitForPage(() => evalJs(`document.querySelector('#gallery-modal-image').complete && document.querySelector('#gallery-modal-image').naturalWidth === 64`))
  const detail = await evalJs(`(() => ({
    title: document.querySelector('#gallery-modal-title').textContent,
    prompt: document.querySelector('#gallery-modal-prompt').textContent,
    category: document.querySelector('#gallery-modal-category').textContent,
    copyDisabled: document.querySelector('#gallery-copy-prompt').disabled,
    download: document.querySelector('#gallery-download').getAttribute('href'),
    modalColumns: getComputedStyle(document.querySelector('.gallery-modal-panel')).gridTemplateColumns,
    thumbSrc: document.querySelector('.gallery-card img').getAttribute('src'),
    imageSrc: document.querySelector('#gallery-modal-image').getAttribute('src'),
    toTopHidden: document.querySelector('#gallery-to-top').hidden,
  }))()`)
  assert.equal(detail.title, '画廊测试图')
  assert.match(detail.prompt, /画廊页面测试提示词/)
  assert.equal(detail.category, '未分类')
  assert.equal(detail.copyDisabled, false)
  assert.match(detail.download, /\/api\/gallery\/images\/.+\/download$/)
  assert.match(detail.thumbSrc, /\/thumbnail\?size=320$/)
  assert.match(detail.imageSrc, /\/file$/)
  assert.equal(detail.toTopHidden, true)
  await screenshot('gallery-detail')

  const download = await evalJs(`fetch(document.querySelector('#gallery-download').href).then(async response => ({
    status: response.status,
    disposition: response.headers.get('content-disposition'),
    length: (await response.arrayBuffer()).byteLength,
  }))`)
  assert.equal(download.status, 200)
  assert.match(download.disposition || '', /^attachment;/)
  assert.equal(download.length, IMAGE.length)

  await evalJs(`document.querySelector('#gallery-modal-close').click(); true`)
  await waitForPage(() => evalJs(`document.querySelector('#gallery-modal').hidden`))
  await screenshot('gallery-desktop')

  await evalJs(`(() => {
    document.body.style.paddingBottom = '1800px'
    window.scrollTo(0, 1200)
    return true
  })()`)
  await waitForPage(() => evalJs(`!document.querySelector('#gallery-to-top').hidden`))
  const toTop = await evalJs(`(() => {
    const button = document.querySelector('#gallery-to-top')
    const rect = button.getBoundingClientRect()
    return {
      tag: button.tagName,
      label: button.getAttribute('aria-label'),
      text: button.textContent.trim(),
      right: document.documentElement.clientWidth - rect.right,
      bottom: innerHeight - rect.bottom,
      visible: !button.hidden,
    }
  })()`)
  assert.equal(toTop.tag, 'BUTTON')
  assert.equal(toTop.label, '回到顶部')
  assert.equal(toTop.text, '顶部')
  assert.ok(toTop.right >= 14 && toTop.right <= 24, `按钮右侧距离异常：${JSON.stringify(toTop)}`)
  assert.ok(toTop.bottom >= 18 && toTop.bottom <= 24, `按钮底部距离异常：${JSON.stringify(toTop)}`)
  await screenshot('gallery-to-top')
  await evalJs(`document.querySelector('#gallery-to-top').click(); true`)
  await waitForPage(() => evalJs(`window.scrollY <= 1 && document.querySelector('#gallery-to-top').hidden`))
  await evalJs(`document.body.style.paddingBottom = ''; window.scrollTo(0, 0); true`)

  await evalJs(`(() => {
    const input = document.querySelector('#gallery-search')
    input.value = '完全不存在的关键词'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    return true
  })()`)
  await waitForPage(() => evalJs(`document.querySelector('#gallery-empty') && !document.querySelector('#gallery-empty').hidden`))
  await evalJs(`(() => {
    const input = document.querySelector('#gallery-search')
    input.value = '画廊'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    return true
  })()`)
  await waitForPage(() => evalJs(`document.querySelectorAll('.gallery-card').length === 1`))

  await cdp('Emulation.setDeviceMetricsOverride', {
    width: 390,
    height: 844,
    deviceScaleFactor: 1,
    mobile: true,
  })
  await sleep(200)
  const mobile = await evalJs(`(() => ({
    overflow: document.documentElement.scrollWidth - window.innerWidth,
    bodyOverflow: document.body.scrollWidth - window.innerWidth,
    gridColumns: getComputedStyle(document.querySelector('.gallery-grid')).gridTemplateColumns,
  }))()`)
  assert.ok(mobile.overflow <= 1, `移动端横向溢出 ${mobile.overflow}`)
  assert.ok(mobile.bodyOverflow <= 1, `移动端 body 横向溢出 ${mobile.bodyOverflow}`)
  await screenshot('gallery-mobile')
  await evalJs(`(() => {
    document.body.style.paddingBottom = '1200px'
    window.scrollTo(0, 900)
    return true
  })()`)
  await waitForPage(() => evalJs(`!document.querySelector('#gallery-to-top').hidden`))
  const mobileToTop = await evalJs(`(() => {
    const button = document.querySelector('#gallery-to-top')
    const rect = button.getBoundingClientRect()
    return {
      right: document.documentElement.clientWidth - rect.right,
      bottom: innerHeight - rect.bottom,
      left: rect.left,
      top: rect.top,
    }
  })()`)
  assert.ok(mobileToTop.right >= 13 && mobileToTop.right <= 15, JSON.stringify(mobileToTop))
  assert.ok(mobileToTop.bottom >= 17 && mobileToTop.bottom <= 19, JSON.stringify(mobileToTop))
  assert.ok(mobileToTop.left >= 0 && mobileToTop.top >= 0)
  await evalJs(`document.querySelector('#gallery-to-top').click(); true`)
  await waitForPage(() => evalJs(`window.scrollY <= 1 && document.querySelector('#gallery-to-top').hidden`))
  await evalJs(`document.body.style.paddingBottom = ''; true`)
  await evalJs(`document.querySelector('.gallery-card').click(); true`)
  await waitForPage(() => evalJs(`!document.querySelector('#gallery-modal').hidden`))
  const mobileModal = await evalJs(`(() => {
    const panel = document.querySelector('.gallery-modal-panel')
    const rect = panel.getBoundingClientRect()
    return {
      width: rect.width,
      height: rect.height,
      viewport: innerWidth,
      columns: getComputedStyle(panel).gridTemplateColumns,
    }
  })()`)
  assert.ok(Math.abs(mobileModal.width - mobileModal.viewport) <= 1)
  await screenshot('gallery-mobile-detail')
  assert.equal(consoleErrors.length, 0, consoleErrors.join('\n'))

  console.log('✓ 画廊页面：分类、总数、卡片和搜索空态正常')
  console.log('✓ 图片详情：原图、提示词、分类、下载与原文件字节一致')
  console.log('✓ 缩略图：卡片使用独立缩略图地址')
  console.log('✓ 回到顶部：滚动后显示，点击平滑回到页首并自动隐藏')
  console.log('✓ 响应式：390px 下无横向溢出，详情使用单列布局')
  console.log(`界面截图：${OUT}`)
} finally {
  try {
    await fetch(`${base}/api/shutdown`, { method: 'POST', headers: { 'x-shutdown-token': 'shutdown' } })
  } catch {}
  try { ws?.close() } catch {}
  setTimeout(() => {
    if (chrome && !chrome.killed) chrome.kill()
    if (!app.killed) app.kill()
  }, 500).unref()
  mock.close()
}

async function loginCookie() {
  const response = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: PASSWORD }),
  })
  return (response.headers.get('set-cookie') || '').split(';')[0]
}

function pngBuffer(width, height) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  const chunk = (type, data) => {
    const length = Buffer.alloc(4)
    length.writeUInt32BE(data.length, 0)
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(crc32(body), 0)
    return Buffer.concat([length, body, crc])
  }
  const idat = deflateSync(Buffer.alloc(1 + width * 3, 0))
  return Buffer.concat([signature, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))])
}

function crc32(buffer) {
  let crc = 0xffffffff
  for (const byte of buffer) {
    crc ^= byte
    for (let index = 0; index < 8; index += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1))
    }
  }
  return (crc ^ 0xffffffff) >>> 0
}

async function screenshot(label) {
  const result = await cdp('Page.captureScreenshot', { format: 'png' })
  await writeFile(join(OUT, `${label}.png`), Buffer.from(result.data, 'base64'))
}

async function evalJs(expression) {
  const result = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text || '页面脚本执行失败')
  return result.result?.value
}

async function cdp(method, params = {}) {
  const id = ++nextId
  const promise = new Promise((resolve, reject) => pending.set(id, { resolve, reject }))
  ws.send(JSON.stringify({ id, method, params }))
  return promise
}

async function connectCdp(url) {
  const socket = new WebSocket(url)
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject })
  socket.onmessage = event => {
    const message = JSON.parse(String(event.data))
    if (!message.id) return
    const entry = pending.get(message.id)
    if (!entry) return
    pending.delete(message.id)
    if (message.error) entry.reject(new Error(message.error.message))
    else entry.resolve(message.result)
  }
  return socket
}

async function waitForPage(check, timeoutMs = 10_000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (await check().catch(() => false)) return
    await sleep(100)
  }
  throw new Error('页面等待超时')
}

async function waitForDevTools(profile) {
  const file = join(profile, 'DevToolsActivePort')
  const started = Date.now()
  while (Date.now() - started < 15_000) {
    try {
      const [port] = (await readFile(file, 'utf8')).trim().split(/\r?\n/)
      if (port) return Number(port)
    } catch {}
    await sleep(150)
  }
  throw new Error('Chrome DevTools 没有启动')
}

async function waitFor(check, timeoutMs, output) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try { if (await check()) return } catch {}
    await sleep(250)
  }
  throw new Error(`等待服务启动超时\n${output()}`)
}

async function freePort() {
  const server = createServer()
  await new Promise(listen => server.listen(0, '127.0.0.1', listen))
  const port = server.address().port
  await new Promise(done => server.close(done))
  return port
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

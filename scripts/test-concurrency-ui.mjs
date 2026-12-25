import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { join } from 'node:path'

const ROOT = process.cwd()
const OUT = join(ROOT, 'outputs', 'studio-screenshots')
await mkdir(OUT, { recursive: true })
import { deflateSync } from 'node:zlib'
const pool = Array.from({ length: 6 }, (_, i) => makeColorPng(1600, 900, [70 + i * 22, 140, 110]).toString('base64'))

function makeColorPng(width, height, [r0, g0, b0]) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
  const crc32 = buf => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length)
    const td = Buffer.concat([Buffer.from(type), data])
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td))
    return Buffer.concat([len, td, crc])
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2
  const rowLen = 1 + width * 3
  const raw = Buffer.alloc(rowLen * height)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const o = y * rowLen + 1 + x * 3
      raw[o] = (r0 + Math.floor(x / width * 60)) & 255
      raw[o + 1] = (g0 + Math.floor(y / height * 70)) & 255
      raw[o + 2] = (b0 + Math.floor(x / width * 50)) & 255
    }
  }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

const reqs = []
const mock = createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/v1/models') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ data: [{ id: 'ai-studio/gemini-3-pro-image', kind: 'image', display_name: 'Nano Banana Pro' }] }))
    return
  }
  if (req.method === 'POST' && req.url === '/v1/images/generations') {
    let raw = ''; for await (const c of req) raw += c
    const body = JSON.parse(raw || '{}')
    reqs.push({ at: Date.now(), body })
    const prompt = String(body.prompt || '')
    const delay = prompt.includes('SLOW_A') ? 8000 : prompt.includes('FAST_B') ? 3000 : 3500
    await new Promise(r => setTimeout(r, delay))
    const count = Number(body.n || 1)
    const data = Array.from({ length: count }, (_, i) => ({ b64_json: pool[(reqs.length + i) % pool.length] }))
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ data, model: body.model }))
    return
  }
  res.writeHead(404).end()
})
await new Promise(r => mock.listen(0, r))
const runDir = join(OUT, `_conc-${Date.now()}`)
const port = await new Promise(r => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)) }) })
const app = spawn(process.execPath, [join(ROOT, 'server', 'dist', 'main.js')], {
  cwd: ROOT,
  env: {
    ...process.env, HOST: '127.0.0.1', PORT: String(port),
    MAGPIE_BASE_URL: `http://127.0.0.1:${mock.address().port}`,
    MAGPIE_IMAGE_MODEL: 'ai-studio/gemini-3-pro-image', IMAGE_CONCURRENCY: '10', ADMIN_SETUP_KEY: 'k1',
    USER_DATABASE_PATH: join(runDir, 'users.json'), USAGE_DATABASE_PATH: join(runDir, 'usage.json'),
    PROJECT_DATABASE_PATH: join(runDir, 'projects.json'), STORAGE_DIR: join(runDir, 'generated'),
    DATA_DIR: join(runDir, 'data'), LOG_DIR: join(runDir, 'logs'), STYLE_LIBRARY_PATH: join(runDir, 'styles'),
    UPDATE_CHECK_DISABLED: '1', SESSION_SECRET: 'show', SHUTDOWN_TOKEN: 'shutdown',
  },
  stdio: 'ignore',
})
const base = `http://127.0.0.1:${port}`
for (let i = 0; i < 50; i++) { if (await fetch(`${base}/api/health`).then(r => r.ok).catch(() => false)) break; await new Promise(r => setTimeout(r, 200)) }
await fetch(`${base}/api/auth/setup`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ setupKey: 'k1', username: 'admin', displayName: '创作人', password: 'studio-test-123456' }) })

const chrome = spawn('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', [
  '--headless=new', '--disable-gpu', '--no-first-run', `--user-data-dir=${join(runDir, 'chrome')}`, '--remote-debugging-port=0', 'about:blank',
], { stdio: 'ignore' })
let devPort = 0
for (let i = 0; i < 100; i++) {
  try { const [p] = (await readFile(join(runDir, 'chrome', 'DevToolsActivePort'), 'utf8')).trim().split(/\r?\n/); if (Number(p)) { devPort = Number(p); break } } catch {}
  await new Promise(r => setTimeout(r, 100))
}
const target = await fetch(`http://127.0.0.1:${devPort}/json/new?about%3Ablank`, { method: 'PUT' }).then(r => r.json())
const ws = new WebSocket(target.webSocketDebuggerUrl)
await new Promise(r => ws.addEventListener('open', r, { once: true }))
let id = 0; const pending = new Map()
ws.addEventListener('message', ev => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result); pending.delete(m.id) } })
const cdp = (method, params = {}) => new Promise(r => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })) })
const evalJs = async e => (await cdp('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true })).result?.value
await cdp('Page.enable'); await cdp('Runtime.enable')
await cdp('Emulation.setDeviceMetricsOverride', { width: 1476, height: 900, deviceScaleFactor: 1, mobile: false })
await cdp('Page.navigate', { url: `${base}/login.html` })
await new Promise(r => setTimeout(r, 1500))
await evalJs(`fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'studio-test-123456' }) }).then(() => { location.href = '/batch.html'; })`)
for (let i = 0; i < 40; i++) { await new Promise(r => setTimeout(r, 200)); if (await evalJs(`location.pathname === '/batch.html' && Boolean(document.querySelector('#free-model'))`)) break }
await new Promise(r => setTimeout(r, 1200))

async function submitBatch(text, count, ratio) {
  await evalJs(`(() => {
    const r = document.querySelector('#free-ratio'); r.value = ${JSON.stringify(ratio)}; r.dispatchEvent(new Event('change', { bubbles: true }));
    const c = document.querySelector('#free-image-count'); c.value = ${JSON.stringify(String(count))}; c.dispatchEvent(new Event('change', { bubbles: true }));
    const p = document.querySelector('#free-prompt'); p.value = ${JSON.stringify(text)}; p.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('#free-form').requestSubmit();
    return true;
  })()`)
}

// 第一批：3 张 16:9 慢任务（8 秒）
await submitBatch('SLOW_A 夕阳下的草原公路，暖金光束', 3, '16:9')
await new Promise(r => setTimeout(r, 900))
const afterFirst = await evalJs(`({
  promptVal: document.querySelector('#free-prompt').value,
  promptDisabled: document.querySelector('#free-prompt').disabled,
  submitDisabled: document.querySelector('#free-submit').disabled,
})`)
assert.equal(afterFirst.promptDisabled, false)
assert.equal(afterFirst.submitDisabled, false)
assert.match(afterFirst.promptVal, /SLOW_A/)

// 第二批：2 张 1:1 快任务（3 秒）→ 2 张横向铺开
await submitBatch('FAST_B 正方形蓝天白云草地构图', 2, '1:1')
await new Promise(r => setTimeout(r, 1200))
const midState = await evalJs(`({
  generatingCards: document.querySelectorAll('#studio-grid .studio-slot-generating').length,
  animsMounted: document.querySelectorAll('#studio-grid .studio-card > .gen-anim').length,
  status: document.querySelector('#free-status').textContent,
})`)
console.log('MID STATE:', JSON.stringify(midState))
assert.equal(midState.generatingCards, 5)
assert.equal(midState.animsMounted, 5)
assert.equal(reqs.length, 5) // 3 + 2 拆成 5 个独立单张请求并发发出

const shot1 = await cdp('Page.captureScreenshot', { format: 'png' })
await writeFile(join(OUT, '09-并发生图-两批同时绘制中.png'), Buffer.from(shot1.data, 'base64'))

// 第三批 1 张 3:4 不同提示词
await submitBatch('THIRD_C 竖构图角色海报', 1, '3:4')
await new Promise(r => setTimeout(r, 1000))
assert.equal(await evalJs(`document.querySelectorAll('#studio-grid .studio-slot-generating').length`), 6)
const shot2 = await cdp('Page.captureScreenshot', { format: 'png' })
await writeFile(join(OUT, '10-并发生图-三批同时绘制中.png'), Buffer.from(shot2.data, 'base64'))

// 等全部完成
for (let i = 0; i < 80; i++) {
  await new Promise(r => setTimeout(r, 300))
  if (await evalJs(`document.querySelectorAll('#studio-grid .studio-slot-generating').length === 0`)) break
}
await new Promise(r => setTimeout(r, 1200))
const finalState = await evalJs(`({
  imgs: document.querySelectorAll('#studio-grid .studio-card img').length,
  slots: document.querySelectorAll('#studio-grid .studio-slot-generating').length,
})`)
console.log('FINAL STATE:', JSON.stringify(finalState), 'total upstream requests:', reqs.length)
assert.equal(finalState.slots, 0)
assert.ok(finalState.imgs >= 6)
const shot3 = await cdp('Page.captureScreenshot', { format: 'png' })
await writeFile(join(OUT, '11-并发生图-完成横向铺开.png'), Buffer.from(shot3.data, 'base64'))

  console.log('✓ 点击生图不锁输入框与发送键，提示词不被清空')
  console.log('✓ 多批不同提示词、不同画幅同时并发生成，每张卡片独立动画')
  console.log('✓ 选几张就横向铺开几张，全部完成后归入作品网格')
ws.close(); chrome.kill()
try { await fetch(`${base}/api/shutdown`, { method: 'POST', headers: { 'x-shutdown-token': 'shutdown' } }) } catch {}
app.kill(); mock.close(); process.exit(0)

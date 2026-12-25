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
  if (req.method === 'POST' && (req.url === '/v1/images/generations' || req.url === '/v1/images/edits')) {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const buf = Buffer.concat(chunks)
    let body = {}
    let refCount = 0
    if (req.url === '/v1/images/edits') {
      refCount = (buf.toString('latin1').match(/name="image"/g) || []).length
      const promptMatch = /name="prompt"\r\n\r\n([\s\S]*?)\r\n--/.exec(buf.toString('utf8'))
      body = { prompt: promptMatch?.[1] || '' }
    } else {
      body = JSON.parse(buf.toString('utf8') || '{}')
    }
    imageRequests.push({ ...body, refCount })
    const delay = body.prompt?.includes('DELAY_AUDIT') ? 1200 : 0
    if (delay) await new Promise(r => setTimeout(r, delay))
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

  // 8. 详情页重跑：不覆盖输入框草稿、不重复拼接旧风格前缀
  await waitForPage(() => evalJs(`Boolean(document.querySelector('.studio-card[data-studio-url]'))`))
  await evalJs(`(() => {
    const input = document.querySelector('#free-prompt')
    input.value = '用户未发送的草稿内容'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    document.querySelector('.studio-card[data-studio-url]').click()
  })()`)
  await waitForPage(() => evalJs(`!document.querySelector('#studio-detail').hidden`))
  const beforeDraftRerun = imageRequests.length
  await evalJs(`document.querySelector('#studio-action-rerun').click(); true`)
  await waitForPage(async () => imageRequests.length > beforeDraftRerun)
  const draftAfterRerun = await evalJs(`document.querySelector('#free-prompt').value`)
  assert.equal(draftAfterRerun, '用户未发送的草稿内容', '详情页重跑不应改写输入框草稿')
  const lastRerunPrompt = imageRequests.at(-1).prompt || ''
  assert.ok(lastRerunPrompt.split('【风格指令｜最高优先级】').length <= 2, '详情页重跑不应叠加两层风格前缀')
  await waitForPage(() => evalJs(`!document.querySelector('.studio-slot-generating')`), 15_000)

  // 9. 参考图弹窗：层级高于顶栏、缩放 1.25 不越界、弹窗内收藏/切参数不空白
  await evalJs(`document.documentElement.style.setProperty('--ui-zoom', '1.25'); document.querySelector('[data-studio-pop="ref"]').click(); true`)
  await new Promise(r => setTimeout(r, 250))
  const refPopLayout = await evalJs(`(() => {
    const pop = document.querySelector('.studio-ref-popover')
    const modal = document.querySelector('.studio-ref-modal')
    const topbar = document.querySelector('.studio-topbar')
    const rect = pop.getBoundingClientRect()
    return {
      open: Boolean(pop),
      items: pop.querySelectorAll('[data-ref-lib-url]').length,
      bottomFits: rect.bottom <= window.innerHeight - 4,
      modalHeightFits: modal.getBoundingClientRect().height <= window.innerHeight,
      toolbarZ: Number(getComputedStyle(document.querySelector('.studio-toolbar')).zIndex),
      topbarZ: Number(getComputedStyle(topbar).zIndex),
    }
  })()`)
  assert.ok(refPopLayout.open && refPopLayout.items > 0, '参考图弹窗应正常渲染图库')
  assert.ok(refPopLayout.bottomFits && refPopLayout.modalHeightFits, `1.25 倍缩放下参考图弹窗不能超出屏幕：${JSON.stringify(refPopLayout)}`)
  assert.ok(refPopLayout.toolbarZ > refPopLayout.topbarZ, '工具栏层级应高于顶栏')

  // 在弹窗内点收藏，弹窗不能变成空壳
  await evalJs(`document.querySelector('.studio-ref-like-btn').click(); true`)
  await new Promise(r => setTimeout(r, 100))
  assert.ok(await evalJs(`document.querySelectorAll('.studio-ref-popover [data-ref-lib-url]').length > 0`), '弹窗内点收藏后图库不能变空')

  // 弹窗开着时切换比例，弹窗保持展开且高度正常
  await evalJs(`document.querySelector('[data-studio-pop="ratio"]').click(); document.querySelector('[data-set-ratio="1:1"]').click(); true`)
  await new Promise(r => setTimeout(r, 100))
  assert.equal(await evalJs(`Boolean(document.querySelector('.studio-ref-popover'))`), false, '点其它胶囊应正常收起参考图弹窗')
  await evalJs(`document.querySelector('[data-studio-pop="ref"]').click(); true`)
  await new Promise(r => setTimeout(r, 150))
  await evalJs(`document.documentElement.style.setProperty('--ui-zoom', '1')`)

  // 10. 参考图 6 张上限、弹窗勾选真实生效
  await evalJs(`(async () => {
    const blobs = []
    for (let i = 0; i < 8; i++) {
      const canvas = document.createElement('canvas')
      canvas.width = 32; canvas.height = 32
      canvas.getContext('2d').fillStyle = 'rgb(' + (20 + i * 28) + ', ' + (40 + i * 10) + ', 120)'
      canvas.getContext('2d').fillRect(0, 0, 32, 32)
      blobs.push(await new Promise(r => canvas.toBlob(r, 'image/png')))
    }
    const dt = new DataTransfer()
    blobs.forEach((b, i) => dt.items.add(new File([b], 'ref-' + i + '.png', { type: 'image/png' })))
    const input = document.querySelector('#free-ref-file')
    input.files = dt.files
    input.dispatchEvent(new Event('change', { bubbles: true }))
    return true
  })()`)
  await waitForPage(() => evalJs(`document.querySelectorAll('.studio-ref-row').length >= 6`), 10_000)
  await new Promise(r => setTimeout(r, 600))
  assert.equal(await evalJs(`document.querySelectorAll('.studio-ref-row').length`), 6, '参考图最多只能有 6 张')

  // 取消勾选第 1 张，提交生图时不能带它的 path
  await evalJs(`document.querySelector('[data-ref-check]').click(); true`)
  await new Promise(r => setTimeout(r, 100))
  const reqBeforeChecked = imageRequests.length
  await evalJs(`(() => {
    const input = document.querySelector('#free-prompt')
    input.value = '参考图勾选测试'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    document.querySelector('#free-form').requestSubmit()
    return true
  })()`)
  await waitForPage(async () => imageRequests.length > reqBeforeChecked).catch(async err => {
    console.error('DEBUG status:', await evalJs(`JSON.stringify({ status: document.querySelector('#free-status')?.textContent, toast: document.querySelector('#toast')?.textContent, slots: document.querySelectorAll('.studio-slot-generating').length, prompt: document.querySelector('#free-prompt').value })`))
    console.error('DEBUG runtimeErrors:', runtimeErrors)
    throw err
  })
  assert.equal(imageRequests.at(-1).refCount, 5, '未勾选的参考图不应传给生图模型')
  await waitForPage(() => evalJs(`!document.querySelector('.studio-slot-generating')`), 15_000)

  // 11. 生成中仍可增删参考图、提交按钮始终可用
  await evalJs(`(() => {
    document.querySelector('#free-form').requestSubmit()
    return true
  })()`)
  await waitForPage(() => evalJs(`Boolean(document.querySelector('.studio-slot-generating'))`))
  const deleteDuringGen = await evalJs(`(() => {
    const before = document.querySelectorAll('.studio-ref-row').length
    document.querySelector('[data-ref-remove="0"]').click()
    return { before, after: document.querySelectorAll('.studio-ref-row').length, submitDisabled: document.querySelector('#free-submit').disabled }
  })()`)
  assert.ok(deleteDuringGen.after < deleteDuringGen.before, '生成中应允许删除参考图')
  assert.equal(deleteDuringGen.submitDisabled, false, '生成中发送按钮不应被禁用')
  await evalJs(`document.querySelector('[data-ref-clear-all]').click(); document.querySelector('[data-studio-pop="ref"]').click(); true`)
  await waitForPage(() => evalJs(`!document.querySelector('.studio-slot-generating')`), 15_000)

  // 12. 详情页里打开大图：ESC 只关大图不关详情，再按一次才关详情
  await evalJs(`document.querySelector('#free-prompt').value = ''; document.querySelector('.studio-card[data-studio-url]').click(); true`)
  await waitForPage(() => evalJs(`!document.querySelector('#studio-detail').hidden`))
  await evalJs(`document.querySelector('#studio-detail-preview').click(); true`)
  await waitForPage(() => evalJs(`document.querySelector('#lightbox').classList.contains('visible')`))
  await new Promise(r => setTimeout(r, 200))
  await evalJs(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true`)
  await new Promise(r => setTimeout(r, 400))
  assert.equal(await evalJs(`document.querySelector('#lightbox').classList.contains('visible')`), false, '第一次 ESC 应关闭大图')
  assert.equal(await evalJs(`document.querySelector('#studio-detail').hidden`), false, '关闭大图时详情页不能跟着关掉')
  await evalJs(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true`)
  await new Promise(r => setTimeout(r, 100))
  assert.equal(await evalJs(`document.querySelector('#studio-detail').hidden`), true, '第二次 ESC 应关闭详情页')

  // 12.5 长提示词输入框：旧快照 split 布局下粘贴 571 字与刷新恢复草稿，都必须撑高且滚轮不滚整页
  const longAuditPrompt = '严格以参考图为基础进行图生图编辑，16:9 横向宽屏正面平视视角，100%保留参考图的科幻全息面板外框轮廓、四角切角装甲边、顶部香槟金细线六边形标题槽、两侧金色菱形节点、顶部四芒星辉与三层金色倾斜轨道环，保留左侧独立竖区内的S形发光公路导航线条与三个同心圆波纹定位光点，保留右侧上下各三格的空槽位几何边框，不改变整体比例与分区位置。 优化材质为电影级3D国漫写实CG全息光屏质感：屏体更加轻薄半透明，内部呈深邃通透的冰蓝色微光渐变并带极细微的全息光晕与柔和边缘散光，外边框电光冰蓝高亮发光，四角与底边中心散发清冷光晕。 在右侧中央最大空白主任务区域内，以居左或居中偏上、视觉重心稳重醒目的方式，清晰渲染唯一一行锐利发光的冰白色现代无衬线中文黑体字：『今日任务：最低行驶里程100公里。』字体边缘干净无锯齿、带极轻微的冰蓝色外发光，字号大而清晰易读，完整单行或干净整齐的两行排布，标点准确无误。 严格禁令：除这一整行指定文字外，画面其余所有位置绝对禁止出现任何文字、数字、字母、符号或乱码——顶部金色六边形标题框、右侧上排3个倾斜空框、右侧下排3个长胶囊空框、左侧公路导航区全部保持纯净空白的半透明装饰状态，不添加按钮、进度条文字或图标说明。将面板外围原本的深灰色背景替换为完全纯净均一的纯黑色背景，画面无其他物体、无杂色、无水印、无边框裁切。'
  await evalJs(`(() => {
    const key = Object.keys(localStorage).find(k => k.startsWith('moying.assetStudio.v2.'))
    const prev = key ? JSON.parse(localStorage.getItem(key)) : { assets: [] }
    prev.freePrompt = ${JSON.stringify(longAuditPrompt)}
    prev.freeLayout = 'split'
    localStorage.setItem(key || 'moying.assetStudio.v2.test', JSON.stringify(prev))
    return true
  })()`)
  await cdp('Page.reload', { ignoreCache: true })
  await waitForPage(() => evalJs(`document.querySelector('#free-prompt')?.value.length === 571`), 15_000)
  await new Promise(r => setTimeout(r, 800))
  const longBoxAfterReload = await evalJs(`(() => {
    const t = document.querySelector('#free-prompt')
    return { layout: document.querySelector('.free-layout').dataset.layout, rectH: t.getBoundingClientRect().height, scrollH: t.scrollHeight, clientH: t.clientHeight, styleH: t.style.height }
  })()`)
  assert.ok(longBoxAfterReload.rectH >= 170, `刷新恢复 571 字提示词后输入框高度应明显撑开（应 ≥170px），实际: ${JSON.stringify(longBoxAfterReload)}`)
  assert.equal(longBoxAfterReload.layout, 'stack')
  await shot('05b-long-prompt-expanded.png')

  // 超长提示词（多段换行，超过 320px 上限）用 CDP 真实滚轮测试滚动链不穿透
  await evalJs(`(() => {
    const t = document.querySelector('#free-prompt')
    t.focus()
    t.value = ${JSON.stringify(longAuditPrompt + '\n\n' + longAuditPrompt + '\n\n' + longAuditPrompt)}
    t.dispatchEvent(new Event('input', { bubbles: true }))
    return true
  })()`)
  await new Promise(r => setTimeout(r, 200))
  const tallInfo = await evalJs(`(() => {
    const t = document.querySelector('#free-prompt')
    window.scrollTo(0, 0)
    t.scrollTop = 0
    const r = t.getBoundingClientRect()
    return { x: Math.round(r.left + 120), y: Math.round(r.top + 40), maxScroll: t.scrollHeight - t.clientHeight, clientH: t.clientHeight, winY: window.scrollY }
  })()`)
  assert.ok(tallInfo.clientH <= 320 && tallInfo.maxScroll > 100, `超长文本应封顶在 320px 并内部可滚，实际: ${JSON.stringify(tallInfo)}`)
  await cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: tallInfo.x, y: tallInfo.y, deltaX: 0, deltaY: 180 })
  await new Promise(r => setTimeout(r, 250))
  const wheelState = await evalJs(`({ textScroll: Math.round(document.querySelector('#free-prompt').scrollTop), winY: Math.round(window.scrollY) })`)
  assert.ok(wheelState.textScroll > 0, `滚轮应滚动输入框文本，实际: ${JSON.stringify(wheelState)} hit=${await evalJs(`document.elementFromPoint(${tallInfo.x}, ${tallInfo.y})?.outerHTML?.slice(0, 160)`) }`)
  assert.equal(wheelState.winY, Math.round(tallInfo.winY), '滚轮在输入框上滚动时页面不应跟着滚')
  await shot('05c-long-prompt-scrolled.png')

  // 13. 深色模式切换
  await evalJs(`(() => {
    const t = document.querySelector('#free-prompt')
    t.value = '傍晚的草原公路，电影感光线'
    t.dispatchEvent(new Event('input', { bubbles: true }))
    return true
  })()`)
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

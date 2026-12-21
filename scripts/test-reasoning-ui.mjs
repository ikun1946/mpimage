import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const OUT = join(ROOT, 'release', 'reasoning-tests', `ui-${Date.now()}`)
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
await mkdir(OUT, { recursive: true })

const profile = join(OUT, 'chrome-profile')
await mkdir(profile, { recursive: true })
const chrome = spawn(CHROME, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  '--allow-file-access-from-files',
  `--user-data-dir=${profile}`, '--remote-debugging-port=0', 'about:blank',
], { stdio: 'ignore' })

let ws
let nextId = 0
const pending = new Map()
const errors = []

try {
  const devPort = await waitForDevTools(profile)
  const target = await fetch(`http://127.0.0.1:${devPort}/json/new?${encodeURIComponent('about:blank')}`, {
    method: 'PUT',
  }).then(response => response.json())
  ws = await connectCdp(target.webSocketDebuggerUrl)
  await cdp('Page.enable')
  await cdp('Runtime.enable')
  ws.addEventListener('message', event => {
    const message = JSON.parse(String(event.data))
    if (message.method === 'Runtime.exceptionThrown') {
      errors.push(message.params?.exceptionDetails?.text || '页面脚本异常')
    }
  })
  await cdp('Page.addScriptToEvaluateOnNewDocument', { source: mockPanelBridge() })
  await cdp('Emulation.setDeviceMetricsOverride', {
    width: 1360,
    height: 1000,
    deviceScaleFactor: 1,
    mobile: false,
  })
  await cdp('Page.navigate', { url: pathToFileURL(join(ROOT, 'desktop', 'panel.html')).href })
  await waitForPage(() => evalJs(`document.readyState === 'complete' && document.querySelectorAll('#upstream-text-model option').length >= 4 && document.querySelector('#upstream-text-reasoning') && !document.querySelector('#upstream-text-reasoning').disabled`))

  const galleryModels = await options('gallery-classifier-model')
  assert.equal(galleryModels.values.includes('model-c'), false, '不支持图片输入的模型不应出现在画廊分类选项中')

  await selectValue('upstream-text-model', 'model-a')
  const textA = await options('upstream-text-reasoning')
  assert.deepEqual(textA.values, ['', 'low', 'high'])
  assert.equal(textA.disabled, false)
  assert.match(textA.labels[2], /高.*high/)

  await selectValue('upstream-text-model', 'model-b')
  const textB = await options('upstream-text-reasoning')
  assert.deepEqual(textB.values, ['', 'minimal', 'low', 'medium'])
  assert.equal(textB.selected, '', '切换模型后不保留模型不支持的思考等级')

  await selectValue('upstream-title-model', 'model-b')
  const titleB = await options('upstream-title-reasoning')
  assert.deepEqual(titleB.values, ['', 'minimal', 'low', 'medium'])
  await selectValue('upstream-title-reasoning', 'medium')
  assert.equal((await options('upstream-title-reasoning')).selected, 'medium')

  await selectValue('upstream-title-model', '')
  const titleFollow = await options('upstream-title-reasoning')
  assert.equal(titleFollow.disabled, true)
  assert.equal(titleFollow.values.length, 1)
  assert.match(titleFollow.labels[0], /跟随/)

  await selectValue('gallery-classifier-model', 'model-b')
  const galleryB = await options('gallery-classifier-reasoning')
  assert.deepEqual(galleryB.values, ['', 'minimal', 'low', 'medium'])
  await selectValue('gallery-classifier-model', 'model-a')
  const galleryA = await options('gallery-classifier-reasoning')
  assert.deepEqual(galleryA.values, ['', 'low', 'high'])

  await selectValue('gallery-classifier-model', '')
  const galleryAuto = await options('gallery-classifier-reasoning')
  assert.equal(galleryAuto.disabled, true)
  assert.equal(galleryAuto.values.length, 1)
  assert.equal(errors.length, 0, errors.join('\n'))
  await evalJs(`document.querySelector('button[data-page="upstream"]')?.click()`)
  await sleep(100)
  await evalJs(`document.querySelector('#gallery-admin-panel')?.scrollIntoView({ block: 'start' })`)
  await sleep(100)
  const screenshot = await cdp('Page.captureScreenshot', { format: 'png' })
  await writeFile(join(OUT, 'reasoning-panel.png'), Buffer.from(screenshot.data, 'base64'))

  console.log('✓ 提示词模型：只显示该模型声明的思考等级')
  console.log('✓ 模型切换：不保留新模型不支持的思考等级')
  console.log('✓ 标题模型：独立模型显示自身等级，跟随或关闭时禁用选择')
  console.log('✓ 画廊分类模型：按所选模型显示等级，自动模型时禁用等级选择')
  console.log(`界面截图：${join(OUT, 'reasoning-panel.png')}`)
} finally {
  try { ws?.close() } catch {}
  setTimeout(() => { if (!chrome.killed) chrome.kill() }, 300).unref()
}

function mockPanelBridge() {
  return `
    window.panelApi = {
      onState(callback) {
        setTimeout(() => callback({
          running: true,
          pid: 1000,
          port: 8787,
          portNote: '',
          uptimeMs: 10000,
          lanUrl: 'http://127.0.0.1:8787',
          lanUrls: [],
          lanHost: '',
          lanPinned: false,
          lanDetected: [],
          mdnsName: '',
          mdnsUrl: '',
          mdnsOn: false,
          clientUrl: 'http://127.0.0.1:8787/batch.html',
          loginUrl: 'http://127.0.0.1:8787/login.html',
          needsSetup: false,
          version: 'test',
        }), 0)
        return () => {}
      },
      action() { return Promise.resolve({ ok: true, message: '' }) },
      async api(path) {
        if (path === '/api/admin/upstream') {
          return {
            ok: true,
            status: 200,
            data: {
              baseUrl: 'http://127.0.0.1:3425',
              model: 'codex/gpt-image-2',
              textModel: 'model-a',
              textModelOverride: '',
              textModelFromSettings: false,
              textReasoning: 'high',
              titleModel: 'model-a',
              titleModelOverride: '',
              titleModelFromSettings: false,
              titleReasoning: 'high',
              titleModelDisabled: false,
              imageModel: 'codex/gpt-image-2',
              imageModelOverride: '',
              imageModelFromSettings: false,
              imageModels: [{ id: 'codex/gpt-image-2', label: 'GPT Image 2' }],
              enabledImageModels: ['codex/gpt-image-2'],
              enabledImageModelsFromSettings: false,
              providers: [],
              comfyWorkflows: [],
              modelAliases: {},
              modelVisibility: {},
            },
          }
        }
        if (path.startsWith('/api/admin/upstream/models')) {
          return {
            ok: true,
            status: 200,
            data: {
              source: 'upstream',
              models: [
                {
                  id: 'model-a',
                  capabilities: { text: true, vision: true, reasoning: true, reasoningLevels: ['low', 'high'] },
                },
                {
                  id: 'model-b',
                  capabilities: { text: true, vision: true, reasoning: true, reasoningLevels: ['minimal', 'low', 'medium'] },
                },
                {
                  id: 'model-c',
                  capabilities: { text: true, vision: false, reasoning: true, reasoningLevels: ['low'] },
                },
              ],
            },
          }
        }
        if (path === '/api/admin/gallery/settings') {
          return {
            ok: true,
            status: 200,
            data: {
              config: {
                enabled: true,
                model: 'model-a',
                reasoning: 'high',
                threshold: 30,
                batchSize: 20,
                minConfidence: 0.65,
                idleOnly: true,
              },
              status: {},
              stats: { total: 0, pending: 0, classified: 0, review: 0, failed: 0 },
              indexer: {},
              categories: [],
              failed: [],
              review: [],
            },
          }
        }
        return { ok: true, status: 200, data: {} }
      },
    }
  `
}

async function selectValue(id, value) {
  await evalJs(`(() => {
    const select = document.querySelector(${JSON.stringify(`#${id}`)})
    select.value = ${JSON.stringify(value)}
    select.dispatchEvent(new Event('change', { bubbles: true }))
    return select.value
  })()`)
  await sleep(80)
}

async function options(id) {
  return evalJs(`(() => {
    const select = document.querySelector(${JSON.stringify(`#${id}`)})
    return {
      values: [...select.options].map(option => option.value),
      labels: [...select.options].map(option => option.textContent.trim()),
      selected: select.value,
      disabled: select.disabled,
    }
  })()`)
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

async function waitForDevTools(dir) {
  const file = join(dir, 'DevToolsActivePort')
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

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

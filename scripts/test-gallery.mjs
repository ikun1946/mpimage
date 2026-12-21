import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { deflateSync } from 'node:zlib'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const OUT_DIR = join(ROOT, 'release', 'gallery-tests')
const ADMIN_TOKEN = 'gallery-admin-token'
const LEGACY_PATH = '角色/旧图-64x36.png'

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

const IMAGE = pngBuffer(64, 36)
const IMAGE_HASH = sha256(IMAGE)
let classifyCalls = 0
let reviseCalls = 0
let generationCalls = 0
let classifyDelayMs = 0
const chatReasoning = []

const mock = createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/v1/models') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({
      data: [
        {
          id: 'fake-vision',
          name: 'Fake Vision',
          capabilities: { text: true, vision: true, reasoning: true },
          reasoning: true,
          reasoning_levels: ['low', 'high'],
          supported_reasoning_levels: [{ effort: 'low' }, { effort: 'high' }],
        },
        {
          id: 'fake-title',
          name: 'Fake Title',
          capabilities: { text: true, vision: false, reasoning: true },
          reasoning: true,
          reasoning_levels: ['minimal', 'low', 'medium'],
          supported_reasoning_levels: [{ effort: 'minimal' }, { effort: 'low' }, { effort: 'medium' }],
        },
        {
          id: 'fake-modalities',
          name: 'Fake Modalities',
          capabilities: { reasoning: { levels: ['medium'] } },
          modalities: { input: ['text', 'image'], output: ['text'] },
        },
      ],
    }))
    return
  }
  if (req.method === 'POST' && req.url === '/v1/images/generations') {
    generationCalls += 1
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({
      data: [{ b64_json: IMAGE.toString('base64') }],
      model: 'fake-image',
      usage: { input_tokens: 11, output_tokens: 22, total_tokens: 33 },
    }))
    return
  }
  if (req.method === 'POST' && req.url === '/v1/chat/completions') {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
    const system = String(body.messages?.[0]?.content || '')
    chatReasoning.push({
      kind: system.includes('图片归档分类模型')
        ? 'gallery'
        : system.includes('画面命名助手')
          ? 'title'
          : 'prompt',
      effort: body.reasoning?.effort || '',
    })
    let content = ''
    if (system.includes('图片归档分类模型')) {
      classifyCalls += 1
      if (classifyDelayMs > 0) await delay(classifyDelayMs)
      content = JSON.stringify({
        categoryId: 'scene',
        tags: ['测试场景', '横幅'],
        confidence: 0.96,
        reason: '画面以完整场景为主体',
      })
    } else if (system.includes('图像观察员')) {
      content = JSON.stringify({
        images: [{
          index: 1,
          subject: '测试场景',
          composition: '居中',
          background: '简洁',
          lighting: '柔和',
          palette: '暖色',
          style: '写实',
          text: '无',
          targets: ['光线'],
        }],
      })
    } else {
      reviseCalls += 1
      content = '优化后的提示词：测试场景，柔和光线，完整构图'
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({
      model: body.model || 'fake-vision',
      choices: [{ message: { content }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 20, completion_tokens: 12, total_tokens: 32 },
    }))
    return
  }
  res.writeHead(404).end()
})

await new Promise(listen => mock.listen(0, '127.0.0.1', listen))
const mockBase = `http://127.0.0.1:${mock.address().port}`

const tempRoot = join(OUT_DIR, `run-${Date.now()}`)
const dataDir = join(tempRoot, 'data')
const storageDir = join(tempRoot, 'generated')
await mkdir(dataDir, { recursive: true })
await mkdir(join(storageDir, '角色'), { recursive: true })
await writeFile(join(storageDir, '角色', '旧图-64x36.png'), IMAGE)

const adminId = '11111111-1111-4111-8111-111111111111'
const now = new Date().toISOString()
await writeFile(join(tempRoot, 'users.json'), JSON.stringify({
  users: [{
    id: adminId,
    username: 'admin',
    displayName: '测试管理员',
    passwordSalt: '00',
    passwordHash: '00',
    role: 'admin',
    disabled: false,
    pending: false,
    createdAt: now,
    lastLoginAt: '',
  }],
}, null, 2))
await writeFile(join(tempRoot, 'usage.json'), JSON.stringify({
  entries: [{
    id: 'legacy-usage-entry',
    userId: adminId,
    username: 'admin',
    displayName: '测试管理员',
    source: 'studio',
    category: '角色',
    name: '历史旧图',
    ratio: '16:9',
    resolution: 'auto',
    model: 'legacy-model',
    width: 64,
    height: 36,
    bytes: IMAGE.length,
    prompt: '历史旧图的原始提示词',
    durationMs: 1000,
    relativePath: LEGACY_PATH,
    tokensInput: 8,
    tokensOutput: 4,
    tokensSource: 'estimated',
    createdAt: now,
  }],
}, null, 2))

const port = await freePort()
const child = spawn(process.execPath, [join(ROOT, 'server', 'dist', 'main.js')], {
  cwd: ROOT,
  env: {
    ...process.env,
    HOST: '127.0.0.1',
    PORT: String(port),
    MAGPIE_BASE_URL: mockBase,
    MAGPIE_IMAGE_MODEL: 'codex/gpt-image-2',
    DESKTOP_TOKEN: ADMIN_TOKEN,
    USER_DATABASE_PATH: join(tempRoot, 'users.json'),
    USAGE_DATABASE_PATH: join(tempRoot, 'usage.json'),
    PROJECT_DATABASE_PATH: join(tempRoot, 'projects.json'),
    STORAGE_DIR: storageDir,
    DATA_DIR: dataDir,
    LOG_DIR: join(tempRoot, 'logs'),
    STYLE_LIBRARY_PATH: join(tempRoot, 'styles'),
    UPDATE_CHECK_DISABLED: '1',
    IMAGE_CONCURRENCY: '4',
    SESSION_SECRET: 'gallery-test',
    SHUTDOWN_TOKEN: 'shutdown',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
})

let serverOutput = ''
child.stdout.on('data', chunk => { serverOutput += chunk })
child.stderr.on('data', chunk => { serverOutput += chunk })
const base = `http://127.0.0.1:${port}`
const adminHeaders = { 'content-type': 'application/json', 'x-desktop-token': ADMIN_TOKEN }

try {
  await waitFor(async () => (await fetch(`${base}/api/auth/status`)).ok, 20_000, () => serverOutput)

  const upstreamModels = await jsonRequest('/api/admin/upstream/models?refresh=1', adminHeaders)
  const fakeVision = upstreamModels.body.models.find(model => model.id === 'fake-vision')
  assert.deepEqual(fakeVision.capabilities.reasoningLevels, ['low', 'high'])
  const fakeModalities = upstreamModels.body.models.find(model => model.id === 'fake-modalities')
  assert.equal(fakeModalities.capabilities.text, true)
  assert.equal(fakeModalities.capabilities.vision, true)
  assert.deepEqual(fakeModalities.capabilities.reasoningLevels, ['medium'])

  const settings = await jsonRequest('/api/admin/gallery/settings', adminHeaders, {
    method: 'PUT',
    body: JSON.stringify({
      enabled: true,
      idleOnly: false,
      model: 'fake-vision',
      reasoning: 'high',
      threshold: 3,
      batchSize: 2,
      minConfidence: 0.6,
    }),
  })
  assert.equal(settings.status, 200)
  const invalidReasoning = await jsonRequest('/api/admin/gallery/settings', adminHeaders, {
    method: 'PUT',
    body: JSON.stringify({ model: 'fake-vision', reasoning: 'max' }),
  })
  assert.equal(invalidReasoning.status, 400)
  const invalidVision = await jsonRequest('/api/admin/gallery/settings', adminHeaders, {
    method: 'PUT',
    body: JSON.stringify({ model: 'fake-title', reasoning: '' }),
  })
  assert.equal(invalidVision.status, 400)

  await waitFor(async () => {
    const status = await jsonRequest('/api/gallery/status', adminHeaders)
    return status.status === 200 && status.body.stats.total >= 1 && !status.body.indexer.running
  }, 20_000, () => serverOutput)

  for (const username of ['user_a', 'user_b']) {
    const created = await jsonRequest('/api/admin/users', adminHeaders, {
      method: 'POST',
      body: JSON.stringify({
        username,
        displayName: username === 'user_a' ? '用户甲' : '用户乙',
        password: 'secret123',
        role: 'user',
      }),
    })
    assert.equal(created.status, 200, JSON.stringify(created.body))
  }
  const cookieA = await login('user_a', 'secret123')
  const cookieB = await login('user_b', 'secret123')
  const userAHeaders = { 'content-type': 'application/json', cookie: cookieA }
  const userBHeaders = { 'content-type': 'application/json', cookie: cookieB }

  const firstGeneration = await jsonRequest('/api/images', userAHeaders, {
    method: 'POST',
    body: JSON.stringify({
      prompt: '第一张测试场景图，柔和光线',
      titlePrompt: '第一张测试场景图',
      ratio: '16:9',
      resolution: 'auto',
      category: '场景',
      name: '测试场景图一',
      source: 'batch',
    }),
  })
  assert.equal(firstGeneration.status, 200, JSON.stringify(firstGeneration.body))
  assert.match(firstGeneration.body.imageId, /^[0-9a-f-]{36}$/i)
  const firstOldUrl = firstGeneration.body.imageUrl
  const firstOldPath = decodeURIComponent(new URL(firstOldUrl).pathname.split('/api/files/')[1])

  const project = await jsonRequest('/api/projects', userAHeaders, {
    method: 'POST',
    body: JSON.stringify({ name: '画廊移动兼容测试' }),
  })
  assert.equal(project.status, 200)
  const projectId = project.body.project.id
  const patched = await jsonRequest(`/api/projects/${projectId}`, userAHeaders, {
    method: 'PATCH',
    body: JSON.stringify({
      assets: [{
        id: 'asset-1',
        type: 'scene',
        name: '测试场景图一',
        fields: [],
        raw: '',
        ratio: '16:9',
        styleId: '',
        status: 'done',
        prompt: '第一张测试场景图，柔和光线',
        resultUrl: firstOldUrl,
        primaryUrl: firstOldUrl,
        history: [{ url: firstOldUrl, w: 64, h: 36, at: now }],
        width: 64,
        height: 36,
        error: '',
        updatedAt: now,
      }],
    }),
  })
  assert.equal(patched.status, 200)

  await delay(1500)
  const afterOne = await jsonRequest('/api/gallery/status', adminHeaders)
  assert.equal(afterOne.body.stats.classified, 0, '未达到阈值时不应提前分类')
  assert.equal(afterOne.body.stats.pending, 2)

  const secondGeneration = await jsonRequest('/api/images', userAHeaders, {
    method: 'POST',
    body: JSON.stringify({
      prompt: '第二张测试场景图，远景构图',
      titlePrompt: '第二张测试场景图',
      ratio: '16:9',
      resolution: 'auto',
      category: '场景',
      name: '测试场景图二',
      source: 'batch',
    }),
  })
  assert.equal(secondGeneration.status, 200, JSON.stringify(secondGeneration.body))

  await waitFor(async () => {
    const status = await jsonRequest('/api/gallery/status', adminHeaders)
    return status.status === 200 && status.body.stats.pending === 0 && status.body.stats.classified >= 3
  }, 25_000, () => serverOutput)
  assert.ok(classifyCalls >= 3, `应完成三张图片分类，实际 ${classifyCalls}`)
  const galleryReasoning = chatReasoning.filter(item => item.kind === 'gallery')
  assert.ok(galleryReasoning.length >= 3)
  assert.ok(galleryReasoning.every(item => item.effort === 'high'))

  const listed = await jsonRequest('/api/gallery/images?query=测试场景图一', userAHeaders)
  assert.equal(listed.status, 200)
  assert.equal(listed.body.items.length, 1)
  const galleryItem = listed.body.items[0]
  assert.equal(galleryItem.imageId, firstGeneration.body.imageId)
  assert.equal(galleryItem.prompt, '第一张测试场景图，柔和光线')
  assert.equal(galleryItem.categoryId, 'scene')
  assert.equal(galleryItem.categoryLabel, '场景环境')
  assert.deepEqual(galleryItem.tags, ['测试场景', '横幅'])

  const projectAfterMove = await jsonRequest(`/api/projects/${projectId}`, userAHeaders)
  assert.equal(projectAfterMove.body.project.assets[0].primaryUrl, firstOldUrl)
  const oldUrlResponse = await fetch(firstOldUrl, { headers: { cookie: cookieA } })
  assert.equal(oldUrlResponse.status, 200)
  assert.equal(sha256(Buffer.from(await oldUrlResponse.arrayBuffer())), IMAGE_HASH)

  const legacyResponse = await fetch(`${base}/api/files/${LEGACY_PATH.split('/').map(encodeURIComponent).join('/')}`, {
    headers: { cookie: cookieA },
  })
  assert.equal(legacyResponse.status, 200)
  assert.equal(sha256(Buffer.from(await legacyResponse.arrayBuffer())), IMAGE_HASH)

  const movedFiles = await walkFiles(storageDir)
  const movedPath = movedFiles.find(path => path.includes(`-${firstGeneration.body.imageId.replace(/-/g, '').slice(0, 8)}.png`))
  assert.ok(movedPath?.startsWith('gallery/scene/'), `应移动到分类目录，实际 ${movedPath}`)
  assert.equal(movedFiles.includes(firstOldPath), false, '原路径文件应已移动')

  const userBList = await jsonRequest('/api/gallery/images?query=测试场景图一', userBHeaders)
  assert.equal(userBList.status, 200)
  assert.equal(userBList.body.items[0].id, galleryItem.id)
  const userBFile = await fetch(`${base}${galleryItem.fileUrl}`, { headers: { cookie: cookieB } })
  assert.equal(userBFile.status, 200)
  assert.equal(sha256(Buffer.from(await userBFile.arrayBuffer())), IMAGE_HASH)

  const anonymous = await fetch(`${base}/api/gallery/images`)
  assert.equal(anonymous.status, 401)

  const download = await fetch(`${base}${galleryItem.downloadUrl}`, { headers: { cookie: cookieB } })
  assert.equal(download.status, 200)
  assert.match(download.headers.get('content-disposition') || '', /^attachment;/)
  assert.equal(sha256(Buffer.from(await download.arrayBuffer())), IMAGE_HASH)

  const thumbnail = await fetch(`${base}${galleryItem.thumbnailUrl}`, { headers: { cookie: cookieA } })
  assert.equal(thumbnail.status, 200)
  assert.equal(thumbnail.headers.get('content-type'), 'image/webp')
  const thumbBytes = Buffer.from(await thumbnail.arrayBuffer())
  assert.equal(thumbBytes.subarray(0, 4).toString('ascii'), 'RIFF')
  assert.equal(thumbBytes.subarray(8, 12).toString('ascii'), 'WEBP')

  const revise = await jsonRequest('/api/prompts/revise', userAHeaders, {
    method: 'POST',
    body: JSON.stringify({
      prompt: '第一张测试场景图，柔和光线',
      instruction: '把光线改得更柔和',
      contextPaths: [firstOldPath],
    }),
  })
  assert.equal(revise.status, 200, JSON.stringify(revise.body))
  assert.match(revise.body.prompt, /测试场景/)
  assert.ok(reviseCalls >= 1)
  assert.ok(chatReasoning.some(item => item.kind === 'prompt' && item.effort === ''))

  const saveUpstream = await jsonRequest('/api/admin/upstream', adminHeaders, {
    method: 'PUT',
    body: JSON.stringify({
      baseUrl: mockBase,
      textModel: 'fake-vision',
      textReasoning: 'high',
      titleModel: 'fake-title',
      titleReasoning: 'medium',
    }),
  })
  assert.equal(saveUpstream.status, 200, JSON.stringify(saveUpstream.body))
  assert.equal(saveUpstream.body.textReasoning, 'high')
  assert.equal(saveUpstream.body.titleReasoning, 'medium')
  const invalidTextReasoning = await jsonRequest('/api/admin/upstream', adminHeaders, {
    method: 'PUT',
    body: JSON.stringify({
      baseUrl: mockBase,
      textModel: 'fake-vision',
      textReasoning: 'max',
    }),
  })
  assert.equal(invalidTextReasoning.status, 400)

  const freeGeneration = await jsonRequest('/api/images', userAHeaders, {
    method: 'POST',
    body: JSON.stringify({
      prompt: '第三张测试场景图，用于检查标题模型思考等级',
      titlePrompt: '第三张测试场景图',
      ratio: '16:9',
      resolution: 'auto',
      category: '自由创作',
      name: '第三张测试场景图',
      source: 'free',
    }),
  })
  assert.equal(freeGeneration.status, 200, JSON.stringify(freeGeneration.body))
  await waitFor(() => Promise.resolve(chatReasoning.some(item => item.kind === 'title' && item.effort === 'medium')), 10_000)
  assert.ok(chatReasoning.some(item => item.kind === 'title' && item.effort === 'medium'))

  const reviseAfterReasoning = await jsonRequest('/api/prompts/revise', userAHeaders, {
    method: 'POST',
    body: JSON.stringify({
      prompt: '第一张测试场景图，柔和光线',
      instruction: '让光线更亮',
      contextPaths: [firstOldPath],
    }),
  })
  assert.equal(reviseAfterReasoning.status, 200)
  assert.ok(chatReasoning.some(item => item.kind === 'prompt' && item.effort === 'high'))

  const reference = await jsonRequest('/api/reference-images', userAHeaders, {
    method: 'POST',
    body: JSON.stringify({
      name: '私人参考',
      dataUrl: `data:image/png;base64,${IMAGE.toString('base64')}`,
    }),
  })
  assert.equal(reference.status, 201)
  await jsonRequest('/api/admin/gallery/reindex', adminHeaders, { method: 'POST', body: '{}' })
  await waitFor(async () => {
    const status = await jsonRequest('/api/gallery/status', adminHeaders)
    return status.body && !status.body.indexer.running
  }, 15_000, () => serverOutput)
  const referenceSearch = await jsonRequest('/api/gallery/images?query=私人参考', userAHeaders)
  assert.equal(referenceSearch.body.total, 0, '上传的私人参考图不应进入共享画廊')

  const history = await jsonRequest('/api/history?limit=20', userAHeaders)
  const historyItem = history.body.entries.find(entry => entry.imageId === firstGeneration.body.imageId)
  assert.ok(historyItem, '生成记录应返回稳定图片 ID')
  assert.equal(historyItem.imageUrl, firstOldUrl)
  const historyImage = await fetch(historyItem.imageUrl, { headers: { cookie: cookieA } })
  assert.equal(historyImage.status, 200)

  const classifierTest = await jsonRequest('/api/admin/gallery/classifier/test', adminHeaders, {
    method: 'POST',
    body: JSON.stringify({ imageId: galleryItem.id }),
  })
  assert.equal(classifierTest.status, 200)
  assert.equal(classifierTest.body.valid, true)
  assert.equal(classifierTest.body.categoryId, 'scene')

  const batchSettings = await jsonRequest('/api/admin/gallery/settings', adminHeaders, {
    method: 'PUT',
    body: JSON.stringify({ batchSize: 1 }),
  })
  assert.equal(batchSettings.status, 200)
  classifyDelayMs = 800
  const callsBeforeAll = classifyCalls
  const all = await jsonRequest('/api/admin/gallery/classify', adminHeaders, {
    method: 'POST',
    body: JSON.stringify({ mode: 'all' }),
  })
  assert.equal(all.status, 200)
  assert.equal(all.body.queued, 4)
  let processingId = ''
  await waitFor(async () => {
    const processing = await jsonRequest('/api/gallery/images?status=processing&limit=1', adminHeaders)
    processingId = processing.body?.items?.[0]?.id || ''
    return Boolean(processingId)
  }, 10_000, () => serverOutput)
  const requeued = await jsonRequest(`/api/admin/gallery/images/${processingId}/reclassify`, adminHeaders, {
    method: 'POST',
    body: '{}',
  })
  assert.equal(requeued.status, 200)
  await waitFor(async () => {
    const status = await jsonRequest('/api/gallery/status', adminHeaders)
    return status.body.stats.pending === 0 && status.body.stats.processing === 0
  }, 30_000, () => serverOutput)
  assert.ok(classifyCalls - callsBeforeAll >= 5, '运行中提交的重新分类请求应在当前批次结束后继续执行')
  classifyDelayMs = 0

  const categories = await jsonRequest('/api/gallery/categories', userAHeaders)
  assert.equal(categories.status, 200)
  const scene = categories.body.categories.find(category => category.id === 'scene')
  assert.ok(scene?.count >= 3)

  const { GalleryStore } = await import(pathToFileURL(
    join(ROOT, 'server', 'dist', 'app', 'products', 'gallery', 'gallery-store.js'),
  ).href)
  const raceStore = new GalleryStore(join(tempRoot, 'data', 'gallery-registration-race.db'))
  await raceStore.init()
  try {
    const concurrentPath = '场景/并发写入-64x36.png'
    const concurrentInput = {
      displayName: '并发写入',
      prompt: '并发登记测试',
      bytes: IMAGE.length,
      mimeType: 'image/png',
      extension: 'png',
      sha256: IMAGE_HASH,
      storagePath: concurrentPath,
    }
    const [firstWriter, secondWriter] = await Promise.all([
      raceStore.registerImage(concurrentInput),
      raceStore.registerImage(concurrentInput),
    ])
    assert.equal(firstWriter.id, secondWriter.id)

    const originalPath = '场景/并发登记-64x36.png'
    const early = await raceStore.registerImage({
      displayName: '并发登记',
      prompt: '',
      bytes: IMAGE.length,
      mimeType: 'image/png',
      extension: 'png',
      sha256: '',
      storagePath: originalPath,
    })
    const movedPath = 'gallery/scene/2026-12/并发登记.png'
    await raceStore.completeClassification(
      early.id,
      {
        categoryId: 'scene',
        categoryLabel: '场景环境',
        tags: [],
        confidence: 0.9,
        classifierModel: 'fake-vision',
        taxonomyVersion: 1,
        status: 'classified',
      },
      movedPath,
      'pending',
    )
    const enriched = await raceStore.registerImage({
      ownerId: adminId,
      ownerName: '测试管理员',
      source: 'batch',
      displayName: '并发登记',
      prompt: '索引完成后补全的提示词',
      model: 'fake-image',
      bytes: IMAGE.length,
      mimeType: 'image/png',
      extension: 'png',
      sha256: IMAGE_HASH,
      storagePath: originalPath,
    })
    assert.equal(enriched.id, early.id)
    assert.equal(enriched.storagePath, movedPath)
    assert.equal(enriched.prompt, '索引完成后补全的提示词')
    assert.equal(enriched.categoryId, 'scene')
  } finally {
    await raceStore.close()
  }

  console.log('✓ 旧图片索引：磁盘文件和生成记录合并登记，提示词与旧路径保留')
  console.log('✓ 阈值增量：未达到阈值保持待分类，达到后只处理未分类图片')
  console.log('✓ 分类移动：原图移动到 gallery/分类/年月，稳定 ID 与旧路径别名同时可用')
  console.log('✓ 并发登记：后续补全生成信息时保留稳定 ID、已移动路径和分类结果')
  console.log('✓ 客户端兼容：项目主图、历史生成图和提示词改写均可在移动后继续使用')
  console.log('✓ 共享画廊：所有登录账号可查看提示词和下载，未登录请求被拒绝')
  console.log('✓ 缩略图：按需生成 WebP，下载文件保持原始字节')
  console.log('✓ 范围控制：私人参考图不会进入共享画廊')
} finally {
  try {
    await fetch(`${base}/api/shutdown`, {
      method: 'POST',
      headers: { 'x-shutdown-token': 'shutdown' },
    })
  } catch {}
  await delay(300)
  if (!child.killed) child.kill()
  mock.close()
}

async function jsonRequest(path, headers, init = {}) {
  const response = await fetch(`${base}${path}`, {
    ...init,
    headers: { ...headers, ...(init.headers || {}) },
  })
  const text = await response.text()
  let body = null
  try {
    body = text ? JSON.parse(text) : null
  } catch {
    body = text
  }
  return { status: response.status, body, headers: response.headers }
}

async function login(username, password) {
  const response = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password }),
  })
  assert.equal(response.status, 200, `${username} 登录失败`)
  const setCookie = response.headers.get('set-cookie') || ''
  return setCookie.split(';')[0]
}

async function waitFor(check, timeoutMs, output = () => '') {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    try {
      if (await check()) return
    } catch {}
    if (Date.now() >= deadline) {
      throw new Error(`等待超时\n${String(output()).slice(-4000)}`)
    }
    await delay(250)
  }
}

async function walkFiles(directory, prefix = '') {
  const result = []
  let entries = []
  try {
    entries = await readdir(directory, { withFileTypes: true })
  } catch {
    return result
  }
  for (const entry of entries) {
    const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) result.push(...await walkFiles(join(directory, entry.name), relativePath))
    else result.push(relativePath)
  }
  return result
}

async function freePort() {
  const server = createServer()
  await new Promise(listen => server.listen(0, '127.0.0.1', listen))
  const port = server.address().port
  await new Promise(done => server.close(done))
  return port
}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

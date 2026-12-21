import type { ModelCatalog } from '../../control/model-catalog.js'
import type { SettingsStore, GalleryClassifierConfig } from '../../control/settings-store.js'
import type { ImageStorage } from '../../../services/storage.js'
import { callChatCompletion } from '../prompts/chat-completion.js'
import { classifierPreviewDataUrl } from './gallery-media.js'
import type {
  ClassificationResultInput,
  GalleryImageRecord,
  GalleryStore,
} from './gallery-store.js'
import type { GalleryCategory } from './taxonomy.js'

const CLASSIFY_TIMEOUT_MS = 60_000
const CLASSIFY_MAX_TOKENS = 260
const SCHEDULER_INTERVAL_MS = 15_000
const RETRY_DELAY_MS = 1_000

export interface ClassifierStatus {
  running: boolean
  enabled: boolean
  threshold: number
  batchSize: number
  minConfidence: number
  idleOnly: boolean
  configuredModel: string
  lastModel: string
  pending: number
  lastRunAt: string
  lastError: string
  processedInRun: number
  failedInRun: number
}

interface ParsedClassification {
  categoryId: string
  tags: string[]
  confidence: number
  reason: string
}

export class GalleryClassifier {
  private readonly store: GalleryStore
  private readonly storage: ImageStorage
  private readonly settings: SettingsStore
  private readonly modelCatalog: ModelCatalog
  private readonly isGenerationActive: () => boolean
  private readonly log: (message: string) => void
  private timer: NodeJS.Timeout | null = null
  private scheduled: NodeJS.Timeout | null = null
  private running = false
  private manualRequested = false
  private processedInRun = 0
  private failedInRun = 0
  private lastModel = ''
  private lastRunAt = ''
  private lastError = ''
  private lastErrorAt = 0

  constructor(options: {
    store: GalleryStore
    storage: ImageStorage
    settings: SettingsStore
    modelCatalog: ModelCatalog
    isGenerationActive: () => boolean
    log?: (message: string) => void
  }) {
    this.store = options.store
    this.storage = options.storage
    this.settings = options.settings
    this.modelCatalog = options.modelCatalog
    this.isGenerationActive = options.isGenerationActive
    this.log = options.log || (() => {})
  }

  async start(): Promise<void> {
    await this.recoverMoves()
    await this.store.resetInterrupted()
    if (!this.timer) {
      this.timer = setInterval(() => { void this.check(false) }, SCHEDULER_INTERVAL_MS)
      this.timer.unref?.()
    }
    this.scheduleCheck(1_500)
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    if (this.scheduled) clearTimeout(this.scheduled)
    this.timer = null
    this.scheduled = null
  }

  status(): ClassifierStatus {
    const config = this.settings.getGalleryClassifierConfig()
    return {
      running: this.running,
      enabled: config.enabled,
      threshold: config.threshold,
      batchSize: config.batchSize,
      minConfidence: config.minConfidence,
      idleOnly: config.idleOnly,
      configuredModel: config.model,
      lastModel: this.lastModel,
      pending: this.store.pendingCount(),
      lastRunAt: this.lastRunAt,
      lastError: this.lastError,
      processedInRun: this.processedInRun,
      failedInRun: this.failedInRun,
    }
  }

  notifyImageAdded(): void {
    this.scheduleCheck(RETRY_DELAY_MS)
  }

  async requestManual(ids: string[] = []): Promise<{ queued: number; started: boolean }> {
    this.manualRequested = true
    const queued = await this.store.requeue(ids)
    if (queued > 0) {
      this.manualRequested = true
      this.scheduleCheck(50)
    } else if (!this.running) {
      this.manualRequested = false
    }
    return { queued, started: this.running || queued > 0 }
  }

  async requestPending(): Promise<{ pending: number; started: boolean }> {
    this.manualRequested = true
    const pending = await this.store.requeueUncategorized()
    if (pending > 0) {
      this.manualRequested = true
      this.scheduleCheck(50)
    } else if (!this.running) {
      this.manualRequested = false
    }
    return { pending, started: this.running || pending > 0 }
  }

  async test(imageId: string): Promise<{
    model: string
    parsed: ParsedClassification
    valid: boolean
    categoryId: string
    categoryLabel: string
  }> {
    const image = this.store.getById(imageId)
    if (!image) throw new Error('图片不存在')
    const config = this.settings.getGalleryClassifierConfig()
    const model = await this.resolveModel(config)
    const result = await this.classifyImage(image, model, config)
    return {
      model,
      parsed: result.parsed,
      valid: result.valid,
      categoryId: result.categoryId,
      categoryLabel: result.categoryLabel,
    }
  }

  async validateModelSelection(model: string, reasoning: string): Promise<void> {
    if (!model) {
      if (reasoning) throw new Error('自动选择分类模型时不能指定思考等级')
      return
    }
    const catalog = await this.modelCatalog.list(await this.settings.getBaseUrl())
    const info = catalog.models.find(item => item.id === model)
    if (info?.capabilities.vision === false) {
      throw new Error(`分类模型「${model}」不支持图片输入`)
    }
    if (reasoning && !info?.capabilities.reasoningLevels.includes(reasoning)) {
      throw new Error(`分类模型「${model}」不支持思考等级「${reasoning}」`)
    }
  }

  private scheduleCheck(delayMs: number): void {
    if (!this.timer && !this.scheduled) return
    if (this.scheduled) clearTimeout(this.scheduled)
    this.scheduled = setTimeout(() => {
      this.scheduled = null
      void this.check(false)
    }, delayMs)
    this.scheduled.unref?.()
  }

  private async check(manual: boolean): Promise<void> {
    if (this.running) {
      if (manual) this.manualRequested = true
      return
    }
    const config = this.settings.getGalleryClassifierConfig()
    const isManual = manual || this.manualRequested
    if (!isManual) {
      if (!config.enabled || config.threshold <= 0) return
      if (this.store.pendingCount() < config.threshold) return
      if (this.lastErrorAt && Date.now() - this.lastErrorAt < 60_000) return
    }
    if (config.idleOnly && !isManual && this.isGenerationActive()) return

    this.running = true
    this.manualRequested = false
    this.processedInRun = 0
    this.failedInRun = 0
    this.lastRunAt = new Date().toISOString()
    this.lastError = ''
    this.lastErrorAt = 0

    try {
      const model = await this.resolveModel(config)
      this.lastModel = model
      this.log(`画廊自动分类开始：模型 ${model}，待分类 ${this.store.pendingCount()} 张`)

      for (;;) {
        if (config.idleOnly && !isManual && this.isGenerationActive()) break
        const batch = this.store.listPending(config.batchSize)
        if (!batch.length) break
        for (const image of batch) {
          await this.processImage(image, model, config)
        }
      }
    } catch (error) {
      this.lastError = String((error as Error)?.message || error)
      this.lastErrorAt = Date.now()
      this.log(`画廊自动分类失败：${this.lastError}`)
    } finally {
      this.running = false
      const pending = this.store.pendingCount()
      if (this.manualRequested) {
        this.scheduleCheck(0)
      } else if (pending > 0 && config.idleOnly && this.isGenerationActive()) {
        this.scheduleCheck(SCHEDULER_INTERVAL_MS)
      }
    }
  }

  private async processImage(
    image: GalleryImageRecord,
    model: string,
    config: GalleryClassifierConfig,
  ): Promise<void> {
    await this.store.markProcessing(image.id)
    try {
      const result = await this.classifyImage(image, model, config)
      const classification: ClassificationResultInput = {
        categoryId: result.categoryId,
        categoryLabel: result.categoryLabel,
        tags: result.parsed.tags,
        confidence: result.parsed.confidence,
        classifierModel: model,
        taxonomyVersion: this.store.taxonomyVersion(),
        status: result.valid ? 'classified' : 'review',
        error: result.reason,
      }
      const completed = await this.store.completeClassification(
        image.id,
        classification,
        undefined,
        'processing',
      )
      if (!completed) return
      this.processedInRun += 1

      if (result.valid) {
        await this.moveToCategory(image, result.categoryId, classification)
      }
    } catch (error) {
      this.failedInRun += 1
      const message = String((error as Error)?.message || error)
      await this.store.markFailed(image.id, message)
      this.lastError = message
    }
  }

  private async classifyImage(
    image: GalleryImageRecord,
    model: string,
    config: GalleryClassifierConfig,
  ): Promise<{
    parsed: ParsedClassification
    valid: boolean
    categoryId: string
    categoryLabel: string
    reason: string
  }> {
    const buffer = await this.storage.resolve(image.storagePath)
    const dataUrl = await classifierPreviewDataUrl(buffer, image.mimeType)
    const categories = this.store.categories().filter(category => category.enabled)
    const active = categories.filter(category => category.id !== 'uncategorized')
    const prompt = [
      '你是图片归档分类模型。根据图片可见内容选择最符合的主分类。',
      '只能选择下面提供的分类 ID，不要创造新分类。',
      active.map(category => `- ${category.id}：${category.name}。${category.description}`).join('\n'),
      '返回严格 JSON，不要 Markdown 围栏：',
      '{"categoryId":"分类 ID","tags":["2-6 个简短中文标签"],"confidence":0.0,"reason":"一句简短依据"}',
    ].join('\n')
    const metadata = [
      `名称：${image.displayName}`,
      image.assetCategory ? `生成来源分类：${image.assetCategory}` : '',
      image.prompt ? `生成提示词：${image.prompt.slice(0, 3500)}` : '',
    ].filter(Boolean).join('\n')

    const response = await callChatCompletion(
      await this.chatOptions(model, config),
      {
        messages: [
          { role: 'system', content: prompt },
          {
            role: 'user',
            content: [
              { type: 'text', text: metadata || '请分类这张图片。' },
              { type: 'image_url', image_url: { url: dataUrl, detail: 'low' } },
            ],
          },
        ],
        maxTokens: config.reasoning && config.reasoning !== 'none'
          ? Math.max(CLASSIFY_MAX_TOKENS, 1200)
          : CLASSIFY_MAX_TOKENS,
        temperature: 0.1,
      },
    )
    const parsed = parseClassification(response.content)
    const category = active.find(item => item.id === parsed.categoryId)
    if (!category) {
      return {
        parsed,
        valid: false,
        categoryId: 'uncategorized',
        categoryLabel: categoryName(categories, 'uncategorized'),
        reason: `模型返回了无效分类：${parsed.categoryId || '空值'}`,
      }
    }
    if (parsed.confidence < config.minConfidence) {
      return {
        parsed,
        valid: false,
        categoryId: 'uncategorized',
        categoryLabel: categoryName(categories, 'uncategorized'),
        reason: `置信度 ${parsed.confidence.toFixed(2)} 低于阈值 ${config.minConfidence.toFixed(2)}`,
      }
    }
    return {
      parsed,
      valid: true,
      categoryId: category.id,
      categoryLabel: category.name,
      reason: parsed.reason,
    }
  }

  private async moveToCategory(
    image: GalleryImageRecord,
    categoryId: string,
    classification: ClassificationResultInput,
  ): Promise<void> {
    const target = await this.destinationPath(image, categoryId)
    const current = this.store.getById(image.id)
    if (!current || target === current.storagePath) return

    const moveId = await this.store.beginMove(image.id, current.storagePath, target)
    let moved = false
    try {
      await this.storage.move(current.storagePath, target)
      moved = true
      await this.store.updateStoragePath(image.id, target)
      await this.store.finishMove(moveId)
    } catch (error) {
      const message = String((error as Error)?.message || error)
      const targetExists = await this.storage.exists(target).catch(() => false)
      const sourceExists = await this.storage.exists(current.storagePath).catch(() => false)
      if (targetExists && !sourceExists) {
        await this.store.updateStoragePath(image.id, target).catch(() => {})
        await this.store.finishMove(moveId).catch(() => {})
        return
      }
      if (moved && targetExists && sourceExists) {
        await this.storage.move(target, current.storagePath).catch(() => {})
      }
      await this.store.failMove(moveId, message)
      await this.store.completeClassification(image.id, {
        ...classification,
        categoryId: 'uncategorized',
        categoryLabel: '未分类',
        status: 'review',
        error: `分类完成，但移动文件失败：${message}`,
      })
      this.lastError = `移动文件失败：${message}`
    }
  }

  private async destinationPath(image: GalleryImageRecord, categoryId: string): Promise<string> {
    const date = new Date(image.createdAt)
    const validDate = Number.isFinite(date.getTime()) ? date : new Date()
    const yearMonth = `${validDate.getFullYear()}-${String(validDate.getMonth() + 1).padStart(2, '0')}`
    const safeName = sanitizeFilenamePart(image.displayName) || 'image'
    const extension = image.extension || 'png'
    const compactId = image.id.replace(/-/g, '')
    const candidates = [
      `${safeName}-${compactId.slice(0, 8)}.${extension}`,
      `${safeName}-${compactId.slice(0, 12)}.${extension}`,
      `${safeName}-${compactId}.${extension}`,
    ]
    for (const filename of candidates) {
      const candidate = `gallery/${categoryId}/${yearMonth}/${filename}`
      if (candidate === image.storagePath || !(await this.storage.exists(candidate))) return candidate
    }
    return `gallery/${categoryId}/${yearMonth}/${compactId}.${extension}`
  }

  private async resolveModel(config: GalleryClassifierConfig): Promise<string> {
    const baseUrl = await this.settings.getBaseUrl()
    const catalog = await this.modelCatalog.list(baseUrl)
    if (config.model) {
      const selected = catalog.models.find(model => model.id === config.model)
      if (selected?.capabilities.vision === false) {
        throw new Error(`分类模型「${config.model}」不支持图片输入，请重新选择`)
      }
      return config.model
    }
    const preferred = await this.settings.getTextModel()
    const preferredModel = catalog.models.find(model => model.id === preferred)
    if (preferredModel?.capabilities.vision === true) return preferredModel.id
    const vision = catalog.models.find(model => model.capabilities.vision === true)
    if (vision) return vision.id
    throw new Error('上游没有声明支持图片输入的模型，请在服务控制台选择画廊分类模型')
  }

  private async chatOptions(model: string, config: GalleryClassifierConfig): Promise<{
    baseUrl: string
    model: string
    timeoutMs: number
    reasoningEffort?: string
  }> {
    let reasoningEffort = ''
    if (config.reasoning) {
      if (!(await this.isReasoningSupported(model, config.reasoning))) {
        throw new Error(`分类模型「${model}」不支持思考等级「${config.reasoning}」`)
      }
      reasoningEffort = config.reasoning
    }
    return {
      baseUrl: await this.settings.getBaseUrl(),
      model,
      timeoutMs: CLASSIFY_TIMEOUT_MS,
      reasoningEffort,
    }
  }

  private async isReasoningSupported(model: string, reasoning: string): Promise<boolean> {
    const catalog = await this.modelCatalog.list(await this.settings.getBaseUrl())
    const info = catalog.models.find(item => item.id === model)
    return Boolean(info?.capabilities.reasoningLevels.includes(reasoning))
  }

  private async recoverMoves(): Promise<void> {
    for (const move of this.store.incompleteMoves()) {
      const current = this.store.getById(move.imageId)
      if (!current) {
        await this.store.failMove(move.id, '图片记录不存在')
        continue
      }
      const targetExists = await this.storage.exists(move.toPath).catch(() => false)
      const sourceExists = await this.storage.exists(move.fromPath).catch(() => false)
      if (current.storagePath === move.toPath || (targetExists && !sourceExists)) {
        await this.store.updateStoragePath(move.imageId, move.toPath)
        await this.store.finishMove(move.id)
      } else if (sourceExists) {
        await this.store.failMove(move.id, '上次移动在重命名前中断，原文件保持可用')
      } else {
        await this.store.failMove(move.id, '上次移动中断，原路径和目标路径都找不到文件')
      }
    }
  }
}

function parseClassification(content: string): ParsedClassification {
  const start = content.indexOf('{')
  const end = content.lastIndexOf('}')
  let payload: Record<string, unknown> = {}
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(content.slice(start, end + 1))
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        payload = parsed as Record<string, unknown>
      }
    } catch {
      payload = {}
    }
  }
  const categoryId = typeof payload.categoryId === 'string' ? payload.categoryId.trim().toLowerCase() : ''
  const confidenceValue = Number(payload.confidence)
  const confidence = Number.isFinite(confidenceValue)
    ? Math.min(1, Math.max(0, confidenceValue > 1 ? confidenceValue / 100 : confidenceValue))
    : 0
  const tags = Array.isArray(payload.tags)
    ? [...new Set(payload.tags
        .filter((item): item is string => typeof item === 'string')
        .map(item => item.trim().slice(0, 24))
        .filter(Boolean))].slice(0, 8)
    : []
  return {
    categoryId,
    tags,
    confidence,
    reason: typeof payload.reason === 'string' ? payload.reason.trim().slice(0, 300) : '',
  }
}

function categoryName(categories: GalleryCategory[], id: string): string {
  return categories.find(category => category.id === id)?.name || '未分类'
}

function sanitizeFilenamePart(value: string): string {
  return String(value || '')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .trim()
    .slice(0, 60)
}

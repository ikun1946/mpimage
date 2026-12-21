import type { FastifyInstance, FastifyReply } from 'fastify'
import { ApiError } from '../app/platform/errors.js'
import type { ImageStorage } from '../services/storage.js'
import type { UsageStore } from '../services/usage-store.js'
import type { GalleryClassifier } from '../app/products/gallery/gallery-classifier.js'
import type { GalleryIndexer } from '../app/products/gallery/gallery-indexer.js'
import type { GalleryThumbnailService } from '../app/products/gallery/gallery-media.js'
import type { GalleryImageRecord, GalleryStore } from '../app/products/gallery/gallery-store.js'
import type { SettingsStore } from '../app/control/settings-store.js'
import { requireAdmin, requireAuth } from './auth.js'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function registerGalleryRoutes(
  app: FastifyInstance,
  deps: {
    store: GalleryStore
    storage: ImageStorage
    thumbnails: GalleryThumbnailService
    classifier: GalleryClassifier
    indexer: GalleryIndexer
    settings: SettingsStore
    usage: UsageStore
  },
): void {
  app.get('/api/gallery/images', async request => {
    requireAuth(request)
    const query = (request.query ?? {}) as Record<string, unknown>
    const result = await deps.store.list({
      cursor: typeof query.cursor === 'string' ? query.cursor : '',
      limit: Number(query.limit) || 40,
      query: typeof query.query === 'string' ? query.query : '',
      categoryId: typeof query.categoryId === 'string' ? query.categoryId : '',
      source: typeof query.source === 'string' ? query.source : '',
      ownerId: typeof query.ownerId === 'string' ? query.ownerId : '',
      status: typeof query.status === 'string' ? query.status : '',
    })
    return {
      ...result,
      items: result.items.map(item => galleryItemView(item)),
    }
  })

  app.get('/api/gallery/categories', async request => {
    requireAuth(request)
    const stats = deps.store.stats()
    const counts = new Map(stats.categories.map(item => [item.id, item.count]))
    return {
      version: deps.store.taxonomyVersion(),
      categories: deps.store.categories().map(category => ({
        ...category,
        count: category.id === '' ? stats.total : counts.get(category.id) || 0,
      })),
      total: stats.total,
    }
  })

  app.get('/api/gallery/status', async request => {
    requireAuth(request)
    const stats = deps.store.stats()
    return {
      stats,
      indexer: deps.indexer.progress(),
      classifier: {
        running: deps.classifier.status().running,
        enabled: deps.classifier.status().enabled,
        lastRunAt: deps.classifier.status().lastRunAt,
        lastError: deps.classifier.status().lastError,
      },
    }
  })

  app.get('/api/gallery/images/:id', async request => {
    requireAuth(request)
    const item = findImage(deps.store, request.params)
    return { image: galleryItemView(item) }
  })

  app.get('/api/gallery/images/:id/file', async (request, reply) => {
    requireAuth(request)
    const item = findImage(deps.store, request.params)
    return sendOriginal(reply, deps.storage, item)
  })

  app.get('/api/gallery/images/:id/download', async (request, reply) => {
    requireAuth(request)
    const item = findImage(deps.store, request.params)
    const filename = safeDownloadName(item)
    const encoded = encodeURIComponent(filename).replace(/['()*]/g, character =>
      `%${character.charCodeAt(0).toString(16).toUpperCase()}`)
    reply.header(
      'Content-Disposition',
      `attachment; filename="image.${item.extension || 'png'}"; filename*=UTF-8''${encoded}`,
    )
    return sendOriginal(reply, deps.storage, item)
  })

  app.get('/api/gallery/images/:id/thumbnail', async (request, reply) => {
    requireAuth(request)
    const item = findImage(deps.store, request.params)
    const size = Number((request.query as { size?: unknown } | undefined)?.size) || 320
    try {
      const source = await deps.storage.resolve(item.storagePath)
      const output = await deps.thumbnails.thumbnail(item.id, source, size)
      return reply
        .header('Content-Type', 'image/webp')
        .header('Content-Length', output.byteLength)
        .header('Cache-Control', 'private, max-age=31536000, immutable')
        .header('X-Content-Type-Options', 'nosniff')
        .send(output)
    } catch (error) {
      return sendStorageError(reply, error)
    }
  })

  app.get('/api/admin/gallery/settings', async request => {
    requireAdmin(request)
    const stats = deps.store.stats()
    const failed = await deps.store.list({ status: 'failed', limit: 12 })
    const review = await deps.store.list({ status: 'review', limit: 12 })
    return {
      config: deps.settings.getGalleryClassifierConfig(),
      status: deps.classifier.status(),
      stats,
      indexer: deps.indexer.progress(),
      taxonomyVersion: deps.store.taxonomyVersion(),
      categories: deps.store.categories().map(category => ({
        ...category,
        count: stats.categories.find(item => item.id === category.id)?.count || 0,
      })),
      failed: failed.items.map(item => galleryItemView(item)),
      review: review.items.map(item => galleryItemView(item)),
    }
  })

  app.put('/api/admin/gallery/settings', async request => {
    requireAdmin(request)
    const body = (request.body ?? {}) as Record<string, unknown>
    const current = deps.settings.getGalleryClassifierConfig()
    const model = typeof body.model === 'string' ? body.model.trim() : current.model
    const reasoning = typeof body.reasoning === 'string'
      ? body.reasoning.trim().toLowerCase()
      : current.reasoning
    try {
      await deps.classifier.validateModelSelection(model, reasoning)
    } catch (error) {
      throw new ApiError('UPSTREAM_INVALID', String((error as Error)?.message || error), 400)
    }
    const config = await deps.settings.setGalleryClassifierConfig({
      enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
      model: typeof body.model === 'string' ? body.model : undefined,
      reasoning,
      threshold: body.threshold === undefined ? undefined : Number(body.threshold),
      batchSize: body.batchSize === undefined ? undefined : Number(body.batchSize),
      minConfidence: body.minConfidence === undefined ? undefined : Number(body.minConfidence),
      idleOnly: typeof body.idleOnly === 'boolean' ? body.idleOnly : undefined,
    })
    if (config.enabled) deps.classifier.notifyImageAdded()
    return { config, status: deps.classifier.status() }
  })

  app.post('/api/admin/gallery/classifier/test', async request => {
    requireAdmin(request)
    const body = (request.body ?? {}) as { imageId?: unknown }
    let imageId = typeof body.imageId === 'string' ? body.imageId.trim() : ''
    if (!imageId) {
      const latest = await deps.store.list({ limit: 1 })
      imageId = latest.items[0]?.id || ''
    }
    if (!imageId) throw new ApiError('IMAGE_INVALID', '画廊里还没有可测试的图片', 404)
    return deps.classifier.test(imageId)
  })

  app.post('/api/admin/gallery/classify', async request => {
    requireAdmin(request)
    const body = (request.body ?? {}) as { mode?: unknown; ids?: unknown }
    const ids = Array.isArray(body.ids)
      ? body.ids.filter((item): item is string => typeof item === 'string' && Boolean(item.trim()))
      : []
    if (body.mode === 'all' || ids.length) {
      return deps.classifier.requestManual(ids)
    }
    return deps.classifier.requestPending()
  })

  app.post('/api/admin/gallery/reindex', async request => {
    requireAdmin(request)
    void deps.indexer.index(await deps.usage.entries())
      .then(() => deps.classifier.notifyImageAdded())
    return { started: true, progress: deps.indexer.progress() }
  })

  app.put('/api/admin/gallery/taxonomy', async request => {
    requireAdmin(request)
    const body = (request.body ?? {}) as { categories?: unknown }
    const result = await deps.store.replaceCategories(body.categories)
    return result
  })

  app.post('/api/admin/gallery/images/:id/reclassify', async request => {
    requireAdmin(request)
    const item = findImage(deps.store, request.params)
    return deps.classifier.requestManual([item.id])
  })
}

function findImage(store: GalleryStore, params: unknown): GalleryImageRecord {
  const id = (params as { id?: string } | undefined)?.id || ''
  if (!UUID_PATTERN.test(id)) throw new ApiError('IMAGE_INVALID', '无效的图片 ID', 400)
  const item = store.getById(id)
  if (!item) throw new ApiError('IMAGE_INVALID', '图片不存在', 404)
  return item
}

function galleryItemView(item: GalleryImageRecord): Record<string, unknown> {
  const base = `/api/gallery/images/${encodeURIComponent(item.id)}`
  return {
    id: item.id,
    imageId: item.id,
    name: item.displayName,
    originalName: item.originalName,
    prompt: item.prompt,
    negativePrompt: item.negativePrompt,
    model: item.model,
    source: item.source,
    assetCategory: item.assetCategory,
    ratio: item.ratio,
    resolution: item.resolution,
    width: item.width,
    height: item.height,
    bytes: item.bytes,
    mimeType: item.mimeType,
    createdAt: item.createdAt,
    ownerId: item.ownerId,
    ownerName: item.ownerName,
    classificationStatus: item.classificationStatus,
    categoryId: item.categoryId,
    categoryLabel: item.categoryLabel,
    tags: item.tags,
    confidence: item.confidence,
    classifierModel: item.classifierModel,
    classificationError: item.classificationError,
    classifiedAt: item.classifiedAt,
    fileUrl: `${base}/file`,
    thumbnailUrl: `${base}/thumbnail?size=320`,
    downloadUrl: `${base}/download`,
  }
}

async function sendOriginal(
  reply: FastifyReply,
  storage: ImageStorage,
  item: GalleryImageRecord,
) {
  try {
    const image = await storage.resolve(item.storagePath)
    return reply
      .header('Content-Type', item.mimeType || 'application/octet-stream')
      .header('Content-Length', image.byteLength)
      .header('Cache-Control', 'private, max-age=31536000, immutable')
      .header('X-Content-Type-Options', 'nosniff')
      .send(image)
  } catch (error) {
    return sendStorageError(reply, error)
  }
}

function sendStorageError(reply: FastifyReply, error: unknown) {
  if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
    throw new ApiError('IMAGE_INVALID', '图片文件不存在', 404)
  }
  if (error instanceof ApiError) throw error
  throw error
}

function safeDownloadName(item: GalleryImageRecord): string {
  const stem = String(item.displayName || '画境图片')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .trim()
    .slice(0, 80) || '画境图片'
  return `${stem}.${item.extension || 'png'}`
}

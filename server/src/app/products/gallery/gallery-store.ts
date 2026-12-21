import { createRequire } from 'node:module'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import initSqlJs, { type Database, type SqlValue } from 'sql.js'
import {
  DEFAULT_GALLERY_CATEGORIES,
  DEFAULT_TAXONOMY_VERSION,
  normalizeCategories,
  type GalleryCategory,
} from './taxonomy.js'

const require = createRequire(import.meta.url)

export type ClassificationStatus = 'pending' | 'processing' | 'classified' | 'review' | 'failed'

export interface GalleryImageRecord {
  id: string
  ownerId: string
  ownerName: string
  source: string
  originalName: string
  displayName: string
  prompt: string
  negativePrompt: string
  model: string
  assetCategory: string
  ratio: string
  resolution: string
  width: number
  height: number
  bytes: number
  mimeType: string
  extension: string
  sha256: string
  storagePath: string
  originalPath: string
  usageId: string
  batchId: string
  createdAt: string
  classificationStatus: ClassificationStatus
  categoryId: string
  categoryLabel: string
  tags: string[]
  confidence: number | null
  classifierModel: string
  taxonomyVersion: number
  classificationError: string
  classifiedAt: string
}

export interface RegisterGalleryImageInput {
  id?: string
  ownerId?: string
  ownerName?: string
  source?: string
  originalName?: string
  displayName: string
  prompt: string
  negativePrompt?: string
  model?: string
  assetCategory?: string
  ratio?: string
  resolution?: string
  width?: number
  height?: number
  bytes: number
  mimeType: string
  extension: string
  sha256: string
  storagePath: string
  originalPath?: string
  usageId?: string
  batchId?: string
  createdAt?: string
  classificationStatus?: ClassificationStatus
}

export interface GalleryListQuery {
  cursor?: string
  limit?: number
  query?: string
  categoryId?: string
  source?: string
  ownerId?: string
  status?: string
}

export interface GalleryListResult {
  items: GalleryImageRecord[]
  total: number
  nextCursor: string
}

export interface GalleryStats {
  total: number
  pending: number
  processing: number
  classified: number
  review: number
  failed: number
  categories: Array<{ id: string; name: string; count: number }>
}

export interface ClassificationResultInput {
  categoryId: string
  categoryLabel: string
  tags: string[]
  confidence: number
  classifierModel: string
  taxonomyVersion: number
  status: ClassificationStatus
  error?: string
}

export interface StorageMoveRecord {
  id: string
  imageId: string
  fromPath: string
  toPath: string
  state: string
  error: string
  createdAt: string
  updatedAt: string
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS gallery_images (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL DEFAULT '',
  owner_name TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT '',
  original_name TEXT NOT NULL DEFAULT '',
  display_name TEXT NOT NULL DEFAULT '',
  prompt TEXT NOT NULL DEFAULT '',
  negative_prompt TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  asset_category TEXT NOT NULL DEFAULT '',
  ratio TEXT NOT NULL DEFAULT '',
  resolution TEXT NOT NULL DEFAULT '',
  width INTEGER NOT NULL DEFAULT 0,
  height INTEGER NOT NULL DEFAULT 0,
  bytes INTEGER NOT NULL DEFAULT 0,
  mime_type TEXT NOT NULL DEFAULT '',
  extension TEXT NOT NULL DEFAULT '',
  sha256 TEXT NOT NULL DEFAULT '',
  storage_path TEXT NOT NULL UNIQUE,
  original_path TEXT NOT NULL DEFAULT '',
  usage_id TEXT NOT NULL DEFAULT '',
  batch_id TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  classification_status TEXT NOT NULL DEFAULT 'pending',
  category_id TEXT NOT NULL DEFAULT '',
  category_label TEXT NOT NULL DEFAULT '',
  tags_json TEXT NOT NULL DEFAULT '[]',
  confidence REAL,
  classifier_model TEXT NOT NULL DEFAULT '',
  taxonomy_version INTEGER NOT NULL DEFAULT 1,
  classification_error TEXT NOT NULL DEFAULT '',
  classification_attempts INTEGER NOT NULL DEFAULT 0,
  classified_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_gallery_images_created ON gallery_images(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_gallery_images_status ON gallery_images(classification_status, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_gallery_images_category ON gallery_images(category_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_gallery_images_source ON gallery_images(source, created_at DESC);
CREATE TABLE IF NOT EXISTS image_aliases (
  path TEXT PRIMARY KEY,
  image_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_image_aliases_image ON image_aliases(image_id);
CREATE TABLE IF NOT EXISTS storage_moves (
  id TEXT PRIMARY KEY,
  image_id TEXT NOT NULL,
  from_path TEXT NOT NULL,
  to_path TEXT NOT NULL,
  state TEXT NOT NULL,
  error TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_storage_moves_state ON storage_moves(state, created_at ASC);
CREATE TABLE IF NOT EXISTS gallery_categories (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS gallery_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`

const IMAGE_COLUMNS = `
  id, owner_id, owner_name, source, original_name, display_name, prompt, negative_prompt,
  model, asset_category, ratio, resolution, width, height, bytes, mime_type, extension,
  sha256, storage_path, original_path, usage_id, batch_id, created_at,
  classification_status, category_id, category_label, tags_json, confidence,
  classifier_model, taxonomy_version, classification_error, classified_at
`

export class GalleryStore {
  private readonly file: string
  private readonly now: () => Date
  private db!: Database
  private writes: Promise<void> = Promise.resolve()
  private initialized = false

  constructor(file: string, now = () => new Date()) {
    this.file = file
    this.now = now
  }

  async init(log: (message: string) => void = () => {}): Promise<void> {
    if (this.initialized) return
    const wasmPath = require.resolve('sql.js/dist/sql-wasm.wasm')
    const SQL = await initSqlJs({ locateFile: () => wasmPath })

    let bytes: Uint8Array | undefined
    try {
      bytes = new Uint8Array(await readFile(this.file))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }

    if (bytes) {
      try {
        this.db = new SQL.Database(bytes)
      } catch {
        const corrupt = `${this.file}.corrupt-${Date.now()}`
        await rename(this.file, corrupt).catch(() => {})
        log(`画廊数据库损坏，已保留为 ${corrupt} 并重新建立索引`)
        this.db = new SQL.Database()
      }
    } else {
      this.db = new SQL.Database()
    }

    this.db.run(SCHEMA)
    this.ensureColumn('gallery_images', 'classification_attempts', 'INTEGER NOT NULL DEFAULT 0')
    this.seedTaxonomy()
    this.db.run(
      "UPDATE gallery_images SET category_id = 'uncategorized', category_label = '未分类' WHERE category_id = ''",
    )
    await this.persist()
    this.initialized = true
  }

  async close(): Promise<void> {
    await this.writes.catch(() => {})
    if (this.initialized) this.db.close()
    this.initialized = false
  }

  async registerImage(input: RegisterGalleryImageInput): Promise<GalleryImageRecord> {
    let result!: GalleryImageRecord
    await this.mutate(() => {
      const existing = this.findByPathSync(input.storagePath)
      if (existing) {
        const merged = mergeRegisterInput(existing, input)
        if (hasMetadataChange(existing, merged)) this.updateRecordMetadata(merged)
        result = merged
        return
      }
      const record = this.createRecord(input)
      this.insertRecord(record)
      this.insertAlias(record.originalPath || record.storagePath, record.id)
      if (record.storagePath !== (record.originalPath || record.storagePath)) {
        this.insertAlias(record.storagePath, record.id)
      }
      result = record
    })
    return result
  }

  async registerImages(inputs: RegisterGalleryImageInput[]): Promise<GalleryImageRecord[]> {
    const inserted: GalleryImageRecord[] = []
    await this.mutate(() => {
      for (const input of inputs) {
        const existing = this.findByPathSync(input.storagePath)
        if (existing) {
          const merged = mergeRegisterInput(existing, input)
          if (hasMetadataChange(existing, merged)) this.updateRecordMetadata(merged)
          inserted.push(merged)
          continue
        }
        const record = this.createRecord(input)
        this.insertRecord(record)
        this.insertAlias(record.originalPath || record.storagePath, record.id)
        inserted.push(record)
      }
    })
    return inserted
  }

  getById(id: string): GalleryImageRecord | null {
    this.assertReady()
    const rows = this.query(`SELECT ${IMAGE_COLUMNS} FROM gallery_images WHERE id = ? LIMIT 1`, [id])
    return rows[0] ? toRecord(rows[0]) : null
  }

  findByPath(relativePath: string): GalleryImageRecord | null {
    this.assertReady()
    const normalized = normalizeRelativePath(relativePath)
    if (!normalized) return null
    return this.findByPathSync(normalized)
  }

  async list(query: GalleryListQuery = {}): Promise<GalleryListResult> {
    this.assertReady()
    const limit = Math.min(100, Math.max(1, Math.floor(Number(query.limit) || 40)))
    const where: string[] = []
    const params: SqlValue[] = []
    const keyword = String(query.query || '').trim().toLowerCase()
    if (keyword) {
      where.push(
        "(lower(display_name) LIKE ? ESCAPE '\\' OR lower(original_name) LIKE ? ESCAPE '\\' " +
        "OR lower(prompt) LIKE ? ESCAPE '\\' OR lower(model) LIKE ? ESCAPE '\\')",
      )
      const like = `%${escapeLike(keyword)}%`
      params.push(like, like, like, like)
    }
    if (query.categoryId) {
      where.push('category_id = ?')
      params.push(query.categoryId)
    }
    if (query.source) {
      where.push('source = ?')
      params.push(query.source)
    }
    if (query.ownerId) {
      where.push('owner_id = ?')
      params.push(query.ownerId)
    }
    if (query.status) {
      where.push('classification_status = ?')
      params.push(query.status)
    }

    const baseWhere = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const totalRows = this.query(`SELECT COUNT(*) AS count FROM gallery_images ${baseWhere}`, params)
    const total = Number(totalRows[0]?.count || 0)

    const cursor = decodeCursor(query.cursor)
    const pageWhere = [...where]
    const pageParams = [...params]
    if (cursor) {
      pageWhere.push('(created_at < ? OR (created_at = ? AND id < ?))')
      pageParams.push(cursor.createdAt, cursor.createdAt, cursor.id)
    }
    const pageSql = pageWhere.length ? `WHERE ${pageWhere.join(' AND ')}` : ''
    const rows = this.query(
      `SELECT ${IMAGE_COLUMNS} FROM gallery_images
       ${pageSql}
       ORDER BY created_at DESC, id DESC
       LIMIT ?`,
      [...pageParams, limit + 1],
    )
    const hasMore = rows.length > limit
    const items = rows.slice(0, limit).map(toRecord)
    const last = items[items.length - 1]
    return {
      items,
      total,
      nextCursor: hasMore && last ? encodeCursor({ createdAt: last.createdAt, id: last.id }) : '',
    }
  }

  stats(): GalleryStats {
    this.assertReady()
    const counts = this.query(
      `SELECT classification_status, COUNT(*) AS count
       FROM gallery_images GROUP BY classification_status`,
    )
    const status = new Map(counts.map(row => [String(row.classification_status), Number(row.count)]))
    const categoryRows = this.query(
      `SELECT g.id, g.name, COUNT(i.id) AS count
       FROM gallery_categories g
       LEFT JOIN gallery_images i ON i.category_id = g.id
       GROUP BY g.id, g.name, g.sort_order
       ORDER BY g.sort_order ASC`,
    )
    return {
      total: [...status.values()].reduce((sum, count) => sum + count, 0),
      pending: status.get('pending') || 0,
      processing: status.get('processing') || 0,
      classified: status.get('classified') || 0,
      review: status.get('review') || 0,
      failed: status.get('failed') || 0,
      categories: categoryRows.map(row => ({
        id: String(row.id),
        name: String(row.name),
        count: Number(row.count || 0),
      })),
    }
  }

  pendingCount(): number {
    this.assertReady()
    const rows = this.query("SELECT COUNT(*) AS count FROM gallery_images WHERE classification_status = 'pending'")
    return Number(rows[0]?.count || 0)
  }

  listPending(limit: number): GalleryImageRecord[] {
    this.assertReady()
    const safeLimit = Math.min(100, Math.max(1, Math.floor(limit)))
    return this.query(
      `SELECT ${IMAGE_COLUMNS} FROM gallery_images
       WHERE classification_status = 'pending'
       ORDER BY created_at ASC, id ASC LIMIT ?`,
      [safeLimit],
    ).map(toRecord)
  }

  async resetInterrupted(): Promise<number> {
    this.assertReady()
    const count = Number(
      this.query("SELECT COUNT(*) AS count FROM gallery_images WHERE classification_status = 'processing'")[0]?.count || 0,
    )
    if (!count) return 0
    await this.mutate(() => {
      this.db.run(
        "UPDATE gallery_images SET classification_status = 'pending' WHERE classification_status = 'processing'",
      )
    })
    return count
  }

  async markProcessing(id: string): Promise<void> {
    await this.mutate(() => {
      this.db.run(
        "UPDATE gallery_images SET classification_status = 'processing', classification_error = '' WHERE id = ?",
        [id],
      )
    })
  }

  async markFailed(id: string, error: string): Promise<void> {
    await this.mutate(() => {
      this.db.run(
        `UPDATE gallery_images SET
          classification_attempts = classification_attempts + 1,
          classification_status = CASE
            WHEN classification_attempts + 1 >= 3 THEN 'failed'
            ELSE 'pending'
          END,
          classification_error = ?,
          classified_at = ?
         WHERE id = ?`,
        [error.slice(0, 1000), this.now().toISOString(), id],
      )
    })
  }

  async requeue(ids: string[] = []): Promise<number> {
    this.assertReady()
    const unique = [...new Set(ids.filter(Boolean))]
    const count = unique.length
      ? Number(
          this.query(
            `SELECT COUNT(*) AS count FROM gallery_images WHERE id IN (${unique.map(() => '?').join(',')})`,
            unique,
          )[0]?.count || 0,
        )
      : Number(this.query('SELECT COUNT(*) AS count FROM gallery_images')[0]?.count || 0)
    if (!count) return 0
    await this.mutate(() => {
      if (unique.length) {
        this.db.run(
          `UPDATE gallery_images SET
            classification_status = 'pending',
            classification_attempts = 0,
            classification_error = ''
           WHERE id IN (${unique.map(() => '?').join(',')})`,
          unique,
        )
      } else {
        this.db.run(
          `UPDATE gallery_images SET
            classification_status = 'pending',
            classification_attempts = 0,
            classification_error = ''
          `,
        )
      }
    })
    return count
  }

  async requeueUncategorized(): Promise<number> {
    this.assertReady()
    const count = Number(
      this.query(
        `SELECT COUNT(*) AS count FROM gallery_images
         WHERE classification_status IN ('pending', 'review', 'failed')`,
      )[0]?.count || 0,
    )
    if (!count) return 0
    await this.mutate(() => {
      this.db.run(
        `UPDATE gallery_images SET
          classification_status = 'pending',
          classification_attempts = 0,
          classification_error = ''
         WHERE classification_status IN ('pending', 'review', 'failed')`,
      )
    })
    return count
  }

  async completeClassification(
    id: string,
    result: ClassificationResultInput,
    nextStoragePath?: string,
    expectedStatus?: ClassificationStatus,
  ): Promise<GalleryImageRecord | null> {
    let applied = false
    await this.mutate(() => {
      const before = this.getById(id)
      if (!before) return
      if (expectedStatus && before.classificationStatus !== expectedStatus) return
      if (nextStoragePath && nextStoragePath !== before.storagePath) {
        this.insertAlias(before.storagePath, id)
        this.db.run('UPDATE gallery_images SET storage_path = ? WHERE id = ?', [nextStoragePath, id])
        this.insertAlias(nextStoragePath, id)
      }
      this.db.run(
        `UPDATE gallery_images SET
          classification_status = ?,
          category_id = ?,
          category_label = ?,
          tags_json = ?,
          confidence = ?,
          classifier_model = ?,
          taxonomy_version = ?,
          classification_error = ?,
          classified_at = ?
         WHERE id = ?`,
        [
          result.status,
          result.categoryId,
          result.categoryLabel,
          JSON.stringify(result.tags),
          result.confidence,
          result.classifierModel,
          result.taxonomyVersion,
          result.error || '',
          this.now().toISOString(),
          id,
        ],
      )
      applied = true
    })
    return applied ? this.getById(id) : null
  }

  async beginMove(imageId: string, fromPath: string, toPath: string): Promise<string> {
    const id = randomUUID()
    await this.mutate(() => {
      const timestamp = this.now().toISOString()
      this.db.run(
        `INSERT INTO storage_moves (id, image_id, from_path, to_path, state, error, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'prepared', '', ?, ?)`,
        [id, imageId, fromPath, toPath, timestamp, timestamp],
      )
    })
    return id
  }

  async finishMove(moveId: string): Promise<void> {
    await this.mutate(() => {
      this.db.run(
        "UPDATE storage_moves SET state = 'done', updated_at = ? WHERE id = ?",
        [this.now().toISOString(), moveId],
      )
    })
  }

  async updateStoragePath(id: string, nextStoragePath: string): Promise<GalleryImageRecord | null> {
    const next = normalizeRelativePath(nextStoragePath)
    await this.mutate(() => {
      const before = this.getById(id)
      if (!before || !next || before.storagePath === next) return
      this.insertAlias(before.storagePath, id)
      this.insertAlias(next, id)
      this.db.run('UPDATE gallery_images SET storage_path = ? WHERE id = ?', [next, id])
    })
    return this.getById(id)
  }

  async failMove(moveId: string, error: string): Promise<void> {
    await this.mutate(() => {
      this.db.run(
        "UPDATE storage_moves SET state = 'failed', error = ?, updated_at = ? WHERE id = ?",
        [error.slice(0, 1000), this.now().toISOString(), moveId],
      )
    })
  }

  incompleteMoves(): StorageMoveRecord[] {
    this.assertReady()
    return this.query(
      "SELECT * FROM storage_moves WHERE state = 'prepared' ORDER BY created_at ASC",
    ).map(row => ({
      id: String(row.id),
      imageId: String(row.image_id),
      fromPath: String(row.from_path),
      toPath: String(row.to_path),
      state: String(row.state),
      error: String(row.error || ''),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    }))
  }

  categories(): GalleryCategory[] {
    this.assertReady()
    return this.query(
      'SELECT id, name, description, sort_order, enabled FROM gallery_categories ORDER BY sort_order ASC',
    ).map(row => ({
      id: String(row.id),
      name: String(row.name),
      description: String(row.description || ''),
      sortOrder: Number(row.sort_order || 0),
      enabled: row.enabled !== 0,
    }))
  }

  taxonomyVersion(): number {
    this.assertReady()
    const row = this.query("SELECT value FROM gallery_meta WHERE key = 'taxonomy_version' LIMIT 1")[0]
    return Number(row?.value) || DEFAULT_TAXONOMY_VERSION
  }

  async replaceCategories(input: unknown): Promise<{ categories: GalleryCategory[]; version: number }> {
    const categories = normalizeCategories(input)
    const version = this.taxonomyVersion() + 1
    await this.mutate(() => {
      this.db.run('DELETE FROM gallery_categories')
      for (const category of categories) {
        this.db.run(
          `INSERT INTO gallery_categories (id, name, description, sort_order, enabled)
           VALUES (?, ?, ?, ?, ?)`,
          [category.id, category.name, category.description, category.sortOrder, category.enabled ? 1 : 0],
        )
      }
      this.setMeta('taxonomy_version', String(version))
    })
    return { categories: this.categories(), version }
  }

  private seedTaxonomy(): void {
    const row = this.query('SELECT COUNT(*) AS count FROM gallery_categories')[0]
    if (Number(row?.count || 0) === 0) {
      for (const category of DEFAULT_GALLERY_CATEGORIES) {
        this.db.run(
          `INSERT INTO gallery_categories (id, name, description, sort_order, enabled)
           VALUES (?, ?, ?, ?, ?)`,
          [category.id, category.name, category.description, category.sortOrder, category.enabled ? 1 : 0],
        )
      }
    }
    const versionRow = this.query("SELECT value FROM gallery_meta WHERE key = 'taxonomy_version' LIMIT 1")[0]
    if (!versionRow) this.setMeta('taxonomy_version', String(DEFAULT_TAXONOMY_VERSION))
  }

  private setMeta(key: string, value: string): void {
    this.db.run(
      'INSERT INTO gallery_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      [key, value],
    )
  }

  private ensureColumn(table: string, column: string, definition: string): void {
    const columns = this.query(`PRAGMA table_info(${table})`)
    if (columns.some(item => String(item.name) === column)) return
    this.db.run(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`)
  }

  private createRecord(input: RegisterGalleryImageInput): GalleryImageRecord {
    const id = input.id || randomUUID()
    const createdAt = input.createdAt || this.now().toISOString()
    return {
      id,
      ownerId: input.ownerId || '',
      ownerName: input.ownerName || '',
      source: input.source || '',
      originalName: input.originalName || input.displayName,
      displayName: input.displayName,
      prompt: input.prompt || '',
      negativePrompt: input.negativePrompt || '',
      model: input.model || '',
      assetCategory: input.assetCategory || '',
      ratio: input.ratio || '',
      resolution: input.resolution || '',
      width: Math.max(0, Math.round(Number(input.width) || 0)),
      height: Math.max(0, Math.round(Number(input.height) || 0)),
      bytes: Math.max(0, Math.round(Number(input.bytes) || 0)),
      mimeType: input.mimeType,
      extension: input.extension.toLowerCase().replace(/^\./, ''),
      sha256: input.sha256,
      storagePath: normalizeRelativePath(input.storagePath),
      originalPath: normalizeRelativePath(input.originalPath || input.storagePath),
      usageId: input.usageId || '',
      batchId: input.batchId || '',
      createdAt,
      classificationStatus: input.classificationStatus || 'pending',
      categoryId: 'uncategorized',
      categoryLabel: '未分类',
      tags: [],
      confidence: null,
      classifierModel: '',
      taxonomyVersion: this.taxonomyVersion(),
      classificationError: '',
      classifiedAt: '',
    }
  }

  private insertRecord(record: GalleryImageRecord): void {
    this.db.run(
      `INSERT INTO gallery_images (
        id, owner_id, owner_name, source, original_name, display_name, prompt, negative_prompt,
        model, asset_category, ratio, resolution, width, height, bytes, mime_type, extension,
        sha256, storage_path, original_path, usage_id, batch_id, created_at,
        classification_status, category_id, category_label, tags_json, confidence,
        classifier_model, taxonomy_version, classification_error, classified_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        record.id,
        record.ownerId,
        record.ownerName,
        record.source,
        record.originalName,
        record.displayName,
        record.prompt,
        record.negativePrompt,
        record.model,
        record.assetCategory,
        record.ratio,
        record.resolution,
        record.width,
        record.height,
        record.bytes,
        record.mimeType,
        record.extension,
        record.sha256,
        record.storagePath,
        record.originalPath,
        record.usageId,
        record.batchId,
        record.createdAt,
        record.classificationStatus,
        record.categoryId,
        record.categoryLabel,
        JSON.stringify(record.tags),
        record.confidence,
        record.classifierModel,
        record.taxonomyVersion,
        record.classificationError,
        record.classifiedAt,
      ],
    )
  }

  private updateRecordMetadata(record: GalleryImageRecord): void {
    this.db.run(
      `UPDATE gallery_images SET
        owner_id = ?,
        owner_name = ?,
        source = ?,
        original_name = ?,
        display_name = ?,
        prompt = ?,
        negative_prompt = ?,
        model = ?,
        asset_category = ?,
        ratio = ?,
        resolution = ?,
        width = ?,
        height = ?,
        bytes = ?,
        mime_type = ?,
        extension = ?,
        sha256 = ?,
        original_path = ?,
        usage_id = ?,
        batch_id = ?,
        created_at = ?
       WHERE id = ?`,
      [
        record.ownerId,
        record.ownerName,
        record.source,
        record.originalName,
        record.displayName,
        record.prompt,
        record.negativePrompt,
        record.model,
        record.assetCategory,
        record.ratio,
        record.resolution,
        record.width,
        record.height,
        record.bytes,
        record.mimeType,
        record.extension,
        record.sha256,
        record.originalPath,
        record.usageId,
        record.batchId,
        record.createdAt,
        record.id,
      ],
    )
  }

  private insertAlias(path: string, imageId: string): void {
    const normalized = normalizeRelativePath(path)
    if (!normalized) return
    this.db.run(
      `INSERT INTO image_aliases (path, image_id, created_at)
       VALUES (?, ?, ?)
       ON CONFLICT(path) DO UPDATE SET image_id = excluded.image_id`,
      [normalized, imageId, this.now().toISOString()],
    )
  }

  private findByPathSync(relativePath: string): GalleryImageRecord | null {
    const normalized = normalizeRelativePath(relativePath)
    if (!normalized) return null
    const direct = this.query(
      `SELECT ${IMAGE_COLUMNS} FROM gallery_images WHERE storage_path = ? LIMIT 1`,
      [normalized],
    )
    if (direct[0]) return toRecord(direct[0])
    const alias = this.query(
      `SELECT i.* FROM image_aliases a
       JOIN gallery_images i ON i.id = a.image_id
       WHERE a.path = ? LIMIT 1`,
      [normalized],
    )
    return alias[0] ? toRecord(alias[0]) : null
  }

  private async mutate<T>(runner: () => T): Promise<T> {
    const task = this.writes.then(async () => {
      this.db.run('BEGIN TRANSACTION')
      let result: T
      try {
        result = runner()
        this.db.run('COMMIT')
      } catch (error) {
        this.db.run('ROLLBACK')
        throw error
      }
      await this.persist()
      return result
    })
    this.writes = task.then(() => undefined, () => undefined)
    return task
  }

  private async persist(): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true })
    const temp = `${this.file}.tmp`
    await writeFile(temp, Buffer.from(this.db.export()))
    await rename(temp, this.file)
  }

  private query(sql: string, params: SqlValue[] = []): Array<Record<string, SqlValue>> {
    const statement = this.db.prepare(sql)
    try {
      statement.bind(params)
      const rows: Array<Record<string, SqlValue>> = []
      while (statement.step()) rows.push(statement.getAsObject())
      return rows
    } finally {
      statement.free()
    }
  }

  private assertReady(): void {
    if (!this.initialized) throw new Error('画廊数据库尚未初始化')
  }
}

function toRecord(row: Record<string, SqlValue>): GalleryImageRecord {
  let tags: string[] = []
  try {
    const parsed = JSON.parse(String(row.tags_json || '[]'))
    if (Array.isArray(parsed)) {
      tags = parsed.filter((item): item is string => typeof item === 'string').slice(0, 20)
    }
  } catch {
    tags = []
  }
  return {
    id: String(row.id),
    ownerId: String(row.owner_id || ''),
    ownerName: String(row.owner_name || ''),
    source: String(row.source || ''),
    originalName: String(row.original_name || ''),
    displayName: String(row.display_name || ''),
    prompt: String(row.prompt || ''),
    negativePrompt: String(row.negative_prompt || ''),
    model: String(row.model || ''),
    assetCategory: String(row.asset_category || ''),
    ratio: String(row.ratio || ''),
    resolution: String(row.resolution || ''),
    width: Number(row.width || 0),
    height: Number(row.height || 0),
    bytes: Number(row.bytes || 0),
    mimeType: String(row.mime_type || ''),
    extension: String(row.extension || ''),
    sha256: String(row.sha256 || ''),
    storagePath: String(row.storage_path || ''),
    originalPath: String(row.original_path || ''),
    usageId: String(row.usage_id || ''),
    batchId: String(row.batch_id || ''),
    createdAt: String(row.created_at || ''),
    classificationStatus: normalizeStatus(row.classification_status),
    categoryId: String(row.category_id || ''),
    categoryLabel: String(row.category_label || ''),
    tags,
    confidence: row.confidence === null || row.confidence === undefined ? null : Number(row.confidence),
    classifierModel: String(row.classifier_model || ''),
    taxonomyVersion: Number(row.taxonomy_version || DEFAULT_TAXONOMY_VERSION),
    classificationError: String(row.classification_error || ''),
    classifiedAt: String(row.classified_at || ''),
  }
}

function normalizeStatus(value: SqlValue | undefined): ClassificationStatus {
  if (value === 'processing' || value === 'classified' || value === 'review' || value === 'failed') return value
  return 'pending'
}

function mergeRegisterInput(
  existing: GalleryImageRecord,
  input: RegisterGalleryImageInput,
): GalleryImageRecord {
  return {
    ...existing,
    ownerId: input.ownerId || existing.ownerId,
    ownerName: input.ownerName || existing.ownerName,
    source: input.source || existing.source,
    originalName: input.originalName || existing.originalName,
    displayName: input.displayName || existing.displayName,
    prompt: input.prompt || existing.prompt,
    negativePrompt: input.negativePrompt || existing.negativePrompt,
    model: input.model || existing.model,
    assetCategory: input.assetCategory || existing.assetCategory,
    ratio: input.ratio || existing.ratio,
    resolution: input.resolution || existing.resolution,
    width: Number(input.width) > 0 ? Math.round(Number(input.width)) : existing.width,
    height: Number(input.height) > 0 ? Math.round(Number(input.height)) : existing.height,
    bytes: Number(input.bytes) > 0 ? Math.round(Number(input.bytes)) : existing.bytes,
    mimeType: input.mimeType || existing.mimeType,
    extension: input.extension ? input.extension.toLowerCase().replace(/^\./, '') : existing.extension,
    sha256: input.sha256 || existing.sha256,
    originalPath: existing.originalPath || input.originalPath || normalizeRelativePath(input.storagePath),
    usageId: input.usageId || existing.usageId,
    batchId: input.batchId || existing.batchId,
    createdAt: input.createdAt || existing.createdAt,
  }
}

function hasMetadataChange(before: GalleryImageRecord, after: GalleryImageRecord): boolean {
  const fields: Array<keyof GalleryImageRecord> = [
    'ownerId',
    'ownerName',
    'source',
    'originalName',
    'displayName',
    'prompt',
    'negativePrompt',
    'model',
    'assetCategory',
    'ratio',
    'resolution',
    'width',
    'height',
    'bytes',
    'mimeType',
    'extension',
    'sha256',
    'originalPath',
    'usageId',
    'batchId',
    'createdAt',
  ]
  return fields.some(field => before[field] !== after[field])
}

export function normalizeRelativePath(value: string): string {
  return String(value || '')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .split('/')
    .filter(segment => segment && segment !== '.')
    .join('/')
}

interface CursorValue {
  createdAt: string
  id: string
}

function encodeCursor(cursor: CursorValue): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url')
}

function decodeCursor(value: unknown): CursorValue | null {
  if (typeof value !== 'string' || !value) return null
  try {
    const parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as Partial<CursorValue>
    if (typeof parsed.createdAt !== 'string' || typeof parsed.id !== 'string') return null
    return { createdAt: parsed.createdAt, id: parsed.id }
  } catch {
    return null
  }
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, character => `\\${character}`)
}

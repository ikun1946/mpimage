import { readdir, readFile, stat } from 'node:fs/promises'
import { extname, join } from 'node:path'
import type { UsageEntry } from '../../../services/usage-store.js'
import { detectImageType, readImageSize } from '../images/imaging.js'
import {
  normalizeRelativePath,
  type GalleryStore,
  type RegisterGalleryImageInput,
} from './gallery-store.js'
import { sha256 } from './gallery-media.js'

const EXCLUDED_DIRECTORIES = new Set(['参考图', '参考图-待审核'])
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp'])
const BATCH_SIZE = 20

export interface GalleryIndexProgress {
  running: boolean
  scanned: number
  indexed: number
  skipped: number
  failed: number
  startedAt: string
  finishedAt: string
  error: string
}

export class GalleryIndexer {
  private readonly storageRoot: string
  private readonly store: GalleryStore
  private readonly log: (message: string) => void
  private state: GalleryIndexProgress = emptyProgress()

  constructor(storageRoot: string, store: GalleryStore, log: (message: string) => void = () => {}) {
    this.storageRoot = storageRoot
    this.store = store
    this.log = log
  }

  progress(): GalleryIndexProgress {
    return { ...this.state }
  }

  async index(usageEntries: UsageEntry[] = []): Promise<GalleryIndexProgress> {
    if (this.state.running) return this.progress()
    this.state = {
      running: true,
      scanned: 0,
      indexed: 0,
      skipped: 0,
      failed: 0,
      startedAt: new Date().toISOString(),
      finishedAt: '',
      error: '',
    }

    try {
      const files = await this.collectFiles()
      const usageByPath = new Map(
        usageEntries.map(entry => [normalizeRelativePath(entry.relativePath), entry]),
      )
      for (let offset = 0; offset < files.length; offset += BATCH_SIZE) {
        const batch = files.slice(offset, offset + BATCH_SIZE)
        const pending: Array<{
          absolutePath: string
          relativePath: string
          stat: Awaited<ReturnType<typeof stat>>
        }> = []
        for (const file of batch) {
          this.state.scanned += 1
          if (this.store.findByPath(file.relativePath)) {
            this.state.skipped += 1
            continue
          }
          pending.push(file)
        }
        const prepared = await Promise.allSettled(
          pending.map(file => this.buildInput(file, usageByPath.get(file.relativePath))),
        )
        const inputs: RegisterGalleryImageInput[] = []
        for (const result of prepared) {
          if (result.status === 'fulfilled') inputs.push(result.value)
          else this.state.failed += 1
        }
        if (inputs.length) {
          const inserted = await this.store.registerImages(inputs)
          this.state.indexed += inserted.length
          this.state.skipped += inputs.length - inserted.length
        }
      }
    } catch (error) {
      this.state.error = String((error as Error)?.message || error)
    } finally {
      this.state.running = false
      this.state.finishedAt = new Date().toISOString()
      this.log(
        `画廊索引完成：发现 ${this.state.scanned} 张，新增 ${this.state.indexed} 张，已存在 ${this.state.skipped} 张，失败 ${this.state.failed} 张`,
      )
    }
    return this.progress()
  }

  private async buildInput(
    file: { absolutePath: string; relativePath: string; stat: Awaited<ReturnType<typeof stat>> },
    usage: UsageEntry | undefined,
  ): Promise<RegisterGalleryImageInput> {
    const buffer = await readFile(file.absolutePath)
    const detected = detectImageType(buffer)
    const size = readImageSize(buffer)
    const extension = detected.extension
    const displayName = usage?.name || baseDisplayName(file.relativePath)
    const topCategory = file.relativePath.split('/')[0] || ''
    return {
      ownerId: usage?.userId || '',
      ownerName: usage?.displayName || usage?.username || '',
      source: usage?.source || 'gallery',
      originalName: displayName,
      displayName,
      prompt: usage?.prompt || '',
      model: usage?.model || '',
      assetCategory: usage?.category || (topCategory.startsWith('gallery') ? '' : topCategory),
      ratio: usage?.ratio || '',
      resolution: usage?.resolution || '',
      width: usage?.width || size?.width || 0,
      height: usage?.height || size?.height || 0,
      bytes: buffer.byteLength,
      mimeType: detected.mimeType,
      extension,
      sha256: sha256(buffer),
      storagePath: file.relativePath,
      originalPath: file.relativePath,
      usageId: usage?.id || '',
      batchId: usage?.batchId || '',
      createdAt: usage?.createdAt || file.stat.mtime.toISOString(),
    }
  }

  private async collectFiles(): Promise<
    Array<{ absolutePath: string; relativePath: string; stat: Awaited<ReturnType<typeof stat>> }>
  > {
    const result: Array<{
      absolutePath: string
      relativePath: string
      stat: Awaited<ReturnType<typeof stat>>
    }> = []
    await this.walk(this.storageRoot, '', result)
    result.sort((first, second) => first.relativePath.localeCompare(second.relativePath, 'zh-CN'))
    return result
  }

  private async walk(
    directory: string,
    relativeDirectory: string,
    output: Array<{
      absolutePath: string
      relativePath: string
      stat: Awaited<ReturnType<typeof stat>>
    }>,
  ): Promise<void> {
    let entries
    try {
      entries = await readdir(directory, { withFileTypes: true })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      throw error
    }

    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      const absolutePath = join(directory, entry.name)
      const relativePath = normalizeRelativePath(relativeDirectory ? join(relativeDirectory, entry.name) : entry.name)
      if (entry.isDirectory()) {
        if (EXCLUDED_DIRECTORIES.has(entry.name)) continue
        await this.walk(absolutePath, relativePath, output)
        continue
      }
      if (!entry.isFile() || !IMAGE_EXTENSIONS.has(extname(entry.name).toLowerCase())) continue
      output.push({
        absolutePath,
        relativePath,
        stat: await stat(absolutePath),
      })
    }
  }
}

function emptyProgress(): GalleryIndexProgress {
  return {
    running: false,
    scanned: 0,
    indexed: 0,
    skipped: 0,
    failed: 0,
    startedAt: '',
    finishedAt: '',
    error: '',
  }
}

function baseDisplayName(relativePath: string): string {
  const filename = relativePath.split('/').pop() || relativePath
  const extension = extname(filename)
  const stem = filename.slice(0, Math.max(0, filename.length - extension.length))
  return stem.replace(/-\d+x\d+(?:-\d+)?$/i, '').trim() || stem || '未命名图片'
}

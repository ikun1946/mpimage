import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import sharp from 'sharp'

export function sha256(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex')
}

export class GalleryThumbnailService {
  private readonly directory: string
  private readonly inflight = new Map<string, Promise<Buffer>>()

  constructor(directory: string) {
    this.directory = directory
  }

  async thumbnail(imageId: string, source: Buffer, requestedSize: number): Promise<Buffer> {
    const size = normalizeThumbnailSize(requestedSize)
    const file = join(this.directory, `${imageId}-${size}.webp`)
    try {
      return await readFile(file)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }

    const existing = this.inflight.get(file)
    if (existing) return existing

    const task = sharp(source, { failOn: 'none' })
      .rotate()
      .resize({ width: size, height: size, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 78, effort: 4 })
      .toBuffer()
      .then(async output => {
        await mkdir(this.directory, { recursive: true })
        const temp = `${file}.tmp`
        await writeFile(temp, output)
        await rename(temp, file)
        return output
      })
      .finally(() => {
        this.inflight.delete(file)
      })
    this.inflight.set(file, task)
    return task
  }

  async clear(imageId: string): Promise<void> {
    for (const size of [160, 320, 480, 640]) {
      await rm(join(this.directory, `${imageId}-${size}.webp`), { force: true }).catch(() => {})
    }
  }
}

export async function classifierPreviewDataUrl(buffer: Buffer, mimeType: string): Promise<string> {
  try {
    const output = await sharp(buffer, { failOn: 'none' })
      .rotate()
      .resize({ width: 768, height: 768, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 72, mozjpeg: true })
      .toBuffer()
    return `data:image/jpeg;base64,${output.toString('base64')}`
  } catch {
    return `data:${mimeType};base64,${buffer.toString('base64')}`
  }
}

export function normalizeThumbnailSize(value: number): number {
  const allowed = [160, 320, 480, 640]
  if (!Number.isFinite(value)) return 320
  return allowed.reduce((closest, candidate) =>
    Math.abs(candidate - value) < Math.abs(closest - value) ? candidate : closest,
  320)
}

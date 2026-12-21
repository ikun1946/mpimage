export interface GalleryCategory {
  id: string
  name: string
  description: string
  sortOrder: number
  enabled: boolean
}

export const DEFAULT_TAXONOMY_VERSION = 1

export const DEFAULT_GALLERY_CATEGORIES: GalleryCategory[] = [
  {
    id: 'character',
    name: '人物角色',
    description: '单人或多人角色、人物肖像、人物设定和角色立绘。',
    sortOrder: 10,
    enabled: true,
  },
  {
    id: 'scene',
    name: '场景环境',
    description: '自然景观、城市、建筑、室内空间和大型环境背景。',
    sortOrder: 20,
    enabled: true,
  },
  {
    id: 'prop',
    name: '道具物件',
    description: '武器、器物、服装配件、产品和其他独立物体。',
    sortOrder: 30,
    enabled: true,
  },
  {
    id: 'animal_plant',
    name: '动物植物',
    description: '动物、植物、幻想生物以及以自然生命为主体的画面。',
    sortOrder: 40,
    enabled: true,
  },
  {
    id: 'text_poster',
    name: '文字海报',
    description: '以排版、标题文字、标识、封面或海报设计为主体的画面。',
    sortOrder: 50,
    enabled: true,
  },
  {
    id: 'concept_design',
    name: '概念设计',
    description: '概念图、机械设计、设定稿、抽象构成和多主体综合设计。',
    sortOrder: 60,
    enabled: true,
  },
  {
    id: 'other',
    name: '其他图像',
    description: '无法稳定归入上述分类但可以明确判断为独立完成的作品。',
    sortOrder: 70,
    enabled: true,
  },
  {
    id: 'uncategorized',
    name: '未分类',
    description: '低置信度、模型无法判断或等待人工确认的图片。',
    sortOrder: 90,
    enabled: true,
  },
]

const CATEGORY_ID_PATTERN = /^[a-z][a-z0-9_]{1,39}$/

export function normalizeCategories(input: unknown): GalleryCategory[] {
  if (!Array.isArray(input)) return DEFAULT_GALLERY_CATEGORIES.map(category => ({ ...category }))

  const seen = new Set<string>()
  const result: GalleryCategory[] = []
  for (const value of input) {
    if (!value || typeof value !== 'object') continue
    const item = value as Record<string, unknown>
    const id = typeof item.id === 'string' ? item.id.trim().toLowerCase() : ''
    const name = typeof item.name === 'string' ? item.name.trim().slice(0, 40) : ''
    if (!CATEGORY_ID_PATTERN.test(id) || !name || seen.has(id)) continue
    seen.add(id)
    result.push({
      id,
      name,
      description: typeof item.description === 'string' ? item.description.trim().slice(0, 240) : '',
      sortOrder: Number.isFinite(Number(item.sortOrder)) ? Math.round(Number(item.sortOrder)) : result.length * 10,
      enabled: item.enabled !== false,
    })
  }

  const unique = result.sort((first, second) => first.sortOrder - second.sortOrder)
  if (!unique.some(category => category.id === 'uncategorized')) {
    unique.push({
      id: 'uncategorized',
      name: '未分类',
      description: '低置信度、模型无法判断或等待人工确认的图片。',
      sortOrder: 9999,
      enabled: true,
    })
  }
  return unique
}

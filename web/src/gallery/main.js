import { fetchCurrentUser, logout, request } from '../lib/api.js'
import { activateOverlay } from '../lib/overlay.js'
import { escapeAttr, escapeHtml, formatDateTime } from '../lib/dom.js'

const dom = {
  userName: document.querySelector('#gallery-user-name'),
  logout: document.querySelector('#gallery-logout'),
  title: document.querySelector('#gallery-title'),
  total: document.querySelector('#gallery-total'),
  classified: document.querySelector('#gallery-classified'),
  pending: document.querySelector('#gallery-pending'),
  search: document.querySelector('#gallery-search'),
  source: document.querySelector('#gallery-source'),
  refresh: document.querySelector('#gallery-refresh'),
  categories: document.querySelector('#gallery-categories'),
  progress: document.querySelector('#gallery-progress'),
  grid: document.querySelector('#gallery-grid'),
  empty: document.querySelector('#gallery-empty'),
  more: document.querySelector('#gallery-more'),
  modal: document.querySelector('#gallery-modal'),
  modalImage: document.querySelector('#gallery-modal-image'),
  modalCategory: document.querySelector('#gallery-modal-category'),
  modalTitle: document.querySelector('#gallery-modal-title'),
  modalMeta: document.querySelector('#gallery-modal-meta'),
  modalTags: document.querySelector('#gallery-modal-tags'),
  modalPrompt: document.querySelector('#gallery-modal-prompt'),
  copyPrompt: document.querySelector('#gallery-copy-prompt'),
  download: document.querySelector('#gallery-download'),
  modalClose: document.querySelector('#gallery-modal-close'),
  toTop: document.querySelector('#gallery-to-top'),
  toast: document.querySelector('#gallery-toast'),
}

const state = {
  categories: [],
  items: [],
  nextCursor: '',
  total: 0,
  categoryId: '',
  source: '',
  query: '',
  loading: false,
  requestSeq: 0,
  current: null,
  modalHandle: null,
  toastTimer: 0,
  scrollTicking: false,
}

const SOURCE_LABELS = {
  batch: '资产批量',
  free: '自由创作',
  studio: '单张创作',
  face: '角色参考',
  gallery: '历史导入',
}

boot().catch(error => {
  showToast(error?.message || '画廊加载失败', true)
})

async function boot() {
  const user = await fetchCurrentUser()
    .then(result => result?.user)
    .catch(() => null)
  if (!user) {
    window.location.replace('/login.html')
    return
  }
  dom.userName.textContent = user.displayName || user.username
  wireEvents()
  syncToTopVisibility()
  await Promise.all([loadCategories(), loadStatus()])
  await loadImages(true)
}

function wireEvents() {
  dom.logout.addEventListener('click', async () => {
    await logout().catch(() => {})
    window.location.replace('/login.html')
  })
  dom.refresh.addEventListener('click', () => {
    void loadCategories()
    void loadStatus()
    void loadImages(true)
  })
  dom.source.addEventListener('change', () => {
    state.source = dom.source.value
    void loadImages(true)
  })
  let searchTimer = 0
  dom.search.addEventListener('input', () => {
    window.clearTimeout(searchTimer)
    searchTimer = window.setTimeout(() => {
      state.query = dom.search.value.trim()
      void loadImages(true)
    }, 260)
  })
  dom.categories.addEventListener('click', event => {
    const button = event.target.closest('[data-category]')
    if (!button) return
    state.categoryId = button.dataset.category || ''
    renderCategories()
    void loadImages(true)
  })
  dom.grid.addEventListener('click', event => {
    const card = event.target.closest('[data-image-id]')
    if (!card) return
    const item = state.items.find(entry => entry.id === card.dataset.imageId)
    if (item) openDetail(item, card)
  })
  dom.more.addEventListener('click', () => { void loadImages(false) })
  dom.modalClose.addEventListener('click', closeDetail)
  dom.modal.addEventListener('click', event => {
    if (event.target.closest('[data-gallery-close]')) closeDetail()
  })
  dom.copyPrompt.addEventListener('click', () => { void copyPrompt() })
  dom.toTop.addEventListener('click', scrollToTop)
  window.addEventListener('scroll', scheduleToTopSync, { passive: true })
  window.addEventListener('resize', scheduleToTopSync, { passive: true })
  window.addEventListener('pageshow', syncToTopVisibility)
}

async function loadCategories() {
  try {
    const data = await request('/api/gallery/categories', { method: 'GET' })
    state.categories = Array.isArray(data?.categories) ? data.categories : []
    renderCategories()
  } catch (error) {
    dom.categories.innerHTML = `<p class="gallery-inline-error">${escapeHtml(error.message || '分类读取失败')}</p>`
  }
}

async function loadStatus() {
  try {
    const data = await request('/api/gallery/status', { method: 'GET' })
    const stats = data?.stats || {}
    const unclassified =
      Number(stats.pending || 0) +
      Number(stats.processing || 0) +
      Number(stats.review || 0) +
      Number(stats.failed || 0)
    dom.total.textContent = formatCount(stats.total)
    dom.classified.textContent = formatCount(stats.classified)
    dom.pending.textContent = formatCount(unclassified)
    const index = data?.indexer || {}
    const classifier = data?.classifier || {}
    const notes = []
    if (index.running) notes.push(`正在建立画廊索引，已扫描 ${index.scanned || 0} 张`)
    else if (index.finishedAt) notes.push(`图库已索引 ${index.indexed || 0} 张，跳过 ${index.skipped || 0} 张`)
    if (classifier.running) notes.push('自动分类正在运行')
    else if (classifier.lastError) notes.push(`分类状态：${classifier.lastError}`)
    if (Number(stats.review) > 0) notes.push(`${Number(stats.review)} 张待确认`)
    if (Number(stats.failed) > 0) notes.push(`${Number(stats.failed)} 张分类失败`)
    dom.progress.textContent = notes.join(' · ')
  } catch {
    dom.progress.textContent = ''
  }
}

async function loadImages(reset) {
  if (state.loading) {
    if (!reset) return
    state.requestSeq += 1
  }
  const seq = state.requestSeq + 1
  state.requestSeq = seq
  state.loading = true
  if (reset) {
    state.items = []
    state.nextCursor = ''
    dom.grid.innerHTML = loadingMarkup()
    dom.empty.hidden = true
    dom.more.hidden = true
  } else {
    dom.more.disabled = true
    dom.more.textContent = '载入中…'
  }

  const params = new URLSearchParams({ limit: '40' })
  if (state.query) params.set('query', state.query)
  if (state.categoryId) params.set('categoryId', state.categoryId)
  if (state.source) params.set('source', state.source)
  if (!reset && state.nextCursor) params.set('cursor', state.nextCursor)
  try {
    const data = await request(`/api/gallery/images?${params.toString()}`, { method: 'GET' })
    if (seq !== state.requestSeq) return
    const items = Array.isArray(data?.items) ? data.items : []
    state.items = reset ? items : [...state.items, ...items]
    state.total = Number(data?.total) || 0
    state.nextCursor = data?.nextCursor || ''
    renderImages()
    void loadStatus()
  } catch (error) {
    if (seq !== state.requestSeq) return
    dom.grid.innerHTML = `<div class="gallery-error"><strong>图片列表读取失败</strong><span>${escapeHtml(error.message || '请稍后重试')}</span></div>`
    dom.more.hidden = true
  } finally {
    if (seq === state.requestSeq) {
      state.loading = false
      dom.more.disabled = false
      dom.more.textContent = '加载更多'
    }
  }
}

function renderCategories() {
  const all = state.categories.reduce((sum, category) => sum + Number(category.count || 0), 0)
  const buttons = [{ id: '', name: '全部', count: all }, ...state.categories.filter(category => category.enabled !== false)]
  dom.categories.innerHTML = buttons.map(category => `
    <button class="gallery-category${state.categoryId === category.id ? ' is-active' : ''}"
      type="button" data-category="${escapeAttr(category.id)}"
      aria-pressed="${state.categoryId === category.id}">
      <span>${escapeHtml(category.name)}</span>
      <b>${formatCount(category.count)}</b>
    </button>
  `).join('')
}

function renderImages() {
  dom.empty.hidden = state.items.length > 0
  dom.more.hidden = !state.nextCursor
  dom.grid.innerHTML = state.items.map(item => {
    const category = item.categoryLabel || '未分类'
    const source = SOURCE_LABELS[item.source] || '历史图库'
    const dimensions = item.width && item.height ? `${item.width} × ${item.height}` : ''
    return `
      <button class="gallery-card" type="button" data-image-id="${escapeAttr(item.id)}">
        <span class="gallery-card-media">
          <img src="${escapeAttr(item.thumbnailUrl)}" alt="${escapeAttr(item.name)}" loading="lazy" decoding="async">
          <span class="gallery-card-badge">${escapeHtml(category)}</span>
        </span>
        <span class="gallery-card-body">
          <strong title="${escapeAttr(item.name)}">${escapeHtml(item.name)}</strong>
          <span>${escapeHtml(source)}${dimensions ? ` · ${escapeHtml(dimensions)}` : ''}</span>
          <time datetime="${escapeAttr(item.createdAt)}">${escapeHtml(formatDateTime(item.createdAt))}</time>
        </span>
      </button>
    `
  }).join('')
}

function openDetail(item, opener) {
  state.current = item
  dom.modalImage.src = item.fileUrl
  dom.modalImage.alt = item.name
  dom.modalCategory.textContent = item.categoryLabel || '未分类'
  dom.modalTitle.textContent = item.name
  const parts = [
    SOURCE_LABELS[item.source] || '历史图库',
    item.width && item.height ? `${item.width} × ${item.height}` : '',
    item.model || '',
    formatDateTime(item.createdAt),
    item.ownerName ? `生成者：${item.ownerName}` : '',
  ].filter(Boolean)
  dom.modalMeta.textContent = parts.join(' · ')
  const tags = Array.isArray(item.tags) ? item.tags : []
  dom.modalTags.innerHTML = tags.map(tag => `<span>${escapeHtml(tag)}</span>`).join('')
  dom.modalTags.hidden = tags.length === 0
  dom.modalPrompt.textContent = item.prompt || '这张图片没有记录提示词。'
  dom.copyPrompt.disabled = !item.prompt
  dom.download.href = item.downloadUrl
  dom.download.setAttribute('download', '')
  dom.modal.hidden = false
  syncToTopVisibility()
  state.modalHandle?.release()
  state.modalHandle = activateOverlay(dom.modal, {
    onRequestClose: closeDetail,
    initialFocus: dom.modalClose,
  })
  if (opener) opener.setAttribute('aria-expanded', 'true')
}

function closeDetail() {
  if (dom.modal.hidden) return
  state.modalHandle?.release()
  state.modalHandle = null
  dom.modal.hidden = true
  dom.modalImage.removeAttribute('src')
  syncToTopVisibility()
}

function scheduleToTopSync() {
  if (state.scrollTicking) return
  state.scrollTicking = true
  window.requestAnimationFrame(() => {
    state.scrollTicking = false
    syncToTopVisibility()
  })
}

function syncToTopVisibility() {
  if (!dom.toTop) return
  const threshold = Math.max(480, window.innerHeight * 0.6)
  dom.toTop.hidden = !dom.modal.hidden || window.scrollY < threshold
}

function scrollToTop() {
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  window.scrollTo({ top: 0, behavior: reduceMotion ? 'auto' : 'smooth' })
  dom.title?.focus({ preventScroll: true })
}

async function copyPrompt() {
  const text = state.current?.prompt || ''
  if (!text) return
  try {
    await navigator.clipboard.writeText(text)
    showToast('提示词已复制')
  } catch {
    const area = document.createElement('textarea')
    area.value = text
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.append(area)
    area.select()
    document.execCommand('copy')
    area.remove()
    showToast('提示词已复制')
  }
}

function loadingMarkup() {
  return Array.from({ length: 8 }, () => '<div class="gallery-skeleton" aria-hidden="true"></div>').join('')
}

function formatCount(value) {
  return new Intl.NumberFormat('zh-CN').format(Number(value) || 0)
}

function showToast(message, error = false) {
  dom.toast.textContent = message
  dom.toast.classList.toggle('is-error', error)
  dom.toast.classList.add('visible')
  window.clearTimeout(state.toastTimer)
  state.toastTimer = window.setTimeout(() => dom.toast.classList.remove('visible'), 2800)
}

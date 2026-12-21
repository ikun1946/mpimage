import { Store } from './store.js'
import { createCompiler, searchItems } from './prompt.js'
import {
  fetchFaceCatalog,
  fetchFaceCatalogMeta,
  fetchMyFaceSubmissions,
  resubmitFaceSubmission,
  submitFaceCard,
  submitFaceReference,
  withdrawFaceSubmission,
} from '../lib/api.js'

const $ = (sel, root = document) => root.querySelector(sel)
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)]
const icon = (name, cls = 'ic') => `<svg class="${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>`
const esc = (str = '') => String(str).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
const debounce = (fn, ms = 220) => {
  let timer
  return (...args) => {
    clearTimeout(timer)
    timer = setTimeout(() => fn(...args), ms)
  }
}

let data
let compiler
let store
let manifest = {}
let catalogRevision = 0
let categories = []
let categoryMap = new Map()
let itemMap = new Map()
let submissions = new Map()
let activeSheet = null
let toastTimer = 0
let editSnapshots = new Map()

const view = {
  tab: 'full',
  query: '',
  mood: '',
  filter: 'all',
  mobileGroup: 'face',
  compiled: null,
  searchResults: [],
  searchFocus: 0,
  overlay: '',
  confirmClose: null,
  detailId: null,
  history: [],
  redo: [],
}

const GROUP_ICON = { face: 'face', eyes: 'eye', hair: 'hair', makeup: 'brush' }
const COLOR_CATS = new Set(['hair_color', 'eyeshadow', 'lip_makeup', 'blush', 'highlight'])
const HISTORY_LIMIT = 60

function toast(message) {
  const el = $('#toast')
  if (!el) return
  el.textContent = message
  el.classList.add('show')
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => el.classList.remove('show'), 2400)
}

async function boot() {
  try {
    const result = await fetchFaceCatalog()
    data = result?.catalog
    if (!data || !Array.isArray(data.categories)) {
      throw new Error('服务端没有返回有效的捏脸卡片目录')
    }
    manifest = data.references || {}
    catalogRevision = Number(result?.meta?.revision ?? data.revision) || 0
  } catch (err) {
    showBootError(err)
    return
  }
  store = new Store(data)
  try {
    await loadMySubmissions({ render: false })
  } catch {
    // 审核状态读取失败时保留本地编辑能力，刷新聚焦时会再次读取
  }
  rebuildCompiler()
  view.mobileGroup = currentCategory().group
  fillStyleSelect()
  bind()
  syncThemeButton()
  renderAll()
  document.body.classList.remove('is-booting')
  window.__faceStudio = {
    data,
    store,
    compiler,
    view,
    catalogRevision: () => catalogRevision,
    refreshCatalog,
    effectiveReference,
    faceReferenceUrl,
    undo,
    redo,
  }
  window.dispatchEvent(new CustomEvent('face-ready'))
  setInterval(() => {
    if (document.visibilityState === 'visible') void refreshWorkspace()
  }, 45_000)
  window.addEventListener('focus', () => { void refreshWorkspace() })
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void refreshWorkspace()
  })
}

function showBootError(error) {
  document.body.classList.remove('is-booting')
  document.body.innerHTML = `<div style="min-height:100vh;display:grid;place-items:center;padding:24px;background:var(--paper);color:var(--ink);font-family:var(--font-body)">
    <div style="width:min(520px,100%);padding:28px;border:1px solid var(--line);border-radius:var(--radius-lg);background:var(--surface-raised);box-shadow:var(--shadow);line-height:1.8">
      <h1 style="margin:0 0 8px;font-family:var(--font-display);font-size:24px">捏脸工作台没能打开</h1>
      <p style="margin:0 0 18px;color:var(--ink-soft);font-size:13px">${esc(error?.message || error || '未知错误')}</p>
      <div style="display:flex;gap:10px;flex-wrap:wrap">
        <button type="button" onclick="location.reload()" style="height:38px;padding:0 16px;border:0;border-radius:10px;background:var(--moss);color:var(--on-moss);cursor:pointer">重试</button>
        <a href="/batch.html" style="display:inline-flex;height:38px;align-items:center;padding:0 16px;border:1px solid var(--line);border-radius:10px;color:var(--ink-soft);text-decoration:none">返回创作台</a>
      </div>
    </div>
  </div>`
}

function rebuildCompiler() {
  compiler = createCompiler(data)
  categories = data.categories
  categoryMap = compiler.categoryMap
  itemMap = compiler.itemMap
}

function faceReferenceUrl(path) {
  if (!path) return ''
  if (path.startsWith('/')) return path
  return `/api/files/${path.split('/').map(encodeURIComponent).join('/')}`
}

function effectiveReference(id) {
  return store?.state?.referenceOverrides?.[id] || manifest[id] || ''
}

function effectiveReferenceMap() {
  const overrides = store?.state?.referenceOverrides || {}
  return { ...manifest, ...overrides }
}

const SUBMISSION_PRIORITY = { pending: 3, rejected: 2, approved: 1 }
const submissionKey = (kind, targetId) => `${kind}:${targetId}`

function mergeSubmission(submission) {
  if (!submission?.id || !submission?.targetId) return false
  const key = submissionKey(submission.kind, submission.targetId)
  const current = submissions.get(key)
  if (current) {
    if (current.id === submission.id) {
      submissions.set(key, submission)
      return true
    }
    const nextPriority = SUBMISSION_PRIORITY[submission.status] || 0
    const currentPriority = SUBMISSION_PRIORITY[current.status] || 0
    const newer = String(submission.updatedAt || '').localeCompare(String(current.updatedAt || '')) > 0
    if (nextPriority < currentPriority || (nextPriority === currentPriority && !newer)) return false
  }
  submissions.set(key, submission)
  return true
}

function indexSubmissions(list) {
  const next = new Map()
  for (const submission of Array.isArray(list) ? list : []) {
    const key = submissionKey(submission.kind, submission.targetId)
    const current = next.get(key)
    if (!current) {
      next.set(key, submission)
      continue
    }
    const priority = SUBMISSION_PRIORITY[submission.status] || 0
    const currentPriority = SUBMISSION_PRIORITY[current.status] || 0
    const newer = String(submission.updatedAt || '').localeCompare(String(current.updatedAt || '')) > 0
    if (priority > currentPriority || (priority === currentPriority && newer)) next.set(key, submission)
  }
  submissions = next
}

function submissionKindForItem(item) {
  return item?.source_section === 'custom' ? 'card' : 'reference'
}

function submissionForItem(item) {
  if (!item?.id) return null
  return submissions.get(submissionKey(submissionKindForItem(item), item.id)) || null
}

function itemReviewState(item) {
  const submission = submissionForItem(item)
  if (submission) {
    return {
      kind: submission.kind,
      submission,
      status: submission.status,
      localOnly: false,
    }
  }
  const localOnly = item?.source_section === 'custom'
  return {
    kind: localOnly ? 'card' : 'reference',
    submission: null,
    status: localOnly ? 'local' : 'none',
    localOnly,
  }
}

function serverHasCatalogItem(id) {
  return (data?.categories || []).some(category =>
    (category.items || []).some(item => item.id === id && item.source_section !== 'custom'),
  )
}

function reconcilePublishedSubmissions() {
  if (!store) return false
  let changed = false
  for (const submission of submissions.values()) {
    if (submission.status !== 'approved') continue
    const targetId = submission.publishedTargetId || submission.targetId
    const localItem = (store.state.customItems || []).find(item => item.id === targetId)
    if (submission.kind === 'card' && localItem && serverHasCatalogItem(targetId)) {
      store.state.customItems = store.state.customItems.filter(item => item.id !== targetId)
      for (const category of data.categories || []) {
        if (!Array.isArray(category.items)) continue
        category.items = category.items.filter(item =>
          item.id !== targetId || item.source_section !== 'custom',
        )
      }
      changed = true
    }
    const publishedReference = manifest[targetId] || ''
    if (
      publishedReference
      && store.state.referenceOverrides?.[targetId]
      && (!submission.publishedPath || submission.publishedPath === publishedReference)
    ) {
      delete store.state.referenceOverrides[targetId]
      changed = true
    }
  }
  if (changed) store.save()
  return changed
}

async function loadMySubmissions({ render = true } = {}) {
  const result = await fetchMyFaceSubmissions()
  indexSubmissions(result?.submissions || [])
  reconcilePublishedSubmissions()
  if (render && store) renderAll()
  return submissions
}

async function refreshWorkspace() {
  await refreshCatalog()
  try {
    await loadMySubmissions()
  } catch {
    // 保留现有审核状态，下一次聚焦时继续刷新
  }
}

async function refreshCatalog() {
  try {
    const meta = await fetchFaceCatalogMeta()
    const nextRevision = Number(meta?.meta?.revision) || 0
    if (!nextRevision || nextRevision === catalogRevision) return
    const result = await fetchFaceCatalog()
    if (!result?.catalog) return
    data = result.catalog
    manifest = data.references || {}
    catalogRevision = nextRevision
    rebuildCompiler()
    if (store) {
      store.data = data
      store.applyCustomItems()
      store.ensureValid()
      reconcilePublishedSubmissions()
    }
    renderAll()
    toast('捏脸卡片已更新')
  } catch {
    // 离线时保留当前页面，下一次聚焦时继续刷新
  }
}

function fillStyleSelect() {
  $('#visual-style').innerHTML = data.visual_styles
    .map((style) => `<option value="${esc(style.id)}">${esc(style.name_zh)}</option>`)
    .join('')
}

function currentCategory() {
  return categoryMap.get(store.state.ui.category) || categories[0]
}

function countSelections(scheme) {
  return Object.values(scheme?.selections || {}).reduce((n, list) => n + (list?.length || 0), 0)
}

function selectionStats(scheme = store.scheme) {
  let selectedDims = 0
  let selectedItems = 0
  for (const category of categories) {
    const count = (scheme.selections?.[category.key] || []).length
    if (!count) continue
    selectedDims += 1
    selectedItems += count
  }
  return { selectedDims, selectedItems, totalDims: categories.length }
}

function groupStats(groupKey, scheme = store.scheme) {
  const group = data.groups.find((entry) => entry.key === groupKey)
  const list = group?.categories || []
  let dims = 0
  let items = 0
  for (const key of list) {
    const count = (scheme.selections?.[key] || []).length
    if (!count) continue
    dims += 1
    items += count
  }
  return { dims, items, totalDims: list.length }
}

function currentStyle() {
  return data.visual_styles.find((style) => style.id === store.scheme.visualStyle) || data.visual_styles[0]
}

function syncThemeButton() {
  const button = $('#theme-btn')
  if (!button) return
  const dark = document.documentElement.dataset.theme === 'dark'
  button.setAttribute('aria-pressed', String(dark))
  button.setAttribute('title', dark ? '切换到浅色' : '切换到深色')
  button.innerHTML = icon(dark ? 'sun' : 'moon', 'ic')
}

function toggleTheme() {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'
  document.documentElement.dataset.theme = next
  try {
    localStorage.setItem('huajing-theme', next)
  } catch {
    // 主题偏好无法写入时仍保留当前页面切换效果
  }
  syncThemeButton()
  if (view.detailId) renderDetailSheet()
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value))
}

function takeSnapshot() {
  const scheme = store.scheme
  return {
    schemeId: scheme.id,
    name: scheme.name,
    visualStyle: scheme.visualStyle,
    gender: scheme.gender,
    age: scheme.age,
    role: scheme.role,
    customNotes: scheme.customNotes,
    selections: cloneJson(scheme.selections || {}),
    strengths: cloneJson(scheme.strengths || {}),
    negatives: [...(scheme.negatives || [])],
    manual: { ...(scheme.manual || { full: null, negative: null }) },
    customItems: cloneJson(store.state.customItems || []),
  }
}

function pushHistorySnapshot(snapshot = takeSnapshot()) {
  view.history.push(snapshot)
  if (view.history.length > HISTORY_LIMIT) view.history.shift()
  view.redo.length = 0
  updateHistoryButtons()
}

function pushHistory() {
  pushHistorySnapshot(takeSnapshot())
}

function syncCustomCatalog() {
  for (const category of categories) {
    category.items = category.items.filter((item) => !item.is_custom)
  }
  store.applyCustomItems()
  rebuildCompiler()
}

function restoreSnapshot(snapshot) {
  if (!snapshot || !store) return
  if (store.state.schemes.some((scheme) => scheme.id === snapshot.schemeId)) {
    store.state.activeId = snapshot.schemeId
  }
  const scheme = store.scheme
  scheme.name = snapshot.name
  scheme.visualStyle = snapshot.visualStyle
  scheme.gender = snapshot.gender
  scheme.age = snapshot.age
  scheme.role = snapshot.role
  scheme.customNotes = snapshot.customNotes
  scheme.selections = cloneJson(snapshot.selections || {})
  scheme.strengths = cloneJson(snapshot.strengths || {})
  scheme.negatives = [...(snapshot.negatives || [])]
  scheme.manual = { ...(snapshot.manual || { full: null, negative: null }) }
  store.state.customItems = cloneJson(snapshot.customItems || [])
  syncCustomCatalog()
  if (view.detailId && !itemMap.has(view.detailId)) {
    view.detailId = null
    if (activeSheet === 'sheet-detail') closeSheet()
  }
  store.ensureValid()
  store.commit()
  editSnapshots = new Map()
  syncSchemeFields()
  renderAll()
}

function updateHistoryButtons() {
  const undoButton = $('#undo-btn')
  const redoButton = $('#redo-btn')
  if (undoButton) undoButton.disabled = !view.history.length
  if (redoButton) redoButton.disabled = !view.redo.length
}

function undo() {
  if (!view.history.length) return
  view.redo.push(takeSnapshot())
  restoreSnapshot(view.history.pop())
  updateHistoryButtons()
  toast('已撤销')
}

function redo() {
  if (!view.redo.length) return
  view.history.push(takeSnapshot())
  if (view.history.length > HISTORY_LIMIT) view.history.shift()
  restoreSnapshot(view.redo.pop())
  updateHistoryButtons()
  toast('已重做')
}

function clearHistory() {
  view.history.length = 0
  view.redo.length = 0
  editSnapshots = new Map()
  updateHistoryButtons()
}

function rememberFieldBaseline(id) {
  editSnapshots.set(id, takeSnapshot())
}

function commitFieldWithHistory(id, field, value) {
  const baseline = editSnapshots.get(id)
  if (baseline) pushHistorySnapshot(baseline)
  editSnapshots.delete(id)
  store.setSchemeField(field, value)
}

/* ---------------------------------------------------------------- render */
function renderAll() {
  syncSchemeFields()
  renderTopbar()
  renderNav()
  renderStageNav()
  renderStageHead()
  renderMoodRow()
  renderCards()
  renderPanel()
  renderFooter()
  if (view.detailId) renderDetailSheet()
}

function syncSchemeFields() {
  const scheme = store.scheme
  const nameInput = $('#scheme-name')
  if (nameInput && document.activeElement !== nameInput) nameInput.value = scheme.name
  const mobileTitle = $('#mobile-title')
  if (mobileTitle) mobileTitle.textContent = scheme.name || '未命名角色'
  const styleSelect = $('#visual-style')
  if (styleSelect) styleSelect.value = scheme.visualStyle
  if (document.activeElement !== $('#role')) $('#role').value = scheme.role || ''
  if (document.activeElement !== $('#custom-notes')) $('#custom-notes').value = scheme.customNotes || ''
  if (document.activeElement !== $('#gender')) $('#gender').value = scheme.gender || ''
  if (document.activeElement !== $('#age')) $('#age').value = scheme.age || ''
  syncRandomSettings()
}

function renderTopbar() {
  updateHistoryButtons()
  const stats = selectionStats()
  const toggleCount = $('#prompt-toggle-count')
  if (toggleCount) toggleCount.textContent = String(stats.selectedItems)
  const mobileCount = $('#mobile-selected-count')
  if (mobileCount) mobileCount.textContent = String(stats.selectedItems)
  const saveState = $('#save-state')
  if (saveState) saveState.lastElementChild.textContent = '已保存'
}

function renderNav() {
  const scheme = store.scheme
  const activeGroup = currentCategory().group
  const modules = data.groups.map((group) => {
    const stats = groupStats(group.key, scheme)
    const active = group.key === activeGroup
    return `<button class="module-btn ${active ? 'is-active' : ''}" type="button"
      data-group-head="${group.key}" data-group="${group.key}" aria-expanded="${active}">
      <span class="module-icon">${icon(GROUP_ICON[group.key] || 'face', '')}</span>
      <span class="module-text"><b>${esc(group.title_zh)}</b><small>${stats.totalDims} 个维度 · 已选 ${stats.dims}</small></span>
      <span class="module-count">${stats.dims}/${stats.totalDims}</span>
    </button>`
  }).join('')
  const group = data.groups.find((entry) => entry.key === activeGroup) || data.groups[0]
  const dims = group.categories.map((key) => {
    const cat = categoryMap.get(key)
    if (!cat) return ''
    const count = (scheme.selections?.[key] || []).length
    const active = store.state.ui.category === key
    const picked = (scheme.selections?.[key] || []).map((id) => itemMap.get(id)?.name_zh).filter(Boolean).join('、')
    return `<button class="dim-btn ${active ? 'is-current' : ''}" type="button" data-cat="${key}" title="${esc(picked || '尚未选择')}">
      <span class="dim-name">${esc(cat.title_zh)}</span>
      <span class="dim-state">${count ? `<span class="dim-count">${count}</span>` : '<span class="dot"></span>'}</span>
    </button>`
  }).join('')
  $('#nav').innerHTML = `<p class="rail-label">工作区</p>
    <div class="module-list">${modules}</div>
    <div class="rail-sep"></div>
    <div class="dims-head"><p class="rail-label">${esc(group.title_zh)}</p><span class="dims-count">${group.categories.length} 个维度</span></div>
    <div class="dim-list">${dims}</div>`
  const role = scheme.role || '未填写角色定位'
  const notes = scheme.customNotes ? ` · ${scheme.customNotes}` : ''
  $('#role-mini').innerHTML = `<div class="role-mini-head">
      <span>角色设定</span>
      <button class="text-link" type="button" data-open-role>编辑</button>
    </div>
    <p class="role-mini-line">${esc([scheme.gender, scheme.age].filter(Boolean).join(' · ') || '未指定')}</p>
    <p class="role-mini-sub">${esc(role + notes)}</p>`
  const searchInput = $('#side-search-input')
  if (searchInput) searchInput.placeholder = `搜索 ${data.total + (store.state.customItems?.length || 0)} 个特征、别名…`
}

function renderStageNav() {
  const activeGroup = currentCategory().group
  const modules = data.groups.map((group) => {
    const stats = groupStats(group.key)
    return `<button class="sn-module ${activeGroup === group.key ? 'is-active' : ''}" type="button" data-stage-group="${group.key}">
      ${icon(GROUP_ICON[group.key] || 'face', '')}
      <span>${esc(group.title_zh)}</span><small>${stats.dims}/${stats.totalDims}</small>
    </button>`
  }).join('')
  const group = data.groups.find((entry) => entry.key === activeGroup) || data.groups[0]
  const dims = group.categories.map((key) => {
    const cat = categoryMap.get(key)
    if (!cat) return ''
    const count = (store.scheme.selections?.[key] || []).length
    return `<button class="sn-dim ${store.state.ui.category === key ? 'is-current' : ''}" type="button" data-stage-cat="${key}">
      ${count ? '<i></i>' : ''}${esc(cat.title_zh)}
    </button>`
  }).join('')
  $('#stage-nav').innerHTML = `<div class="sn-modules">${modules}</div><div class="sn-dims">${dims}</div>`
}

function renderStageHead() {
  const cat = currentCategory()
  const group = data.groups.find((entry) => entry.key === cat.group) || data.groups[0]
  const siblings = group.categories.map((key) => categoryMap.get(key)).filter(Boolean)
  const index = siblings.findIndex((entry) => entry.key === cat.key)
  $('#crumb-group').textContent = group.title_zh
  $('#crumb-index').textContent = `第 ${index + 1} / ${siblings.length} 个维度`
  $('#cat-title').textContent = cat.title_zh
  const mode = $('#cat-mode')
  mode.textContent = cat.select_mode === 'single'
    ? (cat.strength_supported ? '单选 · 可调强度' : '单选')
    : `多选 · 最多 ${cat.max_select} 项`
  mode.classList.toggle('strength', Boolean(cat.strength_supported))
  $('#cat-blurb').textContent = cat.blurb || ''
  const selected = store.scheme.selections?.[cat.key] || []
  const clearButton = $('#clear-category')
  clearButton.disabled = !selected.length
  const strengthBox = $('#strength-box')
  strengthBox.hidden = !cat.strength_supported
  const strengthItem = selected
    .map((id) => itemMap.get(id))
    .find((item) => item?.strength_supported)
  const strength = strengthItem ? Number(store.scheme.strengths?.[cat.key]?.[strengthItem.id] || 3) : 0
  $('#strength-step').innerHTML = [1, 2, 3, 4, 5].map((level) => `<button type="button"
    class="${strength === level ? 'is-active' : ''}" data-strength-level="${level}"
    ${strengthItem ? '' : 'disabled'} aria-label="强度 ${level}">${level}</button>`).join('')
  $$('#filter-seg [data-filter]').forEach((button) => {
    button.classList.toggle('is-active', button.dataset.filter === view.filter)
  })
  $('#filter-count').textContent = cat.title_en || ''
}

function renderMoodRow() {
  const cat = currentCategory()
  const freq = new Map()
  for (const item of cat.items) {
    for (const tag of item.mood_tags || []) freq.set(tag, (freq.get(tag) || 0) + 1)
  }
  const tags = [...freq.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 12)
  $('#mood-row').innerHTML = tags.map(([tag]) => `<button class="mood-chip ${view.mood === tag ? 'is-active' : ''}"
    type="button" data-mood="${esc(tag)}">${esc(tag)}</button>`).join('')
}

function filteredCards() {
  const cat = currentCategory()
  let list = cat.items.map((item) => ({ item, cat }))
  if (view.filter === 'favorites') {
    const favorites = new Set(store.state.favorites || [])
    list = list.filter(({ item }) => favorites.has(item.id))
  } else if (view.filter === 'recent') {
    const ids = store.state.recents.map((entry) => entry.id)
    list = ids.map((id) => list.find(({ item }) => item.id === id)).filter(Boolean)
  }
  if (view.mood) list = list.filter(({ item }) => (item.mood_tags || []).includes(view.mood))
  const q = view.query.trim().toLowerCase()
  if (q) {
    list = list.filter(({ item, cat: itemCat }) => {
      const hay = [item.name_zh, item.name_en, ...(item.aliases || []), ...(item.mood_tags || []), itemCat.title_zh]
        .join(' ')
        .toLowerCase()
      return q.split(/\s+/).every((token) => hay.includes(token))
    })
  }
  return list.map((entry) => ({
    ...entry,
    selected: (store.scheme.selections?.[entry.item.category] || []).includes(entry.item.id),
  }))
}

const SWATCH_RULES = [
  [/墨黑|纯黑|蓝黑|柔黑|jet|blue_black|soft_black/, '#1d1f22', '#f7f4ec'],
  [/深棕|巧克力|dark_brown|chocolate/, '#4a3324', '#f7f4ec'],
  [/栗棕|chestnut/, '#6b3f2a', '#fbf3ea'],
  [/亚麻灰棕|奶茶棕|ash_brown|milk_tea/, '#9a8574', '#fffaf2'],
  [/浅棕|light_brown/, '#a77b5a', '#fffaf2'],
  [/金黄|香槟|blonde|champagne/, '#c9a25e', '#3a2c16'],
  [/铂金|白金|platinum/, '#e3ddd0', '#4b4436'],
  [/银灰|银|雪白|silver|snow_white/, '#d3d5d6', '#3b3f42'],
  [/蓝灰|雾霾蓝|blue_gray/, '#7d93a8', '#f7f4ec'],
  [/冰蓝|ice_blue/, '#a9cadd', '#2c3e4a'],
  [/深蓝|navy/, '#253652', '#eef1f6'],
  [/蓝绿|teal/, '#2e6a6d', '#eef6f4'],
  [/翠绿|绿|green|emerald/, '#3f6b52', '#f1f6ee'],
  [/樱花粉|柔粉|粉色|pink/, '#e8b6bd', '#5a3540'],
  [/玫瑰粉|玫瑰|rose/, '#c07a85', '#fdf5f2'],
  [/酒红|正红|wine|red/, '#7a2b33', '#f8eeee'],
  [/铜红|铜|copper/, '#a95c3c', '#fdf1e8'],
  [/紫罗兰|薰衣草|灰紫|紫|purple|lavender|mauve/, '#7c6b94', '#f4f1f8'],
  [/莓果|berry/, '#8f3d5a', '#f9eff4'],
  [/砖红|brick/, '#a4503c', '#fdf2ec'],
  [/珊瑚|coral/, '#e08a72', '#4a2a20'],
  [/蜜桃|peach/, '#efa98c', '#4a2a20'],
  [/杏色|杏|apricot/, '#e8b88f', '#4a2f1c'],
  [/裸色|nude/, '#c99e8d', '#3d2a22'],
  [/棕|brown/, '#8a5a3c', '#fdf4ec'],
  [/烟熏|smoky/, '#4a4247', '#f2eef2'],
  [/金|gold/, '#c9a24a', '#3a2c12'],
  [/冷灰|cool_gray|灰|gray|grey/, '#7f858b', '#f4f5f6'],
  [/同色系/, '#9d8e86', '#fbf6f1'],
  [/水光|缎光|gloss|satin/, '#d9a6a0', '#4a2a22'],
  [/哑光|matte/, '#b9716d', '#fbefec'],
  [/渐变|渐层|gradient|ombre/, '#c97a6e', '#fff6ef'],
  [/挑染|highlights/, '#8d6a58', '#fdf6f0'],
  [/模糊|blurred/, '#d7a6a4', '#5a3434'],
  [/无明显|无发饰|无|none/, '#b9b3a6', '#fbf9f3'],
]
const FALLBACK_SWATCHES = [
  ['#8d6f5c', '#fff8f1'], ['#a06d63', '#fff6f2'], ['#6f7f6a', '#f5f8f2'], ['#7b718c', '#f6f3fa'],
  ['#b0895c', '#3d2c18'], ['#5f7a86', '#f2f7f9'], ['#a2646f', '#fdf4f5'], ['#7d6a55', '#fbf5ed'],
]

function swatchFor(item) {
  const haystack = `${item.name_zh} ${item.id} ${item.name_en}`
  for (const [pattern, background, ink] of SWATCH_RULES) {
    if (pattern.test(haystack)) return { background, ink }
  }
  let hash = 0
  for (let index = 0; index < item.id.length; index += 1) {
    hash = (hash * 31 + item.id.charCodeAt(index)) >>> 0
  }
  const [background, ink] = FALLBACK_SWATCHES[hash % FALLBACK_SWATCHES.length]
  return { background, ink }
}

function mediaPlaceholder(item, category) {
  if (COLOR_CATS.has(category.key)) {
    const swatch = swatchFor(item)
    const glyph = item.name_zh.replace(/妆$|眼影$|腮红$|发色$/, '').slice(0, 1) || '色'
    return `<div class="swatch" style="background:${swatch.background};--sw-ink:${swatch.ink}"><em>${esc(glyph)}</em></div><span class="swatch-tag">色板示意</span>`
  }
  const glyph = (item.name_zh || '·').slice(0, 1)
  return `<div class="glyph-card"><em>${esc(glyph)}</em><small>参考图待补</small></div>`
}

function mediaMarkup(item, category, { lazy = true, fallbackOnly = false } = {}) {
  const image = effectiveReference(item.id)
  if (!image) return mediaPlaceholder(item, category)
  const glyph = (item.name_zh || '·').slice(0, 1)
  const fallback = fallbackOnly
    ? `<div class="glyph-card"><em>${esc(glyph)}</em><small>参考图待补</small></div>`
    : mediaPlaceholder(item, category)
  return `${fallback}<img src="${esc(faceReferenceUrl(image))}" alt="${esc(item.name_zh)}参考图"
    ${lazy ? 'loading="lazy"' : ''} decoding="async" onerror="this.classList.add('is-broken')">`
}

function reviewBadgeMarkup(review) {
  if (review.status === 'pending') return '<span class="review-badge pending">审核中</span>'
  if (review.status === 'rejected') return '<span class="review-badge rejected">未通过</span>'
  if (review.status === 'local') return '<span class="review-badge local">仅本地</span>'
  return ''
}

function cardMarkup(item, cat, selected) {
  const fav = store.state.favorites.includes(item.id)
  const tags = (item.mood_tags || []).slice(0, 2)
  const review = itemReviewState(item)
  const hasImage = Boolean(effectiveReference(item.id))
  return `<article class="card ${hasImage ? '' : 'no-ref'} ${selected ? 'is-selected' : ''}"
    data-cat="${item.category}" data-id="${item.id}" tabindex="0" role="button"
    aria-pressed="${selected}" aria-label="${esc(item.name_zh)}，${selected ? '已选' : '未选'}">
    <div class="card-media thumb">
      ${mediaMarkup(item, cat)}
      ${reviewBadgeMarkup(review)}
      <button class="card-fav ${fav ? 'is-fav' : ''}" type="button" data-fav="${item.id}"
        aria-label="${fav ? '取消收藏' : '收藏'}${esc(item.name_zh)}" aria-pressed="${fav}">${icon('star', '')}</button>
      <span class="card-check picked-badge">${icon('check', '')}已选</span>
    </div>
    <div class="card-body">
      <h3 class="card-name">${esc(item.name_zh)}</h3>
      <p class="card-en">${esc(item.name_en)}</p>
      <div class="card-foot">
        <span class="card-tags">${tags.map((tag) => `<span>${esc(tag)}</span>`).join('')}</span>
        <button class="card-more" type="button" data-more="${item.id}">详情</button>
      </div>
    </div>
  </article>`
}

function renderCards() {
  const list = filteredCards()
  const grid = $('#cards')
  const empty = $('#empty')
  empty.hidden = list.length !== 0
  if (!list.length) {
    grid.innerHTML = ''
    return
  }
  const addCard = view.filter === 'all'
    ? `<button class="card-add" type="button" data-custom-add="${currentCategory().key}">
        <i>${icon('plus', '')}</i>
        <b>新增自定义特征</b>
        <small>给「${esc(currentCategory().title_zh)}」补一条自己的选项<br>保存后参与提示词与随机</small>
      </button>`
    : ''
  grid.innerHTML = list.map(({ item, cat, selected }) => cardMarkup(item, cat, selected)).join('') + addCard
}

function renderFooter() {
  const cat = currentCategory()
  const selected = store.scheme.selections?.[cat.key] || []
  const chosenNames = selected.map((id) => itemMap.get(id)?.name_zh).filter(Boolean)
  $('#selection-summary').innerHTML = chosenNames.length
    ? `本维度已选：<b>${esc(chosenNames.join('、'))}</b> · 共 ${cat.items.length} 个选项`
    : `本维度尚未选择 · 共 ${cat.items.length} 个选项`
  $('#coverage').textContent = `参考图 ${Object.keys(effectiveReferenceMap()).length} / ${data.total + (store.state.customItems?.length || 0)}`
  const group = data.groups.find((entry) => entry.key === cat.group) || data.groups[0]
  const siblings = group.categories.map((key) => categoryMap.get(key)).filter(Boolean)
  const index = siblings.findIndex((entry) => entry.key === cat.key)
  $$('[data-step-cat]').forEach((button) => {
    const direction = Number(button.dataset.stepCat)
    const target = siblings[index + direction]
    button.disabled = !target
    button.title = target ? `${direction < 0 ? '上一维度' : '下一维度'}：${target.title_zh}` : '已到边界'
  })
}

const RANDOM_SCOPE_LABELS = {
  any: '不按性别筛选',
  mixed: '同性优先，含中性',
  'same-only': '优先同性，缺卡时中性兜底',
}

function currentRandomScope() {
  const value = store.state.ui.randomGenderScope
  return ['any', 'mixed', 'same-only'].includes(value) ? value : 'mixed'
}

const slidingGroups = new WeakMap()
const slidingObserved = new WeakSet()
const slidingObserver = typeof ResizeObserver === 'function'
  ? new ResizeObserver((entries) => {
    entries.forEach((entry) => syncSlidingGroup(entry.target, true))
  })
  : null

function syncSlidingGroup(group, force = false) {
  if (!group) return
  const thumb = group.querySelector(':scope > .seg-thumb')
  if (!thumb) return
  const active = group.querySelector('[aria-checked="true"], .is-active')
  if (!active || !group.offsetWidth) return
  const cached = slidingGroups.get(group)
  if (!force && cached?.active === active) return
  const groupRect = group.getBoundingClientRect()
  const activeRect = active.getBoundingClientRect()
  const zoom = Number(getComputedStyle(document.body).zoom) || 1
  const x = (activeRect.left - groupRect.left) / zoom - group.clientLeft
  const width = activeRect.width / zoom
  const first = !group.classList.contains('is-ready')
  if (first) thumb.style.transition = 'none'
  thumb.style.width = `${width}px`
  thumb.style.transform = `translateX(${x}px)`
  slidingGroups.set(group, { active, x, width })
  if (first) {
    void thumb.offsetWidth
    thumb.style.transition = ''
    group.classList.add('is-ready')
  }
  if (slidingObserver && !slidingObserved.has(group)) {
    slidingObserved.add(group)
    slidingObserver.observe(group)
  }
}

function syncSlidingControls(force = false) {
  $$('.seg, .random-scope').forEach((group) => syncSlidingGroup(group, force))
}

window.addEventListener('resize', () => syncSlidingControls(true))
if (document.fonts?.ready) {
  document.fonts.ready.then(() => syncSlidingControls(true)).catch(() => {})
}

function syncRandomSettings() {
  const scopeGroup = $('#random-gender-scope')
  const scopeState = $('#random-scope-state')
  const hint = $('#random-gender-hint')
  if (!scopeGroup || !scopeState || !hint) return
  const scope = currentRandomScope()
  const gender = store.scheme.gender
  const genderApplicable = gender === '男性呈现' || gender === '女性呈现'
  $$('[data-random-scope]', scopeGroup).forEach((button) => {
    button.disabled = !genderApplicable
    button.setAttribute('aria-checked', String(button.dataset.randomScope === scope))
  })
  scopeGroup.classList.toggle('is-disabled', !genderApplicable)
  if (!gender) {
    scopeState.textContent = '选择性别后可用'
    hint.textContent = '先选择“男性呈现”或“女性呈现”，再设置随机性别范围。'
  } else if (gender === '中性呈现') {
    scopeState.textContent = '固定使用中性'
    hint.textContent = '当前：中性呈现；随机固定使用中性特征，性别范围设置暂不生效。'
  } else if (scope === 'any') {
    scopeState.textContent = RANDOM_SCOPE_LABELS.any
    hint.textContent = `当前：${gender}；所有性别特征均等参与，不按性别筛选。`
  } else if (scope === 'same-only') {
    scopeState.textContent = RANDOM_SCOPE_LABELS[scope]
    hint.textContent = `当前：${gender}；优先${gender === '男性呈现' ? '男性' : '女性'}特征，没有同性卡的维度自动使用中性卡兜底。`
  } else {
    scopeState.textContent = RANDOM_SCOPE_LABELS[scope]
    hint.textContent = `当前：${gender}；只在${gender === '男性呈现' ? '男性和' : '女性和'}中性特征中抽取。`
  }
  syncSlidingControls()
}

function currentCompiled() {
  const ui = store.state.ui
  return compiler.compile(store.scheme, { lang: ui.lang, length: ui.length, shot: ui.shot })
}

function renderPanel() {
  const ui = store.state.ui
  const compiled = currentCompiled()
  view.compiled = compiled
  const stats = selectionStats()
  const style = currentStyle()

  $$('#dos-tabs .tab').forEach((tab) => {
    const active = tab.dataset.tab === view.tab
    tab.classList.toggle('is-active', active)
    tab.setAttribute('aria-selected', String(active))
  })
  $$('#modes .seg').forEach((seg) => {
    $$('button', seg).forEach((button) => {
      button.classList.toggle('is-active', button.dataset.val === ui[seg.dataset.group])
    })
  })
  syncSlidingControls()

  const langLabel = { zh: '中文', en: 'English', both: '双语' }[ui.lang] || '中文'
  const lengthLabel = { full: '完整', compact: '精简' }[ui.length] || '完整'
  const shotLabel = { portrait: '半身参考', headshot: '定妆照', turnaround: '三视图' }[ui.shot] || '半身参考'
  $('#dos-style').textContent = style?.name_zh || ''
  $('#dos-output-summary').textContent = `${langLabel} · ${lengthLabel} · ${shotLabel}`
  const prompt = compiled.full || ''
  $('#dos-sub').textContent = `随选择实时生成 · ${prompt.replace(/\s/g, '').length} 字`
  const selectedTabCount = $('#selected-tab-count')
  if (selectedTabCount) selectedTabCount.textContent = String(stats.selectedItems)

  const conflictBox = $('#conflict-box')
  if (compiled.conflicts.length) {
    const first = compiled.conflicts[0]
    conflictBox.hidden = false
    conflictBox.innerHTML = `${icon('warning', '')}
      <div>发现 ${compiled.conflicts.length} 处设定冲突：${esc(first.message)}</div>
      <button type="button" data-fix-conflicts>移除冲突项</button>`
  } else {
    conflictBox.hidden = true
    conflictBox.innerHTML = ''
  }

  const showFull = view.tab === 'full'
  const showSelected = view.tab === 'selected'
  const showNegative = view.tab === 'negative'
  $('#editor-full').hidden = !showFull
  $('#selected-list').hidden = !showSelected
  $('#editor-negative').hidden = !showNegative
  $('#structure').hidden = view.tab !== 'structure'
  $('#refs').hidden = view.tab !== 'refs'
  $('#manual-full').hidden = true
  $('#manual-negative').hidden = true

  const fullArea = $('#prompt-full')
  fullArea.value = prompt
  $('#char-count').textContent = `${showNegative
    ? (ui.lang === 'en' ? compiled.negativeEn : compiled.negative).length
    : prompt.length} 字`
  if (showNegative) {
    const negative = ui.lang === 'en' ? compiled.negativeEn : compiled.negative
    $('#prompt-negative').value = negative
    $('#neg-count').hidden = false
    $('#neg-count').textContent = `${(negative || '').split(/[，,]/).filter((entry) => entry.trim()).length} 项`
  } else {
    $('#neg-count').hidden = true
  }
  if (showSelected) renderSelectedList()
  if (view.tab === 'structure') renderStructure(compiled)
  if (view.tab === 'refs') renderRefs()
  $('#prompt-toggle-count').textContent = String(stats.selectedItems)
  const mobileCount = $('#mobile-selected-count')
  if (mobileCount) mobileCount.textContent = String(stats.selectedItems)
  updateHandoffState()
}

function updateHandoffState() {
  const available = Boolean(view.compiled?.count > 0 && currentFullText().trim())
  ;['#handoff-btn', '#mb-handoff'].forEach((selector) => {
    const button = $(selector)
    if (button) button.disabled = !available
  })
}

function renderSelectedList() {
  const host = $('#selected-list')
  const html = data.groups.map((group) => {
    const rows = group.categories.flatMap((key) => {
      const category = categoryMap.get(key)
      const ids = store.scheme.selections?.[key] || []
      return ids.map((id) => {
        const item = itemMap.get(id)
        if (!item) return ''
        return `<div class="sel-row">
          <button class="sel-main" type="button" data-jump-item data-cat="${key}" data-id="${id}">
            <span class="sel-dim">${esc(category?.title_zh || '')}</span>
            <span class="sel-name">${esc(item.name_zh)}</span>
          </button>
          <button class="sel-x" type="button" data-remove-selected="${id}" data-remove-cat="${key}"
            title="移除" aria-label="移除${esc(item.name_zh)}">${icon('close', '')}</button>
        </div>`
      }).join('')
    }).join('')
    if (!rows) return ''
    const stats = groupStats(group.key)
    return `<section class="selected-group">
      <header><b>${esc(group.title_zh)}</b><span>${stats.items} 项 · ${stats.dims}/${stats.totalDims} 维度</span></header>
      ${rows}
    </section>`
  }).join('')
  host.innerHTML = html || `<div class="empty-state"><strong>还没有选择任何特征</strong><span>从中间取材区选择一个维度开始。</span></div>`
}

function renderStructure(compiled) {
  const scheme = store.scheme
  const blocks = compiled.structured.map((group) => {
    const rows = group.rows.filter((row) => !row.empty)
    if (!rows.length) return ''
    return `<div class="struct-group">
      <h4>${esc(group.title)}</h4>
      ${rows.map((row) => `<div class="struct-row"><span class="s-label">${esc(row.label)}</span><span class="s-value">${esc(row.value)}</span></div>`).join('')}
    </div>`
  }).join('')
  const negatives = (scheme.negatives || [])
    .map((id) => data.negatives.find((entry) => entry.id === id))
    .filter(Boolean)
  const extra = `<div class="struct-group">
    <h4>角色信息</h4>
    <div class="struct-row"><span class="s-label">性别呈现</span><span class="s-value">${esc(scheme.gender || '未指定')}</span></div>
    <div class="struct-row"><span class="s-label">年龄段</span><span class="s-value">${esc(scheme.age || '未指定')}</span></div>
    <div class="struct-row"><span class="s-label">角色定位</span><span class="s-value ${scheme.role ? '' : 'is-empty'}">${esc(scheme.role || '未填写')}</span></div>
    <div class="struct-row"><span class="s-label">补充描述</span><span class="s-value ${scheme.customNotes ? '' : 'is-empty'}">${esc(scheme.customNotes || '未填写')}</span></div>
  </div>
  <div class="struct-group">
    <h4>负向约束</h4>
    <div class="struct-row"><span class="s-label">已启用</span><span class="s-value ${negatives.length ? '' : 'is-empty'}">${negatives.length ? negatives.map((entry) => esc(entry.name_zh)).join('、') : '无'}</span></div>
    <div class="struct-row"><span class="s-label">自动追加</span><span class="s-value">${esc(compiled.negative || '无')}</span></div>
  </div>`
  $('#structure').innerHTML = (blocks + extra) || `<div class="empty-state"><strong>还没有结构化设定</strong></div>`
}

function selectedEntries() {
  const picked = []
  for (const [categoryKey, ids] of Object.entries(store.scheme.selections || {})) {
    const category = categoryMap.get(categoryKey)
    for (const id of ids) {
      const item = itemMap.get(id)
      if (item) picked.push({ item, category })
    }
  }
  return picked
}

function renderRefs() {
  const picked = selectedEntries()
  const note = '<p class="refs-note">参考图只解释该类型的结构差异，不代表最终角色必须复制示例人物身份或无关特征。</p>'
  if (!picked.length) {
    $('#refs').innerHTML = `${note}<div class="refs-empty">还没有已选特征。选好之后，这里会汇总对应的参考图。</div>`
    return
  }
  $('#refs').innerHTML = `${note}<div class="refs-grid">${picked.map(({ item, category }) => {
    const image = effectiveReference(item.id)
    return `<div class="ref-card">
      <div class="ref-thumb">${image
        ? `<img src="${esc(faceReferenceUrl(image))}" alt="${esc(item.name_zh)}参考图" loading="lazy">`
        : `<span>${esc(item.name_zh)}</span>`}</div>
      <p>${esc(item.name_zh)}<br><small>${esc(category?.title_zh || '')}</small></p>
    </div>`
  }).join('')}</div>`
}

function updateRangeFill(input) {
  const value = Number(input.value)
  input.style.setProperty('--fill', `${((value - 1) / 4) * 100}%`)
}

function detailMedia(item, category) {
  const image = effectiveReference(item.id)
  const placeholder = mediaMarkup(item, category, { lazy: false, fallbackOnly: true })
  if (!image) return `<div class="detail-placeholder">${placeholder}</div>`
  return `<div class="detail-placeholder">${placeholder}</div>
    <img src="${esc(faceReferenceUrl(image))}" alt="${esc(item.name_zh)}参考图" decoding="async"
      onerror="this.classList.add('is-broken')">`
}

function renderDetailSheet() {
  const sheet = $('#sheet-detail')
  const item = itemMap.get(view.detailId)
  if (!item) return
  const category = categoryMap.get(item.category)
  const group = data.groups.find((entry) => entry.key === category?.group)
  const chosen = (store.scheme.selections?.[item.category] || []).includes(item.id)
  const fav = store.state.favorites.includes(item.id)
  const image = effectiveReference(item.id)
  const customRef = Boolean(store.state.referenceOverrides?.[item.id])
  const review = itemReviewState(item)
  const strength = Number(store.scheme.strengths?.[item.category]?.[item.id] || 3)
  const tags = [...new Set([...(item.mood_tags || []), ...(item.aliases || []).slice(0, 3)])]
  const referenceLabel = review.status === 'pending'
    ? '审核中 · 仅本人可见'
    : review.status === 'rejected'
      ? '未通过 · 当前仅本人可见'
      : review.status === 'approved'
        ? '已公开'
        : review.status === 'local'
          ? (image ? '仅本地 · 尚未提交审核' : '仅本地 · 待提交审核')
          : image
            ? (customRef ? '当前：自定义上传' : '当前：内置图')
            : '当前：待补'
  const reviewNote = review.status === 'rejected' && review.submission?.reviewNote
    ? `<p class="review-note">审核未通过：${esc(review.submission.reviewNote)}</p>`
    : review.status === 'pending'
      ? `<p class="review-note">管理员审核通过后，其他用户才能看到${review.kind === 'card' ? '这张卡片' : '这张参考图'}。</p>`
      : review.status === 'local'
        ? '<p class="review-note">当前只保存在这台设备的账号里，提交审核并发布后其他用户才能看到。</p>'
        : ''
  sheet.innerHTML = `<div class="sheet-head">
      <div><h3>特征详情</h3><p>${esc(group?.title_zh || '')} · ${esc(category?.title_zh || '')}</p></div>
      <button class="icon-btn" type="button" data-close-sheet aria-label="关闭">${icon('close', '')}</button>
    </div>
    <div class="sheet-body">
      <div class="detail-media">
        ${detailMedia(item, category)}
        <span class="detail-badge">${esc(category?.title_zh || '')} · ${category?.select_mode === 'single' ? '单选' : `多选 ≤${category?.max_select || 1}`}</span>
        <button class="detail-fav ${fav ? 'is-fav' : ''}" type="button" data-detail-fav="${item.id}"
          title="${fav ? '取消收藏' : '收藏'}" aria-label="${fav ? '取消收藏' : '收藏'}">${icon('star', '')}</button>
        ${reviewBadgeMarkup(review)}
      </div>
      <div class="detail-title"><h3>${esc(item.name_zh)}</h3><p>${esc(item.name_en)}</p></div>
      ${tags.length ? `<div class="detail-tags">${tags.map((tag) => `<span>${esc(tag)}</span>`).join('')}</div>` : ''}
      ${item.definition ? `<div class="detail-block"><h4>定义</h4><p>${esc(item.definition)}</p></div>` : ''}
      ${(item.visual_features || []).length ? `<div class="detail-block"><h4>视觉特征</h4><ul>${item.visual_features.map((feature) => `<li>${esc(feature)}</li>`).join('')}</ul></div>` : ''}
      <div class="detail-block"><h4>写入提示词</h4><p class="detail-prompt">${esc(item.prompt_zh || '')}</p></div>
      ${(item.aliases || []).length ? `<div class="detail-block"><h4>别名</h4><p>${esc(item.aliases.join('、'))}</p></div>` : ''}
      ${item.strength_supported ? `<div class="detail-strength">
        <div class="detail-strength-head"><span>强度</span><b data-strength-label="${item.id}">${strength} / 5</b></div>
        <input type="range" min="1" max="5" step="1" value="${strength}" data-strength="${item.id}"
          data-cat="${item.category}" aria-label="${esc(item.name_zh)}强度">
      </div>` : ''}
      <div class="ref-upload">
        <div class="ref-upload-head"><strong>参考图</strong><span>${referenceLabel}</span></div>
        <div class="ref-upload-actions">
          <button class="btn-ghost" type="button" data-upload-ref="${item.id}">${icon('upload', '')}${image ? '更换图片' : '上传图片'}</button>
          ${customRef ? `<button class="text-link" type="button" data-reset-ref="${item.id}">${review.kind === 'card' ? '移除参考图' : '恢复默认'}</button>` : ''}
          ${review.status === 'local' ? `<button class="text-link" type="button" data-submit-review="${item.id}">提交审核</button>` : ''}
          ${review.status === 'rejected' ? `<button class="text-link" type="button" data-resubmit-review="${item.id}">重新提交审核</button>` : ''}
          ${review.status === 'pending' ? `<button class="text-link" type="button" data-withdraw-review="${item.id}">撤回审核</button>` : ''}
        </div>
        <input type="file" accept="image/png,image/jpeg,image/webp" data-ref-file="${item.id}" hidden>
        <small>JPG / PNG / WebP，自动压缩到 1400px 内。</small>
        ${reviewNote}
      </div>
      ${item.is_custom ? `<button class="text-link custom-del" type="button" data-del-custom="${item.id}">${icon('trash', '')}删除这个自定义项</button>` : ''}
    </div>
    <div class="sheet-foot">
      <button class="btn-ghost" type="button" data-detail-fav="${item.id}">${fav ? '取消收藏' : '收藏'}</button>
      <button class="btn-primary" type="button" data-detail-toggle="${item.id}">${chosen ? '取消选择' : '选择此特征'}</button>
    </div>`
  $$('input[type="range"]', sheet).forEach(updateRangeFill)
}

/* ---------------------------------------------------------------- actions */
function selectGroup(groupKey) {
  const group = data.groups.find((entry) => entry.key === groupKey)
  if (!group) return
  const current = currentCategory()
  let target = current
  if (current.group !== groupKey) {
    const selectedKey = group.categories.find((key) => (store.scheme.selections?.[key] || []).length)
    target = categoryMap.get(selectedKey || group.categories[0])
  }
  if (!target) return
  navigateCategory(target.key)
}

function selectCategory(categoryKey) {
  const category = categoryMap.get(categoryKey)
  if (!category) return
  navigateCategory(category.key)
}

function navigateCategory(categoryKey) {
  const category = categoryMap.get(categoryKey)
  if (!category) return
  store.state.ui.category = categoryKey
  store.setUi({ category: categoryKey })
  view.mobileGroup = category.group
  view.filter = 'all'
  view.query = ''
  view.mood = ''
  const searchInput = $('#side-search-input')
  if (searchInput) searchInput.value = ''
  renderAll()
  const stage = $('#stage')
  if (stage) stage.scrollTop = 0
}

function stepCategory(direction) {
  const cat = currentCategory()
  const group = data.groups.find((entry) => entry.key === cat.group) || data.groups[0]
  const siblings = group.categories.map((key) => categoryMap.get(key)).filter(Boolean)
  const index = siblings.findIndex((entry) => entry.key === cat.key)
  const target = siblings[index + direction]
  if (target) selectCategory(target.key)
}

function toggleItem(catKey, id) {
  pushHistory()
  const result = store.toggleItem(catKey, id)
  if (!result.changed) {
    view.history.pop()
    updateHistoryButtons()
    if (result.notice) toast(result.notice)
    return
  }
  if (result.notice) toast(result.notice)
  renderAll()
}

function removeItemWithHistory(catKey, id) {
  if (!(store.scheme.selections?.[catKey] || []).includes(id)) return
  pushHistory()
  store.removeItem(catKey, id)
  renderAll()
  toast('已移除该特征')
}

function clearCurrentCategory() {
  const cat = currentCategory()
  if (!(store.scheme.selections?.[cat.key] || []).length) return
  pushHistory()
  store.clearCategory(cat.key)
  renderAll()
  toast(`已清空「${cat.title_zh}」`)
}

function fixConflicts() {
  const conflicts = view.compiled?.conflicts || []
  if (!conflicts.length) return
  pushHistory()
  const handled = new Set()
  for (const conflict of conflicts) {
    const key = `${conflict.right.cat}:${conflict.right.id}`
    if (handled.has(key)) continue
    handled.add(key)
    store.removeItem(conflict.right.cat, conflict.right.id)
  }
  renderAll()
  toast(`已移除 ${handled.size} 处冲突项`)
}

function setStrengthLevel(level) {
  const cat = currentCategory()
  const selected = (store.scheme.selections?.[cat.key] || [])
    .map((id) => itemMap.get(id))
    .find((item) => item?.strength_supported)
  if (!selected) return
  pushHistory()
  store.setStrength(cat.key, selected.id, level)
  renderAll()
  toast(`已将「${selected.name_zh}」强度调整为 ${level} / 5`)
}

function commitDetailStrength(input) {
  const item = itemMap.get(input.dataset.strength)
  if (!item) return
  pushHistory()
  store.setStrength(input.dataset.cat, input.dataset.strength, input.value)
  renderAll()
  toast(`已调整强度为 ${input.value} / 5`)
}

function flashCard(itemId) {
  requestAnimationFrame(() => {
    const card = document.querySelector(`.card[data-id="${itemId}"]`)
    if (!card) return
    card.scrollIntoView({ block: 'center', behavior: 'smooth' })
    card.classList.add('is-flash')
    setTimeout(() => card.classList.remove('is-flash'), 1200)
  })
}

function jumpToItem(categoryKey, itemId) {
  const category = categoryMap.get(categoryKey)
  if (!category) return
  navigateCategory(categoryKey)
  requestAnimationFrame(() => flashCard(itemId))
}

async function resetSchemeWithConfirm() {
  const ok = await confirmModal(
    '恢复空白方案？',
    '所有维度已选特征、强度、角色设定、补充描述和负向词都会回到初始空白状态。方案名称和已上传的参考图会保留，可用撤销恢复。',
    '恢复空白',
  )
  if (!ok) return
  pushHistory()
  store.resetScheme()
  view.filter = 'all'
  view.mood = ''
  view.query = ''
  view.mobileGroup = 'face'
  closeSheet()
  const searchInput = $('#side-search-input')
  if (searchInput) searchInput.value = ''
  store.state.ui.category = 'face_shape'
  store.setUi({ category: 'face_shape' })
  syncSchemeFields()
  renderAll()
  const stage = $('#stage')
  if (stage) stage.scrollTop = 0
  toast('已恢复空白方案')
}

function setSchemeFieldWithHistory(field, value) {
  if (store.scheme[field] === value) return
  pushHistory()
  store.setSchemeField(field, value)
  renderAll()
}

function handleRoleSuggestion(value) {
  const input = $('#role')
  if (!input) return
  rememberFieldBaseline('role')
  input.value = value
  commitFieldWithHistory('role', 'role', value)
  renderAll()
}

function loadImageFile(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const image = new Image()
    image.onload = () => {
      URL.revokeObjectURL(url)
      resolve(image)
    }
    image.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('图片读取失败，请换一张试试'))
    }
    image.src = url
  })
}

async function prepareReferenceImage(file) {
  const allowed = ['image/png', 'image/jpeg', 'image/webp']
  if (!allowed.includes(file.type)) throw new Error('只支持 JPG、PNG 或 WebP 图片')
  if (file.size > 15 * 1024 * 1024) throw new Error('图片不能超过 15MB')

  let source
  if ('createImageBitmap' in window) {
    try {
      source = await createImageBitmap(file)
    } catch {
      source = null
    }
  }
  if (!source) source = await loadImageFile(file)

  const width = source.width || source.naturalWidth
  const height = source.height || source.naturalHeight
  const scale = Math.min(1, 1400 / Math.max(width, height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width * scale))
  canvas.height = Math.max(1, Math.round(height * scale))
  const context = canvas.getContext('2d')
  context.fillStyle = '#fff'
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.imageSmoothingQuality = 'high'
  context.drawImage(source, 0, 0, canvas.width, canvas.height)
  source.close?.()

  let dataUrl = canvas.toDataURL('image/webp', 0.9)
  if (!dataUrl.startsWith('data:image/webp')) dataUrl = canvas.toDataURL('image/jpeg', 0.9)
  return dataUrl
}

function applySubmissionResult(submission) {
  mergeSubmission(submission)
  if (submission?.imagePath) store.setReferenceOverride(submission.targetId, submission.imagePath)
}

async function uploadReference(id, file) {
  const button = document.querySelector(`#sheet-detail [data-upload-ref="${id}"]`)
  const original = button?.innerHTML
  if (button) {
    button.disabled = true
    button.textContent = '上传中…'
  }
  try {
    const dataUrl = await prepareReferenceImage(file)
    const item = itemMap.get(id)
    if (!item) throw new Error('卡片已经不存在，请刷新后重试')
    const result = item.source_section === 'custom'
      ? await submitFaceCard(item, dataUrl)
      : await submitFaceReference({
          targetId: item.id,
          category: item.category,
          name: item.name_zh,
          imageDataUrl: dataUrl,
        })
    if (!result?.submission?.imagePath) throw new Error('上传成功但没有返回待审核图片路径')
    applySubmissionResult(result.submission)
    renderAll()
    toast('参考图已保存，正在等待审核')
  } catch (error) {
    toast(error.message || '提交失败')
    if (button) {
      button.disabled = false
      button.innerHTML = original
    }
  }
}

async function localReferenceDataUrl(id) {
  const path = store.state.referenceOverrides?.[id]
  if (!path) return ''
  try {
    const response = await fetch(faceReferenceUrl(path), { credentials: 'include' })
    if (!response.ok) return ''
    const blob = await response.blob()
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(blob.type)) return ''
    return await prepareReferenceImage(new File([blob], 'legacy-reference.webp', { type: blob.type }))
  } catch {
    return ''
  }
}

async function submitLocalCard(item) {
  try {
    const imageDataUrl = await localReferenceDataUrl(item.id)
    const result = await submitFaceCard(item, imageDataUrl)
    if (!result?.submission) throw new Error('提交成功但没有返回审核记录')
    applySubmissionResult(result.submission)
    renderAll()
    toast('已提交审核，管理员发布后其他用户可见')
  } catch (error) {
    toast(error.message || '提交审核失败')
  }
}

async function resubmitReview(item) {
  const review = itemReviewState(item)
  if (!review.submission) return submitLocalCard(item)
  try {
    const result = await resubmitFaceSubmission(review.submission.id)
    if (!result?.submission) throw new Error('重新提交失败')
    mergeSubmission(result.submission)
    renderAll()
    toast('已重新提交审核')
  } catch (error) {
    toast(error.message || '重新提交失败')
  }
}

function resetReference(id) {
  const item = itemMap.get(id)
  if (!item) {
    toast('卡片已经不存在，请刷新后重试')
    return
  }
  const review = itemReviewState(item)
  const isPendingCard = review.kind === 'card' && review.submission && review.status !== 'approved'
  confirmModal(
    isPendingCard ? '移除这张卡片的参考图？' : '恢复默认参考图？',
    isPendingCard
      ? '卡片继续保留在审核里，只清空这次提交的参考图。'
      : review.status === 'pending'
        ? '会撤回正在审核的参考图，并恢复服务端默认图。'
        : '会删除当前账号的参考图覆盖，恢复服务端内置参考图。',
    isPendingCard ? '移除' : '恢复',
  ).then(async (ok) => {
    if (!ok) return
    if (isPendingCard) {
      try {
        const result = await submitFaceCard(item, '', true)
        if (!result?.submission) throw new Error('移除参考图失败')
        mergeSubmission(result.submission)
        store.clearReferenceOverride(id)
        renderAll()
        toast('已从待审卡片中移除参考图')
      } catch (error) {
        toast(error.message || '移除参考图失败')
      }
      return
    }
    if (review.submission && review.status !== 'approved') {
      try {
        await withdrawFaceSubmission(review.submission.id)
        submissions.delete(submissionKey(review.submission.kind, review.submission.targetId))
      } catch (error) {
        toast(error.message || '撤回审核失败，请稍后再试')
        return
      }
    }
    store.clearReferenceOverride(id)
    renderAll()
    toast('已恢复默认参考图')
  })
}

function withdrawReview(item) {
  const review = itemReviewState(item)
  if (!review.submission) return
  confirmModal('撤回这次审核提交？', '撤回后内容仍保留在本地，但其他用户和审核端都看不到。', '撤回').then(async (ok) => {
    if (!ok) return
    try {
      await withdrawFaceSubmission(review.submission.id)
      submissions.delete(submissionKey(review.submission.kind, review.submission.targetId))
      renderAll()
      toast('已撤回审核提交')
    } catch (error) {
      toast(error.message || '撤回失败')
    }
  })
}

async function deleteCustomItem(item) {
  const review = itemReviewState(item)
  const ok = await confirmModal(
    '删除这个自定义项？',
    review.status === 'approved'
      ? `「${item.name_zh}」已经公开，删除本地副本不会下架公共卡片。`
      : `「${item.name_zh}」会从当前方案和本地数据库中移除，可用撤销恢复本地内容。`,
    '删除',
  )
  if (!ok) return
  pushHistory()
  if (review.submission && review.status !== 'approved') {
    try {
      await withdrawFaceSubmission(review.submission.id)
      submissions.delete(submissionKey(review.submission.kind, review.submission.targetId))
    } catch (error) {
      view.history.pop()
      updateHistoryButtons()
      toast(error.message || '撤回审核失败，请稍后再试')
      return
    }
  }
  store.clearReferenceOverride(item.id)
  store.removeCustomItem(item.id)
  rebuildCompiler()
  view.detailId = null
  closeSheet()
  renderAll()
  toast('已删除自定义项')
}

async function copyText(text, label = '已复制') {
  if (!text) {
    toast('当前没有可复制的内容')
    return
  }
  try {
    await navigator.clipboard.writeText(text)
    toast(label)
  } catch {
    const helper = document.createElement('textarea')
    helper.value = text
    document.body.appendChild(helper)
    helper.select()
    try {
      document.execCommand('copy')
      toast(label)
    } catch {
      toast('复制失败，请手动选择文本')
    }
    helper.remove()
  }
}

function currentFullText() {
  return view.compiled?.full || ''
}

function currentNegativeText() {
  const auto = store.state.ui.lang === 'en' ? view.compiled?.negativeEn : view.compiled?.negative
  return auto || ''
}

function structureText() {
  const rows = []
  for (const group of view.compiled?.structured || []) {
    rows.push(`【${group.title}】`)
    for (const row of group.rows) {
      if (!row.empty) rows.push(`${row.label}：${row.value}`)
    }
  }
  return rows.join('\n')
}

function handoffToFree() {
  if (!(view.compiled?.count > 0)) {
    toast('先选至少一个面部特征')
    return
  }
  const nameInput = $('#scheme-name')
  if (nameInput?.value.trim()) store.renameScheme(nameInput.value.trim())
  store.save()
  const prompt = currentFullText().trim()
  if (!prompt) {
    toast('当前没有可带入的提示词')
    return
  }
  const userId = String(window.__FACE_USER_ID__ || '')
  if (!userId) {
    toast('登录状态异常，请刷新后重试')
    return
  }
  try {
    localStorage.setItem(
      `huajing.faceStudio.handoff.v1.${userId}`,
      JSON.stringify({
        version: 1,
        prompt,
        negative: currentNegativeText().trim(),
        schemeName: store.scheme.name,
        createdAt: new Date().toISOString(),
      }),
    )
  } catch {
    toast('浏览器存储已满，请先复制提示词再手动粘贴')
    return
  }
  window.location.href = '/batch.html?from=face'
}

function download(filename, content, type = 'text/plain') {
  const blob = new Blob([content], { type: `${type};charset=utf-8` })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1500)
}

function markdownExport() {
  const scheme = store.scheme
  const style = data.visual_styles.find((entry) => entry.id === scheme.visualStyle)
  const compiled = currentCompiled()
  const rows = compiled.structured
    .map((group) => group.rows.map((row) => `| ${group.title} | ${row.label} | ${row.empty ? '—' : row.value} |`).join('\n'))
    .join('\n')
  return `# ${scheme.name}

> 视觉风格：${style?.name_zh || ''} ｜ 性别呈现：${scheme.gender || '未指定'} ｜ 年龄段：${scheme.age || '未指定'} ｜ 角色定位：${scheme.role || '未填写'}
> 导出时间：${new Date().toLocaleString('zh-CN')}

## 完整提示词

\`\`\`text
${currentFullText()}
\`\`\`

## 负向提示词

\`\`\`text
${currentNegativeText()}
\`\`\`

## 结构化设定

| 模块 | 维度 | 选择 |
| --- | --- | --- |
${rows}

## 补充描述

${scheme.customNotes || '—'}
`
}

function jsonExport() {
  const scheme = store.scheme
  const compiled = currentCompiled()
  const style = data.visual_styles.find((entry) => entry.id === scheme.visualStyle)
  const selections = {}
  for (const [categoryKey, ids] of Object.entries(scheme.selections || {})) {
    selections[categoryKey] = ids.map((id) => {
      const item = itemMap.get(id)
      return {
        id,
        name_zh: item?.name_zh,
        name_en: item?.name_en,
        strength: scheme.strengths?.[categoryKey]?.[id] || 3,
      }
    })
  }
  return JSON.stringify({
    app: '画境 · 捏脸工作台',
    version: '1.0',
    exportedAt: new Date().toISOString(),
    scheme: { ...scheme, manual: { full: null, negative: null } },
    resolved: {
      visualStyle: style ? { id: style.id, name_zh: style.name_zh, name_en: style.name_en } : null,
      selections,
      prompt: {
        zh: compiled.zh,
        en: compiled.en,
        negative_zh: compiled.negative,
        negative_en: compiled.negativeEn,
      },
      conflicts: compiled.conflicts.map((conflict) => conflict.message),
    },
  }, null, 2)
}

/* ---------------------------------------------------------------- overlays */
function openModal(html, { confirm = false } = {}) {
  view.confirmClose = null
  const modal = $('#modal')
  modal.classList.toggle('is-confirm', confirm)
  modal.innerHTML = html
  $('#modal-overlay').hidden = false
  view.overlay = 'modal'
}

function closeOverlays() {
  $('#search-overlay').hidden = true
  $('#modal-overlay').hidden = true
  view.overlay = ''
  view.confirmClose = null
}

function confirmModal(title, message, okLabel = '确认') {
  return new Promise((resolve) => {
    let settled = false
    const done = (value) => {
      if (settled) return
      settled = true
      view.confirmClose = null
      closeOverlays()
      resolve(value)
    }
    openModal(`<div class="modal-head">
        <div><h2>${esc(title)}</h2><p class="modal-sub">${esc(message)}</p></div>
        <button class="icon-btn" data-modal-close type="button" aria-label="关闭">${icon('close', '')}</button>
      </div>
      <div class="modal-actions">
        <button class="btn-ghost" data-modal-close type="button">取消</button>
        <button class="btn-primary" data-confirm type="button">${esc(okLabel)}</button>
      </div>`, { confirm: true })
    view.confirmClose = () => done(false)
    $('#modal [data-confirm]').onclick = () => done(true)
    $$('#modal [data-modal-close]').forEach((button) => { button.onclick = () => done(false) })
  })
}

function presetThumbs(preset) {
  const keys = ['face_shape', 'eye_shape', 'hair_style', 'hair_history', 'lip']
  const found = []
  for (const key of keys) {
    const id = (preset.selections?.[key] || [])[0]
    const item = id ? itemMap.get(id) : null
    const image = item ? effectiveReference(item.id) : ''
    if (image) found.push(image)
    if (found.length >= 3) break
  }
  if (!found.length) return `<span>${icon('spark', '')}</span>`
  return found.map((image) => `<span><img src="${esc(faceReferenceUrl(image))}" alt=""></span>`).join('')
}

function openPresets() {
  const cards = data.presets.map((preset) => {
    const count = Object.values(preset.selections || {}).flat().length
    const dims = Object.keys(preset.selections || {}).length
    return `<button class="preset-card" type="button" data-preset="${preset.id}">
      <div class="preset-thumbs">${presetThumbs(preset)}</div>
      <h4>${esc(preset.name)}<em>${dims} 维 · ${count} 项</em></h4>
      <p>${esc(preset.note || '')}</p>
    </button>`
  }).join('')
  openModal(`<div class="modal-head">
      <div><h3>从预设开始</h3><p>${data.presets.length} 套现成角色骨架，应用后会覆盖当前选择，可用撤销恢复。</p></div>
      <button class="icon-btn" data-modal-close type="button" aria-label="关闭">${icon('close', '')}</button>
    </div>
    <div class="modal-body"><div class="preset-grid">${cards}</div></div>`)
  $$('#modal [data-modal-close]').forEach((button) => { button.onclick = closeOverlays })
  $$('#modal [data-preset]').forEach((button) => {
    button.onclick = async () => {
      const preset = data.presets.find((entry) => entry.id === button.dataset.preset)
      if (!preset) return
      const had = countSelections(store.scheme)
      closeOverlays()
      if (had) {
        const ok = await confirmModal('覆盖当前选择？', `载入「${preset.name}」会替换当前已选的 ${had} 项特征。`, '载入并覆盖')
        if (!ok) return
      }
      applyPreset(preset)
    }
  })
}

function applyPreset(preset) {
  pushHistory()
  const scheme = store.scheme
  scheme.selections = cloneJson(preset.selections || {})
  scheme.strengths = {}
  scheme.manual = { full: null, negative: null }
  if (!scheme.name || scheme.name === '未命名角色') scheme.name = preset.name
  const firstKey = Object.keys(preset.selections || {}).find((key) => categoryMap.has(key)) || 'face_shape'
  store.state.ui.category = firstKey
  store.setUi({ category: firstKey })
  store.commit()
  view.filter = 'all'
  view.mood = ''
  view.query = ''
  view.mobileGroup = categoryMap.get(firstKey)?.group || 'face'
  const searchInput = $('#side-search-input')
  if (searchInput) searchInput.value = ''
  syncSchemeFields()
  renderAll()
  toast(`已载入「${preset.name}」`)
}

function openCustomModal(catKey) {
  const category = categoryMap.get(catKey)
  if (!category) return
  openModal(`<div class="modal-head">
      <div><h3>新增自定义特征</h3><p class="modal-sub">保存后会先在本人账号可用，并自动提交审核；发布后其他用户也能看到。</p></div>
      <button class="icon-btn" data-modal-close type="button" aria-label="关闭">${icon('close', '')}</button>
    </div>
    <div class="form-grid">
      <label>中文名称<input id="custom-name" maxlength="24" placeholder="例如：左眼下方小泪痣"></label>
      <label>英文名称<input id="custom-en" maxlength="48" placeholder="可选"></label>
      <label class="full">一句话解释<textarea id="custom-def" rows="2" maxlength="120" placeholder="它在画面上具体表现成什么样"></textarea></label>
      <label class="full">提示词片段<textarea id="custom-prompt" rows="2" maxlength="160" placeholder="留空则使用上面的解释"></textarea></label>
    </div>
    <div class="modal-actions">
      <button class="btn-ghost" data-modal-close type="button">取消</button>
      <button class="btn-primary" data-save-custom type="button">添加并选中</button>
    </div>`)
  $$('#modal [data-modal-close]').forEach((button) => { button.onclick = closeOverlays })
  $('#custom-name').focus()
  $('#modal [data-save-custom]').onclick = async () => {
    const name = $('#custom-name').value.trim()
    if (!name) {
      toast('先给这个特征起个名字')
      $('#custom-name').focus()
      return
    }
    const definition = $('#custom-def').value.trim() || name
    pushHistory()
    const item = store.addCustomItem({
      category: catKey,
      name_zh: name,
      name_en: $('#custom-en').value,
      definition,
      prompt_zh: $('#custom-prompt').value,
    })
    rebuildCompiler()
    const result = store.toggleItem(catKey, item.id)
    closeOverlays()
    store.state.ui.category = catKey
    store.setUi({ category: catKey })
    view.filter = 'all'
    view.mood = ''
    view.query = ''
    view.mobileGroup = category.group
    const searchInput = $('#side-search-input')
    if (searchInput) searchInput.value = ''
    view.detailId = item.id
    renderAll()
    openSheet('sheet-detail')
    toast(result.notice || `已添加「${item.name_zh}」，正在提交审核`)
    try {
      await submitLocalCard(item)
    } catch {
      // submitLocalCard 已提示失败原因，本地内容保持可用
    }
  }
}

function openSearch(prefill = '') {
  closeSheet()
  $('#search-overlay').hidden = false
  view.overlay = 'search'
  const input = $('#global-search-input')
  input.value = prefill
  view.searchResults = []
  view.searchFocus = 0
  renderSearch(prefill)
  setTimeout(() => input.focus(), 30)
}

function renderSearch(query) {
  const body = $('#search-results')
  const q = query.trim()
  if (!q) {
    const suggestions = ['桃花眼', '空气刘海', '冰蓝', '冷白', '大波浪', '高盘发', '水光唇', '剑眉']
    const recents = store.state.recents.slice(0, 6).map((entry) => itemMap.get(entry.id)).filter(Boolean)
    body.innerHTML = `<div class="palette-group">试试这些</div>
      <div class="mood-row" style="padding:0 8px 12px">${suggestions.map((text) => `<button class="mood-chip" type="button" data-suggest="${esc(text)}">${esc(text)}</button>`).join('')}</div>
      ${recents.length ? `<div class="palette-group">最近使用</div>${recents.map((item) => searchRow(item)).join('')}` : ''}`
    return
  }
  const results = searchItems(data, q)
  view.searchResults = results
  view.searchFocus = 0
  if (!results.length) {
    body.innerHTML = `<div class="palette-empty">没有找到「${esc(q)}」相关的特征<br>可以试试中文名、英文名或别名。</div>`
    return
  }
  let lastGroup = ''
  body.innerHTML = results.slice(0, 40).map(({ item, cat }, index) => {
    const groupKey = cat?.group || categoryMap.get(item.category)?.group || ''
    const group = data.groups.find((entry) => entry.key === groupKey)
    const header = groupKey !== lastGroup ? `<div class="palette-group">${esc(group?.title_zh || '')}</div>` : ''
    lastGroup = groupKey
    return header + searchRow(item, cat, index === view.searchFocus)
  }).join('')
}

function searchRow(item, category = categoryMap.get(item.category), focused = false) {
  const picked = (store.scheme.selections?.[item.category] || []).includes(item.id)
  const image = effectiveReference(item.id)
  const thumb = image
    ? `<img src="${esc(faceReferenceUrl(image))}" alt="" loading="lazy">`
    : icon(COLOR_CATS.has(category?.key) ? 'brush' : 'image', '')
  return `<button class="palette-row ${focused ? 'is-cursor' : ''}" type="button" data-jump="${item.id}">
    <span class="palette-thumb">${thumb}</span>
    <span class="palette-main">
      <b>${esc(item.name_zh)}${picked ? ' · 已选' : ''}</b>
      <small>${esc(item.name_en)} · ${esc(category?.title_zh || '')}</small>
    </span>
    <span class="palette-side">${(item.mood_tags || []).slice(0, 2).join(' ')}</span>
  </button>`
}

function moveSearchFocus(delta) {
  if (!view.searchResults.length) return
  view.searchFocus = Math.max(0, Math.min(view.searchResults.length - 1, view.searchFocus + delta))
  $$('#search-results .palette-row, #search-results .search-row').forEach((row, index) => {
    row.classList.toggle('is-cursor', index === view.searchFocus)
    row.classList.toggle('is-focus', index === view.searchFocus)
  })
  const row = $$('#search-results .palette-row, #search-results .search-row')[view.searchFocus]
  if (row) row.scrollIntoView({ block: 'nearest' })
}

function applySearchResult(item) {
  if (!item) return
  closeOverlays()
  const category = categoryMap.get(item.category)
  if (!category) return
  store.state.ui.category = category.key
  store.setUi({ category: category.key })
  view.mobileGroup = category.group
  view.filter = 'all'
  view.mood = ''
  view.query = ''
  const searchInput = $('#side-search-input')
  if (searchInput) searchInput.value = ''
  const selected = (store.scheme.selections?.[category.key] || []).includes(item.id)
  if (!selected) {
    pushHistory()
    const result = store.toggleItem(category.key, item.id)
    if (!result.changed) {
      view.history.pop()
      updateHistoryButtons()
    }
    if (result.notice) toast(result.notice)
  }
  renderAll()
  requestAnimationFrame(() => flashCard(item.id))
}

function openSheet(id) {
  const sheet = document.getElementById(id)
  if (!sheet) return
  if (activeSheet && activeSheet !== id) {
    document.getElementById(activeSheet)?.classList.remove('is-open')
    document.getElementById(activeSheet)?.setAttribute('aria-hidden', 'true')
  }
  closePanelDrawer()
  activeSheet = id
  $('#sheet-scrim').hidden = false
  sheet.classList.add('is-open')
  sheet.setAttribute('aria-hidden', 'false')
}

function closeSheet() {
  if (!activeSheet) return
  const sheet = document.getElementById(activeSheet)
  const wasDetail = activeSheet === 'sheet-detail'
  sheet?.classList.remove('is-open')
  sheet?.setAttribute('aria-hidden', 'true')
  activeSheet = null
  $('#sheet-scrim').hidden = true
  if (wasDetail) view.detailId = null
}

function openDetailSheet(itemId) {
  view.detailId = itemId
  renderDetailSheet()
  openSheet('sheet-detail')
  $('#sheet-detail .sheet-body')?.scrollTo({ top: 0 })
}

function openPanelDrawer() {
  $('#panel').classList.add('is-open')
  $('#panel-scrim').hidden = false
  syncSlidingControls(true)
}

function closePanelDrawer() {
  $('#panel').classList.remove('is-open')
  $('#panel-scrim').hidden = true
  $('#output-settings').hidden = true
  $('#output-settings-btn')?.setAttribute('aria-expanded', 'false')
}

function toggleOutputSettings(force) {
  const popover = $('#output-settings')
  const open = typeof force === 'boolean' ? force : popover.hidden
  popover.hidden = !open
  $('#output-settings-btn')?.setAttribute('aria-expanded', String(open))
  if (open) requestAnimationFrame(() => syncSlidingControls(true))
}

function positionMoreMenu() {
  const menu = $('#more-menu')
  const anchor = $('#more-btn')
  const menuRect = menu.getBoundingClientRect()
  const anchorRect = anchor.getBoundingClientRect()
  const zoom = Number(getComputedStyle(document.body).zoom) || 1
  const left = Math.max(10, Math.min(anchorRect.right - menuRect.width, window.innerWidth - menuRect.width - 10))
  const top = Math.min(anchorRect.bottom + 8, window.innerHeight - menuRect.height - 10)
  menu.style.left = `${left / zoom}px`
  menu.style.top = `${top / zoom}px`
}

function toggleMoreMenu() {
  const menu = $('#more-menu')
  const open = menu.hidden
  menu.hidden = !open
  $('#more-btn').setAttribute('aria-expanded', String(open))
  if (open) requestAnimationFrame(positionMoreMenu)
}

function closeTransientPopovers() {
  const random = $('#random-settings')
  if (random) random.hidden = true
  $('#random-settings-btn')?.setAttribute('aria-expanded', 'false')
  const menu = $('#more-menu')
  if (menu) menu.hidden = true
  $('#more-btn')?.setAttribute('aria-expanded', 'false')
  toggleOutputSettings(false)
}

function closeRandomSettings() {
  const popover = $('#random-settings')
  if (popover) popover.hidden = true
  $('#random-settings-btn')?.setAttribute('aria-expanded', 'false')
}

async function randomizeWithConfirm() {
  closeRandomSettings()
  const count = countSelections(store.scheme)
  if (count > 0) {
    const ok = await confirmModal(
      '随机生成新角色？',
      `会替换当前已选的 ${count} 项特征和强度。性别、年龄、角色定位、补充描述、画风和方案名称都会保留，可用撤销恢复。`,
      '重新生成',
    )
    if (!ok) return
  }
  const gender = store.scheme.gender
  const selectedScope = currentRandomScope()
  const genderApplicable = gender === '男性呈现' || gender === '女性呈现'
  const effectiveScope = !genderApplicable
    ? (gender === '中性呈现' ? 'mixed' : 'any')
    : selectedScope
  pushHistory()
  store.randomizeScheme()
  view.filter = 'all'
  view.mood = ''
  view.query = ''
  view.mobileGroup = 'face'
  const searchInput = $('#side-search-input')
  if (searchInput) searchInput.value = ''
  store.state.ui.category = 'face_shape'
  store.setUi({ category: 'face_shape' })
  syncSchemeFields()
  renderAll()
  const stage = $('#stage')
  if (stage) stage.scrollTop = 0
  if (gender === '中性呈现') {
    toast('已随机生成中性呈现特征')
  } else if (effectiveScope === 'same-only') {
    toast(`已按「${gender}」优先同性生成，缺失维度使用中性兜底`)
  } else if (effectiveScope === 'mixed') {
    toast(`已按「${gender}」在同性 + 中性范围生成`)
  } else {
    toast('已随机生成新角色')
  }
}

async function handleMoreAction(action) {
  $('#more-menu').hidden = true
  $('#more-btn')?.setAttribute('aria-expanded', 'false')
  if (action === 'new-scheme') {
    store.createScheme()
    clearHistory()
    view.filter = 'all'
    view.mood = ''
    view.query = ''
    view.mobileGroup = 'face'
    store.state.ui.category = 'face_shape'
    store.setUi({ category: 'face_shape' })
    const searchInput = $('#side-search-input')
    if (searchInput) searchInput.value = ''
    syncSchemeFields()
    renderAll()
    toast('已新建空白方案')
    return
  }
  if (action === 'duplicate') {
    store.duplicateScheme()
    clearHistory()
    syncSchemeFields()
    renderAll()
    toast('已复制当前方案')
    return
  }
  if (action === 'rename') {
    const input = $('#scheme-name')
    input.focus()
    input.select()
    return
  }
  if (action === 'import') {
    $('#import-file').click()
    return
  }
  if (action === 'export-md') {
    download(`${store.scheme.name || '角色方案'}-面部设定.md`, markdownExport(), 'text/markdown')
    toast('已导出 Markdown')
    return
  }
  if (action === 'export-json') {
    download(`${store.scheme.name || '角色方案'}-面部设定.json`, jsonExport(), 'application/json')
    toast('已导出 JSON')
    return
  }
  if (action === 'copy-negative') {
    void copyText(currentNegativeText(), '负向提示词已复制')
    return
  }
  if (action === 'reset') {
    void resetSchemeWithConfirm()
    return
  }
  if (action === 'delete') {
    if (store.state.schemes.length <= 1) {
      toast('至少保留一个方案')
      return
    }
    const ok = await confirmModal('删除当前方案？', `「${store.scheme.name}」将从本机方案列表中永久删除。`, '删除')
    if (!ok) return
    store.deleteScheme()
    clearHistory()
    syncSchemeFields()
    renderAll()
    toast('方案已删除')
  }
}

function bind() {
  $('#undo-btn').addEventListener('click', undo)
  $('#redo-btn').addEventListener('click', redo)
  $('#theme-btn').addEventListener('click', toggleTheme)
  $('#open-presets').addEventListener('click', openPresets)
  $('#randomize-btn').addEventListener('click', () => { void randomizeWithConfirm() })
  $('#more-btn').addEventListener('click', (event) => {
    event.stopPropagation()
    closeRandomSettings()
    toggleOutputSettings(false)
    toggleMoreMenu()
  })
  $('#more-menu').addEventListener('click', (event) => {
    const button = event.target.closest('[data-act]')
    if (button) void handleMoreAction(button.dataset.act)
  })
  $('#prompt-toggle').addEventListener('click', () => {
    if ($('#panel').classList.contains('is-open')) closePanelDrawer()
    else openPanelDrawer()
  })
  $('#panel-toggle').addEventListener('click', openPanelDrawer)
  $('#panel-close').addEventListener('click', closePanelDrawer)
  $('#panel-scrim').addEventListener('click', closePanelDrawer)

  $('#visual-style').addEventListener('change', (event) => {
    const next = event.target.value
    if (next === store.scheme.visualStyle) return
    setSchemeFieldWithHistory('visualStyle', next)
    toast(`视觉风格：${currentStyle()?.name_zh || ''}`)
  })

  $('#random-settings-btn').addEventListener('click', (event) => {
    event.stopPropagation()
    const popover = $('#random-settings')
    const open = popover.hidden
    popover.hidden = !open
    $('#random-settings-btn').setAttribute('aria-expanded', String(open))
    $('#more-menu').hidden = true
    toggleOutputSettings(false)
    if (open) {
      syncRandomSettings()
      requestAnimationFrame(() => syncSlidingControls(true))
    }
  })
  $('#random-settings').addEventListener('click', (event) => event.stopPropagation())
  $('#random-gender-scope').addEventListener('click', (event) => {
    const button = event.target.closest('[data-random-scope]')
    if (!button || button.disabled) return
    store.setUi({ randomGenderScope: button.dataset.randomScope })
    syncRandomSettings()
    requestAnimationFrame(() => syncSlidingControls(true))
    toast(`随机范围：${button.textContent.trim()}`)
  })

  $('#nav').addEventListener('click', (event) => {
    const group = event.target.closest('[data-group-head]')
    if (group) {
      selectGroup(group.dataset.groupHead)
      return
    }
    const category = event.target.closest('[data-cat]')
    if (category) selectCategory(category.dataset.cat)
  })
  $('#stage-nav').addEventListener('click', (event) => {
    const group = event.target.closest('[data-stage-group]')
    if (group) {
      selectGroup(group.dataset.stageGroup)
      return
    }
    const category = event.target.closest('[data-stage-cat]')
    if (category) selectCategory(category.dataset.stageCat)
  })
  $('#role-mini').addEventListener('click', (event) => {
    if (event.target.closest('[data-open-role]')) openSheet('sheet-role')
  })

  const sideSearchInput = $('#side-search-input')
  sideSearchInput.addEventListener('input', debounce(() => {
    view.query = sideSearchInput.value
    renderCards()
  }, 110))
  sideSearchInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && sideSearchInput.value.trim()) {
      event.preventDefault()
      openSearch(sideSearchInput.value)
    }
  })

  $('#picker-head').addEventListener('click', (event) => {
    const strength = event.target.closest('[data-strength-level]')
    if (strength && !strength.disabled) setStrengthLevel(Number(strength.dataset.strengthLevel))
  })
  $('#clear-category').addEventListener('click', clearCurrentCategory)
  $('#filter-row').addEventListener('click', (event) => {
    const filter = event.target.closest('[data-filter]')
    if (filter) {
      view.filter = filter.dataset.filter
      renderStageHead()
      renderCards()
      renderFooter()
      return
    }
    const mood = event.target.closest('[data-mood]')
    if (mood) {
      view.mood = view.mood === mood.dataset.mood ? '' : mood.dataset.mood
      renderMoodRow()
      renderCards()
      renderFooter()
    }
  })
  $('#reset-filter').addEventListener('click', () => {
    view.query = ''
    view.mood = ''
    view.filter = 'all'
    sideSearchInput.value = ''
    renderStageHead()
    renderMoodRow()
    renderCards()
    renderFooter()
  })
  $('#picker-foot').addEventListener('click', (event) => {
    const step = event.target.closest('[data-step-cat]')
    if (step && !step.disabled) stepCategory(Number(step.dataset.stepCat))
  })
  $('#reset-all').addEventListener('click', () => { void resetSchemeWithConfirm() })

  $('#cards').addEventListener('click', (event) => {
    const add = event.target.closest('[data-custom-add]')
    if (add) {
      openCustomModal(add.dataset.customAdd)
      return
    }
    const fav = event.target.closest('[data-fav]')
    if (fav) {
      event.stopPropagation()
      const on = store.toggleFavorite(fav.dataset.fav)
      toast(on ? '已加入收藏' : '已取消收藏')
      renderAll()
      return
    }
    const more = event.target.closest('[data-more]')
    if (more) {
      event.stopPropagation()
      openDetailSheet(more.dataset.more)
      return
    }
    const card = event.target.closest('.card')
    if (card) toggleItem(card.dataset.cat, card.dataset.id)
  })
  $('#cards').addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return
    const card = event.target.closest('.card')
    if (!card || event.target.closest('button')) return
    event.preventDefault()
    toggleItem(card.dataset.cat, card.dataset.id)
  })

  $('#dos-tabs').addEventListener('click', (event) => {
    const tab = event.target.closest('.tab')
    if (!tab) return
    view.tab = tab.dataset.tab
    renderPanel()
  })
  $('#conflict-box').addEventListener('click', (event) => {
    if (event.target.closest('[data-fix-conflicts]')) fixConflicts()
  })
  $('#panel').addEventListener('click', (event) => {
    const remove = event.target.closest('[data-remove-selected]')
    if (remove) {
      removeItemWithHistory(remove.dataset.removeCat, remove.dataset.removeSelected)
      return
    }
    const jump = event.target.closest('[data-jump-item]')
    if (jump) jumpToItem(jump.dataset.cat, jump.dataset.id)
  })
  $('#output-settings-btn').addEventListener('click', (event) => {
    event.stopPropagation()
    toggleOutputSettings()
  })
  $('#output-settings-pill').addEventListener('click', (event) => {
    event.stopPropagation()
    toggleOutputSettings()
  })
  $('#role-settings-btn').addEventListener('click', () => openSheet('sheet-role'))
  $('#output-settings').addEventListener('click', (event) => event.stopPropagation())
  $('#modes').addEventListener('click', (event) => {
    const button = event.target.closest('button[data-val]')
    if (!button) return
    const seg = button.closest('.seg')
    const group = seg?.dataset.group
    if (!group) return
    store.setUi({ [group]: button.dataset.val })
    renderPanel()
    requestAnimationFrame(() => syncSlidingControls(true))
  })
  $('#copy-btn').addEventListener('click', () => {
    if (view.tab === 'negative') {
      void copyText(currentNegativeText(), '负向提示词已复制')
    } else if (view.tab === 'structure') {
      void copyText(structureText(), '结构化设定已复制')
    } else {
      void copyText(currentFullText(), '完整提示词已复制')
    }
  })
  $('#export-md-btn').addEventListener('click', () => {
    download(`${store.scheme.name || '角色方案'}-面部设定.md`, markdownExport(), 'text/markdown')
    toast('已导出 Markdown')
  })
  $('#handoff-btn').addEventListener('click', handoffToFree)
  $('#mb-handoff').addEventListener('click', handoffToFree)

  $('#scheme-name').addEventListener('focus', () => rememberFieldBaseline('scheme-name'))
  $('#scheme-name').addEventListener('input', (event) => {
    $('#mobile-title').textContent = event.target.value || '未命名角色'
  })
  $('#scheme-name').addEventListener('change', (event) => {
    const next = event.target.value.trim() || '未命名角色'
    if (next !== store.scheme.name) {
      const baseline = editSnapshots.get('scheme-name')
      if (baseline) pushHistorySnapshot(baseline)
      editSnapshots.delete('scheme-name')
      store.renameScheme(next)
    }
    event.target.value = store.scheme.name
    renderAll()
    toast('方案已重命名')
  })

  $('#gender').addEventListener('change', (event) => {
    setSchemeFieldWithHistory('gender', event.target.value)
    syncRandomSettings()
    renderAll()
  })
  $('#age').addEventListener('change', (event) => {
    setSchemeFieldWithHistory('age', event.target.value)
    renderAll()
  })
  $('#role').addEventListener('focus', () => rememberFieldBaseline('role'))
  $('#custom-notes').addEventListener('focus', () => rememberFieldBaseline('custom-notes'))
  const updateRole = debounce(() => {
    const value = $('#role').value
    if (value === store.scheme.role) return
    commitFieldWithHistory('role', 'role', value)
    renderAll()
  }, 280)
  const updateNotes = debounce(() => {
    const value = $('#custom-notes').value
    if (value === store.scheme.customNotes) return
    commitFieldWithHistory('custom-notes', 'customNotes', value)
    renderPanel()
    renderNav()
  }, 280)
  $('#role').addEventListener('input', updateRole)
  $('#custom-notes').addEventListener('input', updateNotes)
  $('#sheet-role').addEventListener('click', (event) => {
    if (event.target.closest('[data-close-sheet]')) {
      closeSheet()
      return
    }
    const suggestion = event.target.closest('[data-role-suggest]')
    if (suggestion) handleRoleSuggestion(suggestion.dataset.roleSuggest)
  })

  $('#sheet-detail').addEventListener('click', (event) => {
    if (event.target.closest('[data-close-sheet]')) {
      closeSheet()
      return
    }
    const upload = event.target.closest('[data-upload-ref]')
    if (upload) {
      const input = document.querySelector(`#sheet-detail [data-ref-file="${upload.dataset.uploadRef}"]`)
      input?.click()
      return
    }
    const reset = event.target.closest('[data-reset-ref]')
    if (reset) {
      resetReference(reset.dataset.resetRef)
      return
    }
    const submit = event.target.closest('[data-submit-review]')
    if (submit) {
      const item = itemMap.get(submit.dataset.submitReview)
      if (item) void submitLocalCard(item)
      return
    }
    const resubmit = event.target.closest('[data-resubmit-review]')
    if (resubmit) {
      const item = itemMap.get(resubmit.dataset.resubmitReview)
      if (item) void resubmitReview(item)
      return
    }
    const withdraw = event.target.closest('[data-withdraw-review]')
    if (withdraw) {
      const item = itemMap.get(withdraw.dataset.withdrawReview)
      if (item) withdrawReview(item)
      return
    }
    const removeCustom = event.target.closest('[data-del-custom]')
    if (removeCustom) {
      const item = itemMap.get(removeCustom.dataset.delCustom)
      if (item) void deleteCustomItem(item)
      return
    }
    const toggle = event.target.closest('[data-detail-toggle]')
    if (toggle) {
      const item = itemMap.get(toggle.dataset.detailToggle)
      if (item) toggleItem(item.category, item.id)
      return
    }
    const fav = event.target.closest('[data-detail-fav]')
    if (fav) {
      const on = store.toggleFavorite(fav.dataset.detailFav)
      toast(on ? '已加入收藏' : '已取消收藏')
      renderAll()
    }
  })
  $('#sheet-detail').addEventListener('change', (event) => {
    if (event.target.matches('[data-ref-file]')) {
      const file = event.target.files?.[0]
      const id = event.target.dataset.refFile
      event.target.value = ''
      if (file) void uploadReference(id, file)
      return
    }
    if (event.target.matches('[data-strength]')) commitDetailStrength(event.target)
  })
  $('#sheet-detail').addEventListener('input', (event) => {
    if (!event.target.matches('[data-strength]')) return
    updateRangeFill(event.target)
    const label = document.querySelector(`[data-strength-label="${event.target.dataset.strength}"]`)
    if (label) label.textContent = `${event.target.value} / 5`
  })

  $('#close-search').addEventListener('click', closeOverlays)
  $('#global-search-input').addEventListener('input', (event) => renderSearch(event.target.value))
  $('#global-search-input').addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      moveSearchFocus(1)
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      moveSearchFocus(-1)
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      const direct = view.searchResults[view.searchFocus]
      if (direct) {
        applySearchResult(direct.item)
      } else {
        const first = searchItems(data, $('#global-search-input').value)[0]
        if (first) applySearchResult(first.item)
      }
    }
  })
  $('#search-results').addEventListener('click', (event) => {
    const suggest = event.target.closest('[data-suggest]')
    if (suggest) {
      const input = $('#global-search-input')
      input.value = suggest.dataset.suggest
      renderSearch(input.value)
      return
    }
    const row = event.target.closest('[data-jump]')
    if (row) {
      const item = itemMap.get(row.dataset.jump)
      if (item) applySearchResult(item)
    }
  })

  $('#sheet-scrim').addEventListener('click', closeSheet)
  $('#search-overlay').addEventListener('click', (event) => {
    if (event.target === $('#search-overlay')) closeOverlays()
  })
  $('#modal-overlay').addEventListener('click', (event) => {
    if (event.target !== $('#modal-overlay')) return
    view.confirmClose?.()
    closeOverlays()
  })

  $('#import-file').addEventListener('change', async (event) => {
    const file = event.target.files?.[0]
    if (!file) return
    try {
      const parsed = JSON.parse(await file.text())
      store.importScheme(parsed.scheme && parsed.scheme.selections ? parsed.scheme : parsed)
      clearHistory()
      store.state.ui.category = 'face_shape'
      store.setUi({ category: 'face_shape' })
      view.filter = 'all'
      view.mood = ''
      view.query = ''
      const searchInput = $('#side-search-input')
      if (searchInput) searchInput.value = ''
      syncSchemeFields()
      renderAll()
      toast('方案已导入')
    } catch (error) {
      toast(`导入失败：${error.message}`)
    }
    event.target.value = ''
  })

  document.addEventListener('click', (event) => {
    if (!event.target.closest('#more-btn, #more-menu')) {
      $('#more-menu').hidden = true
      $('#more-btn')?.setAttribute('aria-expanded', 'false')
    }
    if (!event.target.closest('#random-settings-btn, #random-settings')) closeRandomSettings()
    if (!event.target.closest('#output-settings-btn, #output-settings-pill, #output-settings')) {
      toggleOutputSettings(false)
    }
  })

  document.addEventListener('keydown', (event) => {
    const target = event.target
    const typing = target instanceof HTMLElement
      && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z' && !typing) {
      event.preventDefault()
      if (event.shiftKey) redo()
      else undo()
      return
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y' && !typing) {
      event.preventDefault()
      redo()
      return
    }
    if (event.key === 'Escape') {
      if (!$('#modal-overlay').hidden) {
        view.confirmClose?.()
        closeOverlays()
      } else if (!$('#search-overlay').hidden) {
        closeOverlays()
      } else if (activeSheet) {
        closeSheet()
      } else if ($('#panel').classList.contains('is-open')) {
        closePanelDrawer()
      } else {
        closeTransientPopovers()
      }
      return
    }
    if ((event.key === '/' && !typing) || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k')) {
      event.preventDefault()
      openSearch()
    }
  })

  window.addEventListener('resize', () => {
    if (!$('#more-menu').hidden) positionMoreMenu()
  })
}

boot()

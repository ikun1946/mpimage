import { escapeAttr, escapeHtml } from './dom.js'
import { mountGenerationAnimation, pickGenerationVariant } from './generation-anim.js'

/**
 * 自由创作新版视图层：输入框 + 参数胶囊 + 通栏网格 + 详情视图。
 * 不重复实现生图引擎：真实状态与动作仍由 batch.js 提供（原生 select 状态源、表单提交、参考图上传、AI 优化/改写）。
 */
export function mountStudioView(api) {
  const $ = id => document.getElementById(id)
  const pillsHost = $('studio-pills')
  const grid = $('studio-grid')
  const detail = $('studio-detail')
  if (!pillsHost || !grid || !detail) return null

  const ui = {
    cols: Number(localStorage.getItem('huajing-studio-cols')) || 4,
    search: '',
    openPopover: '',
    detailItem: null,
    promptExpanded: false,
    refTab: 'generated', // generated | liked
    refBusy: false,
    refDisabledPaths: new Set(), // 未勾选参与本次生成的参考图 path（生成时跳过）
    dismissedErrors: new Set(), // 已点「知道了」的失败槽位，避免每次 renderGrid 又冒出来
    likes: loadLikes(),
    libRefMap: new Map(), // 图库 URL -> 上传后存入 state.freeReferences 的参考图对象引用
    refLimit: 24, // 弹窗图库分页：每次加载 24 张，滚到底再加载下一批
  }
  const REF_PAGE_SIZE = 24

  function loadLikes() {
    try { return new Set(JSON.parse(localStorage.getItem('huajing-studio-likes-v1') || '[]')) } catch { return new Set() }
  }
  function saveLikes() {
    try { localStorage.setItem('huajing-studio-likes-v1', JSON.stringify([...ui.likes])) } catch {}
  }
  function activeReferencePaths() {
    return (api.getReferences() || []).filter(ref => !ui.refDisabledPaths.has(ref.path))
  }
  function toggleLike(url) {
    if (!url) return
    if (ui.likes.has(url)) { ui.likes.delete(url); toast('已取消收藏') } else { ui.likes.add(url); toast('已收藏，可在参考图弹窗的「收藏的图片」里查看') }
    saveLikes()
    if (ui.openPopover === 'ref') refreshRefTabsAndLib()
    else renderPills()
    renderDetail()
  }

  function persistUi() {
    try {
      localStorage.setItem('huajing-studio-cols', String(ui.cols))
    } catch {}
  }

  function toast(msg, isError = false) { api.toast(msg, isError) }

  function setSelectValue(selectId, value) {
    const select = $(selectId)
    if (!select) return
    select.value = String(value)
    select.dispatchEvent(new Event('change', { bubbles: true }))
    renderPills()
  }

  function ratioCss(item) {
    const w = Number(item?.width) || 0
    const h = Number(item?.height) || 0
    if (w > 0 && h > 0) return `${w} / ${h}`
    const m = String(item?.ratio || '').match(/(\d+)\s*:\s*(\d+)/)
    return m ? `${m[1]} / ${m[2]}` : '16 / 9'
  }

  const slotAnimMap = new Map() // slotKey -> { hostEl, anim, variant }
  function destroyOrphanSlotAnims(validKeys) {
    for (const [key, entry] of slotAnimMap) {
      if (!validKeys.has(key) || !entry.hostEl.isConnected) {
        entry.anim?.destroy?.()
        slotAnimMap.delete(key)
      }
    }
  }
  function updateGeneratingProgress() {
    const slots = api.getSlots ? api.getSlots() : []
    for (const slot of slots) {
      if (slot.status !== 'generating') continue
      const entry = slotAnimMap.get(slot.key)
      if (entry) entry.anim?.setProgress?.(slot.progress || 0)
    }
  }

  function renderRefStrip() {
    // 参考图统一收在下方的「参考图」胶囊弹窗里，输入框内不再显示缩略图
  }

  function normalizeRefUrl(url) {
    try { return decodeURIComponent(new URL(url, location.origin).pathname) } catch { return String(url || '') }
  }

  function findRefIndexByUrl(url) {
    const mappedRef = ui.libRefMap.get(url)
    return (api.getReferences() || []).findIndex(ref => {
      if (mappedRef && ref === mappedRef) return true
      const refUrl = api.referenceUrl(ref)
      return refUrl === url || normalizeRefUrl(refUrl) === normalizeRefUrl(url)
    })
  }

  function renderRefPopover() {
    const library = api.getItems() || []
    const shown = ui.refTab === 'liked' ? library.filter(it => ui.likes.has(it.url)) : library

    return `<div class="studio-ref-modal" role="dialog" aria-label="参考图选择面板">
      <div class="studio-ref-left">
        <div class="studio-ref-left-head" data-ref-left-head></div>
        <div class="studio-ref-left-list" data-ref-left-list></div>
        <div class="studio-ref-left-foot" data-ref-left-foot></div>
      </div>
      <div class="studio-ref-right">
        <div class="studio-ref-tabs">
          <button type="button" class="studio-ref-tab ${ui.refTab === 'generated' ? 'active' : ''}" data-ref-tab="generated">已生成图片${library.length ? ` (${library.length})` : ''}</button>
          <button type="button" class="studio-ref-tab ${ui.refTab === 'liked' ? 'active' : ''}" data-ref-tab="liked">收藏的图片${ui.likes.size ? ` (${ui.likes.size})` : ''}</button>
        </div>
        <div class="studio-ref-masonry" data-ref-masonry></div>
      </div>
    </div>`
  }

  function renderRefLeftPanel(popover) {
    if (!popover) return
    const refs = api.getReferences() || []
    popover.querySelector('[data-ref-left-head]').innerHTML = `
      <strong>参考图${refs.length ? ` (${refs.length}/6)` : ''}</strong>
      ${refs.length ? '<button type="button" class="studio-ref-clear-all" data-ref-clear-all="1">清空全部</button>' : ''}`
    popover.querySelector('[data-ref-left-list]').innerHTML = refs.length
      ? refs.map((ref, index) => {
        const url = api.referenceUrl(ref)
        const checked = !ui.refDisabledPaths.has(ref.path)
        return `<div class="studio-ref-row">
          <img src="${escapeAttr(url)}" alt="" data-ref-preview="${escapeAttr(url)}" title="查看大图" />
          <div class="studio-ref-row-meta">
            <label class="studio-ref-check"><input type="checkbox" ${checked ? 'checked' : ''} data-ref-check="${escapeAttr(ref.path)}" /> <span>用作参考图</span></label>
            <span class="studio-ref-sub">${checked ? `图${index + 1} · 参与本次生成` : '暂不传给生图模型'}</span>
          </div>
          <button type="button" class="studio-ref-row-del" data-ref-remove="${index}" title="移除这张参考图">×</button>
        </div>`
      }).join('')
      : '<p class="studio-ref-empty">从右侧挑选已经生成过的图片，或点「上传本地图片」添加。<br><br>选好的参考图会按顺序作为「图1、图2…」传给生图模型。</p>'
    popover.querySelector('[data-ref-left-foot]').innerHTML =
      `<button type="button" class="studio-ref-upload-btn" data-ref-upload-btn="1" ${ui.refBusy || refs.length >= 6 ? 'disabled' : ''}>⇪ 上传本地图片</button>`
  }

  function refLibCardHtml(it) {
    const isPicked = findRefIndexByUrl(it.url) >= 0
    const isLiked = ui.likes.has(it.url)
    return `<div class="studio-ref-lib-item ${isPicked ? 'picked' : ''}" data-ref-lib-url="${escapeAttr(it.url)}" data-ref-lib-name="${escapeAttr(it.name || '')}" title="点击${isPicked ? '移除' : '选作'}参考图">
      <img src="${escapeAttr(it.url)}" alt="${escapeAttr(it.name || '')}" loading="lazy" />
      ${isPicked ? '<span class="studio-ref-picked-tag">已选 ✓</span>' : ''}
      <button type="button" class="studio-ref-like-btn ${isLiked ? 'liked' : ''}" data-ref-like-url="${escapeAttr(it.url)}" title="${isLiked ? '取消收藏' : '收藏'}">♥</button>
    </div>`
  }

  function currentRefLibrary() {
    const library = api.getItems() || []
    return ui.refTab === 'liked' ? library.filter(it => ui.likes.has(it.url)) : library
  }

  // 整页重铺图库（仅切页签、搜索或打开时调用）
  function renderRefLibrary(resetLimit = false) {
    const popover = pillsHost.querySelector('.studio-ref-popover')
    if (!popover) return
    if (resetLimit) ui.refLimit = REF_PAGE_SIZE
    const shown = currentRefLibrary()
    const visible = shown.slice(0, ui.refLimit)
    const host = popover.querySelector('[data-ref-masonry]')
    popover.querySelector('.studio-ref-upload-inline')?.remove()
    if (ui.refBusy) {
      host.innerHTML = '<div class="studio-ref-upload-inline" data-ref-uploading="1">正在上传参考图，上传完成后会自动加入左侧…</div>'
    }
    if (shown.length) {
      const more = ui.refLimit < shown.length
        ? `<div class="studio-ref-loadmore">已显示 ${visible.length} / ${shown.length} 张，往下滚动加载更多</div>`
        : `<div class="studio-ref-loadmore">已显示全部 ${shown.length} 张</div>`
      host.innerHTML = (ui.refBusy ? '<div class="studio-ref-upload-inline" data-ref-uploading="1">正在上传参考图…</div>' : '') + visible.map(refLibCardHtml).join('') + more
    } else {
      host.innerHTML = (ui.refBusy ? '<div class="studio-ref-upload-inline" data-ref-uploading="1">正在上传参考图…</div>' : '') + `<div class="studio-ref-empty">${ui.refTab === 'liked' ? '还没有收藏的图片。<br>点图片右上角的 ♥ 就能收藏，或回到「已生成图片」挑选。' : '还没有生成过的图片。'}</div>`
    }
    renderRefLeftPanel(popover)
  }

  // 局部刷新（点选/删除参考图时保持右侧滚动位置不变）
  function refreshRefSelectionUI() {
    const popover = pillsHost.querySelector('.studio-ref-popover')
    if (!popover) { renderPills(); return }
    renderRefLeftPanel(popover)
    popover.querySelectorAll('[data-ref-lib-url]').forEach(el => {
      const url = el.dataset.refLibUrl
      const isPicked = findRefIndexByUrl(url) >= 0
      el.classList.toggle('picked', isPicked)
      el.title = isPicked ? '点击移除参考图' : '点击选作参考图'
      const tag = el.querySelector('.studio-ref-picked-tag')
      if (isPicked && !tag) el.insertAdjacentHTML('beforeend', '<span class="studio-ref-picked-tag">已选 ✓</span>')
      else if (!isPicked && tag) tag.remove()
      const likeBtn = el.querySelector('.studio-ref-like-btn')
      if (likeBtn) likeBtn.classList.toggle('liked', ui.likes.has(url))
    })
    // 同步胶囊上的小圆缩略图（不重建右侧图库）
    syncRefPillVisual()
  }

  function syncRefPillVisual() {
    const refs = api.getReferences() || []
    const pillWrap = pillsHost.querySelector('.studio-ref-anchor')
    if (!pillWrap) return
    const pill = pillWrap.querySelector('.studio-pill')
    if (!pill) return
    if (refs.length) {
      pill.classList.add('has-refs')
      const avatars = refs.slice(0, 3).map(r => `<img class="studio-ref-avatar" src="${escapeAttr(api.referenceUrl(r))}" alt="" />`).join('')
      pill.setAttribute('data-studio-pop', 'ref')
      pill.setAttribute('aria-expanded', ui.openPopover === 'ref' ? 'true' : 'false')
      pill.innerHTML = `<span class="pill-label">参考图</span><span class="studio-ref-avatars">${avatars}</span><span class="pill-x" data-clear-refs="1" role="button" aria-label="清空参考图" title="清空参考图">×</span>`
    } else {
      renderPills()
    }
  }

  function refreshRefTabsAndLib() {
    const popover = pillsHost.querySelector('.studio-ref-popover')
    if (!popover) { renderPills(); return }
    const library = api.getItems() || []
    const tabs = popover.querySelector('.studio-ref-tabs')
    tabs.innerHTML = `
      <button type="button" class="studio-ref-tab ${ui.refTab === 'generated' ? 'active' : ''}" data-ref-tab="generated">已生成图片${library.length ? ` (${library.length})` : ''}</button>
      <button type="button" class="studio-ref-tab ${ui.refTab === 'liked' ? 'active' : ''}" data-ref-tab="liked">收藏的图片${ui.likes.size ? ` (${ui.likes.size})` : ''}</button>`
    renderRefLibrary(true)
  }
  function popItem(label, active, attrs, sub = '') {
    return `<button type="button" class="studio-pop-item ${active ? 'selected' : ''}" ${attrs}>
      <span>${escapeHtml(label)}${sub ? `<small>${escapeHtml(sub)}</small>` : ''}</span>
      ${active ? '<span class="check">✓</span>' : ''}
    </button>`
  }

  function renderPills() {
    if (!pillsHost) return
    const modelSel = $('free-model')
    const ratioSel = $('free-ratio')
    const resSel = $('free-resolution')
    const bgSel = $('free-background')
    const styleSel = $('free-style')
    const countSel = $('free-image-count')

    const modelLabel = modelSel?.selectedOptions?.[0]?.textContent || '默认模型'
    const ratioVal = ratioSel?.value || '16:9'
    const resVal = resSel?.value || 'auto'
    const bgField = $('free-background-field')
    const bgVisible = Boolean(bgField && !bgField.hidden)
    const bgText = bgSel?.selectedOptions?.[0]?.textContent || '不透明'
    const countVal = Number(countSel?.value || 1)
    const styleVal = styleSel?.value || ''
    const styleLabel = styleVal && styleVal !== '__new__'
      ? (styleSel.selectedOptions?.[0]?.textContent || '风格')
      : '无'

    const ratios = api.getRatios()
    const models = [...(modelSel?.options || [])].map(o => ({ value: o.value, label: o.textContent }))
    const resolutions = [...(resSel?.options || [])].map(o => ({ value: o.value, label: o.textContent }))
    const backgrounds = [...(bgSel?.options || [])].map(o => ({ value: o.value, label: o.textContent }))
    const styles = api.getFreeStyles()

    const popAttrs = key => `data-studio-pop="${key}" aria-expanded="${ui.openPopover === key}"`
    const wrap = (key, inner, popHtml) => `
      <div class="studio-pill-wrap">
        ${inner}
        ${ui.openPopover === key ? `<div class="studio-popover" data-pop-key="${key}">${popHtml}</div>` : ''}
      </div>`
    const popPanel = (title, body) => `<div class="studio-pop-title">${escapeHtml(title)}</div>${body}`

    const refs = api.getReferences() || []
    const refAvatars = refs.slice(0, 3).map(r => `<img class="studio-ref-avatar" src="${escapeAttr(api.referenceUrl(r))}" alt="" />`).join('')
    const refPill = refs.length
      ? `<button type="button" class="studio-pill studio-ref-pill has-refs" ${popAttrs('ref')}>
          <span class="pill-label">参考图</span><span class="studio-ref-avatars">${refAvatars}</span><span class="pill-x" data-clear-refs="1" role="button" aria-label="清空参考图" title="清空参考图">×</span>
        </button>`
      : `<button type="button" class="studio-pill" ${popAttrs('ref')}><span class="pill-label">参考图</span><span class="pill-plus">＋</span></button>`

    const chevron = '<svg class="pill-caret" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5l3 3 3-3" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>'

    const modelPill = `<button type="button" class="studio-pill" ${popAttrs('model')}><span class="pill-val">${escapeHtml(modelLabel)}</span>${chevron}</button>`
    const modelPop = popPanel('生图模型', models.map(m =>
      popItem(m.label, m.value === modelSel?.value, `data-set-model="${escapeAttr(m.value)}"`)).join(''))

    const ratioPill = `<button type="button" class="studio-pill" ${popAttrs('ratio')}><span class="pill-val">${escapeHtml(ratioVal)}</span>${chevron}</button>`
    const ratioPop = popPanel('画面比例', `<div class="studio-ratio-grid">${ratios.map(r =>
      `<button type="button" class="studio-ratio-cell ${r.id === ratioVal ? 'selected' : ''}" data-set-ratio="${escapeAttr(r.id)}">${escapeHtml((r.shortLabel || r.id).replace(/\s+/g, ''))}</button>`).join('')}</div>`)

    const resPill = `<button type="button" class="studio-pill" ${popAttrs('res')}><span class="pill-label">清晰度</span><span class="pill-val">${resVal === 'auto' ? 'auto' : escapeHtml(resVal)}</span>${chevron}</button>`
    const resNoteText = $('free-resolution-note')?.textContent || ''
    const resNoteHint = resNoteText ? `<div class="studio-pop-note">${escapeHtml(resNoteText)}</div>` : ''
    const resPop = popPanel('清晰度档位', resNoteHint + resolutions.map(r =>
      popItem(r.label, r.value === resVal, `data-set-res="${escapeAttr(r.value)}"`)).join(''))

    const bgPill = `<button type="button" class="studio-pill" ${popAttrs('bg')}><span class="pill-label">背景</span><span class="pill-val">${escapeHtml(bgText)}</span>${chevron}</button>`
    const bgPop = popPanel('背景输出', backgrounds.map(b =>
      popItem(b.label, b.value === bgSel?.value, `data-set-bg="${escapeAttr(b.value)}"`)).join(''))

    const countPill = `<button type="button" class="studio-pill" ${popAttrs('count')}><span class="pill-label">张数</span><span class="pill-val">${countVal}</span>${chevron}</button>`
    const countPop = popPanel('一次生成张数', [1, 2, 3, 4].map(n =>
      popItem(`${n} 张`, n === countVal, `data-set-count="${n}"`, n === 4 ? '最多 4 张' : '')).join(''))

    const stylePill = `<button type="button" class="studio-pill ${styleVal ? 'accent' : ''}" ${popAttrs('style')}>
        <span class="pill-label">风格</span><span class="pill-val">${escapeHtml(styleLabel)}</span>
        ${styleVal ? '<span class="pill-x" data-clear-style="1" role="button" aria-label="取消风格" title="取消风格">×</span>' : chevron}
      </button>`
    const stylePop = popPanel('自由创作风格',
      popItem('无', !styleVal, 'data-set-style=""') +
      styles.map(s => popItem(s.name, s.id === styleVal, `data-set-style="${escapeAttr(s.id)}"`)).join('') +
      '<div class="studio-pop-sep"></div><button type="button" class="studio-pop-item" data-new-style="1"><span>＋ 新建风格…</span></button>' +
      (styleVal ? `<button type="button" class="studio-pop-item" data-edit-style="${escapeAttr(styleVal)}"><span>编辑当前风格…</span></button>` : ''))

    pillsHost.innerHTML =
      wrap('model', modelPill, modelPop) +
      wrap('ratio', ratioPill, ratioPop) +
      wrap('res', resPill, resPop) +
      (bgVisible ? wrap('bg', bgPill, bgPop) : '') +
      wrap('count', countPill, countPop) +
      wrap('style', stylePill, stylePop) +
      `<div class="studio-pill-wrap studio-ref-anchor">${refPill}${ui.openPopover === 'ref' ? `<div class="studio-popover studio-ref-popover">${renderRefPopover()}</div>` : ''}</div>` +
      '<button type="button" class="studio-pill" data-studio-action="revise">AI 改写</button>' +
      '<button type="button" class="studio-clear-btn" data-studio-action="reset">清空参数</button>'

    if (ui.openPopover === 'ref') {
      renderRefLibrary(true)
      fitRefPopover()
    }
  }

  function renderGrid() {
    grid.style.gridTemplateColumns = `repeat(${ui.cols}, minmax(0, 1fr))`
    const items = (api.getItems() || [])
    const slots = (api.getSlots ? api.getSlots() : []).filter(s => s.status !== 'error' || !ui.dismissedErrors.has(s.key))
    const filteredItems = items.filter(item => {
      if (!ui.search) return true
      const prompt = api.getPromptFor(item) || ''
      return `${item.name || ''} ${prompt}`.toLowerCase().includes(ui.search.toLowerCase())
    })
    const label = $('studio-count-label')
    if (label) label.textContent = `${filteredItems.length} 张`

    const validSlotKeys = new Set(slots.filter(s => s.status === 'generating').map(s => s.key))
    destroyOrphanSlotAnims(validSlotKeys)

    if (!filteredItems.length && !slots.length) {
      for (const [, entry] of slotAnimMap) entry.anim?.destroy?.()
      slotAnimMap.clear()
      grid.innerHTML = '<div class="studio-empty"></div>'
      refreshDetailStrip()
      return
    }

    // 构建期望渲染的节点顺序：先槽位（保持进行中槽位 DOM 原样不动，避免动画闪断），后作品墙
    const expectedNodes = []
    const shownSlotUrls = new Set(slots.filter(s => s.status === 'done' && s.item).map(s => s.item.url))
    for (const slot of slots) {
      if (slot.status === 'generating') {
        let node = grid.querySelector(`:scope > [data-slot-key="${CSS.escape(slot.key)}"]`)
        if (!node) {
          node = document.createElement('article')
          node.className = 'studio-card studio-slot-generating'
          node.dataset.slotKey = slot.key
          node.style.aspectRatio = ratioCss({ ratio: slot.ratio || '16:9' })
        }
        expectedNodes.push(node)
      } else if (slot.status === 'done' && slot.item) {
        const node = document.createElement('article')
        node.className = 'studio-card studio-slot-done'
        node.dataset.slotDone = slot.key
        node.style.aspectRatio = ratioCss(slot.item)
        node.innerHTML = `<img src="${escapeAttr(slot.item.url)}" alt="${escapeAttr(slot.item.name || '')}" /><span class="studio-card-badge">${escapeHtml(slot.item.ratio || '')}</span>`
        expectedNodes.push(node)
      } else {
        const errNode = document.createElement('article')
        errNode.className = 'studio-card studio-card-error'
        errNode.style.aspectRatio = ratioCss({ ratio: slot.ratio || '16:9' })
        errNode.innerHTML = `<span class="studio-slot-err-title">生成失败</span><span class="studio-slot-err-desc">${escapeHtml(slot.error || '')}</span><button type="button" class="studio-slot-dismiss" data-dismiss-slot="${escapeAttr(slot.key)}">知道了</button>`
        expectedNodes.push(errNode)
      }
    }
    for (const item of filteredItems) {
      if (shownSlotUrls.has(item.url)) continue
      let node = grid.querySelector(`:scope > [data-studio-url="${CSS.escape(item.url)}"]`)
      if (!node) {
        node = document.createElement('article')
        node.className = 'studio-card'
        node.dataset.studioUrl = item.url
        node.style.aspectRatio = ratioCss(item)
        node.innerHTML = `<img src="${escapeAttr(item.url)}" alt="${escapeAttr(item.name || '')}" loading="lazy" draggable="false" /><span class="studio-card-badge">${escapeHtml(item.ratio || '')}${item.width && item.height ? ` · ${item.width}×${item.height}` : ''}</span>`
      }
      expectedNodes.push(node)
    }
    // 清空空态提示并按期望顺序 append（已有节点 append 只是移动位置，不会销毁子元素动画）
    for (const child of [...grid.children]) {
      if (child.classList.contains('studio-empty') || (!child.dataset.slotKey && !child.dataset.slotDone && !child.dataset.studioUrl && !child.classList.contains('studio-card-error'))) {
        child.remove()
      }
    }
    for (const node of expectedNodes) grid.appendChild(node)
    for (const child of [...grid.children]) {
      if (!expectedNodes.includes(child)) child.remove()
    }

    // 给每张生成中的槽位卡片独立挂载一套生成动画（互不影响）
    for (const slot of slots) {
      if (slot.status !== 'generating') continue
      const hostEl = grid.querySelector(`[data-slot-key="${CSS.escape(slot.key)}"]`)
      if (!hostEl) continue
      const prev = slotAnimMap.get(slot.key)
      if (prev && prev.hostEl === hostEl) {
        prev.anim?.setProgress?.(slot.progress || 0)
        continue
      }
      prev?.anim?.destroy?.()
      const variant = slot.variant || pickGenerationVariant()
      slot.variant = variant
      const anim = mountGenerationAnimation(hostEl, variant)
      anim.setProgress?.(slot.progress || 5)
      slotAnimMap.set(slot.key, { hostEl, anim, variant })
    }
    refreshDetailStrip()
  }

  function renderSkeleton() {
    return `<article class="studio-card studio-skeleton" style="aspect-ratio:${ratioCss({ ratio: $('free-ratio')?.value || '16:9' })}">
      <span>正在绘制 · ${escapeHtml($('free-ratio')?.value || 'auto')}</span>
    </article>`
  }

  function openDetail(url) {
    const item = (api.getItems() || []).find(it => it.url === url)
    if (!item) return
    ui.detailItem = item
    ui.promptExpanded = false
    detail.hidden = false
    document.body.classList.add('studio-detail-open')
    renderDetail()
  }

  function closeDetail() {
    detail.hidden = true
    document.body.classList.remove('studio-detail-open')
    ui.detailItem = null
    renderGrid()
  }

  function refreshDetailStrip() {
    const strip = $('studio-detail-strip')
    if (!strip || detail.hidden) return
    const list = api.getItems() || []
    strip.innerHTML = list.map(it => `
      <button type="button" class="studio-strip-thumb ${ui.detailItem?.url === it.url ? 'active' : ''}" data-studio-thumb="${escapeAttr(it.url)}" title="${escapeAttr(it.name || '')}">
        <img src="${escapeAttr(it.url)}" alt="" loading="lazy" />
      </button>`).join('')
  }

  function renderDetail() {
    const item = ui.detailItem
    if (!item || detail.hidden) return
    const likeBtn = $('studio-detail-like')
    if (likeBtn) likeBtn.classList.toggle('liked', ui.likes.has(item.url))
    $('studio-detail-img').src = item.url
    const promptText = api.getPromptFor(item) || ''
    $('studio-dp-prompt').textContent = promptText || item.name || ''
    $('studio-dp-prompt').classList.toggle('expanded', ui.promptExpanded)
    const isLong = promptText.length > 180
    $('studio-dp-more').hidden = !isLong && !ui.promptExpanded
    $('studio-dp-more').textContent = ui.promptExpanded ? '收起' : '展开全文'

    const timeStr = item.createdAt
      ? new Date(item.createdAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
      : ''
    $('studio-dp-time').textContent = timeStr

    const modelName = api.getModelLabel(item.model) || item.model || ''
    const tags = [item.ratio || '', modelName].filter(Boolean)
    $('studio-dp-tags').innerHTML = tags.map((t, i) => `<span class="studio-tag ${i === 1 ? 'strong' : ''}">${escapeHtml(t)}</span>`).join('')
    $('studio-dp-stats').innerHTML = `
      <div>像素尺寸<strong>${item.width && item.height ? `${item.width} × ${item.height}` : item.ratio || '—'}</strong></div>
      <div>画面比例<strong>${escapeHtml(item.ratio || '—')}</strong></div>`

    $('studio-style-picks').innerHTML =
      '<button type="button" class="studio-style-pick" data-studio-rerun-style="">无风格</button>' +
      api.getFreeStyles().map(s => `<button type="button" class="studio-style-pick" data-studio-rerun-style="${escapeAttr(s.id)}">${escapeHtml(s.name)}</button>`).join('')

    $('studio-meta-body').innerHTML = [
      ['名称', item.name || '—'],
      ['比例', item.ratio || '—'],
      ['尺寸', item.width && item.height ? `${item.width} × ${item.height}` : '—'],
      ['批次', item.batchId || '—'],
    ].map(([k, v]) => `<div class="studio-kv"><span>${escapeHtml(k)}</span><span>${escapeHtml(v)}</span></div>`).join('')

    refreshDetailStrip()
  }

  pillsHost.addEventListener('click', event => {
    const target = event.target
    if (!(target instanceof Element)) return

    if (target.closest('[data-clear-style]')) {
      event.stopPropagation()
      setSelectValue('free-style', '')
      return
    }
    if (target.closest('[data-clear-refs]')) {
      event.stopPropagation()
      api.clearReferences()
      ui.openPopover = ''
      renderPills()
      return
    }
    // 点击参考图弹窗内部时不要冒泡触发「重开弹窗」逻辑，交给弹窗自己的处理器
    if (target.closest('.studio-ref-popover')) return
    const popBtn = target.closest('[data-studio-pop]')
    if (popBtn) {
      const key = popBtn.dataset.studioPop
      ui.openPopover = ui.openPopover === key ? '' : key
      renderPills()
      if (ui.openPopover === 'ref') {
        renderRefLibrary(true)
        fitRefPopover()
      }
      return
    }
    const pick = (attr, selectId) => {
      const el = target.closest(`[${attr}]`)
      if (!el) return false
      setSelectValue(selectId, el.getAttribute(attr))
      ui.openPopover = ''
      renderPills()
      return true
    }
    if (pick('data-set-model', 'free-model')) return
    if (pick('data-set-ratio', 'free-ratio')) return
    if (pick('data-set-res', 'free-resolution')) return
    if (pick('data-set-bg', 'free-background')) return
    if (pick('data-set-count', 'free-image-count')) return
    if (pick('data-set-style', 'free-style')) return

    if (target.closest('[data-new-style]')) {
      ui.openPopover = ''
      renderPills()
      api.openNewStyle()
      return
    }
    const editBtn = target.closest('[data-edit-style]')
    if (editBtn) {
      ui.openPopover = ''
      renderPills()
      api.openEditStyle(editBtn.dataset.editStyle)
      return
    }
    const action = target.closest('[data-studio-action]')?.dataset.studioAction
    if (action === 'add-ref') {
      const fileInput = $('free-ref-file')
      if (fileInput) { fileInput.value = ''; fileInput.click() }
    } else if (action === 'clear-refs') {
      api.clearReferences()
    } else if (action === 'revise') {
      api.openRevise()
    } else if (action === 'reset') {
      setSelectValue('free-model', api.getDefaultModel())
      setSelectValue('free-ratio', '16:9')
      setSelectValue('free-resolution', 'auto')
      setSelectValue('free-background', 'opaque')
      setSelectValue('free-style', '')
      setSelectValue('free-image-count', '1')
      api.clearReferences()
      toast('参数已恢复默认')
    }
  })

  document.addEventListener('click', event => {
    if (ui.openPopover && event.target instanceof Element && !event.target.closest('.studio-pill-wrap')) {
      ui.openPopover = ''
      renderPills()
    }
  })

  document.querySelectorAll('[data-studio-cols]').forEach(btn => {
    btn.addEventListener('click', () => {
      ui.cols = Number(btn.dataset.studioCols) || 4
      persistUi()
      document.querySelectorAll('[data-studio-cols]').forEach(b => b.classList.toggle('active', b === btn))
      renderGrid()
    })
  })
  document.querySelectorAll('[data-studio-cols]').forEach(b => b.classList.toggle('active', Number(b.dataset.studioCols) === ui.cols))

  $('studio-refresh-history')?.addEventListener('click', () => {
    api.reloadHistory()
    toast('正在刷新自由创作记录…')
  })
  $('studio-search-toggle')?.addEventListener('click', () => {
    const pop = $('studio-search-pop')
    if (!pop) return
    pop.hidden = !pop.hidden
    if (!pop.hidden) $('studio-search-input')?.focus()
  })
  $('studio-search-input')?.addEventListener('input', event => {
    ui.search = event.target.value.trim()
    renderGrid()
  })

  $('studio-optimize-btn')?.addEventListener('click', event => {
    event.preventDefault()
    $('free-prompt-optimize')?.click()
  })
  $('studio-maximize-btn')?.addEventListener('click', () => $('free-prompt-maximize')?.click())

  const origOptimize = $('free-prompt-optimize')
  const studioOptimizeBtn = $('studio-optimize-btn')
  if (origOptimize && studioOptimizeBtn) {
    studioOptimizeBtn.hidden = origOptimize.hidden
    new MutationObserver(() => {
      studioOptimizeBtn.hidden = origOptimize.hidden
      if (origOptimize.classList.contains('is-busy')) {
        studioOptimizeBtn.classList.add('is-busy')
        studioOptimizeBtn.textContent = '优化中…'
      } else {
        studioOptimizeBtn.classList.remove('is-busy')
        studioOptimizeBtn.textContent = '✦ AI 优化'
      }
    }).observe(origOptimize, { attributes: true, attributeFilter: ['hidden', 'class'] })
  }

  // 参考图弹窗内部交互（委托在 pillsHost 上，重绘 innerHTML 不丢事件）
  pillsHost.addEventListener('click', async event => {
    const target = event.target
    if (!(target instanceof Element) || !target.closest('.studio-ref-popover')) return
    event.stopPropagation()

    if (target.closest('[data-ref-upload-btn]')) {
      const fileInput = $('free-ref-file')
      if (fileInput) { fileInput.value = ''; fileInput.click() }
      return
    }
    if (target.closest('[data-ref-clear-all]')) {
      api.clearReferences()
      ui.libRefMap.clear()
      refreshRefSelectionUI()
      return
    }
    const del = target.closest('[data-ref-remove]')
    if (del) {
      api.removeReference(Number(del.dataset.refRemove))
      refreshRefSelectionUI()
      return
    }
    const prevImg = target.closest('[data-ref-preview]')
    if (prevImg) {
      api.previewUrl(prevImg.dataset.refPreview, '参考图')
      return
    }
    const tabBtn = target.closest('[data-ref-tab]')
    if (tabBtn) {
      ui.refTab = tabBtn.dataset.refTab
      refreshRefTabsAndLib()
      return
    }
    const likeBtn = target.closest('[data-ref-like-url]')
    if (likeBtn) {
      toggleLike(likeBtn.dataset.refLikeUrl)
      if (ui.refTab === 'liked') refreshRefTabsAndLib()
      else refreshRefSelectionUI()
      return
    }
    const item = target.closest('[data-ref-lib-url]')
    if (item) {
      const url = item.dataset.refLibUrl
      if (item.dataset.refPending === '1') return
      const existing = findRefIndexByUrl(url)
      if (existing >= 0) {
        api.removeReference(existing)
        refreshRefSelectionUI()
        return
      }
      if ((api.getReferences() || []).length >= 6) {
        toast('参考图最多 6 张', true)
        return
      }
      item.dataset.refPending = '1'
      item.classList.add('pending')
      try {
        const beforeSet = new Set(api.getReferences() || [])
        await api.attachLibraryReference(url, item.dataset.refLibName)
        const added = (api.getReferences() || []).find(r => !beforeSet.has(r))
        if (added) ui.libRefMap.set(url, added)
      } finally {
        item.dataset.refPending = ''
        refreshRefSelectionUI()
      }
    }
  })

  // 滚动接近底部时加载下一批（每次 24 张），保留已有滚动位置
  pillsHost.addEventListener('scroll', event => {
    const host = event.target
    if (!(host instanceof HTMLElement) || !host.matches('[data-ref-masonry]')) return
    if (host.scrollHeight - host.scrollTop - host.clientHeight > 180) return
    const total = currentRefLibrary().length
    if (ui.refLimit >= total) return
    const prevHeight = host.scrollHeight
    ui.refLimit = Math.min(total, ui.refLimit + REF_PAGE_SIZE)
    const visible = currentRefLibrary().slice(0, ui.refLimit)
    const more = ui.refLimit < total
      ? `<div class="studio-ref-loadmore">已显示 ${visible.length} / ${total} 张，往下滚动加载更多</div>`
      : `<div class="studio-ref-loadmore">已显示全部 ${total} 张</div>`
    host.innerHTML = visible.map(refLibCardHtml).join('') + more
  }, true)

  // 根据弹窗上方剩余空间调整高度，保证弹窗不超出屏幕下沿
  function fitRefPopover() {
    requestAnimationFrame(() => {
      const popover = pillsHost.querySelector('.studio-ref-popover')
      const toolbar = document.querySelector('.studio-toolbar')
      if (!popover || !toolbar) return
      const zoom = parseFloat(document.documentElement.style.getPropertyValue('--ui-zoom')) || 1
      const topVisual = toolbar.getBoundingClientRect().bottom + 8
      const availableCssPx = Math.max(200, (window.innerHeight - topVisual - 24) / zoom)
      const h = Math.min(540, availableCssPx)
      popover.style.maxHeight = `${h}px`
      const modal = popover.querySelector('.studio-ref-modal')
      if (modal) {
        modal.style.height = `${h}px`
        modal.style.minHeight = '0'
      }
    })
  }
  window.addEventListener('resize', () => {
    if (ui.openPopover === 'ref') fitRefPopover()
  })

  pillsHost.addEventListener('change', event => {
    const target = event.target
    if (target instanceof HTMLInputElement && target.dataset.refCheck !== undefined) {
      const path = target.dataset.refCheck
      if (target.checked) {
        ui.refDisabledPaths.delete(path)
        api.setReferenceDisabled?.(path, false)
      } else {
        ui.refDisabledPaths.add(path)
        api.setReferenceDisabled?.(path, true)
      }
      refreshRefSelectionUI()
    }
  })

  // 输入框粘贴 / 拖入参考图、文件选择框多选上传后，若弹窗开着立即刷新列表与胶囊
  const legacyBusy = $('free-ref-busy')
  let lastRefBusy = false
  if (legacyBusy) {
    new MutationObserver(() => {
      if (ui.openPopover !== 'ref') return
      const nextBusy = !legacyBusy.hidden
      if (nextBusy === lastRefBusy) return
      lastRefBusy = nextBusy
      ui.refBusy = nextBusy
      renderRefLibrary(false)
    }).observe(legacyBusy, { attributes: true, attributeFilter: ['hidden'] })
  }

  const legacyGrid = $('free-collage-grid')
  if (legacyGrid) {
    let lastLibSignature = ''
    new MutationObserver(() => {
      renderGrid()
      const lib = api.getItems() || []
      const sig = `${lib.length}:${lib[0]?.url || ''}`
      if (ui.openPopover === 'ref' && sig !== lastLibSignature) {
        lastLibSignature = sig
        const host = pillsHost.querySelector('[data-ref-masonry]')
        const scrollTop = host?.scrollTop || 0
        const prevLimit = ui.refLimit
        refreshRefTabsAndLib()
        ui.refLimit = Math.max(prevLimit, ui.refLimit)
        renderRefLibrary(false)
        const nextHost = pillsHost.querySelector('[data-ref-masonry]')
        if (nextHost) nextHost.scrollTop = scrollTop
      } else if (ui.openPopover !== 'ref') {
        lastLibSignature = sig
      }
    }).observe(legacyGrid, { childList: true, subtree: true })
  }

  ;['free-model', 'free-ratio', 'free-resolution', 'free-background', 'free-style', 'free-image-count'].forEach(id => {
    $(id)?.addEventListener('change', () => renderPills())
    $(id)?.addEventListener('input', () => renderPills())
  })
  ;['free-model', 'free-ratio', 'free-resolution', 'free-background-field', 'free-style'].forEach(id => {
    const el = $(id)
    if (el) new MutationObserver(() => renderPills()).observe(el, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden'] })
  })

  grid.addEventListener('click', event => {
    const doneCard = event.target.closest('[data-slot-done]')
    if (doneCard) {
      const slots = api.getSlots ? api.getSlots() : []
      const slot = slots.find(s => s.key === doneCard.dataset.slotDone)
      if (slot?.item) openDetail(slot.item.url)
      return
    }
    const dismiss = event.target.closest('[data-dismiss-slot]')
    if (dismiss) {
      event.stopPropagation()
      const key = dismiss.dataset.dismissSlot
      if (key) ui.dismissedErrors.add(key)
      api.dismissSlot?.(key)
      renderGrid()
      return
    }
    const card = event.target.closest('[data-studio-url]')
    if (card) openDetail(card.dataset.studioUrl)
  })

  $('studio-detail-close')?.addEventListener('click', closeDetail)
  $('studio-dp-more')?.addEventListener('click', () => { ui.promptExpanded = !ui.promptExpanded; renderDetail() })
  $('studio-detail-preview')?.addEventListener('click', () => {
    if (ui.detailItem) api.previewUrl(ui.detailItem.url, ui.detailItem.name || '自由创作')
  })
  $('studio-detail-download')?.addEventListener('click', () => {
    if (ui.detailItem) api.download(ui.detailItem.url, ui.detailItem.name || '画境图片')
  })
  $('studio-detail-copy')?.addEventListener('click', () => {
    if (!ui.detailItem) return
    navigator.clipboard?.writeText(api.getPromptFor(ui.detailItem) || '').then(() => toast('提示词已复制')).catch(() => toast('复制失败', true))
  })
  $('studio-detail-like')?.addEventListener('click', () => {
    if (ui.detailItem) toggleLike(ui.detailItem.url)
  })

  function useDetailAsRef() {
    if (!ui.detailItem) return
    api.attachReferenceFromUrl(ui.detailItem.url)
    closeDetail()
  }
  $('studio-detail-use-ref')?.addEventListener('click', useDetailAsRef)
  $('studio-action-ref')?.addEventListener('click', useDetailAsRef)

  function rawPromptFor(item) {
    const raw = api.getPromptFor(item) || item?.name || ''
    const marker = raw.lastIndexOf('【画面内容】')
    return raw.startsWith('【风格指令') && marker >= 0 ? raw.slice(marker + 6).trim() : raw.trim()
  }

  function applyItemParamsToComposer(item) {
    api.applyPrompt(rawPromptFor(item))
    if (item.ratio) setSelectValue('free-ratio', item.ratio)
  }

  $('studio-dp-to-composer')?.addEventListener('click', () => {
    if (!ui.detailItem) return
    applyItemParamsToComposer(ui.detailItem)
    closeDetail()
    toast('已载入原提示词与画幅到输入框')
  })

  async function doRerun(overrides = {}) {
    const item = ui.detailItem
    if (!item) return
    const model = item.model || api.getModel?.() || ''
    let resolution = overrides.resolution || item.resolution || api.getResolution?.() || 'auto'
    if (overrides.resolution) {
      if (api.isResolutionSupported && !api.isResolutionSupported(overrides.resolution)) {
        resolution = 'auto'
        toast('当前模型不支持 4K，按可用档位重跑')
      }
    }
    let references
    if (overrides.useRef) {
      const existing = activeReferencePaths()
      const added = await api.attachReferenceFromUrl(item.url).catch(() => false)
      references = existing.map(r => ({ ...r }))
      void added
    }
    closeDetail()
    api.submitTask({
      typedPrompt: rawPromptFor(item),
      ratio: item.ratio || $('free-ratio')?.value || '16:9',
      resolution,
      model,
      styleId: overrides.styleId !== undefined ? overrides.styleId : ($('free-style')?.value || ''),
      count: overrides.count || 1,
      ...(overrides.useRef ? { references } : {}),
    })
  }

  $('studio-action-rerun')?.addEventListener('click', () => doRerun({ count: 1 }))
  $('studio-action-hires')?.addEventListener('click', () => doRerun({ count: 1, resolution: '4K' }))
  $('studio-action-style')?.addEventListener('click', () => $('studio-style-collapse')?.classList.toggle('open'))
  $('studio-style-picks')?.addEventListener('click', event => {
    const btn = event.target.closest('[data-studio-rerun-style]')
    if (btn) doRerun({ count: 1, styleId: btn.dataset.studioRerunStyle })
  })

  document.querySelectorAll('.studio-dp-head').forEach(head => {
    head.addEventListener('click', () => head.parentElement?.classList.toggle('open'))
  })

  document.querySelectorAll('[data-studio-preset]').forEach(btn => {
    btn.addEventListener('click', () => {
      const input = $('studio-remix-input')
      if (input) { input.value = btn.dataset.studioPreset || ''; input.focus() }
    })
  })

  async function runDetailRevise(applyDirectly = false) {
    const item = ui.detailItem
    if (!item) return
    const instruction = $('studio-remix-input')?.value.trim() || ''
    if (!instruction) { toast('先写一句修改要求', true); return }
    const reviseBtn = $('studio-remix-revise-btn')
    const runBtn = $('studio-remix-run-btn')
    if (reviseBtn) { reviseBtn.disabled = true; reviseBtn.textContent = '改写中…' }
    if (runBtn) runBtn.disabled = true
    try {
      const nextPrompt = await api.reviseText(
        rawPromptFor(item),
        instruction,
        item.ratio || '',
        item.url || '',
      )
      if (!nextPrompt) { toast('模型没有返回改写结果', true); return }
      if (applyDirectly) {
        let references
        if ($('studio-remix-as-ref')?.checked) {
          const beforeSet = new Set(activeReferencePaths())
          references = activeReferencePaths().map(r => ({ ...r }))
          await api.attachReferenceFromUrl(item.url).catch(() => false)
          const added = (api.getReferences() || []).filter(r => !beforeSet.has(r))
          references.push(...added.map(r => ({ ...r })))
        }
        closeDetail()
        api.submitTask({
          typedPrompt: nextPrompt,
          ratio: item.ratio || $('free-ratio')?.value || '16:9',
          resolution: item.resolution || $('free-resolution')?.value || 'auto',
          model: item.model || api.getModel?.() || '',
          styleId: $('free-style')?.value || '',
          count: 1,
          references,
        })
      } else {
        const input = $('studio-remix-input')
        if (input) input.value = nextPrompt
        toast('已改写好提示词，点「生成修改版」出图')
      }
    } catch (error) {
      toast(error?.message || '改写失败', true)
    } finally {
      if (reviseBtn) { reviseBtn.disabled = false; reviseBtn.textContent = 'AI 改写' }
      if (runBtn) runBtn.disabled = false
    }
  }

  $('studio-remix-revise-btn')?.addEventListener('click', () => runDetailRevise(false))
  $('studio-remix-run-btn')?.addEventListener('click', async () => {
    if (!ui.detailItem) return
    const text = $('studio-remix-input')?.value.trim() || ''
    if (text.length > 40 || text.includes('\n')) {
      const item = ui.detailItem
      let references
      if ($('studio-remix-as-ref')?.checked) {
        const beforeSet = new Set(activeReferencePaths())
        references = activeReferencePaths().map(r => ({ ...r }))
        await api.attachReferenceFromUrl(item.url).catch(() => false)
        const added = (api.getReferences() || []).filter(r => !beforeSet.has(r))
        references.push(...added.map(r => ({ ...r })))
      }
      closeDetail()
      api.submitTask({
        typedPrompt: text,
        ratio: item.ratio || $('free-ratio')?.value || '16:9',
        resolution: item.resolution || $('free-resolution')?.value || 'auto',
        model: item.model || api.getModel?.() || '',
        styleId: $('free-style')?.value || '',
        count: 1,
        references,
      })
      return
    }
    runDetailRevise(true)
  })
  $('studio-action-revise')?.addEventListener('click', () => {
    $('studio-remix-input')?.focus()
    toast('输入修改要求后点「AI 改写」或直接「生成修改版」')
  })

  $('studio-detail-strip')?.addEventListener('click', event => {
    const btn = event.target.closest('[data-studio-thumb]')
    if (!btn) return
    const item = (api.getItems() || []).find(it => it.url === btn.dataset.studioThumb)
    if (item) { ui.detailItem = item; ui.promptExpanded = false; renderDetail() }
  })

  document.addEventListener('keydown', event => {
    if (detail.hidden) return
    if (event.key === 'Escape') {
      if (document.querySelector('.modal.visible, .overlay.visible, .lightbox.visible, .prompt-editor.visible, .style-modal-overlay.visible')) return
      event.preventDefault()
      event.stopPropagation()
      closeDetail()
      return
    }
    if (document.querySelector('.modal.visible, .overlay.visible, .lightbox.visible')) return
    const tag = event.target?.tagName
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      const list = api.getItems() || []
      const idx = list.findIndex(it => it.url === ui.detailItem?.url)
      const next = event.key === 'ArrowRight' ? (idx + 1) % list.length : (idx - 1 + list.length) % list.length
      if (list[next]) { ui.detailItem = list[next]; ui.promptExpanded = false; renderDetail() }
    }
  }, true)

  $('free-prompt')?.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.isComposing) {
      if (!detail.hidden || document.querySelector('.modal.visible, .overlay.visible, .lightbox.visible, .prompt-editor.visible')) return
      event.preventDefault()
      $('free-form')?.requestSubmit()
    }
  })

  function syncThemeBtn() {
    const btn = $('studio-theme-toggle')
    if (btn) btn.textContent = document.documentElement.dataset.theme === 'dark' ? '浅色' : '深色'
  }
  $('studio-theme-toggle')?.addEventListener('click', () => {
    const dark = document.documentElement.dataset.theme === 'dark'
    document.querySelector(`[data-theme-choice="${dark ? 'light' : 'dark'}"]`)?.click()
    setTimeout(syncThemeBtn, 0)
  })
  syncThemeBtn()

  renderPills()
  renderRefStrip()
  renderGrid()

  return {
    renderPills, renderGrid, renderRefStrip, updateGeneratingProgress,
    isDetailOpen: () => !detail.hidden,
    syncRefState: () => {
      if (ui.openPopover === 'ref') refreshRefSelectionUI()
      else renderPills()
    },
    syncRefBusy: () => {
      ui.refBusy = false
      if (ui.openPopover === 'ref') {
        renderRefLibrary(false)
        syncRefPillVisual()
      } else {
        renderPills()
      }
    },
  }
}

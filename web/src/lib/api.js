import { API_BASE } from './config.js'

export class ApiRequestError extends Error {
  constructor(message, code, status) {
    super(message)
    this.name = 'ApiRequestError'
    this.code = code
    this.status = status
  }
}

export async function request(path, options = {}) {
  const hasBody = options.body !== undefined && options.body !== null
  const response = await fetch(`${API_BASE}${path}`, {
    ...options,
    credentials: 'include',
    headers: {
      ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {}),
    },
  })

  const isJson = (response.headers.get('content-type') || '').includes('application/json')
  const payload = isJson ? await response.json().catch(() => null) : null

  if (!response.ok) {
    throw new ApiRequestError(
      payload?.error || `请求失败（HTTP ${response.status}）`,
      payload?.code,
      response.status,
    )
  }

  return payload
}

export function generateImage({ prompt, titlePrompt, ratio, resolution, background, model, category, name, source, jobId, referencePath, referencePaths, count }) {
  return request('/api/images', {
    method: 'POST',
    body: JSON.stringify({ prompt, titlePrompt, ratio, resolution, background, model, category, name, source, jobId, referencePath, referencePaths, count }),
  })
}

/** 查询生图任务状态：页面刷新后用 jobId 接回仍在后台生成的图片 */
export function fetchGenerationJob(jobId) {
  return request(`/api/images/jobs/${encodeURIComponent(jobId)}`, { method: 'GET' })
}

/**
 * 对话模型扩写提示词：ratio 与参考图张数让模型按实际出图条件写画面；
 * referencePaths 与生图同源，按显示顺序送上游读图。
 */
export function optimizePrompt({ prompt, ratio, referenceCount, referencePaths }) {
  return request('/api/prompts/optimize', {
    method: 'POST',
    body: JSON.stringify({ prompt, ratio, referenceCount, referencePaths }),
  })
}

/**
 * 改写已有提示词：instruction 是用户这次的修改要求。
 * referencePaths 为参考图（参考图/），contextPaths 为已生成的结果图。
 */
export function revisePrompt({ prompt, instruction, ratio, referencePaths, contextPaths, signal }) {
  return request('/api/prompts/revise', {
    method: 'POST',
    body: JSON.stringify({ prompt, instruction, ratio, referencePaths, contextPaths }),
    signal,
  })
}

export function fetchServerConfig() {
  return request('/api/config', { method: 'GET' })
}

// ---------- 捏脸卡片目录 ----------

export function fetchFaceCatalog() {
  return request('/api/face/catalog', { method: 'GET' })
}

export function fetchFaceCatalogMeta() {
  return request('/api/face/catalog/meta', { method: 'GET' })
}

export function submitFaceCard(card, imageDataUrl = '', removeImage = false) {
  return request('/api/face/submissions', {
    method: 'POST',
    body: JSON.stringify({
      kind: 'card',
      category: card.category,
      targetId: card.id,
      card,
      dataUrl: imageDataUrl || undefined,
      removeImage: removeImage || undefined,
    }),
  })
}

export function submitFaceReference({ targetId, category, name, imageDataUrl }) {
  return request('/api/face/submissions', {
    method: 'POST',
    body: JSON.stringify({
      kind: 'reference',
      targetId,
      category,
      name,
      dataUrl: imageDataUrl,
    }),
  })
}

export function fetchMyFaceSubmissions() {
  return request('/api/face/submissions/mine', { method: 'GET' })
}

export function resubmitFaceSubmission(id) {
  return request(`/api/face/submissions/${encodeURIComponent(id)}/resubmit`, { method: 'POST' })
}

export function withdrawFaceSubmission(id) {
  return request(`/api/face/submissions/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export function fetchHealth() {
  return request('/api/health', { method: 'GET' })
}

export function fetchStyleLibrary() {
  return request('/api/styles', { method: 'GET' })
}

export function saveStyleLibrary(library) {
  return request('/api/styles', {
    method: 'PUT',
    body: JSON.stringify(library),
  })
}

// ---------- 认证 ----------

export function login(username, password) {
  return request('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ username, password }),
  })
}

/** 自助修改显示名（登录用的用户名不变） */
export function updateMyProfile(payload) {
  return request('/api/auth/me', {
    method: 'PATCH',
    body: JSON.stringify(payload),
  })
}

export function logout() {
  return request('/api/auth/logout', { method: 'POST' })
}

export function fetchCurrentUser() {
  return request('/api/auth/me', { method: 'GET' })
}

// ---------- 管理端 ----------

export function fetchAdminUsers() {
  return request('/api/admin/users', { method: 'GET' })
}

export function createAdminUser({ username, displayName, password, role }) {
  return request('/api/admin/users', {
    method: 'POST',
    body: JSON.stringify({ username, displayName, password, role }),
  })
}

export function updateAdminUser(id, patch) {
  return request(`/api/admin/users/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  })
}

export function deleteAdminUser(id) {
  return request(`/api/admin/users/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export function fetchAdminStats() {
  return request('/api/admin/stats', { method: 'GET' })
}

export function fetchAdminTrend(range) {
  return request(`/api/admin/stats/trend?range=${encodeURIComponent(range)}`, { method: 'GET' })
}
// ---------- 项目 ----------

export function fetchProjects() {
  return request('/api/projects', { method: 'GET' })
}

export function fetchProject(id) {
  return request(`/api/projects/${encodeURIComponent(id)}`, { method: 'GET' })
}

export function createProject(payload) {
  return request('/api/projects', {
    method: 'POST',
    body: JSON.stringify(payload || {}),
  })
}

export function updateProject(id, patch) {
  return request(`/api/projects/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  })
}

export function deleteProject(id) {
  return request(`/api/projects/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export function activateProject(id) {
  return request(`/api/projects/${encodeURIComponent(id)}/activate`, { method: 'POST' })
}

// ---------- 角色面部参考图 ----------

/** 上传角色面部参考图：dataUrl 为 data:image/(png|jpeg|webp);base64,... */
export function uploadReferenceImage({ name, dataUrl }) {
  return request('/api/reference-images', {
    method: 'POST',
    body: JSON.stringify({ name, dataUrl }),
  })
}

// ---------- 生成记录 ----------

export function fetchHistory(limit = 200) {
  return request(`/api/history?limit=${encodeURIComponent(limit)}`, { method: 'GET' })
}

// ---------- 意见反馈 ----------

/** 客户端提交一条反馈：category 为 bug / suggestion / other */
export function submitFeedback({ category, content, page, appVersion }) {
  return request('/api/feedback', {
    method: 'POST',
    body: JSON.stringify({ category, content, page, appVersion }),
  })
}

export function fetchMyFeedback(limit = 20) {
  return request(`/api/feedback/mine?limit=${encodeURIComponent(limit)}`, { method: 'GET' })
}

export function fetchAdminFeedback(status = 'all', limit = 200) {
  const params = new URLSearchParams({ status, limit: String(limit) })
  return request(`/api/admin/feedback?${params.toString()}`, { method: 'GET' })
}

export function updateFeedbackStatus(id, status) {
  return request(`/api/admin/feedback/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify({ status }),
  })
}

// ---------- 版本更新 ----------

/** force=true 时绕过服务端的检查缓存，其余情况沿用最近一次结果 */
export function getUpdateStatus(force = false) {
  return request(`/api/update/status${force ? '?force=1' : ''}`, { method: 'GET' })
}

// ---------- 后台管理 ----------

export function getRegistrations() {
  return request('/api/admin/registrations', { method: 'GET' })
}

export function approveRegistration(id) {
  return request(`/api/admin/registrations/${encodeURIComponent(id)}/approve`, { method: 'POST' })
}

export function rejectRegistration(id) {
  return request(`/api/admin/registrations/${encodeURIComponent(id)}/reject`, { method: 'POST' })
}

export function getRateLimit() {
  return request('/api/admin/rate-limit', { method: 'GET' })
}

export function saveRateLimit(payload) {
  return request('/api/admin/rate-limit', {
    method: 'PUT',
    body: JSON.stringify(payload || {}),
  })
}

export function getConcurrency() {
  return request('/api/admin/concurrency', { method: 'GET' })
}

export function saveConcurrency(limit) {
  return request('/api/admin/concurrency', {
    method: 'PUT',
    body: JSON.stringify({ limit }),
  })
}

export function getUpstream() {
  return request('/api/admin/upstream', { method: 'GET' })
}

export function saveUpstream(baseUrl) {
  return request('/api/admin/upstream', {
    method: 'PUT',
    body: JSON.stringify({ baseUrl }),
  })
}

export function testUpstream(baseUrl) {
  return request('/api/admin/upstream/test', {
    method: 'POST',
    body: JSON.stringify({ baseUrl }),
  })
}

export function getMonitor() {
  return request('/api/admin/monitor', { method: 'GET' })
}

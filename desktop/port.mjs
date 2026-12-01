import { createServer, isIP } from 'node:net'

const DEFAULT_PORT = 8787
const MAX_PORT = 65535

/** 统一把配置里的端口收成合法值；空值、越界和 `abc` 都退回默认端口 */
export function normalizePort(value, fallback = DEFAULT_PORT) {
  const port = Number(value)
  return Number.isInteger(port) && port >= 1 && port <= MAX_PORT ? port : fallback
}

/** 服务实际监听的主机；非 IP（包括 localhost）按通配地址探测，避免探测结果和启动绑定不一致 */
function bindHost(host) {
  const text = String(host ?? '').trim()
  if (text === 'localhost') return '127.0.0.1'
  return text && isIP(text) ? text : '0.0.0.0'
}

function nextPort(port) {
  return port >= MAX_PORT ? 1024 : port + 1
}

/** 这个端口现在能不能绑定；只探测、不占住 */
export function isPortFree(port, host = '0.0.0.0') {
  const target = normalizePort(port, 0)
  if (!target) return Promise.resolve(false)

  return new Promise(resolve => {
    const probe = createServer()
    let settled = false
    const finish = value => {
      if (settled) return
      settled = true
      resolve(value)
    }

    probe.unref()
    probe.once('error', () => finish(false))
    probe.listen({ port: target, host: bindHost(host), exclusive: true }, () => {
      probe.close(() => finish(true))
    })
  })
}

/**
 * 从首选端口开始往后找空闲端口。
 * 默认包含首选端口；skipPreferred 用于已经确认首选端口被占用、直接从下一个开始的情况。
 */
export async function findFreePort(preferred, { host = '0.0.0.0', attempts = 20, skipPreferred = false } = {}) {
  const start = normalizePort(preferred, DEFAULT_PORT)
  const count = Math.max(1, Math.min(1000, Number(attempts) || 20))
  const first = skipPreferred ? nextPort(start) : start
  const candidates = []

  let cursor = first
  for (let index = 0; index < count; index += 1) {
    candidates.push(cursor)
    cursor = nextPort(cursor)
  }

  for (const candidate of candidates) {
    if (await isPortFree(candidate, host)) return candidate
  }

  throw new Error(`端口 ${candidates[0]}–${candidates[candidates.length - 1]} 都被占用`)
}

import assert from 'node:assert/strict'
import { createServer } from 'node:net'
import test from 'node:test'
import { findFreePort, isPortFree, normalizePort } from '../desktop/port.mjs'

const HOST = '127.0.0.1'

function holdPort(port = 0) {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(port, HOST, () => resolve({ server, port: server.address().port }))
  })
}

function closeServer(server) {
  return new Promise(resolve => server.close(() => resolve()))
}

async function reserveFreePort() {
  const held = await holdPort(0)
  await closeServer(held.server)
  return held.port
}

test('normalizePort 只接受 1–65535 的整数', () => {
  assert.equal(normalizePort('8788'), 8788)
  assert.equal(normalizePort(8788), 8788)
  assert.equal(normalizePort(''), 8787)
  assert.equal(normalizePort('abc'), 8787)
  assert.equal(normalizePort(0), 8787)
  assert.equal(normalizePort(65536), 8787)
  assert.equal(normalizePort('abc', 9000), 9000)
})

test('isPortFree 能识别正在监听的端口', async () => {
  const held = await holdPort(0)
  try {
    assert.equal(await isPortFree(held.port, HOST), false)
  } finally {
    await closeServer(held.server)
  }
  assert.equal(await isPortFree(held.port, HOST), true)
})

test('findFreePort 首选端口空闲时原样返回', async () => {
  const port = await reserveFreePort()
  assert.equal(await findFreePort(port, { host: HOST, attempts: 20 }), port)
})

test('findFreePort 跳过被占用的端口并返回可用端口', async () => {
  const held = await holdPort(0)
  try {
    const found = await findFreePort(held.port, { host: HOST, attempts: 20, skipPreferred: true })
    assert.notEqual(found, held.port)
    assert.equal(await isPortFree(found, HOST), true)
  } finally {
    await closeServer(held.server)
  }
})

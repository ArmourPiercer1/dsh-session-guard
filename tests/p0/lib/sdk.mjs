// Minimal JSON-RPC client for the pinned host's sdk-preset profile. It speaks
// the public SDK wire protocol over stdio and owns the child process exactly.
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { assertHostInstall, HOST_BIN } from './host.mjs'
import { isolatedEnv } from './world.mjs'

export function startSdk({ world, patchPath, scriptPath, label, evidenceDir, onNotification, requestTimeoutMs = 30_000 }) {
  assertHostInstall()
  const modelLog = joinFile(evidenceDir, `${label}-model.jsonl`)
  const stderr = joinFile(evidenceDir, `${label}-stderr.log`)
  writeFileSync(modelLog, '')
  writeFileSync(stderr, '')
  const env = isolatedEnv(world, { P0_MOCK_SCRIPT: scriptPath, P0_MOCK_LOG: modelLog })
  const child = spawn(process.execPath, [HOST_BIN, '--profile', 'sdk-preset', '--patch', patchPath], {
    cwd: world.workspace, env, stdio: ['pipe', 'pipe', 'pipe'],
  })
  const notifications = []
  const protocolErrors = []
  const pending = new Map()
  const exits = []
  let nextId = 1
  let closed = false
  const exitPromise = new Promise(resolve => {
    child.on('exit', (code, signal) => {
      exits.push({ code, signal })
      for (const [, p] of pending) p.reject(new Error(`host exited before answering (code=${code} signal=${signal})`))
      pending.clear()
      resolve({ code, signal })
    })
  })
  const rl = createInterface({ input: child.stdout })
  rl.on('line', line => {
    let message
    try {
      message = JSON.parse(line)
    } catch {
      protocolErrors.push(line.slice(0, 240))
      return
    }
    if (message.id !== undefined && message.method === undefined) {
      const waiter = pending.get(message.id)
      if (!waiter) return
      pending.delete(message.id)
      if (message.error) waiter.reject(new Error(JSON.stringify(message.error)))
      else waiter.resolve(message.result)
      return
    }
    if (typeof message.method === 'string') {
      notifications.push(message)
      try { onNotification?.(message) } catch (error) {
        protocolErrors.push(`notification hook: ${String(error?.message ?? error)}`)
      }
      return
    }
    protocolErrors.push(`unexpected frame: ${line.slice(0, 160)}`)
  })
  child.stderr.on('data', chunk => appendFileSync(stderr, chunk))
  child.on('error', error => appendFileSync(stderr, `spawn error: ${error.message}\n`))

  const request = (method, params) => new Promise((resolve, reject) => {
    if (closed || child.exitCode !== null) {
      reject(new Error(`host is not running for ${method}`))
      return
    }
    const id = nextId++
    const timer = setTimeout(() => {
      pending.delete(id)
      reject(new Error(`timed out waiting for ${method}`))
    }, requestTimeoutMs)
    pending.set(id, {
      resolve: value => { clearTimeout(timer); resolve(value) },
      reject: error => { clearTimeout(timer); reject(error) },
    })
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  })

  async function stop({ graceful = true } = {}) {
    if (closed) return exitPromise
    closed = true
    if (graceful && child.exitCode === null) {
      try { await requestRawDuringClose() } catch {}
    }
    if (child.exitCode === null) {
      const exited = await Promise.race([exitPromise, delay(5_000).then(() => null)])
      if (exited === null) {
        child.kill('SIGKILL')
        await exitPromise
      }
    }
    return exitPromise
  }

  async function requestRawDuringClose() {
    // bypass the closed guard for the one shutdown frame
    return new Promise((resolve, reject) => {
      const id = nextId++
      const timer = setTimeout(() => reject(new Error('shutdown timed out')), 5_000)
      pending.set(id, {
        resolve: value => { clearTimeout(timer); resolve(value) },
        reject: error => { clearTimeout(timer); reject(error) },
      })
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'shutdown' }) + '\n')
    })
  }

  return {
    child,
    notifications,
    protocolErrors,
    modelLog,
    stderr,
    request,
    exitPromise,
    stop,
    async exitCode() { return (await exitPromise).code },
    readModelLog() { return readJsonl(modelLog) },
    readStderr() { return existsSync(stderr) ? readFileSync(stderr, 'utf8') : '' },
    events() {
      return notifications
        .filter(message => message.method === 'session.event')
        .map(message => ({ sessionId: message.params?.sessionId, event: message.params?.event }))
    },
  }
}

function joinFile(dir, name) {
  return dir.endsWith('/') ? dir + name : `${dir}/${name}`
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

export function readJsonl(path) {
  if (!existsSync(path)) return []
  return readFileSync(path, 'utf8').split('\n').filter(Boolean).map(line => {
    try { return JSON.parse(line) } catch { return { unparsed: line.slice(0, 240) } }
  })
}

export function toolCalls(events) {
  return events.filter(({ event }) => event?.type === 'tool/call').map(({ event }) => ({ ...event.data, seq: event.seq }))
}

export function toolResults(events) {
  return events
    .filter(({ event }) => event?.type === 'tool/result')
    .map(({ event }) => {
      const message = event.data?.message ?? {}
      const text = (message.content ?? []).filter(block => block?.type === 'text').map(block => block.text).join('\n')
      return { callId: message.toolCallId ?? event.data?.callId, isError: message.isError === true, text, seq: event.seq }
    })
}

export function resultFor(events, callId) {
  return toolResults(events).find(result => result.callId === callId)
}

import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { recordError, redact, runSteps } from '../worker/src/diag'
import { type Env, handle } from '../worker/src/handler'
import worker from '../worker/src/index'
import { SYNC_KEY, WEBHOOK_KEY, fakeD1 } from './helpers'

/**
 * Spec: tìm lỗi trên Worker mà không cần mở Cloudflare.
 *  - Lỗi 500 trước đây bị nuốt (không log gì dù thông báo bảo "xem Observability"): giờ có ref, log JSON và lưu 20 lỗi gần nhất.
 *  - Một bước Cron lỗi trước đây chặn các bước sau (Telegram dự phòng, cảnh báo sức khỏe, dọn dẹp): giờ mỗi bước chạy riêng.
 *  - GET /api/diag: chỉ Admin, không chứa khóa.
 */
const WORKER = 'https://relay.example.workers.dev'
const ADMIN_PW = 'admin-initial-pass'
const TOKEN = '555555555:AAZalOrTeLeGrAmTokenTokenTokenTok99'
const ALERT = 'OCEAN VIP by Duong | SELL ENTRY | XAUUSD | M3 | Entry: 4118.000 | SL: 4125.970 | TP1 40%: 4111.624 | TP2 80%: 4105.248 | TP3 100%: 4102.060'

let now = 6_000_000
let env: Env & { DB: ReturnType<typeof fakeD1> }
let pending: Promise<unknown>[] = []
const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p) }
const settle = async () => {
  const p = pending
  pending = []
  await Promise.all(p)
}
const fetchFn = (async () => new Response('{"ok":true}')) as unknown as typeof fetch
const call = (path: string, init: RequestInit & { cookie?: string } = {}, e: Env = env) => {
  const { cookie, ...rest } = init
  return handle(new Request(`${WORKER}${path}`, { ...rest, headers: { ...(rest.headers as Record<string, string> | undefined), ...(cookie ? { cookie } : {}) } }), e, ctx, { now: () => now, fetchFn })
}
const post = (path: string, body: unknown, cookie?: string) => call(path, { method: 'POST', cookie, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
async function login(u: string, p: string): Promise<string> {
  const r = await post('/api/login', { username: u, password: p })
  expect(r.status).toBe(200)
  return (r.headers.get('set-cookie') ?? '').split(';')[0] as string
}
let admin = ''

beforeEach(async () => {
  now = 6_000_000
  pending = []
  vi.spyOn(console, 'log').mockImplementation(() => {})
  env = { DB: fakeD1(readFileSync('worker/schema.sql', 'utf8')), WEBHOOK_KEY, SYNC_KEY, ADMIN_PASSWORD: ADMIN_PW }
  const c = await login('admin', ADMIN_PW)
  expect((await post('/api/password', { current: ADMIN_PW, next: 'admin-real-pass-9' }, c)).status).toBe(200)
  admin = c
})
afterEach(() => vi.restoreAllMocks())

describe('lỗi 500 của Worker: có mã ref, có log, có lưu', () => {
  it('lỗi bất ngờ: trả ref, ghi console.error JSON (che token), lưu vào kv diag:errors', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const db = env.DB
    const broken: Env = {
      ...env,
      DB: {
        prepare: (sql: string) => {
          if (/FROM hooks/i.test(sql) || /hook_key|key_hash/i.test(sql)) throw new Error(`bùm bot${TOKEN}`)
          return db.prepare(sql)
        },
        batch: db.batch,
      },
    }
    const r = await call('/webhook?key=abcdefghijklmnopqrstuvwxyz', { method: 'POST', body: ALERT }, broken)
    expect(r.status).toBe(500)
    const b = (await r.json()) as { error: string; ref: string; message: string }
    expect(b.error).toBe('internal')
    expect(b.ref).toMatch(/^[0-9a-f]{8}$/)
    expect(b.message).toContain(b.ref)
    const logged = err.mock.calls.map((c) => String(c[0])).find((l) => l.includes(b.ref)) as string
    expect(JSON.parse(logged)).toMatchObject({ ev: 'error', ref: b.ref, method: 'POST', path: '/webhook' })
    expect(logged).not.toContain(TOKEN)
    await settle()
    const saved = JSON.parse(((await env.DB.prepare("SELECT v FROM kv WHERE k = 'diag:errors'").first()) as { v: string }).v)
    expect(saved).toHaveLength(1)
    expect(saved[0]).toMatchObject({ ref: b.ref, path: '/webhook' })
    expect(saved[0].error).toContain('bot555555555:***')
  })

  it('D1 chưa migration: vẫn báo cách sửa, kèm ref', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    env.DB.raw.exec('DROP TABLE hooks')
    const r = await call('/webhook?key=abcdefghijklmnopqrstuvwxyz', { method: 'POST', body: ALERT })
    expect(r.status).toBe(500)
    expect(await r.json()).toMatchObject({ error: 'db_not_migrated', ref: expect.stringMatching(/^[0-9a-f]{8}$/) })
  })

  it('chỉ giữ 20 lỗi gần nhất', async () => {
    for (let i = 0; i < 25; i++) await recordError(env, { at: i, ref: `r${i}`, method: 'GET', path: '/x', error: 'e' })
    const saved = JSON.parse(((await env.DB.prepare("SELECT v FROM kv WHERE k = 'diag:errors'").first()) as { v: string }).v) as { ref: string }[]
    expect(saved.map((x) => x.ref)).toEqual(Array.from({ length: 20 }, (_, i) => `r${i + 5}`))
  })
})

describe('Cron: mỗi bước chạy riêng', () => {
  it('runSteps: bước lỗi không chặn bước sau; lưu kết quả từng bước', async () => {
    const ran: string[] = []
    const logs: Record<string, unknown>[] = []
    const run = await runSteps(env, '* * * * *', now, [
      ['flush', async () => { ran.push('flush'); throw new Error(`hỏng ?key=${WEBHOOK_KEY}`) }],
      ['telegram', async () => { ran.push('telegram') }],
      ['health', async () => { ran.push('health') }],
    ], (o) => logs.push(o))
    expect(ran).toEqual(['flush', 'telegram', 'health'])
    expect(run.steps.flush).toMatchObject({ ok: false, error: 'hỏng ?key=***' })
    expect(run.steps.telegram?.ok).toBe(true)
    expect(logs).toEqual([{ ev: 'cron_error', cron: '* * * * *', step: 'flush', error: 'hỏng ?key=***' }])
    const saved = JSON.parse(((await env.DB.prepare("SELECT v FROM kv WHERE k = 'diag:cron'").first()) as { v: string }).v)
    expect(saved['* * * * *'].steps.health.ok).toBe(true)
  })

  it('scheduled thật: bảng giao VPS hỏng (flush lỗi) thì các bước Telegram/sức khỏe vẫn chạy và kết quả được lưu', async () => {
    env.DB.raw.exec('DROP TABLE deliveries')
    await worker.scheduled({ scheduledTime: now * 1000, cron: '* * * * *' }, env)
    const saved = JSON.parse(((await env.DB.prepare("SELECT v FROM kv WHERE k = 'diag:cron'").first()) as { v: string }).v)
    const steps = saved['* * * * *'].steps
    expect(steps.flush.ok).toBe(false)
    expect(Object.keys(steps)).toEqual(['flush', 'plan_missed', 'telegram', 'health'])
    expect(steps.telegram.ok).toBe(true)
  })

  it('scheduled dọn hằng ngày: lưu riêng dưới lịch 0 20 * * *', async () => {
    await worker.scheduled({ scheduledTime: now * 1000, cron: '0 20 * * *' }, env)
    const saved = JSON.parse(((await env.DB.prepare("SELECT v FROM kv WHERE k = 'diag:cron'").first()) as { v: string }).v)
    expect(saved['0 20 * * *'].steps).toMatchObject({ retention: { ok: true }, cleanup_telegram: { ok: true } })
  })
})

describe('GET /api/diag (Worker)', () => {
  it('chỉ Admin; User bị 403; chưa đăng nhập 401', async () => {
    expect((await call('/api/diag')).status).toBe(401)
    const u = (await (await post('/api/users', { username: 'user1' }, admin)).json()) as { password: string }
    const c = await login('user1', u.password)
    expect((await post('/api/password', { current: u.password, next: 'user1-new-pass-1' }, c)).status).toBe(200)
    expect((await call('/api/diag', { cookie: c })).status).toBe(403)
    expect((await call('/api/diag', { cookie: admin })).status).toBe(200)
  })

  it('có tín hiệu, VPS, hàng đợi Telegram/Zalo theo trạng thái, lỗi gần đây; không có khóa; ?download=1 là tệp', async () => {
    expect((await call(`/webhook?key=${WEBHOOK_KEY}`, { method: 'POST', body: ALERT })).status).toBe(200)
    await settle()
    env.DB.raw.prepare("INSERT INTO tg_deliveries (sid, chat, grp, kind, state, tries, error, sent_by, created, updated) VALUES (1, '-1009876543210', 's:g', 'entry', 'failed', 2, ?, NULL, ?, ?)").run(`401 bot${TOKEN}`, now, now)
    env.DB.raw.prepare("INSERT INTO tg_deliveries (sid, chat, grp, kind, state, tries, sent_by, created, updated) VALUES (1, 'zl:9988776655', 's:z', 'entry', 'sent', 1, 'worker', ?, ?)").run(now, now)
    await recordError(env, { at: now, ref: 'abcd1234', method: 'GET', path: '/api/x', error: `boom ?key=${WEBHOOK_KEY}` })
    const r = await call('/api/diag?download=1', { cookie: admin })
    expect(r.headers.get('content-disposition')).toMatch(/^attachment; filename="ocean-worker-diag-\d{8}-\d{6}\.json"$/)
    const text = await r.text()
    const d = JSON.parse(text)
    expect(d.signals).toMatchObject({ last24h: 1, last: { id: 1 } })
    expect(d.secrets).toMatchObject({ webhook_key: true, sync_key: true })
    expect(d.telegram_zalo.last24h).toEqual({ telegram: { failed: 1 }, zalo: { sent: 1 } })
    expect(d.telegram_zalo.problems[0]).toMatchObject({ sid: 1, chat: '-…210', state: 'failed', tries: 2 })
    expect(d.errors[0]).toMatchObject({ ref: 'abcd1234', error: 'boom ?key=***' })
    for (const s of [WEBHOOK_KEY, SYNC_KEY, ADMIN_PW, TOKEN]) expect(text).not.toContain(s)
  })

  it('redact: token, key=, Bearer, mã kết nối', () => {
    expect(redact(`bot${TOKEN} ?key=abc Bearer xyzxyzxyz ocean1.eyJhbGciOi`)).toBe('bot555555555:*** ?key=*** Bearer *** ocean1.***')
  })
})

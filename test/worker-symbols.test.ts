import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it } from 'vitest'
import { deriveServerKey } from '../src/shared/connect'
import { verifyBody } from '../src/shared/hmac'
import { type Env, handle } from '../worker/src/handler'
import { SYNC_KEY, WEBHOOK_KEY, fakeD1 } from './helpers'

/**
 * Lọc symbol theo tài khoản MT — phía Worker: đặt/bỏ đặt qua API input từ xa (`symbols`), đẩy xuống VPS cùng rev,
 * kéo bù qua /api/pull, hiện bộ lọc bản cài trên VPS báo lên (vps_symbols) và bộ lọc đang có hiệu lực (Worker thắng).
 */
const WORKER = 'https://relay.example.workers.dev'
const ADMIN_PW = 'admin-initial-pass'
const VPS = 'bot-a21-cabc'
const VPS_URL = 'https://vps-nam.trycloudflare.com'

let now = 7_000_000
let env: Env & { DB: ReturnType<typeof fakeD1> }
let admin = ''
const ctx = { waitUntil: (_p: Promise<unknown>) => { } }
let pushes: { url: string; body: string; headers: Record<string, string> }[] = []
let pushStatus = 200
const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    pushes.push({ url: String(input), body: String(init?.body), headers: (init?.headers ?? {}) as Record<string, string> })
    return new Response('{"ok":true}', { status: pushStatus })
}) as typeof fetch

const call = (path: string, init: RequestInit & { cookie?: string } = {}) => {
    const { cookie, ...rest } = init
    const headers = { ...(rest.headers as Record<string, string> | undefined), ...(cookie ? { cookie } : {}) }
    return handle(new Request(`${WORKER}${path}`, { ...rest, headers }), env, ctx, { now: () => now, fetchFn })
}
const send = (method: string, path: string, body?: unknown, cookie?: string) =>
    call(path, { method, cookie, headers: body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
const get = (path: string, cookie?: string) => call(path, { cookie })
const j = async (r: Response) => (await r.json()) as Record<string, any>

async function login(username: string, password: string): Promise<string> {
    const r = await send('POST', '/api/login', { username, password })
    expect(r.status).toBe(200)
    return (r.headers.get('set-cookie') ?? '').split(';')[0] as string
}
async function newUser(name: string): Promise<{ id: number; cookie: string }> {
    const r = await j(await send('POST', '/api/users', { username: name }, admin))
    const cookie = await login(name, r.password as string)
    expect((await send('POST', '/api/password', { current: r.password, next: `${name}-new-pass-1` }, cookie)).status).toBe(200)
    return { id: r.id as number, cookie }
}
type Rep = { login: string; broker?: string; enabled?: boolean; rev?: number; params_rev?: number; ea_rev?: number; setup?: Record<string, string>; vps_symbols?: string[] }
/** VPS báo tài khoản MT lên Worker (đúng như Server thật làm qua /api/accounts). */
async function vpsReports(accounts: Rep[], id = VPS) {
    const key = await deriveServerKey(SYNC_KEY, id)
    const r = await call('/api/accounts', {
        method: 'POST',
        headers: { authorization: `Bearer ${key}`, 'x-ocean-server': id },
        body: JSON.stringify({ accounts: accounts.map((a) => ({ broker: 'OEXNLimited-MT5', enabled: true, rev: 0, ...a })) }),
    })
    expect(r.status).toBe(200)
}
async function vpsPull(id = VPS) {
    const key = await deriveServerKey(SYNC_KEY, id)
    const r = await call('/api/pull', { headers: { authorization: `Bearer ${key}`, 'x-ocean-server': id } })
    expect(r.status).toBe(200)
    return j(r)
}
const P = (login: string, server = VPS) => `/api/ea/${server}/accounts/${login}/params`
const putSymbols = (cookie: string, login: string, symbols: unknown, server = VPS) => send('PUT', P(login, server), { symbols }, cookie)
const putParams = (cookie: string, login: string, values: unknown, server = VPS) => send('PUT', P(login, server), { values }, cookie)
const grant = (user: number, logins: string[], server = VPS) => send('PUT', `/api/ea/${server}/access/${user}`, { logins }, admin)

beforeEach(async () => {
    now = 7_000_000
    pushes = []
    pushStatus = 200
    env = { DB: fakeD1(readFileSync('worker/schema.sql', 'utf8')), WEBHOOK_KEY, SYNC_KEY, ADMIN_PASSWORD: ADMIN_PW }
    const c = await login('admin', ADMIN_PW)
    expect((await send('POST', '/api/password', { current: ADMIN_PW, next: 'admin-real-pass-9' }, c)).status).toBe(200)
    admin = c
    await vpsReports([{ login: '6128952' }, { login: '8033273' }])
    env.DB.raw.exec(`UPDATE servers SET url = '${VPS_URL}' WHERE id = '${VPS}'`)
})

describe('Worker: lọc symbol theo tài khoản', () => {
    it('mặc định: chưa ai đặt → ALL (source all)', async () => {
        const r = await j(await get(P('6128952'), admin))
        expect(r.symbols).toEqual({ worker: null, vps: null, effective: 'ALL', source: 'all' })
    })

    it('đặt "xauusd, USDJPY": chuẩn hóa, tăng rev, đẩy xuống VPS kèm symbols (có chữ ký), bộ input ghi đè giữ nguyên', async () => {
        await putParams(admin, '6128952', { InpLotPerOrder: 0.05 })
        pushes = []
        const r = await j(await putSymbols(admin, '6128952', 'xauusd, USDJPY'))
        expect(r).toMatchObject({ ok: true, rev: 2, changed: true, vps_applied: true, overrides: { InpLotPerOrder: 0.05 } })
        expect(r.symbols).toEqual({ worker: 'XAUUSD,USDJPY', vps: null, effective: 'XAUUSD,USDJPY', source: 'worker' })
        expect(pushes).toHaveLength(1)
        expect(pushes[0]?.url).toBe(`${VPS_URL}/api/params`)
        expect(JSON.parse(pushes[0]?.body as string)).toEqual({ login: '6128952', rev: 2, values: { InpLotPerOrder: 0.05 }, at: now, symbols: ['XAUUSD', 'USDJPY'] })
        const key = await deriveServerKey(SYNC_KEY, VPS)
        const h = pushes[0]?.headers as Record<string, string>
        expect(await verifyBody(key, Number(h['x-ocean-ts']), pushes[0]?.body as string, h['x-ocean-sig'] as string)).toBe(true)
        // Lưu lại đúng như cũ: không đổi, không đẩy lại.
        pushes = []
        expect(await j(await putSymbols(admin, '6128952', ['XAUUSD', 'usdjpy']))).toMatchObject({ changed: false, rev: 2 })
        expect(pushes).toHaveLength(0)
    })

    it('ALL = nhận tất cả (Worker vẫn đặt, thắng bản cài); null = bỏ đặt (VPS theo bản cài)', async () => {
        await vpsReports([{ login: '6128952', params_rev: 0, vps_symbols: ['EURUSD'] }])
        let r = await j(await get(P('6128952'), admin))
        expect(r.symbols).toEqual({ worker: null, vps: 'EURUSD', effective: 'EURUSD', source: 'vps' })
        r = await j(await putSymbols(admin, '6128952', 'ALL'))
        expect(r.symbols).toEqual({ worker: 'ALL', vps: 'EURUSD', effective: 'ALL', source: 'worker' })
        expect(JSON.parse(pushes.at(-1)?.body as string).symbols).toEqual([])
        r = await j(await putSymbols(admin, '6128952', null))
        expect(r).toMatchObject({ changed: true, rev: 2 })
        expect(r.symbols).toEqual({ worker: null, vps: 'EURUSD', effective: 'EURUSD', source: 'vps' })
        expect(JSON.parse(pushes.at(-1)?.body as string)).not.toHaveProperty('symbols')
    })

    it('sai định dạng → 400 bad_symbols, không đổi gì', async () => {
        for (const v of ['XAU/USD', 'ALL,XAUUSD', 42, { a: 1 }]) {
            const r = await putSymbols(admin, '6128952', v)
            expect(r.status, JSON.stringify(v)).toBe(400)
            expect((await j(r)).error).toBe('bad_symbols')
        }
        expect(pushes).toHaveLength(0)
        expect((await j(await get(P('6128952'), admin))).rev).toBe(0)
        // Không gửi gì để đổi → 400.
        expect((await send('PUT', P('6128952'), {}, admin)).status).toBe(400)
    })

    it('VPS hụt lần đẩy → kéo bù /api/pull mang symbols; VPS báo đã giữ thì thôi gửi', async () => {
        pushStatus = 503
        const r = await j(await putSymbols(admin, '6128952', 'XAUUSD'))
        expect(r.vps_applied).toBe(false)
        const pull = await vpsPull()
        expect(pull.params).toEqual([{ login: '6128952', rev: 1, values: {}, at: now, symbols: ['XAUUSD'] }])
        await vpsReports([{ login: '6128952', params_rev: 1, ea_rev: 1 }, { login: '8033273' }])
        expect((await vpsPull()).params).toBeUndefined()
    })

    it('trang tổng quan: hiện bộ lọc đang có hiệu lực từng tài khoản', async () => {
        await vpsReports([{ login: '6128952', params_rev: 0, vps_symbols: ['EURUSD'] }, { login: '8033273' }])
        await putSymbols(admin, '8033273', 'XAUUSD')
        const ov = await j(await get('/api/ea', admin))
        const accs = (ov.servers as { id: string; accounts: { login: string; symbols: unknown; params: unknown }[] }[]).find((s) => s.id === VPS)?.accounts ?? []
        expect(accs.find((a) => a.login === '6128952')?.symbols).toEqual({ worker: null, vps: 'EURUSD', effective: 'EURUSD', source: 'vps' })
        expect(accs.find((a) => a.login === '6128952')?.params).toBeNull()
        expect(accs.find((a) => a.login === '8033273')?.symbols).toMatchObject({ effective: 'XAUUSD', source: 'worker' })
    })

    it('quyền: người được cấp đúng tài khoản thì đặt được; tài khoản khác → 404', async () => {
        const u = await newUser('khach')
        expect((await grant(u.id, ['6128952'])).status).toBe(200)
        expect((await putSymbols(u.cookie, '6128952', 'XAUUSD')).status).toBe(200)
        expect((await putSymbols(u.cookie, '8033273', 'XAUUSD')).status).toBe(404)
    })
})

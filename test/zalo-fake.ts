/** Zalo Bot API giả cho test: không bao giờ gọi bot-api.zaloplatforms.com thật. */
import { ZL_API } from '../src/shared/zalo'

export const ZTOKEN = '1234567890:zaloSecretAbcXYZ_123-456'
export const ZTOKEN2 = '2222222222:anotherZaloToken_789'
export const ZGROUP = 'a1b2c3d4e5f6g7h8i9j0'
export const ZGROUP2 = 'ffeeddccbbaa99887766'

export type ZlCall = { token: string; method: string; params: Record<string, unknown>; form?: FormData }
type Reply = { status?: number; body: Record<string, unknown> } | Error | 'timeout'

/** `handler(method, params)` trả phản hồi kiểu Zalo Bot API; mặc định: getMe đúng, sendMessage/sendPhoto ok. Mọi lần gọi đều ghi lại. */
export function fakeZalo(handler?: (method: string, params: Record<string, unknown>, token: string) => Reply | undefined) {
  const calls: ZlCall[] = []
  let date = 1_750_000_000_000
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(input))
    const m = /^\/bot([^/]+)\/([A-Za-z]+)$/.exec(u.pathname)
    if (u.origin !== ZL_API || !m) throw new Error(`gọi lạ: ${u.href}`)
    const form = init?.body instanceof FormData ? init.body : undefined
    const params = form ? Object.fromEntries([...form.entries()].map(([k, v]) => [k, typeof v === 'string' ? v : '<file>'])) : (JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>)
    calls.push({ token: m[1] as string, method: m[2] as string, params, ...(form ? { form } : {}) })
    const r = handler?.(m[2] as string, params, m[1] as string)
    if (r === 'timeout') {
      const e = new Error('timeout')
      e.name = 'TimeoutError'
      throw e
    }
    if (r instanceof Error) throw r
    if (r) return new Response(JSON.stringify(r.body), { status: r.status ?? (r.body.ok ? 200 : Number(r.body.error_code) || 400) })
    if (m[2] === 'getMe') return new Response(JSON.stringify({ ok: true, result: { id: '9988776655', account_name: 'Bot Ocean', account_type: 'BASIC', can_join_groups: true } }))
    if (m[2] === 'sendMessage' || m[2] === 'sendPhoto') return new Response(JSON.stringify({ ok: true, result: { message_id: `m${calls.length}`, date: ++date } }))
    return new Response(JSON.stringify({ ok: false, error_code: 404, description: 'not found' }), { status: 404 })
  }) as typeof fetch
  return { fetchFn, calls, sends: () => calls.filter((c) => c.method === 'sendMessage' || c.method === 'sendPhoto') }
}
export const zfail = (code: number, description = 'error'): Reply => ({ status: code, body: { ok: false, error_code: code, description } })

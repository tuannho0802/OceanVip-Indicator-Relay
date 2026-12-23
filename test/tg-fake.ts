/** Telegram giả cho test: không bao giờ gọi mạng thật. */
export const TOKEN = '7123456789:AAEhBP0av28lTtrb3XjVbWPAbzzRgN8Ab3x'
export const BOT_ID = 7123456789

export type TgCallLog = { token: string; method: string; params: Record<string, unknown> }
type Reply = { status?: number; body: Record<string, unknown> }
/**
 * Telegram giả: không bao giờ gọi mạng thật. `handler` nhận (method, params) và trả phản hồi kiểu Bot API.
 * Mọi lần gọi được ghi lại để kiểm rằng nút Kiểm tra KHÔNG gọi method gửi tin nào.
 */
export function fakeTelegram(handler: (method: string, params: Record<string, unknown>, token: string) => Reply | Error) {
  const calls: TgCallLog[] = []
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(input))
    const m = /^\/bot([^/]+)\/([A-Za-z]+)$/.exec(u.pathname)
    if (u.origin !== 'https://api.telegram.org' || !m) throw new Error(`gọi lạ: ${u.href}`)
    const params = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
    calls.push({ token: m[1] as string, method: m[2] as string, params })
    const r = handler(m[2] as string, params, m[1] as string)
    if (r instanceof Error) throw r
    return new Response(JSON.stringify(r.body), { status: r.status ?? (r.body.ok ? 200 : (r.body.error_code as number)), headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  return { fetchFn, calls }
}
export const ok = (result: unknown): Reply => ({ body: { ok: true, result } })
export const fail = (code: number, description: string, parameters?: Record<string, unknown>): Reply => ({ body: { ok: false, error_code: code, description, ...(parameters ? { parameters } : {}) } })
export const me = ok({ id: BOT_ID, is_bot: true, first_name: 'Ocean', username: 'ocean_signal_bot', can_join_groups: true, can_read_all_group_messages: false })

/** Kịch bản thường gặp: getChat trả `chat`, getChatMember trả `member`. */
export function scenario(chat: Record<string, unknown> | Reply, member: Record<string, unknown> | Reply) {
  return fakeTelegram((method) => {
    if (method === 'getMe') return me
    if (method === 'getChat') return 'body' in chat ? (chat as Reply) : ok(chat)
    if (method === 'getChatMember') return 'body' in member ? (member as Reply) : ok(member)
    return fail(400, `method ${method} không được phép trong test`)
  })
}

import { deriveServerKey } from '../../src/shared/connect'
import { signBody } from '../../src/shared/hmac'
import { type LatItem, estimateSkew, sanitizeLatItems } from '../../src/shared/latency'
import type { ParamsItem } from '../../src/shared/params'
import type { SwitchItem } from '../../src/shared/switch'
import type { Ctx, D1Stmt, Env } from './handler'
import { type TgResolver, fastFailover, planTelegram } from './telegram-push'
import { defaultTgResolver } from './telegram-routes'

/** Lưu tín hiệu vào hàng đợi D1 rồi đẩy về các VPS được giao. Dùng chung cho webhook thật và nút "Gửi thử". */

/** Mỗi lần gọi VPS chờ tối đa chừng này (ms). Quick Tunnel đôi khi chậm vài giây ở lần gọi đầu. */
export const PUSH_TIMEOUT_MS = 5000
/**
 * Chờ (ms) trước mỗi lần thử đẩy: lần đầu ngay, rồi dày lên dần (1s, 2s, 4s, 6s, 8s) = tối đa 6 lần.
 * Toàn bộ chạy trong `waitUntil` nên không làm chậm phản hồi cho TradingView. Cloudflare chỉ cho `waitUntil` sống ~30 giây sau khi trả lời,
 * nên còn có ngân sách thời gian PUSH_BUDGET_MS: hết ngân sách là dừng, phần còn lại do Cron nền (`flushPending`) và kéo bù đảm nhận.
 */
export const PUSH_RETRY_MS: readonly number[] = [0, 1000, 2000, 4000, 6000, 8000]
export const PUSH_BUDGET_MS = 26_000
/** Cron nền (mỗi phút) chỉ thử lại các tín hiệu chưa giao còn trẻ hơn ngưỡng này; già hơn thì EA cũng bỏ qua (OCEAN_MAX_AGE_SEC mặc định 120s). */
export const FLUSH_WINDOW_SEC = 170
/** Cron nền bỏ qua tín hiệu mới hơn ngưỡng này vì đường đẩy chính (webhook) vẫn đang thử lại. */
export const FLUSH_MIN_AGE_SEC = 20
/** Số lần giao tối đa mỗi lượt cron: giữ dưới hạn mức subrequest (50) của gói Free. */
export const FLUSH_MAX = 8
export const FLUSH_RETRY_MS: readonly number[] = [0, 2000, 5000]
/**
 * VPS kéo bù mỗi OCEAN_POLL_SEC giây (mặc định 300, tối đa 600; lỗi thì không dày hơn chu kỳ): quá 750 giây không thấy gì là coi như mất liên lạc.
 * Giữ ONLINE_SEC > 600 + dư để chu kỳ tối đa vẫn không bị báo "Mất liên lạc" nhầm.
 */
export const ONLINE_SEC = 750

export const normalizeOrigin = (u: string | undefined | null): string | null => {
    const v = (u ?? '').trim().replace(/\/+$/, '')
    return /^https:\/\/[A-Za-z0-9.-]+(:\d+)?$/.test(v) ? v : null
}

/** Khóa của một Server: Server đời cũ (id rỗng) dùng thẳng khóa gốc, Server mới dùng khóa riêng suy ra từ id. */
export const serverKey = (env: Env, id: string): Promise<string> => (id === '' ? Promise.resolve(env.SYNC_KEY ?? '') : deriveServerKey(env.SYNC_KEY ?? '', id))

export async function serverOrigin(env: Env, id: string): Promise<string | null> {
    const row = await env.DB.prepare('SELECT url FROM servers WHERE id = ?').bind(id).first<{ url: string | null }>()
    return normalizeOrigin(row?.url) ?? (id === '' ? normalizeOrigin(env.VPS_ORIGIN) : null)
}

/** Địa chỉ đẩy của một Server khi đã biết `url` trong bảng servers (khỏi phải hỏi D1 lần nữa). */
const originOf = (env: Env, id: string, url: string | null): string | null => normalizeOrigin(url) ?? (id === '' ? normalizeOrigin(env.VPS_ORIGIN) : null)

/** D1 báo thiếu cột/bảng: Worker mới chạy trên D1 chưa áp migration mới nhất. Các đường nóng quay về câu lệnh cũ thay vì làm hỏng webhook. */
// SQLite báo hai kiểu: "no such column: x" (đọc/UPDATE) và "table t has no column named x" (INSERT).
export const notMigrated = (e: unknown): boolean => /no such (column|table)|has no column named/i.test(String((e as Error)?.message ?? e))

/**
 * Chạy nhiều câu lệnh trong một lượt đi về D1 (`batch`, một transaction). D1 giả trong test không có `batch` thì chạy tuần tự.
 * Gom lại để mỗi webhook chỉ tốn 2 lượt hỏi D1 trước khi đẩy về VPS, thay vì 6–10 lượt tuần tự.
 */
export async function runBatch<T = unknown>(env: Env, stmts: D1Stmt[]): Promise<{ results: T[] }[]> {
    if (stmts.length === 0) return []
    if (env.DB.batch) return env.DB.batch<T>(stmts)
    const out: { results: T[] }[] = []
    for (const st of stmts) out.push(await st.all<T>())
    return out
}

/** Một VPS đích của tín hiệu. `url` undefined = chưa biết (push tự hỏi D1), null = Worker chưa có địa chỉ tunnel của VPS này. */
export type Target = { id: string; url?: string | null }

const parseTargets = (v: unknown): Target[] => {
    let list: unknown
    try {
        list = typeof v === 'string' ? JSON.parse(v) : v
    } catch {
        return []
    }
    if (!Array.isArray(list)) return []
    const out: Target[] = []
    for (const x of list as { id?: unknown; url?: unknown }[]) {
        if (!x || typeof x.id !== 'string') continue
        out.push({ id: x.id, url: typeof x.url === 'string' ? x.url : null })
    }
    return out
}

/** VPS đang được phép nhận tín hiệu: bản thân không bị khóa và chủ (nếu có) không bị khóa. `s` là bí danh của bảng servers. */
const ACTIVE = 's.locked = 0 AND (s.owner IS NULL OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id = s.owner AND u.locked = 1))'

/** Webhook của một User: chỉ giao cho VPS của chính User đó (hoặc đúng một VPS nếu Webhook gắn với VPS). */
export async function hookTargets(env: Env, hook: { owner: number; server: string | null }): Promise<string[]> {
    const sql = `SELECT s.id FROM servers s WHERE s.owner = ? AND ${ACTIVE}${hook.server ? ' AND s.id = ?' : ''}`
    const st = env.DB.prepare(sql)
    return (await (hook.server ? st.bind(hook.owner, hook.server) : st.bind(hook.owner)).all<{ id: string }>()).results.map((r) => r.id)
}

/**
 * Đường nóng của webhook: tra khóa Webhook VÀ danh sách VPS đích (kèm địa chỉ tunnel) trong MỘT câu truy vấn.
 * Trước đây là 2 lượt (tra khóa, rồi hookTargets) và mỗi lần đẩy lại hỏi địa chỉ VPS thêm một lượt nữa.
 */
export type HookHit = { id: number; owner: number; server: string | null; locked: number; owner_locked: number; targets: Target[] }
export async function hookLookup(env: Env, key: string): Promise<HookHit | null> {
    const sql =
        'SELECT h.id, h.owner, h.server, h.locked, u.locked AS owner_locked, ' +
        `(SELECT json_group_array(json_object('id', s.id, 'url', s.url)) FROM servers s WHERE s.owner = h.owner AND ${ACTIVE} AND (h.server IS NULL OR s.id = h.server)) AS targets ` +
        'FROM hooks h JOIN users u ON u.id = h.owner WHERE h.key = ?'
    const row = await env.DB.prepare(sql).bind(key).first<Omit<HookHit, 'targets'> & { targets: string | null }>()
    if (!row) return null
    return { id: row.id, owner: row.owner, server: row.server, locked: row.locked, owner_locked: row.owner_locked, targets: parseTargets(row.targets) }
}

/** Khóa chung WEBHOOK_KEY (đời cũ): giao cho mọi VPS của Admin và VPS đời cũ, KHÔNG giao cho VPS của User. Kèm địa chỉ tunnel. */
export async function broadcastTargetList(env: Env): Promise<Target[]> {
    const sql = `SELECT s.id, s.url FROM servers s WHERE ${ACTIVE} AND (s.owner IS NULL OR s.owner IN (SELECT id FROM users WHERE role = 'admin'))`
    return (await env.DB.prepare(sql).all<{ id: string; url: string | null }>()).results.map((r) => ({ id: r.id, url: r.url }))
}

export async function broadcastTargets(env: Env): Promise<string[]> {
    return (await broadcastTargetList(env)).map((t) => t.id)
}

/** Trong các ID Server cho trước, ID nào đang bị khóa (do Admin khóa VPS hoặc khóa chủ). */
export async function lockedAmong(env: Env, ids: string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set()
    const rows = (await env.DB.prepare(`SELECT s.id FROM servers s WHERE NOT (${ACTIVE})`).all<{ id: string }>()).results
    const bad = new Set(rows.map((r) => r.id))
    return new Set(ids.filter((i) => bad.has(i)))
}

/** Kết quả lần đẩy gần nhất tới một VPS (lưu ở bảng kv, khóa `push:<id>`, không cần migration) để trang quản lý chỉ ra VPS hụt vì sao. */
export type PushDiag = {
    at: number
    ok: boolean
    tries: number
    status: number | null
    error: string | null
    ms: number
    /** Giờ VPS − giờ Worker (ms) ước lượng ở lần đẩy thành công gần nhất (VPS bản mới trả `now_ms`); null = chưa biết. */
    skew_ms?: number | null
    /** Giây Unix lúc có ước lượng lệch giờ trên. */
    skew_at?: number | null
}

const readSkew = (d: Partial<PushDiag>): Pick<PushDiag, 'skew_ms' | 'skew_at'> =>
    typeof d.skew_ms === 'number' && Number.isFinite(d.skew_ms) ? { skew_ms: d.skew_ms, skew_at: typeof d.skew_at === 'number' ? d.skew_at : null } : {}
const diagKey = (id: string): string => `push:${id}`

export async function saveDiag(env: Env, id: string, d: PushDiag): Promise<void> {
    try {
        await env.DB.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').bind(diagKey(id), JSON.stringify(d)).run()
    } catch {
        /* ghi chẩn đoán lỗi không được làm hỏng việc giao tín hiệu */
    }
}

export async function readDiags(env: Env): Promise<Map<string, PushDiag>> {
    const out = new Map<string, PushDiag>()
    const rows = (await env.DB.prepare("SELECT k, v FROM kv WHERE k LIKE 'push:%'").all<{ k: string; v: string }>()).results
    for (const r of rows) {
        try {
            const d = JSON.parse(r.v) as Partial<PushDiag>
            if (typeof d.at === 'number' && typeof d.ok === 'boolean') out.set(r.k.slice(5), { at: d.at, ok: d.ok, tries: Number(d.tries) || 0, status: typeof d.status === 'number' ? d.status : null, error: typeof d.error === 'string' ? d.error : null, ms: Number(d.ms) || 0, ...readSkew(d) })
        } catch {
            /* dòng hỏng thì bỏ qua */
        }
    }
    return out
}

export async function readDiag(env: Env, id: string): Promise<PushDiag | null> {
    const row = await env.DB.prepare('SELECT v FROM kv WHERE k = ?').bind(diagKey(id)).first<{ v: string }>()
    if (!row) return null
    try {
        const d = JSON.parse(row.v) as Partial<PushDiag>
        return typeof d.at === 'number' && typeof d.ok === 'boolean' ? { at: d.at, ok: d.ok, tries: Number(d.tries) || 0, status: typeof d.status === 'number' ? d.status : null, error: typeof d.error === 'string' ? d.error : null, ms: Number(d.ms) || 0, ...readSkew(d) } : null
    } catch {
        return null
    }
}

/** Đẩy đang hụt (hoặc Worker chưa có địa chỉ VPS): bảo Server kéo bù dày hơn chu kỳ cấu hình cho tới khi đẩy được lại. */
export const FAST_POLL_SEC = 30
const FAST_POLL_WINDOW_SEC = 900

/**
 * Gợi ý nhịp kéo bù cho một Server (giây), hoặc null = cứ theo cấu hình. Worker là cầu chính nên Worker biết đường đẩy có khỏe không:
 * lần đẩy gần nhất hụt (trong 15 phút) hoặc chưa có địa chỉ để đẩy thì kéo dày để tín hiệu không phải chờ 300 giây rồi quá hạn.
 * Server chỉ nhận gợi ý làm DÀY thêm, không bao giờ thưa hơn cấu hình của nó.
 */
export async function pollHint(env: Env, id: string, url: string | null, now: number): Promise<number | null> {
    if (normalizeOrigin(url) === null && !(id === '' && normalizeOrigin(env.VPS_ORIGIN))) return FAST_POLL_SEC
    const d = await readDiag(env, id)
    return d && !d.ok && now - d.at < FAST_POLL_WINDOW_SEC ? FAST_POLL_SEC : null
}

/** 4xx nào thử lại cũng vô ích (sai khóa/lệch giờ/bị từ chối). Còn lại (404 địa chỉ tunnel cũ, 408, 425, 429) là tạm thời nên vẫn thử tiếp. */
const permanent = (status: number): boolean => status >= 400 && status < 500 && ![404, 408, 425, 429].includes(status)

export type PushOpts = {
    /** Địa chỉ VPS đã biết từ câu tra đích của webhook (undefined = tự hỏi D1). */
    origin?: string | null
    /** ms Unix lúc Worker nhận webhook: gửi kèm (`wt`) để VPS tính chặng Worker → VPS theo đồng hồ của nó. */
    recvMs?: number
}

/** Ghi "VPS đã nhận" kèm giờ xác nhận (ms, đồng hồ Worker) và báo cáo độ trễ phía VPS, trong một lượt D1. */
async function markPushed(env: Env, server: string, id: number, atMs: number, diag: PushDiag, lat: LatItem[]): Promise<void> {
    const diagSt = env.DB.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').bind(diagKey(server), JSON.stringify(diag))
    try {
        await runBatch(env, [
            env.DB.prepare("UPDATE deliveries SET pushed = 1, at_ms = COALESCE(at_ms, ?), via = COALESCE(via, 'push') WHERE sid = ? AND server = ?").bind(atMs, id, server),
            ...latStatements(env, server, lat),
            diagSt,
        ])
    } catch (e) {
        if (!notMigrated(e)) throw e
        // D1 chưa áp 0009: vẫn đánh dấu đã nhận như cũ (bỏ số đo).
        await env.DB.prepare('UPDATE deliveries SET pushed = 1 WHERE sid = ? AND server = ?').bind(id, server).run()
        await saveDiag(env, server, diag)
    }
}

/** Câu lệnh ghi số đo phía VPS (VPS nhận → EA nhận / → EA vào lệnh) vào đúng dòng giao của VPS đó. */
export function latStatements(env: Env, server: string, lat: LatItem[]): D1Stmt[] {
    return lat.map((x) =>
        env.DB.prepare('UPDATE deliveries SET ea_ms = COALESCE(?, ea_ms), fill_ms = COALESCE(?, fill_ms) WHERE sid = ? AND server = ?').bind(x.ea, x.fill, x.wid, server),
    )
}

/** Ghi báo cáo độ trễ VPS gửi kèm (ngoài đường đẩy, ví dụ /api/ack). Lỗi thì bỏ qua: số đo không được làm hỏng việc giao tín hiệu. */
export async function saveLat(env: Env, server: string, lat: LatItem[]): Promise<void> {
    if (lat.length === 0) return
    try {
        await runBatch(env, latStatements(env, server, lat))
    } catch {
        /* D1 chưa áp 0009 hoặc lỗi tạm: bỏ số đo */
    }
}

/**
 * Đẩy một tín hiệu về một Server; 2xx thì đánh dấu đã nhận. Lỗi mạng/timeout/5xx/404/429 thì thử lại theo `retryMs` trong giới hạn
 * PUSH_BUDGET_MS; lỗi vĩnh viễn (401/403...) thì dừng ngay. Lỗi nào cũng nuốt: hết lượt thử mà chưa tới thì tín hiệu vẫn nằm trong hàng đợi
 * để Cron nền đẩy lại hoặc Server kéo bù. Chữ ký được ký lại cho mỗi lần thử (ts mới) để không bị Server từ chối vì lệch giờ.
 * Kết quả (số lần, mã HTTP, lỗi, lệch giờ) được ghi lại để hiện trên trang quản lý.
 *
 * VPS bản mới trả `{now_ms, lat}`: `now_ms` để ước lượng lệch giờ (không tốn request nào thêm), `lat` là số đo EA của các tín hiệu trước.
 */
export async function push(env: Env, server: string, id: number, created: number, raw: string, now: number, fetchFn: typeof fetch, retryMs: readonly number[] = PUSH_RETRY_MS, opts: PushOpts = {}): Promise<PushDiag | null> {
    if (!env.SYNC_KEY) return null
    const started = Date.now()
    const origin = opts.origin !== undefined ? originOf(env, server, opts.origin) : await serverOrigin(env, server)
    if (!origin) {
        const d: PushDiag = { at: now, ok: false, tries: 0, status: null, error: 'no_url', ms: 0 }
        await saveDiag(env, server, d)
        return d
    }
    const key = await serverKey(env, server)
    let tries = 0
    let status: number | null = null
    let error: string | null = null
    let ok = false
    let skew: number | null = null
    let lat: LatItem[] = []
    let atMs = 0
    for (const wait of retryMs) {
        const spent = Date.now() - started
        if (wait > 0) {
            if (spent + wait >= PUSH_BUDGET_MS) break
            await new Promise((r) => setTimeout(r, wait))
        }
        const left = PUSH_BUDGET_MS - (Date.now() - started)
        if (tries > 0 && left < 1000) break
        const ts = now + Math.floor((Date.now() - started) / 1000)
        const body = JSON.stringify({ wid: id, age: Math.max(0, ts - created), raw, ...(opts.recvMs ? { wt: opts.recvMs } : {}) })
        tries++
        try {
            const sentMs = Date.now()
            const res = await fetchFn(`${origin}/api/ingest`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    'x-ocean-ts': String(ts),
                    'x-ocean-sig': await signBody(key, ts, body),
                },
                body,
                signal: AbortSignal.timeout(Math.min(PUSH_TIMEOUT_MS, Math.max(1000, left))),
            })
            status = res.status
            if (res.ok) {
                atMs = Date.now()
                ok = true
                error = null
                // Phản hồi nhỏ (VPS bản cũ: {ok, duplicate}). Đọc lỗi thì bỏ qua: tín hiệu đã tới nơi.
                try {
                    const j = JSON.parse((await res.text()).slice(0, 16 * 1024)) as { now_ms?: unknown; lat?: unknown }
                    skew = estimateSkew(sentMs, atMs, j.now_ms)
                    lat = sanitizeLatItems(j.lat)
                } catch {
                    /* VPS bản cũ hoặc thân hỏng */
                }
                break
            }
            // Server trả mã lỗi dạng {"error":"bad_time"}: giữ lại để trang quản lý nói đúng nguyên nhân (lệch giờ, sai khóa...).
            error = `http_${res.status}`
            try {
                const j = JSON.parse((await res.text()).slice(0, 400)) as { error?: unknown }
                if (typeof j.error === 'string' && /^[a-z_]{2,40}$/.test(j.error)) error = j.error
            } catch {
                /* không phải JSON: giữ mã HTTP */
            }
            if (permanent(res.status)) break
        } catch (e) {
            status = null
            error = (e as Error)?.name === 'TimeoutError' ? 'timeout' : 'network'
        }
    }
    const diag: PushDiag = { at: now, ok, tries, status, error, ms: Date.now() - started, ...(skew !== null ? { skew_ms: skew, skew_at: now } : {}) }
    if (ok) await markPushed(env, server, id, atMs, diag, lat)
    else await saveDiag(env, server, diag)
    logEvent({ ev: 'push', sid: id, server, ok, tries, ms: diag.ms, ...(opts.recvMs && ok ? { since_recv_ms: atMs - opts.recvMs } : {}), ...(skew !== null ? { skew_ms: skew } : {}), ...(error ? { error } : {}) })
    return diag
}

/** Một dòng log JSON (Cloudflare Observability đọc được). Im lặng khi chạy test. */
export function logEvent(o: Record<string, unknown>): void {
    const g = globalThis as { process?: { env?: Record<string, string | undefined> } }
    if (g.process?.env?.VITEST) return
    try {
        console.log(JSON.stringify(o))
    } catch {
        /* không bao giờ làm hỏng việc giao vì log */
    }
}

/**
 * Worker chủ động: quét các tín hiệu CHƯA giao cho VPS nào và đẩy lại, không đợi VPS kéo bù (chu kỳ 300 giây). Chạy từ Cron Trigger mỗi phút.
 * Chỉ xét ~50 tín hiệu mới nhất (tra theo khóa chính nên rẻ), còn trẻ hơn FLUSH_WINDOW_SEC và đã nằm hàng đợi quá FLUSH_MIN_AGE_SEC.
 * Trả về số tín hiệu đã giao được.
 */
export async function flushPending(env: Env, fetchFn: typeof fetch, now: number, retryMs: readonly number[] = FLUSH_RETRY_MS): Promise<number> {
    if (!env.SYNC_KEY) return 0
    const rows = (
        await env.DB.prepare(
            'SELECT d.sid AS sid, d.server AS server, s.created AS created, s.raw AS raw FROM deliveries d JOIN signals s ON s.id = d.sid ' +
                'WHERE s.id > (SELECT COALESCE(MAX(id), 0) - 50 FROM signals) AND d.pushed = 0 AND s.created >= ? AND s.created <= ? ORDER BY s.id ASC LIMIT ?',
        )
            .bind(now - FLUSH_WINDOW_SEC, now - FLUSH_MIN_AGE_SEC, FLUSH_MAX)
            .all<{ sid: number; server: string; created: number; raw: string }>()
    ).results
    const done = await Promise.all(rows.map((r) => push(env, r.server, r.sid, r.created, r.raw, now, fetchFn, retryMs)))
    return done.filter((d) => d?.ok).length
}

/** Kết quả một lần đẩy công tắc bật/tắt xuống VPS. */
export type SwitchPush = { ok: boolean; status: number | null; error: string | null }
/** Đẩy công tắc là thao tác người dùng đang chờ trên màn hình: chờ tối đa chừng này (ms), không thử lại (VPS sẽ kéo bù nếu hụt). */
export const SWITCH_TIMEOUT_MS = 4000

/**
 * Đẩy một lệnh xuống VPS (`POST <tunnel><path>`, ký HMAC như `/api/ingest`). Một lần, không thử lại:
 * hụt thì trạng thái vẫn nằm ở D1 (`rev > applied_rev`) và VPS nhận được ở lần kéo kế tiếp (Worker gợi ý kéo dày trong lúc đó).
 */
async function pushItem(env: Env, server: string, path: '/api/switch' | '/api/params', item: unknown, now: number, fetchFn: typeof fetch): Promise<SwitchPush> {
    if (!env.SYNC_KEY) return { ok: false, status: null, error: 'sync_disabled' }
    const origin = await serverOrigin(env, server)
    if (!origin) return { ok: false, status: null, error: 'no_url' }
    const key = await serverKey(env, server)
    const body = JSON.stringify(item)
    try {
        const res = await fetchFn(`${origin}${path}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-ocean-ts': String(now), 'x-ocean-sig': await signBody(key, now, body) },
            body,
            signal: AbortSignal.timeout(SWITCH_TIMEOUT_MS),
        })
        if (res.ok) {
            await res.body?.cancel()
            return { ok: true, status: res.status, error: null }
        }
        let error = `http_${res.status}`
        try {
            const j = JSON.parse((await res.text()).slice(0, 400)) as { error?: unknown }
            if (typeof j.error === 'string' && /^[a-z_]{2,40}$/.test(j.error)) error = j.error
        } catch {
            /* không phải JSON: giữ mã HTTP */
        }
        return { ok: false, status: res.status, error }
    } catch (e) {
        return { ok: false, status: null, error: (e as Error)?.name === 'TimeoutError' ? 'timeout' : 'network' }
    }
}

/** Đẩy một lệnh bật/tắt tài khoản MT xuống VPS (`/api/switch`). */
export const pushSwitch = (env: Env, server: string, item: SwitchItem, now: number, fetchFn: typeof fetch): Promise<SwitchPush> => pushItem(env, server, '/api/switch', item, now, fetchFn)

/** Đẩy bộ input EA ghi đè của một tài khoản MT xuống VPS (`/api/params`). */
export const pushParams = (env: Env, server: string, item: ParamsItem, now: number, fetchFn: typeof fetch): Promise<SwitchPush> => pushItem(env, server, '/api/params', item, now, fetchFn)

export type ProbeSample = { ms: number | null; status: number | null; error: string | null }
export type ProbeResult = {
    ok: boolean
    /** Lỗi chung khi không đo được (no_url, locked...). */
    error: string | null
    origin: string | null
    /** true = đã kiểm cả chữ ký HMAC qua /api/ping; false = VPS bản cũ chưa có /api/ping nên chỉ gọi /api/health (chưa kiểm khóa/giờ). */
    verified: boolean
    samples: ProbeSample[]
    sent: number
    received: number
    min: number | null
    avg: number | null
    max: number | null
    /** Lần đo đầu (thường chậm hơn: bắt tay TLS, tunnel nguội). */
    first: number | null
    /** Giờ VPS trừ giờ Worker (giây). Lệch hơn ~300 giây là Server từ chối chữ ký (bad_time) và tín hiệu không đẩy được. */
    skew: number | null
}

export const PROBE_SAMPLES = 5
export const PROBE_TIMEOUT_MS = 6000

/**
 * Đo độ trễ Worker → VPS bằng chính đường đẩy thật: gọi `POST <tunnel>/api/ping` có ký HMAC như `/api/ingest` nhưng không tạo tín hiệu.
 * Đo tuần tự PROBE_SAMPLES lần; kèm giờ VPS để phát hiện lệch giờ. VPS bản cũ (chưa có /api/ping, trả 404) thì tạm đo `/api/health`.
 */
export async function probeServer(env: Env, id: string, now: number, fetchFn: typeof fetch, samples = PROBE_SAMPLES): Promise<ProbeResult> {
    const base: ProbeResult = { ok: false, error: null, origin: null, verified: true, samples: [], sent: 0, received: 0, min: null, avg: null, max: null, first: null, skew: null }
    const origin = await serverOrigin(env, id)
    if (!origin) return { ...base, error: 'no_url' }
    if (!env.SYNC_KEY) return { ...base, origin, error: 'sync_disabled' }
    const key = await serverKey(env, id)
    const started = Date.now()
    let legacy = false
    const skews: number[] = []
    const out: ProbeSample[] = []
    for (let i = 0; i < samples; i++) {
        const ts = now + Math.floor((Date.now() - started) / 1000)
        const t0 = Date.now()
        let sample: ProbeSample
        try {
            let res: Response
            if (legacy) {
                res = await fetchFn(`${origin}/api/health`, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) })
            } else {
                const body = JSON.stringify({ probe: i + 1 })
                res = await fetchFn(`${origin}/api/ping`, {
                    method: 'POST',
                    headers: { 'content-type': 'application/json', 'x-ocean-ts': String(ts), 'x-ocean-sig': await signBody(key, ts, body) },
                    body,
                    signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
                })
            }
            let text = ''
            try {
                text = await res.text()
            } catch {
                /* thân phản hồi không đọc được vẫn tính độ trễ */
            }
            const ms = Date.now() - t0
            if (res.status === 404 && !legacy) {
                // VPS bản cũ: không có /api/ping. Đo lại lần này bằng /api/health.
                legacy = true
                i--
                continue
            }
            if (res.ok) {
                sample = { ms, status: res.status, error: null }
                if (!legacy) {
                    try {
                        const j = JSON.parse(text) as { now?: unknown }
                        if (typeof j.now === 'number') skews.push(j.now - ts)
                    } catch {
                        /* không có giờ thì bỏ qua */
                    }
                }
            } else {
                let code = `http_${res.status}`
                try {
                    const j = JSON.parse(text) as { error?: unknown }
                    if (typeof j.error === 'string') code = j.error
                } catch {
                    /* giữ mã HTTP */
                }
                sample = { ms, status: res.status, error: code }
            }
        } catch (e) {
            sample = { ms: null, status: null, error: (e as Error)?.name === 'TimeoutError' ? 'timeout' : 'network' }
        }
        out.push(sample)
        // Hai lần liền không có phản hồi: dừng sớm, đo tiếp chỉ tốn thời gian.
        if (out.length === 2 && out.every((x) => x.ms === null || x.error !== null)) break
        // Lỗi vĩnh viễn (sai khóa, lệch giờ): các lần sau cũng y hệt.
        if (sample.status !== null && sample.error !== null && permanent(sample.status)) break
    }
    const okMs = out.filter((x) => x.error === null && x.ms !== null).map((x) => x.ms as number)
    const sorted = [...skews].sort((a, b) => a - b)
    return {
        ok: okMs.length > 0,
        error: null,
        origin,
        verified: !legacy,
        samples: out,
        sent: out.length,
        received: okMs.length,
        min: okMs.length ? Math.min(...okMs) : null,
        avg: okMs.length ? Math.round(okMs.reduce((a, b) => a + b, 0) / okMs.length) : null,
        max: okMs.length ? Math.max(...okMs) : null,
        first: out[0]?.error === null ? (out[0].ms ?? null) : null,
        skew: sorted.length ? (sorted[Math.floor(sorted.length / 2)] ?? null) : null,
    }
}

/**
 * Lưu tín hiệu + chia cho các VPS trong MỘT lượt D1 (batch = transaction: INSERT signals, INSERT deliveries cho mọi đích bằng json_each,
 * cập nhật lượt dùng Webhook). Ngay sau đó bắt đầu đẩy về VPS; phần Telegram (lập lượt giao, dự phòng nhanh) chạy song song trong
 * waitUntil nên không còn chặn đường tới EA, cũng không làm TradingView phải chờ. Trả về id tín hiệu (null nếu D1 không lưu được).
 *
 * Bảo đảm không mất/không trùng vẫn như cũ: tín hiệu nằm trong D1 trước khi trả 200; đẩy hụt thì Cron + kéo bù lo; VPS khử trùng theo wid.
 * Telegram: VPS có thể giữ chỗ TRƯỚC khi lượt giao kịp ghi; khi đó claimForVps tự lập lượt cho tín hiệu đó (telegram-push.ts).
 */
export async function storeAndDeliver(
    env: Env,
    ctx: Ctx,
    fetchFn: typeof fetch,
    a: {
        raw: string
        owner: number | null
        hook: number | null
        targets: (string | Target)[]
        now: number
        /** ms Unix lúc Worker nhận webhook (mặc định: bây giờ). */
        recvMs?: number
        /** true = tăng lượt dùng của Webhook trong cùng lô (webhook thật; nút "Gửi thử" thì không). */
        touchHook?: boolean
        retryMs?: readonly number[]
        tg?: TgResolver
        tgWaitMs?: number
    },
): Promise<number | null> {
    const recvMs = a.recvMs ?? Date.now()
    const list: Target[] = a.targets.map((t) => (typeof t === 'string' ? { id: t } : t))
    const ids = list.map((t) => t.id)
    const id = await storeSignal(env, a, recvMs, ids)
    if (id === null) return null
    const storedMs = Date.now()
    for (const t of list) ctx.waitUntil(push(env, t.id, id, a.now, a.raw, a.now, fetchFn, a.retryMs, { origin: t.url, recvMs }))
    // Telegram: lập lượt giao rồi dự phòng nhanh (VPS không giữ chỗ trong TG_FAST_GRACE_SEC giây thì Worker tự gửi; còn sót thì Cron mỗi phút lo).
    // Lỗi ở đây không được làm hỏng việc giao cho EA.
    const r = a.tg ?? defaultTgResolver
    ctx.waitUntil(
        (async () => {
            let planned = 0
            try {
                planned = await planTelegram(env, r, id, a.raw, ids, a.now)
            } catch {
                planned = 0
            }
            if (planned > 0 && (a.tgWaitMs ?? 0) >= 0) await fastFailover(env, r, fetchFn, id, a.now, a.tgWaitMs)
        })(),
    )
    logEvent({ ev: 'stored', sid: id, servers: ids.length, store_ms: storedMs - recvMs })
    return id
}

async function storeSignal(env: Env, a: { raw: string; owner: number | null; hook: number | null; now: number; touchHook?: boolean }, recvMs: number, ids: string[]): Promise<number | null> {
    const build = (withMs: boolean): D1Stmt[] => [
        withMs
            ? env.DB.prepare('INSERT INTO signals (created, raw, owner, hook, recv_ms) VALUES (?, ?, ?, ?, ?) RETURNING id').bind(a.now, a.raw, a.owner, a.hook, recvMs)
            : env.DB.prepare('INSERT INTO signals (created, raw, owner, hook) VALUES (?, ?, ?, ?) RETURNING id').bind(a.now, a.raw, a.owner, a.hook),
        // Trong transaction của batch không có ghi nào chen vào (D1 một luồng ghi, AUTOINCREMENT tăng dần) nên MAX(id) chính là dòng vừa thêm.
        ...(ids.length > 0 ? [env.DB.prepare('INSERT OR IGNORE INTO deliveries (sid, server, pushed) SELECT (SELECT MAX(id) FROM signals), j.value, 0 FROM json_each(?) j').bind(JSON.stringify(ids))] : []),
        ...(a.touchHook && a.hook !== null ? [env.DB.prepare('UPDATE hooks SET last_used = ?, hits = hits + 1 WHERE id = ?').bind(a.now, a.hook)] : []),
    ]
    let res: { results: { id?: number }[] }[]
    try {
        res = await runBatch<{ id?: number }>(env, build(true))
    } catch (e) {
        if (!notMigrated(e)) throw e
        // D1 chưa áp 0009 (chưa có signals.recv_ms): lưu như cũ, không mất webhook.
        res = await runBatch<{ id?: number }>(env, build(false))
    }
    const id = res[0]?.results[0]?.id
    return typeof id === 'number' ? id : null
}

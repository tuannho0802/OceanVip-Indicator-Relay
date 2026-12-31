import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { type Logger, nullLogger } from '../server/log'
import { DEFAULT_GW_PORT, MAX_PORT, MIN_GW_PORT, isGwPort } from '../shared/defaults'
import { safeEqual, signSignal } from '../shared/hmac'
import { parseCfgLine } from '../shared/makeup'
import { validateParamsLine } from '../shared/params'
import { tfAllowed } from '../shared/tfs'

export type GatewayConfig = {
  port: number
  serverUrl: string
  /** Khóa EA (OCEAN_EA_KEY, trùng Server): chứng minh với Server, và kiểm chữ ký từng tín hiệu nhận về. */
  key: string
  /** Khung giờ được phép (rỗng = tất cả). Khung khác được ack `skipped_tf` và không đưa cho EA. */
  tfs: string[]
  /** XAUUSD=GOLD,... ánh xạ tên symbol của TradingView sang tên ở sàn. */
  symbolMap: Record<string, string>
  timeoutMs: number
}

export type CloudSignal = {
  id: number
  received_at: number
  kind: 'entry' | 'update'
  side: 'buy' | 'sell' | null
  symbol: string | null
  tf: string | null
  entry: number | null
  sl: number | null
  tp1: number | null
  tp2: number | null
  tp3: number | null
  tp: number | null
  status: string | null
  /** Chữ ký HMAC của Server (gắn với terminal). */
  sig?: string
}

type Ack = { id: number; result: string }
type FetchFn = typeof fetch

/** Ping nhẹ (/v1/poll) khi Server chưa báo được phiên bản (Server đời cũ hoặc đang mất liên lạc): hỏi Server tối đa 1 lần/giây/terminal. */
export const POLL_FALLBACK_MS = 1000
/** Mỗi yêu cầu chờ /api/gw/wait giữ tối đa chừng này (Server cũng tự chặn ở 25 giây). */
export const WAIT_HOLD_MS = 20_000
/** Terminal không hỏi quá chừng này thì xóa khỏi bảng "đã phục vụ tới phiên bản nào" (bảng không phình mãi). */
const SERVED_TTL_MS = 10 * 60_000

export function loadGatewayConfig(env: NodeJS.ProcessEnv = process.env): GatewayConfig {
  const map: Record<string, string> = {}
  for (const pair of (env.OCEAN_SYMBOL_MAP ?? '').split(',')) {
    const [a, b] = pair.split('=').map((x) => x?.trim())
    if (a && b) map[a.toUpperCase()] = b
  }
  const key = (env.OCEAN_EA_KEY ?? '').trim()
  if (key.length < 24) throw new Error('OCEAN_EA_KEY chưa đặt hoặc quá ngắn (phải trùng OCEAN_EA_KEY của Server)')
  const serverUrl = (env.OCEAN_SERVER_URL ?? '').replace(/\/+$/, '')
  if (!/^https?:\/\//.test(serverUrl)) throw new Error('OCEAN_SERVER_URL phải bắt đầu bằng http:// hoặc https://')
  const rawPort = (env.OCEAN_GW_PORT ?? '').trim()
  const port = rawPort === '' ? DEFAULT_GW_PORT : Number(rawPort)
  if (!isGwPort(port)) throw new Error(`OCEAN_GW_PORT phải là số nguyên từ ${MIN_GW_PORT} đến ${MAX_PORT} (đang là "${rawPort}")`)
  return {
    port,
    serverUrl,
    key,
    tfs: (env.OCEAN_TFS ?? '').split(',').map((x) => x.trim().toUpperCase()).filter(Boolean),
    symbolMap: map,
    timeoutMs: Number(env.OCEAN_GW_TIMEOUT_MS ?? 2500),
  }
}

/** EA gửi `khóa=giá trị` mỗi dòng (không dùng JSON để MQL5 khỏi phải tự viết bộ đọc JSON). */
export function parseKv(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of text.replace(/\r/g, '').split('\n')) {
    const i = line.indexOf('=')
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim()
  }
  return out
}

const nz = (s: string | undefined): number | undefined => {
  if (s === undefined || s === '') return undefined
  const n = Number(s)
  return Number.isFinite(n) ? n : undefined
}

/** Một lệnh đã đóng EA báo trong `dl=` (ảnh tổng kết lợi nhuận). Dòng hỏng bị bỏ. Tối đa 200 lệnh mỗi ping. */
/** `ea`: 1 = lệnh của EA (magic của EA = lệnh theo tín hiệu Indicator), 0 = lệnh tay / EA khác, null = EA không báo (trường thứ 10). */
export type GwDeal = { ticket: number; symbol: string; side: 'buy' | 'sell'; volume: number; open: number | null; close: number | null; open_time: number | null; close_time: number; profit: number; ea: number | null }
export function parseDeals(line: string): GwDeal[] {
  const out: GwDeal[] = []
  for (const part of line.split(';')) {
    if (out.length >= 200) break
    const f = part.split(',')
    if (f.length < 9) continue
    const [ticket, symbol, side, vol, open, close, ot, ct, profit, ea] = f.map((x) => x.trim()) as string[]
    const tk = Number(ticket)
    const cTime = Number(ct)
    const p = Number(profit)
    if (!Number.isSafeInteger(tk) || tk <= 0 || !Number.isInteger(cTime) || cTime <= 0 || !Number.isFinite(p)) continue
    if (side !== 'buy' && side !== 'sell') continue
    if (!symbol || symbol.length > 32) continue
    const oTime = Number(ot)
    out.push({ ticket: tk, symbol: symbol as string, side, volume: nz(vol) ?? 0, open: nz(open) ?? null, close: nz(close) ?? null, open_time: Number.isInteger(oTime) && oTime > 0 ? oTime : null, close_time: cTime, profit: p, ea: ea === '1' ? 1 : ea === '0' ? 0 : null })
  }
  return out
}

/**
 * Nến EA gửi về cho ảnh chart (`bars=` trong thân /v1/ping hoặc /v1/poll, EA MT5 0.10.0 / MT4 0.9.0):
 * `id|tfPhút|t,o,h,l,c;t,o,h,l,c;...` (nến cũ trước, t = giờ mở nến UTC giây) hoặc `id|err|mã`.
 */
export type GwBars =
  | { id: number; tf_min: number; items: [number, number, number, number, number][]; meta?: GwBarsMeta }
  | { id: number; error: string }
/**
 * Dòng `@,off,bnow,gmt,tick,sync` cuối `bars=` (EA MT5 0.11.0 / MT4 0.10.0): đo cùng lúc EA dựng câu trả lời, cho Server kiểm nến đúng giờ
 * (src/shared/chart.ts checkChartBars). Có 6 trường nên Gateway đời cũ bỏ qua như một dòng nến hỏng.
 */
export type GwBarsMeta = { off: number; bnow: number; gmt: number; tick: number; sync: boolean }
/** Tối đa số nến mỗi câu trả lời (EA tự chặn ở 1000; Server tự gộp nến sang khung của tín hiệu). */
export const MAX_BARS = 1000
/** Yêu cầu nến Server gửi kèm phản hồi /api/gw/ping: tối đa chừng này mỗi lần, mỗi yêu cầu 1..300 nến. */
export const MAX_BARS_REQ = 4
/** Câu trả lời nến chưa gửi được lên Server (Server lỗi/mất liên lạc) giữ để gửi lại tối đa chừng này. */
export const BARS_RETRY_MS = 30_000

/** Đọc `bars=` của EA. Sai dạng thì trả null (bỏ qua). Dòng nến hỏng (số lạ, h/l sai, giờ không tăng dần) bị bỏ. */
export function parseBars(raw: string | undefined): GwBars | null {
  if (raw === undefined) return null
  const parts = raw.trim().split('|')
  if (parts.length !== 3) return null
  const id = Number(parts[0])
  if (!/^\d{1,15}$/.test(parts[0] ?? '') || !Number.isSafeInteger(id) || id <= 0) return null
  if (parts[1] === 'err') {
    const code = (parts[2] ?? '').trim()
    return /^[a-z_]{1,24}$/.test(code) ? { id, error: code } : null
  }
  const tfMin = Number(parts[1])
  if (!/^\d{1,6}$/.test(parts[1] ?? '') || !Number.isInteger(tfMin) || tfMin <= 0 || tfMin > 43_200) return null
  const items: [number, number, number, number, number][] = []
  let lastT = 0
  let meta: GwBarsMeta | undefined
  for (const row of (parts[2] ?? '').split(';')) {
    if (row.trim() === '') continue
    if (row.trim().startsWith('@')) {
      const g = row.trim().split(',')
      const v = g.slice(1, 5).map((x) => Number(x))
      if (g.length === 6 && v.every((x) => Number.isSafeInteger(x) && Math.abs(x) < 1e11) && /^[01]$/.test(g[5] ?? ''))
        meta = { off: v[0] as number, bnow: v[1] as number, gmt: v[2] as number, tick: v[3] as number, sync: g[5] === '1' }
      continue
    }
    const f = row.split(',')
    if (f.length !== 5 || f.some((x) => x.trim() === '')) continue
    const [t, o, h, l, c] = f.map((x) => Number(x)) as [number, number, number, number, number]
    if (![t, o, h, l, c].every((x) => Number.isFinite(x))) continue
    if (!Number.isSafeInteger(t) || t <= 0 || t <= lastT) continue
    if (h < Math.max(o, c) || l > Math.min(o, c)) continue
    items.push([t, o, h, l, c])
    lastT = t
  }
  // Giữ phần MỚI NHẤT nếu EA gửi quá nhiều (nến cũ trước).
  const kept = items.length > MAX_BARS ? items.slice(-MAX_BARS) : items
  if (kept.length === 0) return { id, error: 'no_data' }
  return meta ? { id, tf_min: tfMin, items: kept, meta } : { id, tf_min: tfMin, items: kept }
}

/** Kiểm `bars_req` của Server: tối đa MAX_BARS_REQ mục hợp lệ (id nguyên > 0, n 1..300, symbol/tf ngắn, không rỗng). */
export function validBarsReq(v: unknown): { id: number; symbol: string; tf: string; n: number }[] {
  if (!Array.isArray(v)) return []
  const out: { id: number; symbol: string; tf: string; n: number }[] = []
  for (const r of v) {
    if (out.length >= MAX_BARS_REQ) break
    if (typeof r !== 'object' || r === null) continue
    const { id, symbol, tf, n } = r as Record<string, unknown>
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) continue
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > 300) continue
    if (typeof symbol !== 'string' || symbol.trim() === '' || symbol.length > 32) continue
    if (typeof tf !== 'string' || !/^[A-Za-z0-9]{1,8}$/.test(tf.trim())) continue
    out.push({ id, symbol: symbol.trim(), tf: tf.trim(), n })
  }
  return out
}

const clean = (s: string) => s.replace(/[|\n\r;,]/g, ' ').trim().slice(0, 40)
const fmt = (n: number | null) => (n === null ? '' : String(n))

/**
 * Lỗi mạng "bình thường" của một kết nối EA (0.2.4): EA (MT4/MT5 WebRequest) hết thời gian chờ và đóng kết nối giữa chừng,
 * IP Helper (chuyển cổng 80 cho MT4) cắt kết nối, ghi trả lời vào socket đã đóng. Chỉ hỏng MỘT yêu cầu, không được làm tắt Gateway.
 * Trước 0.2.4: EA đóng kết nối lúc Gateway đang đọc thân yêu cầu thì vòng `for await (req)` ném `Error: aborted`, lời hứa của hàm xử lý
 * bị từ chối mà không ai bắt, Node đổi thành uncaughtException và main.ts gọi process.exit(1): Gateway tắt hẳn, EA báo err=5203.
 */
const BENIGN_NET_CODES = new Set(['ECONNRESET', 'ECONNABORTED', 'EPIPE', 'ERR_STREAM_PREMATURE_CLOSE', 'ERR_STREAM_DESTROYED', 'ERR_STREAM_WRITE_AFTER_END', 'HPE_INVALID_EOF_STATE'])
export function isBenignNetError(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) return false
  const x = e as { code?: unknown; message?: unknown }
  if (typeof x.code === 'string' && BENIGN_NET_CODES.has(x.code)) return true
  return typeof x.message === 'string' && /^(aborted|socket hang up|read ECONNRESET|write EPIPE|Premature close)$/i.test(x.message)
}

/** Mô tả lỗi fetch kèm nguyên nhân thật (`fetch failed` của Node không nói gì): ví dụ `fetch failed (ECONNREFUSED)`. */
export function fetchErrorText(e: unknown): string {
  const err = e as { message?: unknown; cause?: { code?: unknown; message?: unknown } }
  const msg = String(err?.message ?? e)
  const c = err?.cause
  const why = c ? (typeof c.code === 'string' ? c.code : typeof c.message === 'string' ? c.message : '') : ''
  return why && !msg.includes(why) ? `${msg} (${why.slice(0, 80)})` : msg
}

export class Gateway {
  /** Ack chưa gửi được lên Server (mất mạng) hoặc tự sinh do lọc khung giờ. */
  private pendingAcks = new Map<string, Ack[]>()
  lastServerOk = 0
  lastError = ''
  /** Cấu hình người dùng đặt trên trang Cài đặt của Server (đến kèm mỗi lần ping); null = dùng cấu hình của Gateway (gateway.env). */
  private liveTfs: string[] | null = null
  private liveMap: Record<string, string> | null = null

  /** Khung giờ và ánh xạ symbol đang có hiệu lực. */
  get tfs(): string[] {
    return this.liveTfs ?? this.cfg.tfs
  }
  get symbolMap(): Record<string, string> {
    return this.liveMap ?? this.cfg.symbolMap
  }

  /**
   * EA hỏi nhanh: phiên bản "có gì mới" Server báo qua /api/gw/wait. null = chưa biết (chưa chờ được lần nào, Server đời cũ
   * hoặc đang mất liên lạc): ping nhẹ khi đó hỏi Server theo nhịp POLL_FALLBACK_MS.
   */
  version: string | null = null
  /** 'on' = Server hỗ trợ /api/gw/wait; 'off' = Server đời cũ (404); 'unknown' = chưa biết / đang lỗi. */
  waitMode: 'unknown' | 'on' | 'off' = 'unknown'
  /** Từng terminal: phiên bản Server lúc Gateway hỏi Server thay nó lần gần nhất, lúc hỏi (ms) và lúc EA hỏi Gateway gần nhất (ms). */
  private served = new Map<string, { v: string | null; at: number; seen: number }>()
  /**
   * Từng terminal: EA có hiểu dòng `C|` (yêu cầu nến) không, theo `cap=` của ping đầy đủ gần nhất (/v1/poll không mang).
   * Không dựa vào số phiên bản: MT4 0.9.0 (mới, hiểu `C|`) trùng số với MT5 0.9.0 (cũ). EA cũ gặp `C|` sẽ ack nhầm id
   * yêu cầu nến như id tín hiệu ("received"), nên chỉ gửi `C|` cho terminal đã báo `cap=bars`.
   */
  private barsCap = new Map<string, { ok: boolean; seen: number }>()
  /** Câu trả lời nến chưa gửi được lên Server: gửi lại ở yêu cầu kế tiếp của terminal (như ack), tối đa BARS_RETRY_MS. */
  private pendingBars = new Map<string, { bars: GwBars; at: number }>()
  /** Đếm để hiện trên /v1/status: ping nhẹ trả từ bộ nhớ và ping nhẹ phải hỏi Server. */
  pollStats = { cached: 0, forwarded: 0 }
  /**
   * 0.2.4: kết nối EA bị đóng giữa chừng (bỏ qua, Gateway chạy tiếp) và lỗi khác trong hàm xử lý (trả 500, chạy tiếp).
   * Hiện trên /v1/status để mục Chẩn đoán thấy EA hay bỏ dở (thường do Server trả chậm hơn timeout WebRequest của EA).
   */
  netStats = { aborted: 0, handlerErrors: 0, lastAbortAt: 0 }
  /** Lúc tiến trình Gateway bắt đầu (giây) và lần chạy thứ mấy trong vòng giám sát run-gateway.cmd (1 = lần đầu). */
  startedAt = Math.floor(Date.now() / 1000)
  run = Math.max(1, Number(process.env.OCEAN_GW_RUN ?? '1') || 1)
  /** Mã thoát lần chạy trước (vòng giám sát truyền vào), null = lần đầu / không biết. */
  lastExit: number | null = /^-?\d{1,10}$/.test(process.env.OCEAN_GW_LAST_EXIT ?? '') ? Number(process.env.OCEAN_GW_LAST_EXIT) : null
  /** Ghi log "ping lỗi" thưa lại: Server tắt thì EA hỏi 4 lần/giây, không ghi 4 dòng/giây. */
  private pingErrLog = { msg: '', at: 0, dup: 0 }
  private watching = false
  private watchAbort: AbortController | null = null

  /** Máy chủ HTTP cục bộ cho EA (đổi cổng thì dựng cái mới rồi đóng cái cũ). */
  private srv: Server | null = null
  /** Cổng đang nghe thật sự (0 = chưa nghe được cổng nào). */
  listeningPort = 0
  /** Cổng muốn nghe: lúc đầu theo gateway.env, về sau theo Server (trang Cài đặt). */
  wantPort: number
  /** Lý do chưa nghe được `wantPort` (ví dụ cổng đang bị chương trình khác chiếm); '' = không lỗi. */
  portError = ''

  constructor(
    readonly cfg: GatewayConfig,
    private readonly fetchFn: FetchFn = fetch,
    private readonly clock: () => number = () => Math.floor(Date.now() / 1000),
    private readonly log: Logger = nullLogger,
    /** Đồng hồ mili giây (test thay được) cho nhịp ping nhẹ. */
    private readonly msClock: () => number = Date.now,
  ) {
    this.wantPort = cfg.port
  }

  /**
   * Cất ack để gửi ở ping sau, GỘP với những gì đang chờ (theo đúng đối tượng, không nhân đôi). EA có thể ping chồng nhau
   * (Server chậm, hai biểu đồ cùng tài khoản): ghi đè sẽ làm mất ack `opened:3` của ping kia, Server tưởng chưa giao và giao lại.
   */
  private keepAcks(tid: string, list: Ack[]): void {
    const cur = this.pendingAcks.get(tid) ?? []
    const merged = [...cur, ...list.filter((a) => !cur.includes(a))]
    this.pendingAcks.set(tid, merged.slice(-200))
  }

  /** Bỏ các ack vừa gửi lên Server thành công; ack do ping khác cất vào trong lúc chờ thì giữ lại. */
  private dropAcks(tid: string, sent: Ack[]): void {
    const left = (this.pendingAcks.get(tid) ?? []).filter((a) => !sent.includes(a))
    if (left.length > 0) this.pendingAcks.set(tid, left)
    else this.pendingAcks.delete(tid)
  }


  /** Đọc login/server/tid của EA (dùng chung cho ping đầy đủ và ping nhẹ). null = ping sai dạng. */
  private ident(kv: Record<string, string>): { login: string; server: string; tid: string } | null {
    const login = kv.login ?? ''
    const server = kv.server ?? ''
    const tid = (kv.tid || `${login}@${server}`).replace(/[^A-Za-z0-9._:@-]/g, '_').slice(0, 64)
    if (!login || tid.length < 3) return null
    return { login, server, tid }
  }

  /** Ack EA gửi kèm (`acks=12:opened:3,13:received`) cộng ack còn treo của terminal này. */
  private collectAcks(tid: string, raw: string | undefined): Ack[] {
    const acks = [...(this.pendingAcks.get(tid) ?? [])]
    for (const a of (raw ?? '').split(',')) {
      // Chỉ tách ở dấu ':' ĐẦU TIÊN: kết quả của EA có thể chứa thêm ':' (opened:3, failed:10031, partial:2/3_price_dev).
      const colon = a.indexOf(':')
      const n = Number(colon < 0 ? a : a.slice(0, colon))
      if (Number.isInteger(n) && n > 0) acks.push({ id: n, result: clean(colon < 0 ? 'ok' : a.slice(colon + 1)) || 'ok' })
    }
    return acks
  }

  /** Xử lý một ping của EA. Trả về nội dung text cho EA. */
  async handlePing(body: string): Promise<{ status: number; text: string }> {
    const kv = parseKv(body)
    const id = this.ident(kv)
    if (!id) return { status: 400, text: 'ERR bad_ping' }
    const { login, server, tid } = id
    const acks = this.collectAcks(tid, kv.acks)

    const positions = (kv.pos ?? '')
      .split(';')
      .filter(Boolean)
      .map((p) => {
        const [ticket, symbol, side, vol, open, sl, tp, profit] = p.split(',')
        return { ticket: Number(ticket), symbol, side, volume: nz(vol), open: nz(open), sl: nz(sl), tp: nz(tp), profit: nz(profit) }
      })

    // Lệnh chờ (gồm lệnh bù): ticket,symbol,type,vol,price,sl,tp,expires;...  (type: buylimit|buystop|selllimit|sellstop)
    const orders = (kv.ord ?? '')
      .split(';')
      .filter(Boolean)
      .map((p) => {
        const [ticket, symbol, type, vol, price, sl, tp, exp] = p.split(',')
        return { ticket: Number(ticket), symbol, type, volume: nz(vol), price: nz(price), sl: nz(sl), tp: nz(tp), expires: nz(exp) }
      })
    // Setup (input) của EA: EA chỉ gửi mỗi vài chục nhịp; ping không có `cfg` thì không gửi `setup` để Server giữ bản đã lưu.
    const setup = parseCfgLine(kv.cfg)
    // Lệnh đã đóng (EA MT5 0.9.0 / MT4 0.8.0, mỗi ~30 giây): ticket,symbol,side,vol,open,close,openUTC,closeUTC,profit,ea;...
    const deals = kv.dl !== undefined ? parseDeals(kv.dl) : undefined
    // EA MT5 0.10.0 / MT4 0.9.0 báo `cap=bars` (hiểu dòng C|): nhớ theo terminal vì /v1/poll không mang `cap`.
    const capBars = (kv.cap ?? '').split(',').map((x) => x.trim()).includes('bars')
    this.barsCap.set(tid, { ok: capBars, seen: this.msClock() })
    const bars = this.takeBars(tid, kv.bars)

    const r = await this.exchange(tid, login, acks, bars, {
      tid, login, server,
      balance: nz(kv.bal), equity: nz(kv.eq), margin: nz(kv.mg), free_margin: nz(kv.fm),
      ea_ver: kv.ver, positions, acks,
      // `ord=` luôn có trong ping của EA mới (rỗng = không có lệnh chờ); EA cũ không gửi thì để undefined.
      orders: kv.ord !== undefined ? orders : undefined,
      setup: setup ?? undefined,
      // Rev bộ input ghi đè từ xa mà EA đang áp (EA đời cũ không gửi `prev` thì Server không giao bộ ghi đè nào).
      prev: kv.prev !== undefined && /^\d{1,10}$/.test(kv.prev) ? Number(kv.prev) : undefined,
      // Cảnh báo sức khỏe: Algo Trading bật (1)/tắt (0) và terminal còn kết nối sàn. EA đời cũ không gửi thì để undefined.
      algo: kv.algo === '1' ? true : kv.algo === '0' ? false : undefined,
      conn: kv.conn === '1' ? true : kv.conn === '0' ? false : undefined,
      // Ảnh tổng kết lợi nhuận: tiền tệ tài khoản + lệnh đã đóng. EA đời cũ không gửi thì để undefined (Server giữ nguyên).
      currency: kv.cur !== undefined && /^[A-Za-z]{2,8}$/.test(kv.cur.trim()) ? kv.cur.trim() : undefined,
      deals,
      // Nến cho ảnh chart (trả lời dòng C|) và việc EA có hiểu C| không. EA đời cũ: bars vắng, bars_cap false.
      bars: bars ?? undefined,
      bars_cap: capBars,
      // 0.2.0: các khả năng EA báo (`cap=bars,mt4`): Server biết terminal là MT4 hay MT5 cho bảng "Terminal lấy nến".
      ea_caps: (kv.cap ?? '').split(',').map((x) => x.trim().toLowerCase()).filter((x) => /^[a-z0-9_]{1,16}$/.test(x)).slice(0, 8),
    })
    return { status: r.status, text: r.lines.join('\n') }
  }

  /**
   * Ping nhẹ của EA (/v1/poll, EA mới hỏi mỗi ~250 ms): chỉ có login/server/tid và ack. Không có gì mới (phiên bản Server
   * không đổi kể từ lần Gateway hỏi thay terminal này, không có ack) thì trả `OK` + `F|0` ngay từ bộ nhớ, không gọi Server.
   * Có gì mới thì hỏi Server như ping đầy đủ nhưng KHÔNG gửi vị thế/lệnh chờ/số dư/setup (Server giữ bản đã lưu) và trả
   * `OK` + `F|1` + các dòng tín hiệu như /v1/ping. Dòng `F|..` chỉ có 2 trường nên bộ đọc dòng của EA bỏ qua.
   */
  async handlePoll(body: string): Promise<{ status: number; text: string }> {
    const kv = parseKv(body)
    const id = this.ident(kv)
    if (!id) return { status: 400, text: 'ERR bad_ping' }
    const { login, server, tid } = id
    const nowMs = this.msClock()
    const acks = this.collectAcks(tid, kv.acks)
    const bars = this.takeBars(tid, kv.bars)
    const last = this.served.get(tid)
    const fresh =
      last === undefined ||
      acks.length > 0 ||
      bars !== null ||
      (this.version === null ? nowMs - last.at >= POLL_FALLBACK_MS : last.v !== this.version)
    if (!fresh) {
      this.pollStats.cached++
      last.seen = nowMs
      return { status: 200, text: 'OK\nF|0' }
    }
    this.pollStats.forwarded++
    const r = await this.exchange(tid, login, acks, bars, { tid, login, server, acks, lite: true, ...(bars ? { bars } : {}) })
    if (r.status !== 200) return { status: r.status, text: r.lines.join('\n') }
    return { status: 200, text: ['OK', 'F|1', ...r.lines.slice(1)].join('\n') }
  }

  /**
   * Gửi một ping (đầy đủ hoặc nhẹ) lên Server thay EA và dựng các dòng trả lời cho EA. Ghi nhớ phiên bản Server đã phục vụ
   * cho terminal (để ping nhẹ sau biết còn gì mới không).
   */
  private async exchange(tid: string, login: string, acks: Ack[], bars: GwBars | null, payload: Record<string, unknown>): Promise<{ status: number; lines: string[] }> {
    // Phiên bản TRƯỚC khi hỏi: tín hiệu đến trong lúc đang hỏi sẽ làm phiên bản đổi và ping nhẹ kế tiếp hỏi lại.
    const vBefore = this.version
    const startMs = this.msClock()
    let res: Response
    try {
      res = await this.fetchFn(`${this.cfg.serverUrl}/api/gw/ping`, {
        method: 'POST',
        headers: { authorization: `Bearer ${this.cfg.key}`, 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(this.cfg.timeoutMs),
      })
    } catch (e) {
      this.lastError = `server: ${fetchErrorText(e)}`
      this.warnPingError(this.lastError)
      this.keepAcks(tid, acks)
      this.keepBars(tid, bars)
      return { status: 502, lines: ['ERR server_unreachable'] }
    }
    if (!res.ok) {
      this.lastError = `server HTTP ${res.status}`
      this.log.warn(
        `ping bị Server từ chối: HTTP ${res.status}` +
          (res.status === 401 ? ' (OCEAN_EA_KEY không khớp Server?)' : res.status === 403 ? ` (tài khoản MT5 ${login} không nằm trong danh sách tài khoản của Server: thêm ở trang Cài đặt http://127.0.0.1:8090/#setup)` : ''),
      )
      this.keepAcks(tid, acks)
      this.keepBars(tid, bars)
      return { status: 502, lines: [`ERR server_${res.status}`] }
    }
    // Chỉ bỏ những ack vừa gửi được; ack do ping khác cất vào trong lúc chờ phản hồi thì giữ lại cho lần sau.
    this.dropAcks(tid, acks)
    this.dropBars(tid, bars)
    this.lastServerOk = this.clock()
    this.lastError = ''

    const data = (await res.json()) as { now: number; signals: CloudSignal[]; remote?: boolean; params?: unknown; config?: { tfs?: unknown; symbolMap?: unknown }; bars_req?: unknown }
    this.applyLiveConfig(data.config)
    const lines = ['OK']
    // Dòng `R|0` = tài khoản này đang bị TẮT từ xa (EA mới hiện trạng thái trên biểu đồ). Chỉ có 2 trường nên EA cũ bỏ qua, không lỗi.
    if (data.remote === false) lines.push('R|0')
    // Dòng `P|rev=N;InpX=giá trị;...` = bộ input ghi đè từ xa. Chỉ có 2 trường nên EA cũ bỏ qua. Kiểm lại định dạng/khóa/khoảng giá trị
    // trước khi chuyển cho EA (không tin Server tuyệt đối: dòng lạ bị bỏ).
    if (typeof data.params === 'string') {
      const pl = validateParamsLine(data.params)
      if (pl) lines.push(pl)
      else this.log.warn('bỏ bộ input từ xa: sai định dạng')
    }
    const skipped: Ack[] = []
    let delivered = 0
    for (const s of Array.isArray(data.signals) ? data.signals : []) {
      // Chỉ nhận tín hiệu do chính Server của bạn ký (cùng khóa EA, gắn với terminal): bị sửa/giả/phát lại thì bỏ.
      const want = await signSignal(this.cfg.key, tid, s)
      if (typeof s.sig !== 'string' || !safeEqual(s.sig, want)) {
        this.log.warn(`bỏ tín hiệu #${s.id}: chữ ký sai`)
        skipped.push({ id: s.id, result: 'bad_sig' })
        continue
      }
      const tf = (s.tf ?? '').toUpperCase()
      // So khớp theo tên chuẩn hóa (0.2.3): ô khung chung ghi M3 thì tín hiệu khung "3" (kiểu {{interval}} TradingView) cũng khớp.
      if (!tfAllowed(this.tfs, tf)) {
        skipped.push({ id: s.id, result: 'skipped_tf' })
        continue
      }
      const sym = this.symbolMap[(s.symbol ?? '').toUpperCase()] ?? s.symbol ?? ''
      const age = Math.max(0, data.now - s.received_at)
      delivered++
      if (s.kind === 'entry') {
        lines.push(['S', s.id, s.side, clean(sym), tf, fmt(s.entry), fmt(s.sl), fmt(s.tp1), fmt(s.tp2), fmt(s.tp3), age].join('|'))
      } else {
        lines.push(['U', s.id, s.side ?? '', clean(s.status ?? ''), clean(sym), tf, fmt(s.entry), fmt(s.sl), fmt(s.tp), age].join('|'))
      }
    }
    // Yêu cầu nến cho ảnh chart: `C|id|SYMBOL|TF|N` (symbol ánh xạ như dòng S|). Chỉ gửi cho EA đã báo `cap=bars`:
    // EA đời cũ đọc dòng 5 trường có id ở trường 2 như tín hiệu và ack nhầm "received" cho id đó.
    let barsLines = 0
    if (this.barsCap.get(tid)?.ok === true) {
      for (const q of validBarsReq(data.bars_req)) {
        const sym = clean(this.symbolMap[q.symbol.toUpperCase()] ?? q.symbol)
        if (!sym) continue
        lines.push(['C', q.id, sym, q.tf.toUpperCase(), q.n].join('|'))
        barsLines++
      }
    }
    // Ack do lọc sẽ lên Server ở ping kế tiếp (nhờ vậy tín hiệu bị bỏ cũng hiện trên giao diện).
    // GỘP với ack đang chờ (không ghi đè): một ping khác của cùng terminal có thể vừa hụt và đã cất ack của EA vào đây.
    if (skipped.length > 0) this.keepAcks(tid, skipped)
    // Có giao tín hiệu cho EA thì KHÔNG coi là "đã phục vụ tới phiên bản này": nếu câu trả lời không tới được EA (EA hết
    // timeout), ping nhẹ kế tiếp vẫn hỏi lại Server và Server giao lại (chưa có ack). EA lọc trùng theo id nên không mở lệnh hai lần.
    const prev = this.served.get(tid)
    // Dòng C| cũng vậy: câu trả lời lạc thì lần hỏi sau Server hỏi nến lại.
    this.served.set(tid, { v: delivered > 0 || barsLines > 0 ? (prev?.v ?? null) : vBefore, at: startMs, seen: startMs })
    this.pruneServed(startMs)
    return { status: 200, lines }
  }

  /** Cùng một lỗi trong 10 giây: gộp, ghi một dòng kèm số lần lặp ở lần ghi kế tiếp. */
  private warnPingError(msg: string): void {
    const now = this.msClock()
    const p = this.pingErrLog
    if (msg === p.msg && now - p.at < 10_000) {
      p.dup++
      return
    }
    this.log.warn(`ping lỗi: ${msg}${p.dup > 0 ? ` (lỗi trước lặp thêm ${p.dup} lần)` : ''}`)
    this.pingErrLog = { msg, at: now, dup: 0 }
  }

  private pruneServed(nowMs: number): void {
    if (this.barsCap.size >= 256) for (const [k, v] of this.barsCap) if (nowMs - v.seen > SERVED_TTL_MS) this.barsCap.delete(k)
    if (this.served.size < 256) return
    for (const [k, v] of this.served) if (nowMs - v.seen > SERVED_TTL_MS) this.served.delete(k)
  }

  /**
   * Nến cần gửi lên Server ở yêu cầu này: nến EA vừa gửi (mới nhất thắng), không có thì nến còn treo của terminal
   * (lần trước Server lỗi) nếu chưa quá BARS_RETRY_MS. null = không có gì.
   */
  private takeBars(tid: string, raw: string | undefined): GwBars | null {
    const fresh = parseBars(raw)
    if (raw !== undefined && fresh === null) this.log.warn('bỏ nến EA gửi: sai định dạng')
    const pend = this.pendingBars.get(tid)
    if (pend && (this.msClock() - pend.at > BARS_RETRY_MS || (fresh !== null && fresh.id !== pend.bars.id))) this.pendingBars.delete(tid)
    if (fresh) return fresh
    return this.pendingBars.get(tid)?.bars ?? null
  }

  /** Gửi lên Server hụt: giữ để gửi lại (giữ mốc giờ cũ nếu đúng câu trả lời đang treo, để không giữ mãi). */
  private keepBars(tid: string, bars: GwBars | null): void {
    if (!bars) return
    const cur = this.pendingBars.get(tid)
    if (cur?.bars === bars) return
    // Câu trả lời mới hơn (EA gửi sau) thắng; câu cùng id mà EA gửi lại giữ mốc giờ đầu tiên.
    this.pendingBars.set(tid, { bars, at: cur && cur.bars.id === bars.id ? cur.at : this.msClock() })
  }

  /** Server đã nhận: bỏ câu trả lời treo nếu đúng là câu vừa gửi (hoặc cùng id); câu mới hơn đến trong lúc chờ thì giữ. */
  private dropBars(tid: string, bars: GwBars | null): void {
    if (!bars) return
    const cur = this.pendingBars.get(tid)
    if (cur && (cur.bars === bars || cur.bars.id === bars.id)) this.pendingBars.delete(tid)
  }

  /**
   * Vòng chờ dài tới Server (/api/gw/wait): biết ngay khi có tín hiệu mới để ping nhẹ của EA hỏi Server đúng lúc, còn lại trả
   * từ bộ nhớ. Một kết nối cho mọi terminal, không phụ thuộc số EA. Server đời cũ (404) thì thử lại mỗi 60 giây.
   */
  startWatch(): void {
    if (this.watching) return
    this.watching = true
    void this.watchLoop()
  }

  stopWatch(): void {
    this.watching = false
    this.watchAbort?.abort()
  }

  /** Một lần chờ. Trả số ms nên nghỉ trước lần sau (0 = chờ tiếp ngay). Tách riêng để test. */
  async waitOnce(holdMs = WAIT_HOLD_MS): Promise<number> {
    const ac = new AbortController()
    this.watchAbort = ac
    const timer = setTimeout(() => ac.abort(), holdMs + 5000)
    try {
      const res = await this.fetchFn(`${this.cfg.serverUrl}/api/gw/wait`, {
        method: 'POST',
        headers: { authorization: `Bearer ${this.cfg.key}`, 'content-type': 'application/json' },
        body: JSON.stringify({ v: this.version ?? '', ms: holdMs }),
        signal: ac.signal,
      })
      if (res.status === 404) {
        if (this.waitMode !== 'off') this.log.info('Server chưa hỗ trợ EA hỏi nhanh (/api/gw/wait): ping nhẹ của EA hỏi Server tối đa 1 lần/giây')
        this.waitMode = 'off'
        this.version = null
        return 60_000
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const data = (await res.json()) as { v?: unknown }
      if (typeof data.v !== 'string' || data.v === '') throw new Error('bad_reply')
      this.version = data.v
      this.waitMode = 'on'
      return 0
    } catch {
      // Mất liên lạc với Server: quay về nhịp dự phòng (ping nhẹ hỏi Server tối đa 1 lần/giây) cho tới khi chờ lại được.
      this.version = null
      this.waitMode = 'unknown'
      return 2000
    } finally {
      clearTimeout(timer)
      if (this.watchAbort === ac) this.watchAbort = null
    }
  }

  private async watchLoop(): Promise<void> {
    while (this.watching) {
      const pause = await this.waitOnce()
      if (pause > 0 && this.watching) await new Promise((r) => setTimeout(r, pause).unref?.())
    }
  }

  /** Nhận cấu hình sống từ Server; dữ liệu sai dạng thì bỏ qua (giữ cấu hình cũ), thiếu/null thì quay về gateway.env. */
  private applyLiveConfig(c: { tfs?: unknown; symbolMap?: unknown } | undefined): void {
    const tfs = c && Array.isArray(c.tfs) && c.tfs.every((x) => typeof x === 'string') ? (c.tfs as string[]).map((x) => x.toUpperCase()) : null
    let map: Record<string, string> | null = null
    if (c && typeof c.symbolMap === 'object' && c.symbolMap !== null && !Array.isArray(c.symbolMap)) {
      map = {}
      for (const [k, v] of Object.entries(c.symbolMap)) if (typeof v === 'string') map[k.toUpperCase()] = v
    }
    if (c !== undefined) {
      this.liveTfs = tfs
      this.liveMap = map
    }
  }

  /**
   * Hỏi Server cấu hình hiện hành (cổng Gateway, khung giờ, ánh xạ symbol) và báo cổng đang nghe thật.
   * Nhờ vậy đổi cổng trên trang Cài đặt có hiệu lực trong vài giây, không phải sửa gateway.env hay cài lại.
   * Không với tới Server (hoặc Server trả lỗi) thì giữ nguyên cấu hình hiện có.
   */
  async syncConfig(): Promise<void> {
    let res: Response
    try {
      res = await this.fetchFn(`${this.cfg.serverUrl}/api/gw/config`, {
        method: 'POST',
        headers: { authorization: `Bearer ${this.cfg.key}`, 'content-type': 'application/json' },
        body: JSON.stringify({ port: this.listeningPort, error: this.portError }),
        signal: AbortSignal.timeout(this.cfg.timeoutMs),
      })
    } catch {
      return
    }
    if (!res.ok) return
    let data: { config?: { tfs?: unknown; symbolMap?: unknown; gatewayPort?: unknown } }
    try {
      data = (await res.json()) as typeof data
    } catch {
      return
    }
    this.applyLiveConfig(data.config)
    // Server chỉ gửi cổng khi người dùng đã đặt rõ (trang Cài đặt); null/thiếu = quay về cổng trong gateway.env của Gateway.
    const p = data.config?.gatewayPort
    this.wantPort = isGwPort(p) ? p : this.cfg.port
  }

  /** Đảm bảo đang nghe `wantPort`; chưa được thì thử lại (gọi định kỳ). Trả true nếu đang nghe đúng cổng. */
  async ensureListening(): Promise<boolean> {
    // wantPort 0 (chỉ khi test) = cổng ngẫu nhiên: đã nghe rồi thì giữ.
    if (this.srv !== null && (this.listeningPort === this.wantPort || this.wantPort === 0)) return true
    const port = this.wantPort
    const next = this.createHttp()
    const err = await new Promise<NodeJS.ErrnoException | null>((resolve) => {
      next.once('error', (e: NodeJS.ErrnoException) => resolve(e))
      next.listen(port, '127.0.0.1', () => resolve(null))
    })
    if (err) {
      const msg = err.code === 'EADDRINUSE' ? `Cổng ${port} đang bị chương trình khác dùng` : err.code === 'EACCES' ? `Không được phép mở cổng ${port}` : `Không mở được cổng ${port}: ${err.message}`
      if (msg !== this.portError) this.log.error(`${msg}. Đổi cổng ở trang Cài đặt (mục Nâng cao)${this.listeningPort ? `; tạm giữ cổng ${this.listeningPort}` : ''}`)
      this.portError = msg
      return false
    }
    next.on('error', (e) => this.log.error(`Gateway lỗi: ${e.message}`))
    const old = this.srv
    const oldPort = this.listeningPort
    this.srv = next
    this.listeningPort = (next.address() as { port: number }).port
    this.portError = ''
    if (old) {
      old.close()
      old.closeIdleConnections()
      this.log.info(`đã đổi cổng Gateway ${oldPort} -> ${this.listeningPort}. EA cần dùng cổng mới (Allow WebRequest + InpGateway)`)
    } else {
      this.log.info(`Gateway nghe 127.0.0.1:${this.listeningPort}`)
    }
    return true
  }

  stop(): void {
    this.stopWatch()
    this.srv?.close()
    this.srv = null
    this.listeningPort = 0
  }

  /** Mở cổng cục bộ ngay (dùng cho test và chạy đơn giản); cổng lấy từ cấu hình. */
  listen(): Server {
    const srv = this.createHttp()
    srv.listen(this.cfg.port, '127.0.0.1', () => {
      this.listeningPort = (srv.address() as { port: number }).port
    })
    this.srv = srv
    return srv
  }

  private createHttp(): Server {
    const srv = createServer((req: IncomingMessage, res: ServerResponse) => {
      // EA đóng kết nối giữa chừng: req/res phát 'error'. Không có người nghe thì Node ném lỗi ra ngoài và tắt cả tiến trình.
      req.on('error', (e) => this.noteNetError(e))
      res.on('error', (e) => this.noteNetError(e))
      this.handle(req, res).catch((e: unknown) => {
        if (isBenignNetError(e) || req.destroyed || res.destroyed) return this.noteNetError(e)
        this.netStats.handlerErrors++
        this.log.error(`xử lý yêu cầu ${req.method} ${String(req.url).slice(0, 40)} lỗi: ${String((e as Error)?.stack ?? e).slice(0, 300)}`)
        try {
          if (!res.headersSent && !res.destroyed) {
            res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' })
            res.end('ERR internal')
          } else res.destroy()
        } catch {
          /* socket đã đóng */
        }
      })
    })
    // Yêu cầu HTTP sai dạng / socket lỗi trước khi thành yêu cầu: đóng socket đó, không ảnh hưởng EA khác.
    srv.on('clientError', (e, socket) => {
      this.noteNetError(e)
      if (!socket.destroyed) socket.destroy()
    })
    return srv
  }

  /** Kết nối EA hỏng giữa chừng: đếm, ghi log thưa (tối đa 1 dòng/phút), Gateway chạy tiếp. */
  private noteNetError(e: unknown): void {
    this.netStats.aborted++
    const now = this.msClock()
    if (now - this.netStats.lastAbortAt >= 60_000) {
      this.log.warn(`EA đóng kết nối giữa chừng (${String((e as Error)?.message ?? e).slice(0, 80)}); bỏ qua yêu cầu đó, Gateway chạy tiếp. Tổng từ lúc chạy: ${this.netStats.aborted}`)
      this.netStats.lastAbortAt = now
    }
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const reply = (status: number, text: string, type = 'text/plain') => {
      // EA đã bỏ đi (hết timeout) trong lúc Gateway hỏi Server: không còn ai để trả lời.
      if (res.destroyed || res.writableEnded) return
      res.writeHead(status, { 'content-type': `${type}; charset=utf-8` })
      res.end(text)
    }
    // Cổng cục bộ chỉ dành cho EA: trình duyệt (có Origin) hoặc Host lạ (DNS rebinding) bị từ chối.
    const host = String(req.headers.host ?? '')
    if (req.headers.origin !== undefined || !/^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(host)) return reply(403, 'ERR forbidden')
    if (req.method === 'GET' && req.url === '/v1/status') {
      return reply(
        200,
        JSON.stringify({
          ok: true, port: this.listeningPort, lastServerOk: this.lastServerOk, lastError: this.lastError,
          fast: { mode: this.waitMode, version: this.version, cached: this.pollStats.cached, forwarded: this.pollStats.forwarded },
          // 0.2.4: chạy được bao lâu, lần chạy thứ mấy của vòng giám sát, mã thoát lần trước, số kết nối EA bỏ dở.
          pid: process.pid, startedAt: this.startedAt, uptimeSec: Math.max(0, this.clock() - this.startedAt), run: this.run, lastExit: this.lastExit,
          aborted: this.netStats.aborted, handlerErrors: this.netStats.handlerErrors,
        }),
        'application/json',
      )
    }
    if (req.method === 'POST' && (req.url === '/v1/ping' || req.url === '/v1/poll')) {
      const chunks: Buffer[] = []
      let size = 0
      for await (const c of req) {
        size += (c as Buffer).length
        // 256 KB: ping có `bars=` (tới 1000 nến, ~55 KB) cộng vị thế/lịch sử lệnh vẫn lọt.
        if (size > 256 * 1024) return reply(413, 'ERR too_large')
        chunks.push(c as Buffer)
      }
      const text = Buffer.concat(chunks).toString('utf8')
      const r = req.url === '/v1/poll' ? await this.handlePoll(text) : await this.handlePing(text)
      return reply(r.status, r.text)
    }
    reply(404, 'not found')
  }
}

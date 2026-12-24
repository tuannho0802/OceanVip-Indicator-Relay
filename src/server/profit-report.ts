import type { IncomingMessage, ServerResponse } from 'node:http'
import { cardSkipKind, isSkipped } from '../shared/msg-skip'
import { type AlertTarget, defaultHealthCfg } from '../shared/health'
import { CARD_THEMES, type CardData, type CardKind, type Challenge, DEFAULT_CAPTION, type Deal, baseSymbol, buildCaption, buildCardSvg, challengeText, demoDeals, fmtTime, money, summarize } from '../shared/profit-card'
import { type GroupOpt, PROFIT_TEXTS, type ProfitCfg, applyProfitEdit, cardLabel, defaultGroupOpt, defaultProfitCfg, groupOpt, sanitizeProfitCfg } from '../shared/profit-cfg'
import { normSymbol } from '../shared/symbols'
import { DEFAULT_FOLLOW_URL } from '../shared/telegram'
import { type TgOutcome, backoffSec, tgSendPhoto } from '../shared/telegram-push'
import { type ZlOutcome, tgHtmlToZalo, zlSendPhoto } from '../shared/zalo'

const zlAsTg = (o: ZlOutcome, chat: string): TgOutcome => (o.kind === 'ok' ? { kind: 'ok', messageId: o.messageId, chat } : o)
import { SKEW_SEC, safeEqual, signBody } from '../shared/hmac'
import type { DealIn, Store, TerminalRow } from './db'
import type { Logger } from './log'
import { svgToPng } from './png'
import type { TgService } from './telegram'

/**
 * Ảnh tổng kết lợi nhuận gửi Telegram (bản 0.1.5).
 *
 *  - Người dùng chọn MỘT tài khoản MT trên VPS làm mốc thống kê và các nhóm Telegram nhận ảnh (trang Cài đặt → "Ảnh tổng kết lợi nhuận").
 *  - Định kỳ (mặc định mỗi 6 giờ, theo mốc giờ tròn: 00:00, 06:00, 12:00, 18:00 giờ VN): gom các lệnh đã đóng trong kỳ vừa qua thành ảnh.
 *  - Chạm mốc: khi lãi đã đóng trong khoảng X giờ gần nhất (mặc định 12) đạt ngưỡng (mặc định 1% số dư, hoặc N USD/USC) thì gửi ảnh ngay;
 *    lần sau tính lại từ lúc gửi (không gửi lặp cho cùng các lệnh).
 *  - Cài riêng từng nhóm nhận ảnh: thống kê mọi symbol, hoặc chỉ các symbol nhóm đó nhận tín hiệu (ô "Symbol gửi Telegram" của nhóm,
 *    mặc định XAUUSD; khớp cả tên của sàn như XAUUSD.s, XAUUSDm, GOLD nếu có ánh xạ); và chỉ tính lệnh của Indicator (EA đặt, đúng magic)
 *    hoặc tính cả lệnh tay. Mỗi nhóm nhận ảnh của riêng mình, chạm mốc cũng tính riêng từng nhóm.
 *  - Ảnh vẽ bằng SVG (src/shared/profit-card.ts), đổi thành PNG bằng resvg (src/server/png.ts), gửi bằng sendPhoto kèm chữ.
 * Lệnh đã đóng do EA (MT5 0.9.0 / MT4 0.8.0) báo trong ping (`dl=`), lưu ở bảng `deals`.
 * Mốc thời gian của lịch định kỳ / chạm mốc lưu trong `meta` nên Server khởi động lại không gửi trùng.
 */

// Cấu hình (kiểu, mặc định, kiểm tra, sửa) chuyển sang src/shared/profit-cfg.ts để Worker dùng chung; xuất lại cho mã/test cũ.
export { type EditCtx, type GroupOpt, LOGO_MAX_BYTES, MAX_PROFIT_CHATS, PROFIT_EVERY, PROFIT_TEXTS, type ProfitCfg, type ProfitTexts, applyProfitEdit, cardLabel, defaultGroupOpt, defaultProfitCfg, groupOpt, sanitizeProfitCfg } from '../shared/profit-cfg'

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const num = (v: unknown): number | null => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v.replace(',', '.')) : v
  return typeof n === 'number' && Number.isFinite(n) ? n : null
}

/** Lệnh đã đóng từ Gateway (dữ liệu lạ): dòng hỏng bị bỏ. `ea`: 1 lệnh của EA, 0 lệnh tay, null không rõ. */
export function sanitizeDeals(v: unknown[]): DealIn[] {
  const out: DealIn[] = []
  for (const x of v.slice(0, 200)) {
    if (!isObj(x)) continue
    const ticket = x.ticket
    const close = x.close_time
    if (!Number.isSafeInteger(ticket) || (ticket as number) <= 0 || !Number.isInteger(close) || (close as number) <= 0) continue
    if (x.side !== 'buy' && x.side !== 'sell') continue
    const symbol = typeof x.symbol === 'string' ? x.symbol.trim().slice(0, 32) : ''
    const profit = num(x.profit)
    if (!symbol || profit === null) continue
    const ot = x.open_time
    out.push({
      ticket: ticket as number,
      symbol,
      side: x.side,
      volume: num(x.volume) ?? 0,
      open_price: num(x.open),
      close_price: num(x.close),
      open_time: Number.isInteger(ot) && (ot as number) > 0 ? (ot as number) : null,
      close_time: close as number,
      profit,
      ea: x.ea === 1 || x.ea === 0 ? x.ea : null,
    })
  }
  return out
}

/** Lệnh của tài khoản có thuộc các symbol đem thống kê không (khớp tên sàn có hậu tố: XAUUSD.s, XAUUSDm; và ánh xạ TRADINGVIEW=SÀN). */
export function dealSymbolAllowed(list: readonly string[], symbol: string, symbolMap: Record<string, string> | null = null): boolean {
  if (list.length === 0) return true
  const s = normSymbol(symbol)
  const b = baseSymbol(symbol)
  for (const x0 of list) {
    const x = normSymbol(x0)
    if (x === s || baseSymbol(x) === b) return true
    const mapped = symbolMap?.[x]
    if (mapped && (normSymbol(mapped) === s || baseSymbol(mapped) === b)) return true
  }
  return false
}

const toDeal = (r: { ticket: number; symbol: string; side: 'buy' | 'sell'; volume: number; open_price: number | null; close_price: number | null; open_time: number | null; close_time: number; profit: number }): Deal => ({
  ticket: r.ticket,
  symbol: r.symbol,
  side: r.side,
  volume: r.volume,
  open: r.open_price,
  close: r.close_price,
  open_time: r.open_time,
  close_time: r.close_time,
  profit: r.profit,
})

export type ProfitDeps = {
  clock: () => number
  log: Logger
  fetchFn?: typeof fetch
  /** SVG → PNG (test thay bằng bản giả). */
  render?: (svg: string) => Promise<Uint8Array>
  symbolMap?: () => Record<string, string> | null
  /** Khóa riêng của VPS (mã kết nối) để kiểm chữ ký của Worker ở /api/profit/remote. Không có = từ chối. */
  syncKey?: () => string
}

/** Một nhóm nhận ảnh: đích gửi + symbol nhóm nhận tín hiệu + cài riêng. */
/** `channel: 'zl'` = nhóm Zalo (công tắc "Nhận ảnh tổng kết" của nhóm Zalo, mặc định bật); vắng = nhóm Telegram đã chọn ở trang này. */
/** `skip`: loại tin nhóm không nhận (msg-skip: card_period, card_goal là ảnh tổng kết). */
export type Target = AlertTarget & { syms: string[]; follow: string; opt: GroupOpt; channel?: 'zl'; skip?: string[] }
type LogItem = { at: number; kind: CardKind; count: number; total: string; results: { chat: string; ok: boolean; error?: string }[] }
type HttpHelpers = { json: (res: ServerResponse, code: number, body: unknown) => void; readBody: (req: IncomingMessage, max?: number) => Promise<string>; local: boolean }

export class ProfitReport {
  private timer: NodeJS.Timeout | null = null
  private busy = false

  constructor(
    private readonly store: Store,
    private readonly tg: TgService,
    private readonly d: ProfitDeps,
  ) {}

  private get now(): number {
    return this.d.clock()
  }

  cfg(): ProfitCfg {
    const raw = this.store.getMeta('profit_cfg')
    if (!raw) return defaultProfitCfg()
    try {
      return sanitizeProfitCfg(JSON.parse(raw))
    } catch {
      return defaultProfitCfg()
    }
  }

  /** Terminal mới nhất của một tài khoản (số dư, tiền tệ). */
  terminalOf(login: string): TerminalRow | undefined {
    return this.store
      .terminals()
      .filter((t) => t.login === login)
      .sort((a, b) => b.last_seen - a.last_seen)[0]
  }

  /** Các nhóm nhận ảnh còn gửi được, kèm symbol nhóm nhận tín hiệu và cài riêng của nhóm. */
  targets(c: ProfitCfg, withZalo = true): Target[] {
    const chats = new Map(this.tg.view().chats.map((ch) => [ch.id, ch]))
    const tg: Target[] = [...this.tg.alertTargets({ ...defaultHealthCfg(), chats: c.chats }).values()].map((t) => ({
      ...t,
      syms: chats.get(t.id)?.syms ?? ['XAUUSD'],
      follow: chats.get(t.id)?.follow ?? DEFAULT_FOLLOW_URL,
      opt: groupOpt(c, t.id),
      skip: chats.get(t.id)?.skip ?? [],
    }))
    return withZalo ? [...tg, ...this.zaloTargets(c)] : tg
  }

  /** Nhóm Zalo nhận ảnh: đang bật, có bot, bật "Nhận ảnh tổng kết" (mặc định). Symbol theo nhóm Zalo; link theo dõi mặc định. */
  private zaloTargets(c: ProfitCfg): Target[] {
    let list: ReturnType<TgService['zalo']['routes']> = []
    try {
      list = this.tg.zalo?.routes() ?? []
    } catch {
      list = []
    }
    return list
      .filter((r) => r.group.card)
      .map((r) => ({ id: r.group.id, name: `Zalo: ${r.group.name}`, chat_id: r.group.chat_id, token: r.bot.token, syms: r.group.syms, follow: r.group.follow ?? DEFAULT_FOLLOW_URL, opt: groupOpt(c, r.group.id), channel: 'zl' as const, skip: r.group.skip ?? [] }))
  }

  /** Nhóm giả cho nút Xem trước khi chưa chọn nhóm nào: theo mặc định (XAUUSD, chỉ lệnh Indicator). */
  private pseudoTarget(): Target {
    return { id: '', name: '', chat_id: '', token: '', syms: ['XAUUSD'], follow: DEFAULT_FOLLOW_URL, opt: defaultGroupOpt() }
  }

  private tz(): number {
    try {
      return this.tg.format().tz
    } catch {
      return 420
    }
  }

  /** Lệnh đã đóng của tài khoản mốc trong (from, to], lọc theo cài riêng của nhóm (symbol của nhóm hoặc mọi symbol; chỉ lệnh Indicator hoặc cả lệnh tay). */
  deals(c: ProfitCfg, from: number, to: number, t: Pick<Target, 'syms' | 'opt'>): Deal[] {
    if (!c.login) return []
    const map = this.d.symbolMap?.() ?? null
    return this.store
      .dealsBetween(c.login, from, to)
      .filter((r) => (t.opt.mode === 'all' || dealSymbolAllowed(t.syms, r.symbol, map)) && (!t.opt.ea_only || r.ea === 1))
      .map(toDeal)
  }

  private challenge(c: ProfitCfg, balance: number | null, now: number, tz: number): Challenge | null {
    const ch = c.challenge
    if (!ch.on || !ch.start || !ch.base || balance === null) return null
    const [y, m, d] = ch.start.split('-').map(Number) as [number, number, number]
    const start = Date.UTC(y, m - 1, d) / 1000 - tz * 60
    const day = Math.min(ch.days, Math.max(1, Math.floor((now - start) / 86400) + 1))
    return { name: ch.name, day, days: ch.days, pct: ((balance - ch.base) / ch.base) * 100 }
  }

  private label(c: ProfitCfg, kind: CardKind, cur: string): string {
    return cardLabel(c, kind, cur)
  }

  /** Dựng số liệu của thẻ cho một khoảng thời gian. `base` = số dư đầu kỳ (null = tự tính: số dư hiện tại trừ lãi đã đóng trong kỳ). */
  card(c: ProfitCfg, kind: CardKind, deals: Deal[], now: number, demo = false, follow: string = DEFAULT_FOLLOW_URL): CardData {
    const t = c.login ? this.terminalOf(c.login) : undefined
    const balance = t?.balance ?? null
    const currency = t?.currency ?? 'USD'
    const tz = this.tz()
    const total = summarize(deals, null).total
    return {
      kind,
      label: this.label(c, kind, currency),
      at: now,
      tz,
      currency,
      deals,
      base_balance: demo ? 12000 : balance !== null && balance - total > 0 ? balance - total : null,
      challenge: demo && c.challenge.on ? { name: c.challenge.name, day: 1, days: c.challenge.days, pct: 3.5 } : this.challenge(c, balance, now, tz),
      brand: { title: c.title, badge: c.badge, logo: c.logo, footer_lead: c.footer_lead, footer_site: follow, footer_btn: c.footer_btn, disclaimer: c.disclaimer },
      pips: c.pips,
      lang: c.lang,
      theme: c.theme,
      show_pips: c.show_pips,
      show_pct: c.show_pct,
      max_rows: c.max_rows,
    }
  }

  async png(card: CardData): Promise<Uint8Array> {
    return (this.d.render ?? svgToPng)(buildCardSvg(card))
  }

  /** Lịch định kỳ: chỉ số kỳ hiện tại (mốc giờ tròn theo múi giờ hiển thị). */
  slotOf(c: ProfitCfg, now: number, tz = this.tz()): { key: string; from: number; to: number; next: number } | null {
    if (c.every_h <= 0) return null
    const P = c.every_h * 3600
    const local = now + tz * 60
    const idx = Math.floor(local / P)
    const to = idx * P - tz * 60
    return { key: `${c.every_h}:${tz}:${idx}`, from: to - P, to, next: to + P }
  }

  /** Mốc lần gửi "chạm mốc" gần nhất của từng nhóm (lần đầu = lúc bắt đầu đếm). */
  private goalMap(): Record<string, number> {
    try {
      const v = JSON.parse(this.store.getMeta('profit_goal_map') ?? '{}') as unknown
      return isObj(v) ? (Object.fromEntries(Object.entries(v).filter(([, x]) => typeof x === 'number')) as Record<string, number>) : {}
    } catch {
      return {}
    }
  }

  /** Lãi đã đóng trong cửa sổ chạm mốc của một nhóm và ngưỡng hiện tại. */
  goalState(c: ProfitCfg, now: number, t: Target): { since: number; total: number; threshold: number | null; count: number; currency: string } {
    const lastGoal = this.goalMap()[t.id] ?? now
    const since = Math.max(now - c.window_h * 3600, lastGoal)
    const deals = this.deals(c, since, now, t)
    const total = summarize(deals, null).total
    const term = c.login ? this.terminalOf(c.login) : undefined
    let threshold: number | null = null
    if (c.goal_mode === 'amount') threshold = c.goal_amount > 0 ? c.goal_amount : null
    else if (term?.balance) {
      // Số dư đầu cửa sổ ≈ số dư hiện tại trừ lãi đã đóng (mọi lệnh của tài khoản) trong cửa sổ.
      const all = c.login ? summarize(this.store.dealsBetween(c.login, since, now).map(toDeal), null).total : 0
      const base = term.balance - all
      threshold = base > 0 ? Math.round(base * c.goal_pct) / 100 : null
    }
    return { since, total, threshold, count: deals.length, currency: term?.currency ?? 'USD' }
  }

  start(): void {
    if (this.timer) return
    this.timer = setInterval(() => void this.tick().catch((e) => this.d.log.warn(`profit: ${String((e as Error)?.message ?? e).slice(0, 160)}`)), 30_000)
    this.timer.unref()
  }
  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  /** Một lượt kiểm: tới kỳ tổng kết thì gửi; lãi trong cửa sổ đạt ngưỡng thì gửi (riêng từng nhóm). Trả các loại đã gửi (cho test). */
  async tick(): Promise<CardKind[]> {
    if (this.busy) return []
    this.busy = true
    try {
      const c = this.cfg()
      const now = this.now
      const sent: CardKind[] = []
      if (!c.enabled || !c.login) return sent
      const targets = this.targets(c)
      const slot = this.slotOf(c, now)
      if (slot) {
        const last = this.store.getMeta('profit_slot')
        if (last === null || last.split(':').slice(0, 2).join(':') !== slot.key.split(':').slice(0, 2).join(':')) this.store.setMeta('profit_slot', slot.key)
        else if (last !== slot.key) {
          // Ghi kỳ trước khi gửi: Server khởi động lại giữa chừng thì không gửi lại kỳ này.
          this.store.setMeta('profit_slot', slot.key)
          for (const t of targets) {
            // Nhóm tắt ảnh tổng kết định kỳ (msg-skip).
            if (isSkipped(t.skip, 'card_period')) continue
            const deals = this.deals(c, slot.from, slot.to, t)
            if (deals.length === 0 || (c.skip_loss && summarize(deals, null).total < 0)) continue
            await this.send(c, 'period', t, deals, now)
            sent.push('period')
          }
        }
      }
      if (c.goal_on) {
        const map = this.goalMap()
        let changed = false
        for (const t of targets) {
          // Nhóm mới được chọn: bắt đầu đếm từ bây giờ (không gửi dồn các lệnh cũ ngay khi vừa bật).
          if (map[t.id] === undefined) {
            map[t.id] = now
            changed = true
            continue
          }
          // Nhóm tắt ảnh chạm mốc (msg-skip): đếm lại từ bây giờ, để khi bật lại không gửi ngay vì lệnh dồn từ lúc còn tắt.
          if (isSkipped(t.skip, 'card_goal')) {
            if (map[t.id] !== now) {
              map[t.id] = now
              changed = true
            }
            continue
          }
          const g = this.goalState(c, now, t)
          if (g.count > 0 && g.threshold !== null && g.threshold > 0 && g.total >= g.threshold) {
            map[t.id] = now
            this.store.setMeta('profit_goal_map', JSON.stringify(map))
            await this.send(c, 'goal', t, this.deals(c, g.since, now, t), now)
            sent.push('goal')
          }
        }
        if (changed) this.store.setMeta('profit_goal_map', JSON.stringify({ ...this.goalMap(), ...map }))
      }
      return sent
    } finally {
      this.busy = false
    }
  }

  /** Vẽ + gửi cho một nhóm. Lỗi tạm (429, 5xx) thử lại tối đa 3 lần; không biết đã gửi chưa (mất mạng giữa chừng) thì KHÔNG gửi lại (tránh trùng ảnh). */
  async send(c: ProfitCfg, kind: CardKind, t: Target, deals: Deal[], now: number): Promise<LogItem> {
    const card = this.card(c, kind, deals, now, false, t.follow)
    const png = await this.png(card)
    const caption = buildCaption(c.caption, card)
    const results: LogItem['results'] = []
    {
      let chat = t.chat_id
      let out: TgOutcome = { kind: 'unknown', error: 'not_sent' }
      for (let i = 1; i <= 4; i++) {
        // Zalo: sendPhoto multipart, chữ kèm ảnh là chữ thường (Zalo không đọc HTML của Telegram trong caption).
        out = t.channel === 'zl' ? zlAsTg(await zlSendPhoto(this.d.fetchFn ?? fetch, t.token, chat, png, tgHtmlToZalo(caption).text), chat) : await tgSendPhoto(this.d.fetchFn ?? fetch, t.token, chat, png, caption)
        if (out.kind === 'migrate') {
          this.tg.migrateChat(t.id, out.chat)
          chat = out.chat
          continue
        }
        if (out.kind !== 'retry' || i === 4) break
        await new Promise((r) => setTimeout(r, Math.min(out.kind === 'retry' ? out.after : backoffSec(i), 30) * 1000))
      }
      results.push({ chat: t.name, ok: out.kind === 'ok', ...(out.kind === 'ok' ? {} : { error: 'error' in out ? out.error : out.kind }) })
    }
    const s = summarize(deals, null)
    const item: LogItem = { at: now, kind, count: s.count, total: money(s.total, card.currency), results }
    this.d.log.info(`profit: gửi ảnh ${kind} (${s.count} lệnh, ${item.total}) tới nhóm "${t.name}": ${results[0]?.ok ? 'ok' : (results[0]?.error ?? '?')}`)
    let log: LogItem[] = []
    try {
      log = JSON.parse(this.store.getMeta('profit_log') ?? '[]') as LogItem[]
    } catch {
      log = []
    }
    this.store.setMeta('profit_log', JSON.stringify([item, ...log].slice(0, 20)))
    return item
  }

  view(c: ProfitCfg = this.cfg()): Record<string, unknown> {
    const now = this.now
    const tz = this.tz()
    const accounts = new Map<string, Record<string, unknown>>()
    for (const t of [...this.store.terminals()].sort((a, b) => b.last_seen - a.last_seen)) {
      if (!t.login || accounts.has(t.login)) continue
      const di = this.store.dealsInfo(t.login)
      accounts.set(t.login, { login: t.login, server: t.server, balance: t.balance, currency: t.currency ?? null, ea_ver: t.ea_ver, last_seen: t.last_seen, deals: di.count, last_deal: di.last })
    }
    const live = this.tg.view().chats.map((ch) => ({ id: ch.id, name: ch.name, bot: ch.bot !== null, enabled: ch.enabled, syms: ch.syms, follow: ch.follow, opt: groupOpt(c, ch.id) }))
    const slot = this.slotOf(c, now, tz)
    const goals = c.login
      ? this.targets(c).map((t) => {
          const g = this.goalState(c, now, t)
          return { id: t.id, name: t.name, count: g.count, total_text: money(g.total, g.currency), threshold_text: g.threshold === null ? null : money(g.threshold, g.currency), progress: g.threshold ? Math.max(0, Math.min(999, (g.total / g.threshold) * 100)) : null }
        })
      : []
    let log: unknown = []
    try {
      log = JSON.parse(this.store.getMeta('profit_log') ?? '[]')
    } catch {
      log = []
    }
    return {
      ok: true,
      cfg: c,
      // Chữ mặc định từng ngôn ngữ + các bảng màu (để giao diện hiện gợi ý / nút "Về mặc định").
      defaults: { en: { ...PROFIT_TEXTS.en, caption: DEFAULT_CAPTION }, vi: { ...PROFIT_TEXTS.vi, caption: DEFAULT_CAPTION } },
      themes: CARD_THEMES,
      accounts: [...accounts.values()],
      chats: live,
      missing: c.chats.filter((id) => !this.targets({ ...c, chats: [id] }, false).length),
      // Nhóm Zalo cũng nhận ảnh (bật/tắt ở trang Zalo, công tắc "Nhận ảnh tổng kết").
      zalo: this.zaloTargets(c).map((t) => ({ id: t.id, name: t.name, syms: t.syms })),
      next_period: slot ? { at: slot.next, text: `${fmtTime(slot.next, tz).time} ${fmtTime(slot.next, tz).date}` } : null,
      goals,
      challenge_text: (() => {
        const t = c.login ? this.terminalOf(c.login) : undefined
        const ch = this.challenge(c, t?.balance ?? null, now, tz)
        return ch ? challengeText(ch, 'vi', false) : null
      })(),
      log,
    }
  }

  /** /api/profit… cho trang Cài đặt (chỉ từ chính VPS). Trả true nếu đã xử lý. */
  async http(req: IncomingMessage, res: ServerResponse, p: string, h: HttpHelpers): Promise<boolean> {
    if (p !== '/api/profit' && !p.startsWith('/api/profit/')) return false
    // Worker hỏi (ký HMAC): không cần ngồi trên VPS.
    if (p === '/api/profit/remote') return this.remote(req, res, h)
    if (!h.local) return h.json(res, 403, { error: 'local_only' }), true
    const m = req.method ?? 'GET'
    if (m !== 'GET' && (req.headers['x-ocean-setup'] !== '1' || !String(req.headers['content-type'] ?? '').startsWith('application/json'))) return h.json(res, 400, { error: 'bad_request' }), true
    let body: Record<string, unknown> = {}
    if (m === 'POST' || m === 'PATCH') {
      try {
        const t = await h.readBody(req, 512 * 1024)
        const v: unknown = t.trim() === '' ? {} : JSON.parse(t)
        if (!isObj(v)) throw new Error('x')
        body = v
      } catch {
        return h.json(res, 400, { ok: false, error: 'Dữ liệu gửi lên không đọc được (logo tối đa 300 KB).' }), true
      }
    }
    const now = this.now
    if (p === '/api/profit') {
      if (m === 'GET') return h.json(res, 200, this.view()), true
      if (m !== 'PATCH') return h.json(res, 405, { error: 'method_not_allowed' }), true
      const logins = new Set(this.store.terminals().map((t) => t.login).filter((x): x is string => !!x))
      const liveChats = new Set(this.tg.view().chats.map((ch) => ch.id))
      const r = applyProfitEdit(this.cfg(), body, { logins, liveChats, balanceOf: (l) => this.terminalOf(l)?.balance ?? null })
      if (!r.ok) return h.json(res, 400, { ok: false, error: r.error }), true
      const before = this.cfg()
      this.store.setMeta('profit_cfg', JSON.stringify(r.cfg))
      // Gửi lên Worker (trang Worker sửa được cùng cấu hình này, xem src/shared/profit-cfg.ts).
      this.tg.localChanged()
      // Đổi tài khoản mốc: cửa sổ chạm mốc tính lại từ bây giờ (không gửi ngay vì lệnh cũ của tài khoản mới).
      if (before.login !== r.cfg.login) this.store.setMeta('profit_goal_map', '{}')
      return h.json(res, 200, { ...this.view(), saved: true }), true
    }
    // Xem trước (không gửi gì): kind=period|goal|test. Tài khoản mốc chưa có lệnh nào thì vẽ bằng số liệu mẫu.
    if (p === '/api/profit/preview') {
      if (m !== 'GET') return h.json(res, 405, { error: 'method_not_allowed' }), true
      const q = new URL(req.url ?? '/', 'http://x').searchParams
      const r = await this.previewPng(this.cfg(), this.kindOf(q.get('kind')), q.get('chat'), now)
      if (!r.ok) return h.json(res, 500, { ok: false, error: r.error }), true
      res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store', 'x-ocean-demo': r.demo ? '1' : '0' })
      res.end(r.png)
      return true
    }
    // Gửi ngay (người dùng bấm): ảnh của kỳ đang chọn, chỉ khi có lệnh thật.
    if (p === '/api/profit/send') {
      if (m !== 'POST') return h.json(res, 405, { error: 'method_not_allowed' }), true
      const r = await this.sendNow(this.cfg(), this.kindOf(typeof body.kind === 'string' ? body.kind : null), now)
      return h.json(res, r.ok ? 200 : r.status, r.ok ? r : { ok: false, error: r.error }), true
    }
    return h.json(res, 404, { error: 'not_found' }), true
  }

  /** Ảnh xem trước (không gửi gì): nhóm chỉ định, không thì nhóm đầu tiên đã chọn, không có nhóm nào thì theo mặc định. Chưa có lệnh thì số liệu mẫu. */
  async previewPng(c: ProfitCfg, kind: CardKind, chat: string | null, now: number): Promise<{ ok: true; png: Uint8Array; demo: boolean } | { ok: false; error: string }> {
    const ts = this.targets(c)
    const t = ts.find((x) => x.id === chat) ?? ts[0] ?? this.pseudoTarget()
    const { deals } = this.dealsFor(c, kind, now, t)
    const demo = deals.length === 0
    try {
      return { ok: true, png: await this.png(this.card(c, kind, demo ? demoDeals(now) : deals, now, demo, t.follow)), demo }
    } catch (e) {
      return { ok: false, error: `Không vẽ được ảnh: ${String((e as Error)?.message ?? e).slice(0, 160)}` }
    }
  }

  /** Gửi ngay (người dùng bấm, trên VPS hoặc trên trang Worker): ảnh của kỳ đang chọn vào các nhóm đã chọn, chỉ khi có lệnh thật. */
  async sendNow(c: ProfitCfg, kind: CardKind, now: number): Promise<{ ok: true; sent: LogItem[]; skipped: string[]; off?: string[] } | { ok: false; status: number; error: string }> {
    if (!c.login) return { ok: false, status: 400, error: 'Chưa chọn tài khoản làm mốc.' }
    if (this.targets(c).length === 0) return { ok: false, status: 400, error: 'Chưa chọn nhóm nhận ảnh (hoặc nhóm đã chọn chưa gán bot). Chọn nhóm rồi bấm Lưu trước.' }
    const sent: LogItem[] = []
    const skipped: string[] = []
    // Nhóm đã tắt loại ảnh này (msg-skip): Gửi ngay cũng không gửi vào, báo riêng.
    const sk = cardSkipKind(kind)
    const off = this.targets(c).filter((t) => isSkipped(t.skip, sk)).map((t) => t.name)
    if (off.length === this.targets(c).length) return { ok: false, status: 400, error: `Các nhóm đã chọn đều tắt loại ảnh này (${off.join(', ')}). Bật lại ở mục "Bỏ qua loại tin" của nhóm nếu muốn gửi.` }
    let hours = 0
    try {
      for (const t of this.targets(c)) {
        if (isSkipped(t.skip, sk)) continue
        const r = this.dealsFor(c, kind, now, t)
        hours = r.hours
        if (r.deals.length === 0) skipped.push(t.name)
        else sent.push(await this.send(c, kind, t, r.deals, now))
      }
      if (sent.length === 0) return { ok: false, status: 400, error: `Tài khoản ${c.login} chưa có lệnh nào đóng trong ${hours} giờ qua khớp cài đặt của các nhóm đã chọn (symbol, chỉ lệnh Indicator), chưa có gì để gửi.` }
      return { ok: true, sent, skipped, ...(off.length > 0 ? { off } : {}) }
    } catch (e) {
      return { ok: false, status: 500, error: `Không gửi được: ${String((e as Error)?.message ?? e).slice(0, 160)}` }
    }
  }

  /**
   * Trang Worker hỏi VPS (bản 0.1.7, worker-parity): POST /api/profit/remote, ký HMAC bằng khóa riêng của VPS như /api/tg/notify, đi qua đúng
   * đường Worker → VPS đang dùng để đẩy tín hiệu. Body {op, cfg, kind?, chat?}: `cfg` là cấu hình đang thấy trên trang Worker (có thể mới hơn
   * bản VPS vừa đồng bộ), nên ảnh xem trước / gửi ngay khớp đúng những gì người dùng vừa sửa.
   *  - status: tài khoản (số dư, số lệnh đã báo), tiến độ chạm mốc, kỳ tới, nhật ký gửi;
   *  - preview: ảnh PNG thật (lệnh thật của tài khoản mốc; chưa có lệnh thì số liệu mẫu), vẽ bằng resvg + phông đóng kèm như ảnh gửi đi;
   *  - send: gửi ngay vào các nhóm (người dùng đã xác nhận trên trang Worker).
   */
  private async remote(req: IncomingMessage, res: ServerResponse, h: HttpHelpers): Promise<boolean> {
    const key = this.d.syncKey?.() ?? ''
    if ((req.method ?? 'GET') !== 'POST') return h.json(res, 405, { error: 'method_not_allowed' }), true
    if (!key) return h.json(res, 503, { error: 'worker_disabled' }), true
    let raw: string
    try {
      raw = await h.readBody(req, 640 * 1024)
    } catch {
      return h.json(res, 413, { error: 'too_large' }), true
    }
    const ts = Number(req.headers['x-ocean-ts'])
    const sig = String(req.headers['x-ocean-sig'] ?? '')
    if (!Number.isInteger(ts) || Math.abs(this.now - ts) > SKEW_SEC) return h.json(res, 401, { error: 'bad_time' }), true
    if (!safeEqual(sig, await signBody(key, ts, raw))) return h.json(res, 401, { error: 'bad_sig' }), true
    let b: Record<string, unknown>
    try {
      const v: unknown = JSON.parse(raw)
      if (!isObj(v)) throw new Error('x')
      b = v
    } catch {
      return h.json(res, 400, { error: 'bad_json' }), true
    }
    const c = isObj(b.cfg) ? sanitizeProfitCfg(b.cfg) : this.cfg()
    const now = this.now
    const kind = this.kindOf(typeof b.kind === 'string' ? b.kind : null)
    if (b.op === 'status') {
      const v = this.view(c)
      return h.json(res, 200, { ok: true, accounts: v.accounts, goals: v.goals, next_period: v.next_period, log: v.log, challenge_text: v.challenge_text, zalo: v.zalo, missing: v.missing }), true
    }
    if (b.op === 'preview') {
      const r = await this.previewPng(c, kind, typeof b.chat === 'string' ? b.chat : null, now)
      if (!r.ok) return h.json(res, 500, { ok: false, error: r.error }), true
      res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store', 'x-ocean-demo': r.demo ? '1' : '0' })
      res.end(r.png)
      return true
    }
    if (b.op === 'send') {
      const r = await this.sendNow(c, kind, now)
      return h.json(res, r.ok ? 200 : r.status, r.ok ? r : { ok: false, error: r.error }), true
    }
    return h.json(res, 400, { error: 'bad_op' }), true
  }

  private kindOf(v: string | null): CardKind {
    return v === 'goal' ? 'goal' : v === 'test' ? 'test' : 'period'
  }

  /** Lệnh dùng cho nút Xem trước / Gửi ngay: kỳ = số giờ của chu kỳ (hoặc 24), chạm mốc = cửa sổ X giờ. */
  private dealsFor(c: ProfitCfg, kind: CardKind, now: number, t: Pick<Target, 'syms' | 'opt'>): { deals: Deal[]; hours: number } {
    const hours = kind === 'goal' ? c.window_h : c.every_h || 24
    return { deals: this.deals(c, now - hours * 3600, now, t), hours }
  }
}

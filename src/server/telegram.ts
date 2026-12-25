import type { IncomingMessage, ServerResponse } from 'node:http'
import { type SendOpts, parseSendOptsInput, sanitizeSendOpts, sameSendOpts, sendOptsFields, sendOptsJson, sendOptsOfJson, sendOptsView } from '../shared/send-options'
import { type ChartStyle, chartStyleJson, chartStyleOf, chartStyleOfJson, parseChartStyleInput, sameChartStyle } from '../shared/chart-style'
import { parseSkipInput, sameSkip, skipJson, skipOfJson } from '../shared/msg-skip'
import type { DatabaseSync } from 'node:sqlite'
import { SKEW_SEC, safeEqual, signBody } from '../shared/hmac'
import {
  MAX_TG_BOTS,
  MAX_TG_CHATS,
  TG_ID_RE,
  TG_TOMBSTONE_SEC,
  type TgCheck,
  type TgDoc,
  type TgRoute,
  botIdOfToken,
  checkTgBot,
  checkTgChat,
  cleanTgName,
  cleanToken,
  mergeTgDocs,
  newTgId,
  normalizeChatId,
  normalizeTgDoc,
  sameTgDoc,
  followOf,
  parseFollowInput,
  parseTgSymsInput,
  sameTgSyms,
  sanitizeTgDoc,
  sanitizeFollow,
  sanitizeTgSyms,
  tgRoutesOf,
  tgSymsOf,
  tokenHint,
} from '../shared/telegram'
import { type AlertTarget, type HealthCfg, applyHealthEdit, defaultHealthCfg, sanitizeHealthCfg, sendAlertTest } from '../shared/health'
import {
  type TgFormat,
  type TgTemplates,
  DEFAULT_TG_BRAND,
  applyFormatEdit,
  applyTemplateEdit,
  defaultTgFormat,
  previewTemplate,
  sameTemplates,
  sanitizeTemplates,
  sanitizeTgFormat,
  tgFormatMeta,
} from '../shared/tg-format'
import type { ServerConfig } from './config'
import type { Logger } from './log'
import { ZaloStore } from './zalo'
import { zlPartSize } from '../shared/zalo'
import { type PfPart, type ProfitCfg, pfCfgOf, pfFlat, restampPf, sanitizePfPart, sanitizeProfitCfg } from '../shared/profit-cfg'
import { type VpsSettings, type VsPart, restampVs, sanitizeVsPart, vsFlat } from '../shared/vps-settings'

/**
 * Bot và nhóm Telegram trên bản cài (VPS): lưu token + tên, chat ID + tên, gán bot cho chat, công tắc từng chat, nút Kiểm tra,
 * và đồng bộ hai chiều với Worker (Worker giữ bản chính khi VPS có kết nối Worker; xem docs/TELEGRAM.md).
 *
 * Bảng nằm trong cùng tệp SQLite của Server nhưng có phiên bản riêng (`meta.tg_schema`), không đụng danh sách migration của db.ts.
 * Token chỉ nằm ở Server: API cho trình duyệt chỉ trả `token_hint`.
 */

type BotRow = { id: string; name: string; token: string; username: string | null; bot_user_id: number | null; updated: number; deleted: number; check_at: number; check_json: string | null }
type ChatRow = {
  id: string
  name: string
  chat_id: string
  bot: string | null
  reply_prev: number
  enabled: number
  updated: number
  deleted: number
  chat_type: string | null
  title: string | null
  check_at: number
  check_json: string | null
  /** Mẫu tin riêng (JSON TgTemplates). NULL = chưa từng đặt (bản cũ). */
  tpl_json: string | null
  /** 1 = tin cập nhật chỉ gửi khi nhóm đã có tin Entry của cùng lệnh. */
  need_entry: number
  /** Symbol gửi Telegram (JSON mảng, `[]` = mọi symbol). NULL = chưa từng đặt: mặc định chỉ XAUUSD. */
  syms_json: string | null
  /** Link theo dõi ở dải cuối ảnh tổng kết lợi nhuận ('' = không vẽ). NULL = mặc định https://t.me/oceansignalgood. */
  follow_url: string | null
  /** 1 = nhóm nhận ảnh chart vị thế kèm tin Entry (bản 0.1.7, mặc định 0). */
  chart: number
  /** Loại tin không gửi vào nhóm (JSON mảng, src/shared/msg-skip.ts). NULL = chưa từng đặt (không bỏ gì). */
  skip_json: string | null
  /** Kiểu ảnh chart của nhóm (JSON, src/shared/chart-style.ts, bản 0.1.8). NULL = chưa từng đặt (mặc định). */
  chart_style_json: string | null
  /** Tùy chọn gửi (JSON, src/shared/send-options.ts, bản 0.2.2). NULL = chưa từng đặt (mặc định). */
  send_opts_json?: string | null
}

export type TgBotView = { id: string; name: string; token_hint: string; username: string | null; bot_user_id: number | null; chats: number; check: TgCheck | null; token_ok: boolean }
export type TgChatView = { id: string; name: string; chat_id: string; bot: string | null; reply_prev: boolean; enabled: boolean; need_entry: boolean; chat_type: string | null; title: string | null; check: TgCheck | null; tpl: TgTemplates; syms: string[]; syms_default: boolean; follow: string; follow_default: boolean; skip: string[]; chart: boolean; chart_style: ChartStyle } & ReturnType<typeof sendOptsView>
export type TgSyncView = { mode: 'worker' | 'local'; dirty: boolean; rev: number; at: number | null; error: string }
export type TgResult = { ok: true; [k: string]: unknown } | { ok: false; status: number; error: string }

const SCHEMA: string[] = [
  `CREATE TABLE tg_bots (
     id TEXT PRIMARY KEY, name TEXT NOT NULL, token TEXT NOT NULL, username TEXT, bot_user_id INTEGER,
     updated INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0, check_at INTEGER NOT NULL DEFAULT 0, check_json TEXT
   );
   CREATE TABLE tg_chats (
     id TEXT PRIMARY KEY, name TEXT NOT NULL, chat_id TEXT NOT NULL, bot TEXT,
     reply_prev INTEGER NOT NULL DEFAULT 1, enabled INTEGER NOT NULL DEFAULT 1,
     updated INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0,
     chat_type TEXT, title TEXT, check_at INTEGER NOT NULL DEFAULT 0, check_json TEXT
   );
   CREATE UNIQUE INDEX tg_chats_chat ON tg_chats (chat_id) WHERE deleted = 0;`,
  // 2: mẫu tin riêng của từng nhóm + công tắc "cần tin Entry làm mốc" (docs/TELEGRAM-TEMPLATES.md). Từ khóa nhận diện nằm ở meta.tg_fmt.
  `ALTER TABLE tg_chats ADD COLUMN tpl_json TEXT;
   ALTER TABLE tg_chats ADD COLUMN need_entry INTEGER NOT NULL DEFAULT 1;`,
  // 3: symbol gửi Telegram theo nhóm (NULL = mặc định chỉ XAUUSD).
  `ALTER TABLE tg_chats ADD COLUMN syms_json TEXT;`,
  // 4: link theo dõi ở dải cuối ảnh tổng kết lợi nhuận, riêng từng nhóm (NULL = mặc định).
  `ALTER TABLE tg_chats ADD COLUMN follow_url TEXT;`,
  // 5 (chart-capture, 0.1.7): ảnh chart vị thế kèm tin Entry, mặc định tắt.
  `ALTER TABLE tg_chats ADD COLUMN chart INTEGER NOT NULL DEFAULT 0;`,
  // 6: bỏ qua từng loại tin theo nhóm (msg-skip, NULL = không bỏ gì).
  `ALTER TABLE tg_chats ADD COLUMN skip_json TEXT;`,
  // 7 (chart-style, 0.1.8): kiểu ảnh chart theo nhóm (NULL = mặc định: nền tối, BUY/SELL, nến theo khung Entry).
  `ALTER TABLE tg_chats ADD COLUMN chart_style_json TEXT;`,
  // 8 (send-options, 0.2.2 Beta): kiểu gửi ảnh chart (chung tin Entry / riêng) + tự thả emoji (JSON, NULL = mặc định).
  `ALTER TABLE tg_chats ADD COLUMN send_opts_json TEXT;`,
]

const SYNC_TIMEOUT_MS = 15_000
const parseCheck = (j: string | null): TgCheck | null => {
  if (!j) return null
  try {
    return JSON.parse(j) as TgCheck
  } catch {
    return null
  }
}
const parseTpl = (j: string | null): TgTemplates | undefined => {
  if (j === null) return undefined
  try {
    return sanitizeTemplates(JSON.parse(j)) ?? {}
  } catch {
    return {}
  }
}
const withTpl = (t: TgTemplates | undefined): { tpl?: TgTemplates } => (t === undefined ? {} : { tpl: t })
const parseSyms = (j: string | null): string[] | undefined => {
  if (j === null) return undefined
  try {
    return sanitizeTgSyms(JSON.parse(j))
  } catch {
    return undefined
  }
}
const withSyms = (x: string[] | undefined): { syms?: string[] } => (x === undefined ? {} : { syms: x })
const withFollow = (j: string | null): { follow?: string } => {
  const f = j === null ? undefined : sanitizeFollow(j)
  return f === undefined ? {} : { follow: f }
}
const withSkip = (j: string | null | undefined): { skip?: string[] } => {
  const k = skipOfJson(j)
  return k === undefined ? {} : { skip: k }
}
const withChartStyle = (j: string | null | undefined): { chart_style?: ChartStyle } => {
  const s = chartStyleOfJson(j)
  return s === undefined ? {} : { chart_style: s }
}
const flag = (v: unknown): boolean | null => (v === true || v === 1 ? true : v === false || v === 0 ? false : null)

export type TgDeps = {
  cfg: ServerConfig
  clock: () => number
  log: Logger
  /** Gọi Telegram và Worker (test thay bằng bản giả). */
  fetchFn?: typeof fetch
}

export type TgHttpHelpers = {
  json: (res: ServerResponse, code: number, body: unknown) => void
  readBody: (req: IncomingMessage, max?: number) => Promise<string>
  /** Người gọi đang ngồi trên chính VPS (điều kiện trang Cài đặt). */
  local: boolean
}

export class TgService {
  private chain: Promise<unknown> = Promise.resolve()
  private kickTimer: NodeJS.Timeout | null = null
  /** Lần gần nhất Worker báo (qua /api/pull hoặc /api/tg/notify) rev bản Telegram của nó. */
  private remoteRev = 0
  /** Bot + nhóm Zalo (src/server/zalo.ts): đồng bộ cùng bản Telegram. zalo-manage dựng route/giao diện trên đối tượng này. */
  readonly zalo: ZaloStore

  constructor(
    private readonly db: DatabaseSync,
    private readonly d: TgDeps,
  ) {
    this.db.exec('CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)')
    const v = Number(this.meta('tg_schema') ?? '0')
    for (let i = v; i < SCHEMA.length; i++) {
      this.db.exec('BEGIN')
      try {
        this.db.exec(SCHEMA[i] as string)
        this.setMeta('tg_schema', String(i + 1))
        this.db.exec('COMMIT')
      } catch (e) {
        this.db.exec('ROLLBACK')
        throw e
      }
    }
    this.prune()
    this.zalo = new ZaloStore(db, { clock: d.clock, log: d.log, fetchFn: () => this.f, onChange: () => this.changed(), format: () => this.format() })
  }

  private get now(): number {
    return this.d.clock()
  }
  private get f(): typeof fetch {
    return this.d.fetchFn ?? fetch
  }
  private meta(k: string): string | null {
    const r = this.db.prepare('SELECT v FROM meta WHERE k = ?').get(k) as { v: string } | undefined
    return r?.v ?? null
  }
  private setMeta(k: string, v: string): void {
    this.db.prepare('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, v)
  }
  private tx<T>(fn: () => T): T {
    this.db.exec('BEGIN')
    try {
      const r = fn()
      this.db.exec('COMMIT')
      return r
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }

  private prune(): void {
    const cut = this.now - TG_TOMBSTONE_SEC
    this.db.prepare('DELETE FROM tg_bots WHERE deleted = 1 AND updated < ?').run(cut)
    this.db.prepare('DELETE FROM tg_chats WHERE deleted = 1 AND updated < ?').run(cut)
  }

  /** Mốc `updated` cho một lần sửa: luôn lớn hơn mốc cũ để sửa hai lần trong cùng một giây vẫn thắng khi gộp. */
  private stamp(prev: number | undefined): number {
    return Math.max(this.now, (prev ?? 0) + 1)
  }

  private botRow(id: string): BotRow | undefined {
    return this.db.prepare('SELECT * FROM tg_bots WHERE id = ? AND deleted = 0').get(id) as BotRow | undefined
  }
  private chatRow(id: string): ChatRow | undefined {
    return this.db.prepare('SELECT * FROM tg_chats WHERE id = ? AND deleted = 0').get(id) as ChatRow | undefined
  }

  // ------------------------------------------------------------------ đọc

  /** Bản đồng bộ đầy đủ (có token và tombstone). Chỉ dùng phía Server, không bao giờ trả cho trình duyệt. */
  /** `sync = false`: bỏ phần ảnh tổng kết / cài đặt chung (đường đẩy tín hiệu chỉ cần bot + nhóm, khỏi đọc settings.json mỗi tín hiệu). */
  doc(sync = true): TgDoc {
    const bots = this.db.prepare('SELECT * FROM tg_bots ORDER BY id').all() as BotRow[]
    const chats = this.db.prepare('SELECT * FROM tg_chats ORDER BY id').all() as ChatRow[]
    return normalizeTgDoc(
      {
        v: 1,
        bots: bots.map((b) => (b.deleted ? { id: b.id, name: '', token: '', updated: b.updated, deleted: true as const } : { id: b.id, name: b.name, token: b.token, updated: b.updated })),
        chats: chats.map((c) =>
          c.deleted
            ? { id: c.id, name: '', chat_id: '', bot: null, reply_prev: true, enabled: true, updated: c.updated, deleted: true as const }
            : { id: c.id, name: c.name, chat_id: c.chat_id, bot: c.bot, reply_prev: c.reply_prev === 1, enabled: c.enabled === 1, updated: c.updated, ...(c.need_entry === 0 ? { need_entry: false as const } : {}), ...withTpl(parseTpl(c.tpl_json)), ...withSyms(parseSyms(c.syms_json)), ...withFollow(c.follow_url), ...withSkip(c.skip_json), chart: c.chart === 1, ...withChartStyle(c.chart_style_json), ...sendOptsFields(sendOptsOfJson(c.send_opts_json)) },
        ),
        ...this.healthPart(),
        ...(this.fmtStored() ? { fmt: this.fmtStored() as TgFormat } : {}),
        zl: this.zalo.part(),
        ...(sync ? this.pfDocPart() : {}),
        ...(sync ? this.vsDocPart() : {}),
      },
      this.now,
    )
  }

  // ------------------------------------------------------------------ ảnh tổng kết + cài đặt chung của VPS (bản 0.1.7, worker-parity)
  // Cấu hình ảnh tổng kết nằm ở meta.profit_cfg (ProfitReport đọc/ghi); mốc sửa từng trường ở meta.profit_part (src/shared/profit-cfg.ts).
  // Mỗi lần dựng bản đồng bộ, trường nào khác bản đã đóng mốc thì đóng mốc mới, nên mọi đường sửa trên VPS (trang Cài đặt, test) đều được tính.

  /**
   * Cài đặt chung của VPS (tài khoản, ánh xạ symbol, khung giờ, số ngày tự xóa) trong settings.json. app.ts gắn khi có trang Cài đặt
   * (SetupController); không gắn (test, chạy không có giao diện) thì bản đồng bộ không có phần `vs` và gộp giữ phần của Worker.
   */
  vsHook: { read: () => { settings: VpsSettings; eff: NonNullable<VsPart['eff']> }; write: (s: Record<string, unknown>) => boolean } | null = null

  private pfDocPart(): { pf?: PfPart } {
    const raw = this.meta('profit_cfg')
    const stored = this.storedPart('profit_part', sanitizePfPart)
    if (!raw) return stored ? { pf: stored } : {}
    let cfg: ProfitCfg
    try {
      cfg = sanitizeProfitCfg(JSON.parse(raw))
    } catch {
      return stored ? { pf: stored } : {}
    }
    const next = restampPf(stored, cfg, this.now)
    if (!stored || JSON.stringify(next) !== JSON.stringify(stored)) this.setMeta('profit_part', JSON.stringify(next))
    return { pf: next }
  }

  private vsDocPart(): { vs?: VsPart } {
    if (!this.vsHook) return {}
    let cur: ReturnType<NonNullable<TgService['vsHook']>['read']>
    try {
      cur = this.vsHook.read()
    } catch {
      return {}
    }
    const stored = this.storedPart('vs_part', sanitizeVsPart)
    const next = restampVs(stored, cur.settings, this.now)
    if (!stored || JSON.stringify(next) !== JSON.stringify({ v: stored.v, at: stored.at })) this.setMeta('vs_part', JSON.stringify(next))
    return { vs: { ...next, eff: cur.eff } }
  }

  private storedPart<T>(k: string, fn: (v: unknown) => T | undefined): T | undefined {
    const j = this.meta(k)
    if (!j) return undefined
    try {
      return fn(JSON.parse(j))
    } catch {
      return undefined
    }
  }

  /** Bản Worker gửi về có phần ảnh tổng kết: ghi cấu hình (đã kiểm) + mốc. Đổi tài khoản mốc thì cửa sổ chạm mốc tính lại từ bây giờ. */
  private writePf(part: PfPart): void {
    const cfg = pfCfgOf(part)
    let beforeLogin: string | null = null
    try {
      beforeLogin = sanitizeProfitCfg(JSON.parse(this.meta('profit_cfg') ?? 'null')).login
    } catch {
      beforeLogin = null
    }
    // Giá trị sau khi kiểm có thể khác chữ gửi về (ví dụ chữ mặc định cũ): ghi đúng giá trị đã kiểm, GIỮ mốc, để lần dựng sau không đóng mốc mới.
    const flat = pfFlat(cfg)
    const norm: PfPart = { v: { ...part.v }, at: { ...part.at } }
    for (const k of Object.keys(norm.v)) if (k in flat && norm.v[k] !== null) norm.v[k] = flat[k]
    for (const k of Object.keys(flat)) if (!(k in norm.v)) { norm.v[k] = flat[k]; norm.at[k] = 1 }
    this.setMeta('profit_cfg', JSON.stringify(cfg))
    this.setMeta('profit_part', JSON.stringify(restampPf(norm, cfg, 1)))
    if (beforeLogin !== cfg.login) this.setMeta('profit_goal_map', '{}')
  }

  /** Bản Worker gửi về có phần cài đặt chung: áp các khóa khác với settings.json (không dựng lại kết nối Worker), ghi mốc. */
  private writeVs(part: VsPart): void {
    if (!this.vsHook) return
    const cur = this.vsHook.read().settings
    const flat = vsFlat(cur)
    const edit: Record<string, unknown> = {}
    for (const k of Object.keys(part.v)) if (JSON.stringify(part.v[k]) !== JSON.stringify(flat[k] ?? null)) edit[k] = part.v[k]
    if (Object.keys(edit).length > 0 && !this.vsHook.write(edit)) this.d.log.warn('telegram: không áp được cài đặt chung từ Worker (giữ cài đặt trên VPS)')
    const after = vsFlat(this.vsHook.read().settings)
    const norm: VsPart = { v: {}, at: {} }
    for (const k of Object.keys(after)) {
      norm.v[k] = after[k]
      norm.at[k] = part.at[k] ?? 1
    }
    this.setMeta('vs_part', JSON.stringify(restampVs(norm, this.vsHook.read().settings, 1)))
  }

  /** Có sửa tại chỗ ngoài các route /api/tg (ảnh tổng kết, cài đặt chung): đánh dấu cần gửi lên Worker. */
  localChanged(): void {
    this.changed()
  }

  // ------------------------------------------------------------------ cảnh báo sức khỏe hệ thống (src/shared/health.ts, src/server/health.ts)

  /** Trạng thái/kết quả của bộ theo dõi (main.ts gắn vào) để trang Cài đặt hiện các sự cố đang có. */
  healthStatus: (() => unknown) | null = null

  private healthPart(): { health?: HealthCfg } {
    const raw = this.meta('tg_health')
    if (!raw) return {}
    try {
      const h = sanitizeHealthCfg(JSON.parse(raw))
      return h ? { health: h } : {}
    } catch {
      return {}
    }
  }

  /** Cấu hình cảnh báo đang dùng (chưa ai đặt = mặc định: chưa có nhóm nào nên không gửi gì). */
  healthCfg(): HealthCfg {
    return this.healthPart().health ?? defaultHealthCfg()
  }

  /** Các nhóm nhận cảnh báo còn gửi được (chưa xóa, có bot còn sống). Có token: chỉ dùng phía Server. */
  alertTargets(cfg: HealthCfg = this.healthCfg()): Map<string, AlertTarget> {
    const out = new Map<string, AlertTarget>()
    for (const id of cfg.chats) {
      const c = this.chatRow(id)
      const b = c?.bot ? this.botRow(c.bot) : undefined
      if (c && b) out.set(id, { id, name: c.name, chat_id: c.chat_id, token: b.token })
    }
    return out
  }

  setHealth(body: Record<string, unknown>): TgResult {
    const live = new Set((this.db.prepare('SELECT id FROM tg_chats WHERE deleted = 0').all() as { id: string }[]).map((r) => r.id))
    const r = applyHealthEdit(this.healthCfg(), body, live, this.now)
    if (!r.ok) return { ok: false, status: 400, error: r.error }
    this.setMeta('tg_health', JSON.stringify(r.cfg))
    this.changed()
    return { ok: true, health: r.cfg }
  }

  private healthView(): Record<string, unknown> {
    const cfg = this.healthCfg()
    const targets = this.alertTargets(cfg)
    return { ok: true, health: cfg, missing: cfg.chats.filter((id) => !targets.has(id)), status: this.healthStatus?.() ?? null }
  }

  async testHealth(): Promise<TgResult> {
    const targets = [...this.alertTargets().values()]
    if (targets.length === 0) return { ok: false, status: 400, error: 'Chưa chọn nhóm nhận cảnh báo nào (hoặc nhóm đã chọn chưa gán bot). Chọn nhóm rồi bấm Lưu trước.' }
    const results = await sendAlertTest(targets, `${this.format().brand || DEFAULT_TG_BRAND} · ${this.d.cfg.serverId || 'VPS'}`, this.f, this.now)
    return { ok: true, results }
  }

  /** Từ khóa + múi giờ đã lưu (null = chưa từng sửa: dùng mặc định). */
  private fmtStored(): TgFormat | undefined {
    const j = this.meta('tg_fmt')
    if (!j) return undefined
    try {
      return sanitizeTgFormat(JSON.parse(j))
    } catch {
      return undefined
    }
  }
  /** Từ khóa + múi giờ đang dùng. */
  format(): TgFormat {
    return this.fmtStored() ?? defaultTgFormat()
  }

  /** Các chat sẽ nhận tín hiệu (đang bật, có bot). Dành cho đường đẩy tín hiệu sang Telegram. */
  /** Kiểu ảnh chart đã lưu của một nhóm Telegram (`c_…`) hoặc Zalo (`zg_…`), kể cả nhóm đang tắt (nút xem trước). */
  chartStyleOf(group: string): ChartStyle | undefined {
    const c = this.db.prepare('SELECT chart_style_json FROM tg_chats WHERE id = ? AND deleted = 0').get(group) as { chart_style_json: string | null } | undefined
    if (c) return chartStyleOfJson(c.chart_style_json)
    return this.zalo.part().groups.find((g) => g.id === group && !g.deleted)?.chart_style
  }

  routes(): TgRoute[] {
    return tgRoutesOf(this.doc(false))
  }

  syncView(): TgSyncView {
    const at = Number(this.meta('tg_sync_at') ?? '0')
    return { mode: this.d.cfg.workerUrl ? 'worker' : 'local', dirty: this.meta('tg_dirty') === '1', rev: Number(this.meta('tg_rev') ?? '0'), at: at > 0 ? at : null, error: this.meta('tg_sync_error') ?? '' }
  }

  view(): { sync: TgSyncView; bots: TgBotView[]; chats: TgChatView[]; limits: { bots: number; chats: number }; fmt: TgFormat; fmt_meta: ReturnType<typeof tgFormatMeta> } {
    const bots = this.db.prepare('SELECT * FROM tg_bots WHERE deleted = 0 ORDER BY name COLLATE NOCASE, id').all() as BotRow[]
    const chats = this.db.prepare('SELECT * FROM tg_chats WHERE deleted = 0 ORDER BY name COLLATE NOCASE, id').all() as ChatRow[]
    const used = new Map<string, number>()
    for (const c of chats) if (c.bot) used.set(c.bot, (used.get(c.bot) ?? 0) + 1)
    return {
      sync: this.syncView(),
      limits: { bots: MAX_TG_BOTS, chats: MAX_TG_CHATS },
      bots: bots.map((b) => ({ id: b.id, name: b.name, token_hint: tokenHint(b.token), username: b.username, bot_user_id: b.bot_user_id ?? botIdOfToken(b.token), chats: used.get(b.id) ?? 0, check: parseCheck(b.check_json), token_ok: true })),
      chats: chats.map((c) => this.chatView(c)),
      fmt: this.format(),
      fmt_meta: tgFormatMeta(),
    }
  }

  private chatView(c: ChatRow): TgChatView {
    return { id: c.id, name: c.name, chat_id: c.chat_id, bot: c.bot, reply_prev: c.reply_prev === 1, enabled: c.enabled === 1, need_entry: c.need_entry !== 0, chat_type: c.chat_type, title: c.title, check: parseCheck(c.check_json), tpl: parseTpl(c.tpl_json) ?? {}, syms: tgSymsOf(withSyms(parseSyms(c.syms_json))), syms_default: parseSyms(c.syms_json) === undefined, follow: followOf(withFollow(c.follow_url)), follow_default: withFollow(c.follow_url).follow === undefined, skip: withSkip(c.skip_json).skip ?? [], chart: c.chart === 1, chart_style: chartStyleOf(chartStyleOfJson(c.chart_style_json)), ...sendOptsView(sendOptsOfJson(c.send_opts_json), 'tg') }
  }

  // ------------------------------------------------------------------ sửa

  private conflictText(chatId: string, exceptId: string | null): string | null {
    const ex = this.db.prepare('SELECT c.name, b.name AS bot_name FROM tg_chats c LEFT JOIN tg_bots b ON b.id = c.bot AND b.deleted = 0 WHERE c.chat_id = ? AND c.deleted = 0 AND c.id <> ?').get(chatId, exceptId ?? '') as
      | { name: string; bot_name: string | null }
      | undefined
    if (!ex) return null
    return `Chat ID ${chatId} đã có trong danh sách ("${ex.name}"${ex.bot_name ? `, bot "${ex.bot_name}"` : ''}). Mỗi nhóm chỉ gắn một bot: sửa dòng đó thay vì thêm mới.`
  }

  private tokenTaken(token: string, exceptId: string | null): string | null {
    const ex = this.db.prepare('SELECT name FROM tg_bots WHERE token = ? AND deleted = 0 AND id <> ?').get(token, exceptId ?? '') as { name: string } | undefined
    return ex ? `Token này đã được lưu với tên "${ex.name}".` : null
  }

  createBot(b: Record<string, unknown>): TgResult {
    const name = cleanTgName(b.name)
    const token = cleanToken(b.token)
    if (!name) return { ok: false, status: 400, error: 'Nhập tên để nhận ra bot (ví dụ: Bot tín hiệu VIP).' }
    if (!token) return { ok: false, status: 400, error: 'Token không đúng dạng. Token lấy ở BotFather, dạng 123456789:AAE… (số, dấu hai chấm, rồi khoảng 35 ký tự).' }
    const live = (this.db.prepare('SELECT COUNT(*) AS c FROM tg_bots WHERE deleted = 0').get() as { c: number }).c
    if (live >= MAX_TG_BOTS) return { ok: false, status: 400, error: `Tối đa ${MAX_TG_BOTS} bot.` }
    const taken = this.tokenTaken(token, null)
    if (taken) return { ok: false, status: 409, error: taken }
    const id = newTgId('b')
    this.db.prepare('INSERT INTO tg_bots (id, name, token, bot_user_id, updated) VALUES (?,?,?,?,?)').run(id, name, token, botIdOfToken(token), this.stamp(undefined))
    this.changed()
    return { ok: true, id }
  }

  updateBot(id: string, b: Record<string, unknown>): TgResult {
    const ex = this.botRow(id)
    if (!ex) return { ok: false, status: 404, error: 'Không có bot này (có thể vừa bị xóa ở Worker).' }
    const name = 'name' in b ? cleanTgName(b.name) : ex.name
    if (!name) return { ok: false, status: 400, error: 'Tên bot không được để trống.' }
    let token = ex.token
    if (typeof b.token === 'string' && b.token.trim() !== '') {
      const t = cleanToken(b.token)
      if (!t) return { ok: false, status: 400, error: 'Token mới không đúng dạng (123456789:AAE…). Để trống nếu không đổi token.' }
      const taken = this.tokenTaken(t, id)
      if (taken) return { ok: false, status: 409, error: taken }
      token = t
    }
    const tokenChanged = token !== ex.token
    if (name === ex.name && !tokenChanged) return { ok: true, id, changed: false }
    this.db
      .prepare(`UPDATE tg_bots SET name = ?, token = ?, updated = ?${tokenChanged ? ', username = NULL, bot_user_id = ?, check_at = 0, check_json = NULL' : ''} WHERE id = ?`)
      .run(...((tokenChanged ? [name, token, this.stamp(ex.updated), botIdOfToken(token), id] : [name, token, this.stamp(ex.updated), id]) as never[]))
    if (tokenChanged) this.db.prepare('UPDATE tg_chats SET check_at = 0, check_json = NULL WHERE bot = ?').run(id)
    this.changed()
    return { ok: true, id, changed: true }
  }

  deleteBot(id: string): TgResult {
    const ex = this.botRow(id)
    if (!ex) return { ok: false, status: 404, error: 'Không có bot này.' }
    const freed = this.tx(() => {
      const rows = this.db.prepare('SELECT id, updated FROM tg_chats WHERE bot = ? AND deleted = 0').all(id) as { id: string; updated: number }[]
      for (const r of rows) this.db.prepare('UPDATE tg_chats SET bot = NULL, updated = ?, check_at = 0, check_json = NULL WHERE id = ?').run(this.stamp(r.updated), r.id)
      // Tombstone: xóa token ngay, chỉ giữ ID + mốc để bên kia (Worker) xóa theo.
      this.db.prepare("UPDATE tg_bots SET deleted = 1, name = '', token = '', username = NULL, check_json = NULL, updated = ? WHERE id = ?").run(this.stamp(ex.updated), id)
      return rows.length
    })
    this.changed()
    return { ok: true, id, unassigned: freed }
  }

  createChat(b: Record<string, unknown>): TgResult {
    const name = cleanTgName(b.name)
    const chatId = normalizeChatId(b.chat_id)
    if (!name) return { ok: false, status: 400, error: 'Nhập tên để nhận ra nhóm/kênh (ví dụ: Nhóm VIP XAUUSD).' }
    if (!chatId) return { ok: false, status: 400, error: 'Chat ID không đúng. Dùng số (nhóm/kênh thường bắt đầu bằng -100…, chat riêng là số dương) hoặc @tên_kênh công khai.' }
    const live = (this.db.prepare('SELECT COUNT(*) AS c FROM tg_chats WHERE deleted = 0').get() as { c: number }).c
    if (live >= MAX_TG_CHATS) return { ok: false, status: 400, error: `Tối đa ${MAX_TG_CHATS} nhóm/kênh.` }
    const conflict = this.conflictText(chatId, null)
    if (conflict) return { ok: false, status: 409, error: conflict }
    let bot: string | null = null
    if (b.bot !== undefined && b.bot !== null && b.bot !== '') {
      if (typeof b.bot !== 'string' || !this.botRow(b.bot)) return { ok: false, status: 400, error: 'Bot được chọn không còn tồn tại. Tải lại trang.' }
      bot = b.bot
    }
    let syms: string[] | null = null
    if ('syms' in b) {
      const sr = parseTgSymsInput(b.syms)
      if (!sr.ok) return { ok: false, status: 400, error: sr.error }
      syms = sr.value
    }
    let follow: string | null = null
    if ('follow' in b) {
      const fr = parseFollowInput(b.follow)
      if (!fr.ok) return { ok: false, status: 400, error: fr.error }
      follow = fr.value
    }
    const sk = 'skip' in b ? parseSkipInput(b.skip) : null
    if (sk && !sk.ok) return { ok: false, status: 400, error: sk.error }
    const cs = 'chart_style' in b ? parseChartStyleInput(b.chart_style) : null
    if (cs && !cs.ok) return { ok: false, status: 400, error: cs.error }
    const so = parseSendOptsInput(b, undefined, 'tg')
    if (!so.ok) return { ok: false, status: 400, error: so.error }
    const id = newTgId('c')
    this.db
      .prepare("INSERT INTO tg_chats (id, name, chat_id, bot, reply_prev, enabled, need_entry, updated, tpl_json, syms_json, follow_url) VALUES (?,?,?,?,?,?,?,?,'{}',?,?)")
      .run(id, name, chatId, bot, flag(b.reply_prev) === false ? 0 : 1, flag(b.enabled) === false ? 0 : 1, flag(b.need_entry) === false ? 0 : 1, this.stamp(undefined), syms === null ? null : JSON.stringify(syms), follow)
    if (sk?.ok) this.db.prepare('UPDATE tg_chats SET skip_json = ? WHERE id = ?').run(skipJson(sk.value), id)
    // Ảnh chart vị thế (chart-capture): mặc định tắt.
    if (flag(b.chart) === true) this.db.prepare('UPDATE tg_chats SET chart = 1 WHERE id = ?').run(id)
    // Kiểu ảnh chart (chart-style): câu riêng.
    if (cs?.ok) this.db.prepare('UPDATE tg_chats SET chart_style_json = ? WHERE id = ?').run(chartStyleJson(cs.value), id)
    // Tùy chọn gửi (send-options, 0.2.2): câu riêng.
    if (so.touched) this.setSendOpts(id, so.value)
    this.changed()
    return { ok: true, id }
  }

  updateChat(id: string, b: Record<string, unknown>): TgResult {
    const ex = this.chatRow(id)
    if (!ex) return { ok: false, status: 404, error: 'Không có nhóm/kênh này (có thể vừa bị xóa ở Worker).' }
    const name = 'name' in b ? cleanTgName(b.name) : ex.name
    if (!name) return { ok: false, status: 400, error: 'Tên nhóm/kênh không được để trống.' }
    const chatId = 'chat_id' in b ? normalizeChatId(b.chat_id) : ex.chat_id
    if (!chatId) return { ok: false, status: 400, error: 'Chat ID không đúng. Dùng số (-100…) hoặc @tên_kênh công khai.' }
    if (chatId !== ex.chat_id) {
      const conflict = this.conflictText(chatId, id)
      if (conflict) return { ok: false, status: 409, error: conflict }
    }
    let bot = ex.bot
    if ('bot' in b) {
      if (b.bot === null || b.bot === '') bot = null
      else if (typeof b.bot !== 'string' || !this.botRow(b.bot)) return { ok: false, status: 400, error: 'Bot được chọn không còn tồn tại. Tải lại trang.' }
      else bot = b.bot
    }
    const rp = 'reply_prev' in b ? flag(b.reply_prev) : ex.reply_prev === 1
    const en = 'enabled' in b ? flag(b.enabled) : ex.enabled === 1
    const ne = 'need_entry' in b ? flag(b.need_entry) : ex.need_entry !== 0
    if (rp === null || en === null || ne === null) return { ok: false, status: 400, error: 'Công tắc phải là bật/tắt.' }
    // Ảnh chart vị thế kèm tin Entry (chart-capture).
    const ch = 'chart' in b ? flag(b.chart) : ex.chart === 1
    if (ch === null) return { ok: false, status: 400, error: 'Công tắc phải là bật/tắt.' }
    const chartChanged = ch !== (ex.chart === 1)
    const oldTpl = parseTpl(ex.tpl_json)
    const tp = 'tpl' in b ? applyTemplateEdit(oldTpl ?? {}, b.tpl) : { ok: true as const, value: oldTpl }
    if (!tp.ok) return { ok: false, status: 400, error: tp.error }
    const oldSyms = parseSyms(ex.syms_json)
    let syms = oldSyms
    if ('syms' in b) {
      const sr = parseTgSymsInput(b.syms)
      if (!sr.ok) return { ok: false, status: 400, error: sr.error }
      syms = sr.value ?? undefined
    }
    let follow = ex.follow_url
    if ('follow' in b) {
      const fr = parseFollowInput(b.follow)
      if (!fr.ok) return { ok: false, status: 400, error: fr.error }
      follow = fr.value
    }
    // Bỏ qua loại tin (msg-skip): ghi bằng câu UPDATE riêng bên dưới.
    const oldSkip = skipOfJson(ex.skip_json)
    const sk = 'skip' in b ? parseSkipInput(b.skip) : null
    if (sk && !sk.ok) return { ok: false, status: 400, error: sk.error }
    const skipChanged = sk !== null && sk.ok && (oldSkip === undefined || !sameSkip(oldSkip, sk.value))
    // Kiểu ảnh chart (chart-style): phần gửi lên gộp vào kiểu đang có; null = về mặc định. Câu UPDATE riêng bên dưới.
    const oldStyle = chartStyleOfJson(ex.chart_style_json)
    const cs = 'chart_style' in b ? parseChartStyleInput(b.chart_style, oldStyle) : null
    if (cs && !cs.ok) return { ok: false, status: 400, error: cs.error }
    const styleChanged = cs !== null && cs.ok && (oldStyle === undefined || !sameChartStyle(oldStyle, cs.value))
    // Tùy chọn gửi (send-options, 0.2.2): câu UPDATE riêng bên dưới.
    const oldSend = sendOptsOfJson(ex.send_opts_json)
    const so = parseSendOptsInput(b, oldSend, 'tg')
    if (!so.ok) return { ok: false, status: 400, error: so.error }
    const sendChanged = so.touched && (oldSend === undefined || !sameSendOpts(oldSend, so.value))
    const same = follow === ex.follow_url && name === ex.name && chatId === ex.chat_id && bot === ex.bot && rp === (ex.reply_prev === 1) && en === (ex.enabled === 1) && ne === (ex.need_entry !== 0) && (!('tpl' in b) || (oldTpl !== undefined && sameTemplates(oldTpl, tp.value))) && sameTgSyms(oldSyms, syms)
    if (same && !skipChanged && !chartChanged && !styleChanged && !sendChanged) return { ok: true, id, changed: false }
    const resetCheck = chatId !== ex.chat_id || bot !== ex.bot
    this.db
      .prepare(`UPDATE tg_chats SET name = ?, chat_id = ?, bot = ?, reply_prev = ?, enabled = ?, need_entry = ?, tpl_json = ?, syms_json = ?, follow_url = ?, updated = ?${resetCheck ? ', check_at = 0, check_json = NULL, chat_type = NULL, title = NULL' : ''} WHERE id = ?`)
      .run(name, chatId, bot, rp ? 1 : 0, en ? 1 : 0, ne ? 1 : 0, tp.value === undefined ? null : JSON.stringify(tp.value), syms === undefined ? null : JSON.stringify(syms), follow, this.stamp(ex.updated), id)
    if (skipChanged && sk?.ok) this.db.prepare('UPDATE tg_chats SET skip_json = ? WHERE id = ?').run(skipJson(sk.value), id)
    if (chartChanged) this.db.prepare('UPDATE tg_chats SET chart = ? WHERE id = ?').run(ch ? 1 : 0, id)
    if (styleChanged && cs?.ok) this.db.prepare('UPDATE tg_chats SET chart_style_json = ? WHERE id = ?').run(chartStyleJson(cs.value), id)
    if (sendChanged) this.setSendOpts(id, so.value)
    this.changed()
    return { ok: true, id, changed: true }
  }

  /** Ghi tùy chọn gửi của một nhóm (send-options, 0.2.2). */
  private setSendOpts(id: string, o: SendOpts | undefined): void {
    this.db.prepare('UPDATE tg_chats SET send_opts_json = ? WHERE id = ?').run(sendOptsJson(o), id)
  }

  deleteChat(id: string): TgResult {
    const ex = this.chatRow(id)
    if (!ex) return { ok: false, status: 404, error: 'Không có nhóm/kênh này.' }
    this.db
      .prepare("UPDATE tg_chats SET deleted = 1, name = '', chat_id = '', bot = NULL, check_json = NULL, updated = ? WHERE id = ?")
      .run(this.stamp(ex.updated), id)
    this.changed()
    return { ok: true, id }
  }

  /** Sửa từ khóa nhận diện / múi giờ của cả VPS. `{reset: true}` = về mặc định. */
  setFormat(b: Record<string, unknown>): TgResult {
    const cur = this.format()
    const r = applyFormatEdit(cur, b, this.stamp(this.fmtStored()?.updated))
    if (!r.ok) return { ok: false, status: 400, error: r.error }
    if (this.fmtStored() && JSON.stringify({ ...r.value, updated: 0 }) === JSON.stringify({ ...cur, updated: 0 })) return { ok: true, changed: false, fmt: cur }
    this.setMeta('tg_fmt', JSON.stringify(r.value))
    this.changed()
    return { ok: true, changed: true, fmt: r.value }
  }

  /** Xem trước một mẫu (không gửi gì). */
  preview(b: Record<string, unknown>): TgResult {
    const r = previewTemplate(b, this.format(), this.now)
    return r.ok ? { ...r, ok: true } : { ok: false, status: 400, error: r.error }
  }

  /** Nhóm đã lên supergroup (Telegram trả migrate_to_chat_id): đổi chat ID, giữ nguyên mọi thứ khác. Đường gửi tin cũng gọi hàm này. */
  migrateChat(id: string, newChatId: string): boolean {
    const ex = this.chatRow(id)
    const n = normalizeChatId(newChatId)
    if (!ex || !n || n === ex.chat_id || this.conflictText(n, id)) return false
    this.db.prepare('UPDATE tg_chats SET chat_id = ?, updated = ? WHERE id = ?').run(n, this.stamp(ex.updated), id)
    this.d.log.info(`telegram: chat "${ex.name}" đổi chat ID ${ex.chat_id} -> ${n} (nhóm lên supergroup)`)
    this.changed()
    return true
  }

  // ------------------------------------------------------------------ kiểm tra (không gửi tin)

  async checkBot(id: string): Promise<TgResult> {
    const ex = this.botRow(id)
    if (!ex) return { ok: false, status: 404, error: 'Không có bot này.' }
    const check = await checkTgBot(this.f, ex.token, this.now)
    // Chỉ lưu kết quả nếu bot vẫn còn và token không đổi trong lúc chờ Telegram.
    this.db
      .prepare('UPDATE tg_bots SET check_at = ?, check_json = ?, username = COALESCE(?, username), bot_user_id = COALESCE(?, bot_user_id) WHERE id = ? AND token = ? AND deleted = 0')
      .run(check.at, JSON.stringify(check), check.bot?.username ?? null, check.bot?.id ?? null, id, ex.token)
    return { ok: true, check }
  }

  async checkChat(id: string): Promise<TgResult> {
    const ex = this.chatRow(id)
    if (!ex) return { ok: false, status: 404, error: 'Không có nhóm/kênh này.' }
    if (!ex.bot) return { ok: false, status: 400, error: 'Nhóm này chưa gán bot. Chọn bot rồi bấm Kiểm tra.' }
    const bot = this.botRow(ex.bot)
    if (!bot) return { ok: false, status: 400, error: 'Bot của nhóm này không còn. Chọn bot khác.' }
    const so = sendOptsOfJson(ex.send_opts_json)
    const check = await checkTgChat(this.f, bot.token, ex.chat_id, this.now, so?.auto_react_enabled ? { react: so.auto_react_emojis } : {})
    let migrated = false
    if (check.migrated_to && this.migrateChat(id, check.migrated_to)) migrated = true
    else if (check.migrated_to) check.items.push({ key: 'migrate_conflict', ok: null, text: `Chat ID mới ${check.migrated_to} đã có ở dòng khác nên chưa tự đổi. Xóa dòng trùng rồi kiểm tra lại.` })
    this.db
      .prepare('UPDATE tg_chats SET check_at = ?, check_json = ?, chat_type = COALESCE(?, chat_type), title = COALESCE(?, title) WHERE id = ? AND deleted = 0')
      .run(check.at, JSON.stringify(check), check.chat?.type ?? null, check.chat?.title ?? null, id)
    if (check.bot) this.db.prepare('UPDATE tg_bots SET username = ?, bot_user_id = ? WHERE id = ? AND token = ?').run(check.bot.username, check.bot.id, bot.id, bot.token)
    const row = this.chatRow(id)
    return { ok: true, check, migrated, chat: row ? this.chatView(row) : null }
  }

  // ------------------------------------------------------------------ đồng bộ với Worker

  /** Có thay đổi tại VPS: đánh dấu chưa đồng bộ và (nếu có Worker) gửi lên sớm. */
  private changed(): void {
    this.setMeta('tg_dirty', '1')
    this.kick()
  }

  private target(): string {
    return `${this.d.cfg.workerUrl}|${this.d.cfg.serverId}`
  }

  /** Gộp các lần gọi trong 300 ms rồi đồng bộ một lần (chạy nối đuôi, không bao giờ hai lần chồng nhau). */
  kick(force = false): void {
    if (!this.d.cfg.workerUrl || !this.d.cfg.syncKey) return
    if (force) this.forceFetch = true
    if (this.kickTimer) return
    this.kickTimer = setTimeout(() => {
      this.kickTimer = null
      void this.syncNow().catch(() => undefined)
    }, 300)
    this.kickTimer.unref()
  }
  private forceFetch = false

  /** Worker báo rev bản Telegram của nó (kèm mỗi lần kéo bù). */
  onPull(data: { tg_rev?: unknown }): void {
    const r = data.tg_rev
    if (typeof r === 'number' && Number.isInteger(r) && r >= 0) this.remoteRev = r
    const fresh = this.meta('tg_target') !== this.target()
    if (fresh || this.meta('tg_dirty') === '1' || this.remoteRev > Number(this.meta('tg_rev') ?? '0')) this.kick()
  }

  private headers(): Record<string, string> {
    const { cfg } = this.d
    return { authorization: `Bearer ${cfg.syncKey}`, 'content-type': 'application/json', ...(cfg.serverId ? { 'x-ocean-server': cfg.serverId } : {}) }
  }

  /** Một lượt đồng bộ: có sửa tại chỗ (hoặc Worker mới) thì gửi lên để Worker gộp; ngược lại tải bản mới hơn về. */
  syncNow(): Promise<boolean> {
    const p = this.chain.then(() => this.doSync())
    this.chain = p.catch(() => undefined)
    return p
  }

  private async doSync(): Promise<boolean> {
    const { cfg, log } = this.d
    if (!cfg.workerUrl || !cfg.syncKey) return false
    const target = this.target()
    // Đổi sang Worker/Server ID khác (dán mã kết nối mới): coi như chưa đồng bộ lần nào, gửi bản đang có lên để gộp.
    if (this.meta('tg_target') !== target) {
      this.setMeta('tg_rev', '0')
      const d = this.doc()
      if (d.bots.length + d.chats.length + zlPartSize(d.zl) > 0 || d.pf || d.vs) this.setMeta('tg_dirty', '1')
    }
    const dirty = this.meta('tg_dirty') === '1'
    const rev = Number(this.meta('tg_rev') ?? '0')
    const force = this.forceFetch
    this.forceFetch = false
    if (!dirty && !force && this.remoteRev <= rev && this.meta('tg_target') === target) return true
    const sent = this.doc()
    try {
      const res = await this.f(`${cfg.workerUrl}/api/telegram`, {
        method: dirty ? 'PUT' : 'GET',
        headers: this.headers(),
        ...(dirty ? { body: JSON.stringify({ base_rev: rev, doc: sent }) } : {}),
        signal: AbortSignal.timeout(SYNC_TIMEOUT_MS),
      })
      if (!res.ok) {
        await res.body?.cancel()
        throw new Error(res.status === 404 ? 'Worker chưa có tính năng Telegram (cập nhật Worker)' : res.status === 503 ? 'Worker chưa đặt SYNC_KEY' : `HTTP ${res.status}`)
      }
      const j = (await res.json()) as { rev?: unknown; doc?: unknown }
      const newRev = typeof j.rev === 'number' && Number.isInteger(j.rev) && j.rev >= 0 ? j.rev : null
      if (newRev === null) throw new Error('Worker trả dữ liệu không đọc được')
      const remote = sanitizeTgDoc(j.doc)
      this.tx(() => {
        // Trong lúc chờ Worker người dùng có thể vừa sửa tiếp: gộp phần sửa mới vào bản Worker trả về, phần đó còn chờ gửi.
        const local = this.doc()
        const merged = mergeTgDocs(remote, local, this.now)
        // Worker đời cũ không biết Zalo (không trả `zl`): bỏ phần Zalo khi so, kẻo VPS tưởng còn sửa chưa gửi rồi gửi lặp mãi.
        // Tương tự với ảnh tổng kết / cài đặt chung (0.1.7): Worker cũ không trả `pf` / `vs`.
        const cmp = (d: TgDoc): TgDoc => ({ ...d, ...(remote.zl ? {} : { zl: undefined }), ...(remote.pf ? {} : { pf: undefined }), ...(remote.vs ? {} : { vs: undefined }) })
        const stillDirty = !sameTgDoc(cmp(merged), remote, this.now) && !sameTgDoc(cmp(local), cmp(sent), this.now)
        this.replaceDoc(stillDirty ? merged : remote)
        this.setMeta('tg_rev', String(newRev))
        this.setMeta('tg_dirty', stillDirty ? '1' : '0')
        this.setMeta('tg_target', target)
        this.setMeta('tg_sync_at', String(this.now))
        this.setMeta('tg_sync_error', '')
      })
      this.remoteRev = Math.max(this.remoteRev, newRev)
      log.info(`telegram: đã đồng bộ với Worker (rev ${newRev}${dirty ? ', đã gửi thay đổi trên VPS' : ''})`)
      if (this.meta('tg_dirty') === '1') this.kick()
      return true
    } catch (e) {
      const msg = String((e as Error)?.message ?? e).slice(0, 160)
      this.setMeta('tg_sync_error', (e as Error)?.name === 'TimeoutError' ? 'Worker không trả lời (timeout)' : msg)
      log.warn(`telegram: đồng bộ với Worker lỗi: ${msg} (thử lại ở lần kéo bù sau)`)
      return false
    }
  }

  /** Thay toàn bộ bằng `doc` (bản Worker đã gộp), giữ lại kết quả Kiểm tra của những bản ghi không đổi bot/token/chat ID. */
  private replaceDoc(doc: TgDoc): void {
    // Worker đời cũ không biết `health`: không có thì giữ cấu hình cảnh báo đang có trên VPS.
    if (doc.health) this.setMeta('tg_health', JSON.stringify(doc.health))
    const keepBots = new Set<string>()
    for (const b of doc.bots) {
      keepBots.add(b.id)
      const ex = this.db.prepare('SELECT * FROM tg_bots WHERE id = ?').get(b.id) as BotRow | undefined
      if (b.deleted) {
        if (ex) this.db.prepare("UPDATE tg_bots SET deleted = 1, name = '', token = '', username = NULL, check_json = NULL, updated = ? WHERE id = ?").run(b.updated, b.id)
        else this.db.prepare("INSERT INTO tg_bots (id, name, token, updated, deleted) VALUES (?, '', '', ?, 1)").run(b.id, b.updated)
        continue
      }
      if (!ex) this.db.prepare('INSERT INTO tg_bots (id, name, token, bot_user_id, updated) VALUES (?,?,?,?,?)').run(b.id, b.name, b.token, botIdOfToken(b.token), b.updated)
      else if (ex.token !== b.token || ex.deleted)
        this.db.prepare('UPDATE tg_bots SET name = ?, token = ?, updated = ?, deleted = 0, username = NULL, bot_user_id = ?, check_at = 0, check_json = NULL WHERE id = ?').run(b.name, b.token, b.updated, botIdOfToken(b.token), b.id)
      else this.db.prepare('UPDATE tg_bots SET name = ?, updated = ? WHERE id = ?').run(b.name, b.updated, b.id)
    }
    // Chat: tombstone trước (giải phóng chat_id), rồi chat sống (tránh vướng chỉ mục UNIQUE khi hai chat đổi chỗ chat ID cho nhau).
    const keepChats = new Set(doc.chats.map((c) => c.id))
    this.db.prepare('UPDATE tg_chats SET deleted = 2 WHERE deleted = 0').run()
    for (const c of doc.chats) {
      const ex = this.db.prepare('SELECT * FROM tg_chats WHERE id = ?').get(c.id) as ChatRow | undefined
      if (c.deleted) {
        if (ex) this.db.prepare("UPDATE tg_chats SET deleted = 1, name = '', chat_id = '', bot = NULL, check_json = NULL, updated = ? WHERE id = ?").run(c.updated, c.id)
        else this.db.prepare("INSERT INTO tg_chats (id, name, chat_id, updated, deleted) VALUES (?, '', '', ?, 1)").run(c.id, c.updated)
        continue
      }
      if (!ex) {
        this.db
          .prepare('INSERT INTO tg_chats (id, name, chat_id, bot, reply_prev, enabled, need_entry, updated, tpl_json, syms_json, follow_url) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
          .run(c.id, c.name, c.chat_id, c.bot, c.reply_prev ? 1 : 0, c.enabled ? 1 : 0, c.need_entry === false ? 0 : 1, c.updated, c.tpl === undefined ? null : JSON.stringify(c.tpl), c.syms === undefined ? null : JSON.stringify(c.syms), c.follow ?? null)
        if (c.skip !== undefined) this.db.prepare('UPDATE tg_chats SET skip_json = ? WHERE id = ?').run(skipJson(c.skip), c.id)
        if (c.chart === true) this.db.prepare('UPDATE tg_chats SET chart = 1 WHERE id = ?').run(c.id)
        if (c.chart_style !== undefined) this.db.prepare('UPDATE tg_chats SET chart_style_json = ? WHERE id = ?').run(chartStyleJson(c.chart_style), c.id)
        if (sanitizeSendOpts(c) !== undefined) this.setSendOpts(c.id, sanitizeSendOpts(c))
      } else {
        // Worker bản cũ không gửi `tpl`: giữ mẫu đang có trên VPS.
        if (c.tpl !== undefined) this.db.prepare('UPDATE tg_chats SET tpl_json = ? WHERE id = ?').run(JSON.stringify(c.tpl), c.id)
        // Worker bản cũ không gửi `syms`: giữ danh sách symbol đang có trên VPS.
        if (c.syms !== undefined) this.db.prepare('UPDATE tg_chats SET syms_json = ? WHERE id = ?').run(JSON.stringify(c.syms), c.id)
        if (c.follow !== undefined) this.db.prepare('UPDATE tg_chats SET follow_url = ? WHERE id = ?').run(c.follow, c.id)
        // Worker bản cũ không gửi `skip`: giữ danh sách loại tin bỏ qua đang có trên VPS.
        if (c.skip !== undefined) this.db.prepare('UPDATE tg_chats SET skip_json = ? WHERE id = ?').run(skipJson(c.skip), c.id)
        // Worker bản cũ không gửi `chart`: giữ công tắc ảnh chart đang có trên VPS.
        if (c.chart !== undefined) this.db.prepare('UPDATE tg_chats SET chart = ? WHERE id = ?').run(c.chart ? 1 : 0, c.id)
        // Worker bản cũ không gửi `chart_style`: giữ kiểu ảnh chart đang có trên VPS.
        if (c.chart_style !== undefined) this.db.prepare('UPDATE tg_chats SET chart_style_json = ? WHERE id = ?').run(chartStyleJson(c.chart_style), c.id)
        // Worker bản cũ không gửi tùy chọn gửi (0.2.2): giữ phần đang có trên VPS.
        if (sanitizeSendOpts(c) !== undefined) this.setSendOpts(c.id, sanitizeSendOpts(c))
        const reset = ex.chat_id !== c.chat_id || ex.bot !== c.bot || ex.deleted === 1
        this.db
          .prepare(`UPDATE tg_chats SET name = ?, chat_id = ?, bot = ?, reply_prev = ?, enabled = ?, need_entry = ?, updated = ?, deleted = 0${reset ? ', check_at = 0, check_json = NULL, chat_type = NULL, title = NULL' : ''} WHERE id = ?`)
          .run(c.name, c.chat_id, c.bot, c.reply_prev ? 1 : 0, c.enabled ? 1 : 0, c.need_entry === false ? 0 : 1, c.updated, c.id)
      }
    }
    // Bản ghi Worker không còn nhắc tới (tombstone đã hết hạn ở Worker): xóa hẳn.
    for (const r of this.db.prepare('SELECT id FROM tg_chats').all() as { id: string }[]) if (!keepChats.has(r.id)) this.db.prepare('DELETE FROM tg_chats WHERE id = ?').run(r.id)
    for (const r of this.db.prepare('SELECT id FROM tg_bots').all() as { id: string }[]) if (!keepBots.has(r.id)) this.db.prepare('DELETE FROM tg_bots WHERE id = ?').run(r.id)
    // Từ khóa: Worker bản cũ không gửi `fmt` thì giữ bản trên VPS.
    if (doc.fmt) this.setMeta('tg_fmt', JSON.stringify(doc.fmt))
    // Zalo: Worker bản cũ không gửi `zl` thì giữ cấu hình Zalo trên VPS.
    if (doc.zl) this.zalo.write(doc.zl)
    // Ảnh tổng kết + cài đặt chung (0.1.7): Worker bản cũ không gửi thì giữ bản trên VPS.
    if (doc.pf) this.writePf(doc.pf)
    if (doc.vs) this.writeVs(doc.vs)
  }

  // ------------------------------------------------------------------ HTTP

  /**
   * /api/tg/... cho trang Cài đặt (chỉ từ chính VPS) và /api/tg/notify cho Worker (ký HMAC như /api/switch).
   * Trả true nếu đã xử lý yêu cầu.
   */
  async http(req: IncomingMessage, res: ServerResponse, p: string, h: TgHttpHelpers): Promise<boolean> {
    if (p !== '/api/tg' && !p.startsWith('/api/tg/')) return false
    const m = req.method ?? 'GET'
    const send = (r: TgResult) => (r.ok ? h.json(res, 200, r) : h.json(res, r.status, { ok: false, error: r.error }))

    if (p === '/api/tg/notify') {
      const { cfg } = this.d
      if (m !== 'POST') return h.json(res, 405, { error: 'method_not_allowed' }), true
      if (!cfg.syncKey) return h.json(res, 503, { error: 'worker_disabled' }), true
      let body: string
      try {
        body = await h.readBody(req, 1024)
      } catch {
        return h.json(res, 413, { error: 'too_large' }), true
      }
      const ts = Number(req.headers['x-ocean-ts'])
      const sig = String(req.headers['x-ocean-sig'] ?? '')
      if (!Number.isInteger(ts) || Math.abs(this.now - ts) > SKEW_SEC) return h.json(res, 401, { error: 'bad_time' }), true
      if (!safeEqual(sig, await signBody(cfg.syncKey, ts, body))) return h.json(res, 401, { error: 'bad_sig' }), true
      let rev = 0
      try {
        const j = JSON.parse(body) as { rev?: unknown }
        if (typeof j.rev === 'number' && Number.isInteger(j.rev) && j.rev >= 0) rev = j.rev
      } catch {
        return h.json(res, 400, { error: 'bad_json' }), true
      }
      this.remoteRev = Math.max(this.remoteRev, rev)
      this.kick(true)
      return h.json(res, 200, { ok: true }), true
    }

    if (!h.local) return h.json(res, 403, { error: 'local_only' }), true
    if (m !== 'GET' && (req.headers['x-ocean-setup'] !== '1' || !String(req.headers['content-type'] ?? '').startsWith('application/json'))) {
      return h.json(res, 400, { error: 'bad_request' }), true
    }
    let body: Record<string, unknown> = {}
    if (m === 'POST' || m === 'PATCH') {
      try {
        // Mẫu tin tiếng Việt: tới 6 mẫu × 1500 ký tự × tối đa 4 byte UTF-8.
        const t = await h.readBody(req, 64 * 1024)
        const v: unknown = t.trim() === '' ? {} : JSON.parse(t)
        if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Error('x')
        body = v as Record<string, unknown>
      } catch {
        return h.json(res, 400, { ok: false, error: 'Dữ liệu gửi lên không đọc được.' }), true
      }
    }
    // Cảnh báo sức khỏe hệ thống: GET/PATCH /api/tg/health, POST /api/tg/health/test (gửi một tin thử).
    if (p === '/api/tg/health') {
      if (m === 'GET') return h.json(res, 200, this.healthView()), true
      if (m === 'PATCH') {
        const r = this.setHealth(body)
        return (r.ok ? h.json(res, 200, { ...this.healthView(), saved: true }) : send(r)), true
      }
      return h.json(res, 405, { error: 'method_not_allowed' }), true
    }
    if (p === '/api/tg/health/test') {
      if (m !== 'POST') return h.json(res, 405, { error: 'method_not_allowed' }), true
      return send(await this.testHealth()), true
    }
    const parts = p.split('/').filter(Boolean) // ['api','tg','bots',':id','check']
    const kind = parts[2]
    const id = parts[3]
    const act = parts[4]
    if (parts.length > 5 || (id !== undefined && !TG_ID_RE.test(id))) return h.json(res, 404, { error: 'not_found' }), true

    if (parts.length === 2 && m === 'GET') return h.json(res, 200, this.view()), true
    if (kind === 'sync' && parts.length === 3 && m === 'POST') {
      this.kick(true)
      return h.json(res, 200, { ok: true, sync: this.syncView() }), true
    }
    if (kind === 'format' && parts.length === 3 && m === 'PATCH') return send(this.setFormat(body)), true
    if (kind === 'preview' && parts.length === 3 && m === 'POST') return send(this.preview(body)), true
    if (kind === 'bots') {
      if (id === undefined && m === 'POST') return send(this.createBot(body)), true
      if (id !== undefined && act === undefined && m === 'PATCH') return send(this.updateBot(id, body)), true
      if (id !== undefined && act === undefined && m === 'DELETE') return send(this.deleteBot(id)), true
      if (id !== undefined && act === 'check' && m === 'POST') return send(await this.checkBot(id)), true
    }
    if (kind === 'chats') {
      if (id === undefined && m === 'POST') return send(this.createChat(body)), true
      if (id !== undefined && act === undefined && m === 'PATCH') return send(this.updateChat(id, body)), true
      if (id !== undefined && act === undefined && m === 'DELETE') return send(this.deleteChat(id)), true
      if (id !== undefined && act === 'check' && m === 'POST') return send(await this.checkChat(id)), true
    }
    return h.json(res, 404, { error: 'not_found' }), true
  }

  stop(): void {
    if (this.kickTimer) clearTimeout(this.kickTimer)
    this.kickTimer = null
  }
}

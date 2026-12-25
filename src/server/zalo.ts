import type { DatabaseSync } from 'node:sqlite'
import { sanitizeSendOpts, sendOptsFields, sendOptsJson, sendOptsOfJson, sendOptsView } from '../shared/send-options'
import { type ChartStyle, chartStyleJson, chartStyleOf, chartStyleOfJson } from '../shared/chart-style'
import { skipJson, skipOfJson } from '../shared/msg-skip'
import { tgSymsOf } from '../shared/telegram'
import { type TgFormat, type TgTemplates, sanitizeTemplates } from '../shared/tg-format'
import {
  MAX_ZL_BOTS,
  MAX_ZL_GROUPS,
  ZL_TOMBSTONE_SEC,
  type ZlCheck,
  type ZlEdit,
  type ZlGroupDoc,
  type ZlPart,
  type ZlRoute,
  type ZlSeenChat,
  checkZlBot,
  checkZlGroup,
  discoverZlChats,
  normalizeZlPart,
  zlCreateBot,
  zlCreateGroup,
  zlDeleteBot,
  zlDeleteGroup,
  zlRoutesOf,
  zlSendErrorText,
  zlSendText,
  zlTestMessage,
  zlTokenHint,
  zlUpdateBot,
  zlUpdateGroup,
  zlFollowOf,
} from '../shared/zalo'
import { sanitizeFollow, sanitizeTgSyms } from '../shared/telegram'
import type { Logger } from './log'

/**
 * Bot + nhóm Zalo trên bản cài (VPS). Bảng nằm cùng tệp SQLite với Telegram (phiên bản riêng `meta.zl_schema`).
 * Phần Zalo đi cùng bản đồng bộ Telegram (`TgDoc.zl`): TgService gọi `part()` khi gửi lên Worker và `write()` khi nhận bản Worker.
 * Mọi lần sửa qua hàm thuần của src/shared/zalo.ts (giống hệt Worker), rồi `onChange()` để TgService đánh dấu cần đồng bộ.
 * Token chỉ nằm ở Server: API cho trình duyệt chỉ trả `token_hint`.
 */

const SCHEMA: string[] = [
  `CREATE TABLE zl_bots (
     id TEXT PRIMARY KEY, name TEXT NOT NULL, token TEXT NOT NULL, updated INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0,
     account_name TEXT, can_join_groups INTEGER, check_at INTEGER NOT NULL DEFAULT 0, check_json TEXT
   );
   CREATE TABLE zl_groups (
     id TEXT PRIMARY KEY, name TEXT NOT NULL, chat_id TEXT NOT NULL, bot TEXT,
     enabled INTEGER NOT NULL DEFAULT 1, quote_prev INTEGER NOT NULL DEFAULT 1, card INTEGER NOT NULL DEFAULT 1, need_entry INTEGER NOT NULL DEFAULT 1,
     tpl_json TEXT, syms_json TEXT, follow_url TEXT, updated INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0,
     check_at INTEGER NOT NULL DEFAULT 0, check_json TEXT, last_seen INTEGER
   );
   CREATE UNIQUE INDEX zl_groups_chat ON zl_groups (chat_id) WHERE deleted = 0;
   CREATE TABLE zl_seen (chat_id TEXT PRIMARY KEY, bot TEXT NOT NULL, chat_type TEXT, from_name TEXT, text TEXT, at INTEGER NOT NULL);`,
  // 2 (chart-capture, 0.1.7): ảnh chart vị thế kèm tin Entry, mặc định tắt.
  `ALTER TABLE zl_groups ADD COLUMN chart INTEGER NOT NULL DEFAULT 0;`,
  // 3: bỏ qua từng loại tin theo nhóm (msg-skip, NULL = không bỏ gì).
  `ALTER TABLE zl_groups ADD COLUMN skip_json TEXT;`,
  // 4 (chart-style, 0.1.8): kiểu ảnh chart theo nhóm (NULL = mặc định).
  `ALTER TABLE zl_groups ADD COLUMN chart_style_json TEXT;`,
  // 5 (send-options, 0.2.2 Beta): kiểu gửi ảnh chart (chung tin Entry / riêng) + tự thả emoji (JSON, NULL = mặc định).
  `ALTER TABLE zl_groups ADD COLUMN send_opts_json TEXT;`,
]

type BotRow = { id: string; name: string; token: string; updated: number; deleted: number; account_name: string | null; can_join_groups: number | null; check_at: number; check_json: string | null }
type GroupRow = {
  id: string
  name: string
  chat_id: string
  bot: string | null
  enabled: number
  quote_prev: number
  card: number
  need_entry: number
  tpl_json: string | null
  syms_json: string | null
  follow_url: string | null
  /** Loại tin không gửi vào nhóm (JSON mảng, src/shared/msg-skip.ts). NULL = không bỏ gì. */
  skip_json: string | null
  updated: number
  deleted: number
  check_at: number
  check_json: string | null
  last_seen: number | null
  chart: number
  /** Kiểu ảnh chart (JSON, src/shared/chart-style.ts). NULL = mặc định. */
  chart_style_json: string | null
  /** Tùy chọn gửi (JSON, src/shared/send-options.ts, 0.2.2). NULL = mặc định. */
  send_opts_json?: string | null
}

export type ZlBotView = { id: string; name: string; token_hint: string; account_name: string | null; can_join_groups: boolean | null; groups: number; check: ZlCheck | null; token_ok: boolean }
export type ZlGroupView = {
  id: string
  name: string
  chat_id: string
  bot: string | null
  enabled: boolean
  quote_prev: boolean
  card: boolean
  need_entry: boolean
  tpl: TgTemplates
  syms: string[]
  syms_default: boolean
  follow: string
  follow_default: boolean
  skip: string[]
  check: ZlCheck | null
  last_seen: number | null
  chart: boolean
  chart_style: ChartStyle
} & ReturnType<typeof sendOptsView>
export type ZlResult = { ok: true; [k: string]: unknown } | { ok: false; status: number; error: string }

export type ZaloDeps = {
  clock: () => number
  log: Logger
  fetchFn: () => typeof fetch
  /** Có sửa tại VPS: TgService đánh dấu tg_dirty và đẩy lên Worker. */
  onChange: () => void
  /** Từ khóa/múi giờ/brand dùng chung với Telegram (cho tin Gửi thử). */
  format: () => TgFormat
}

const parseJson = <T>(j: string | null): T | null => {
  if (!j) return null
  try {
    return JSON.parse(j) as T
  } catch {
    return null
  }
}
const tplOf = (j: string | null): TgTemplates | undefined => (j === null ? undefined : (sanitizeTemplates(parseJson(j)) ?? {}))
const symsOf = (j: string | null): string[] | undefined => (j === null ? undefined : sanitizeTgSyms(parseJson(j)))
const followOfRow = (v: string | null | undefined): string | undefined => (v === null || v === undefined ? undefined : sanitizeFollow(v))

export class ZaloStore {
  constructor(
    private readonly db: DatabaseSync,
    private readonly d: ZaloDeps,
  ) {
    this.db.exec('CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)')
    const r = this.db.prepare("SELECT v FROM meta WHERE k = 'zl_schema'").get() as { v: string } | undefined
    const v = Number(r?.v ?? '0')
    for (let i = v; i < SCHEMA.length; i++) {
      this.db.exec('BEGIN')
      try {
        this.db.exec(SCHEMA[i] as string)
        this.db.prepare("INSERT INTO meta (k, v) VALUES ('zl_schema', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").run(String(i + 1))
        this.db.exec('COMMIT')
      } catch (e) {
        this.db.exec('ROLLBACK')
        throw e
      }
    }
    const cut = this.now - ZL_TOMBSTONE_SEC
    this.db.prepare('DELETE FROM zl_bots WHERE deleted = 1 AND updated < ?').run(cut)
    this.db.prepare('DELETE FROM zl_groups WHERE deleted = 1 AND updated < ?').run(cut)
    this.db.prepare('DELETE FROM zl_seen WHERE at < ?').run(this.now - 30 * 86400)
  }

  private get now(): number {
    return this.d.clock()
  }

  // ------------------------------------------------------------------ đọc / ghi cả phần (đồng bộ)

  /** Phần Zalo đầy đủ (có token, tombstone). Chỉ dùng phía Server. */
  part(): ZlPart {
    const bots = this.db.prepare('SELECT * FROM zl_bots ORDER BY id').all() as BotRow[]
    const groups = this.db.prepare('SELECT * FROM zl_groups ORDER BY id').all() as GroupRow[]
    return normalizeZlPart(
      {
        bots: bots.map((b) => (b.deleted ? { id: b.id, name: '', token: '', updated: b.updated, deleted: true as const } : { id: b.id, name: b.name, token: b.token, updated: b.updated })),
        groups: groups.map((g): ZlGroupDoc => {
          if (g.deleted) return { id: g.id, name: '', chat_id: '', bot: null, enabled: true, quote_prev: true, card: true, updated: g.updated, deleted: true }
          const tpl = tplOf(g.tpl_json)
          const syms = symsOf(g.syms_json)
          const follow = followOfRow(g.follow_url)
          const skip = skipOfJson(g.skip_json)
          const chartStyle = chartStyleOfJson(g.chart_style_json)
          return {
            id: g.id,
            name: g.name,
            chat_id: g.chat_id,
            bot: g.bot,
            enabled: g.enabled === 1,
            quote_prev: g.quote_prev === 1,
            card: g.card === 1,
            updated: g.updated,
            ...(g.need_entry === 0 ? { need_entry: false as const } : {}),
            ...(tpl !== undefined ? { tpl } : {}),
            ...(syms !== undefined ? { syms } : {}),
            ...(follow !== undefined ? { follow } : {}),
            ...(skip !== undefined ? { skip } : {}),
            chart: g.chart === 1,
            ...(chartStyle !== undefined ? { chart_style: chartStyle } : {}),
            ...sendOptsFields(sendOptsOfJson(g.send_opts_json)),
          }
        }),
      },
      this.now,
    )
  }

  /**
   * Thay toàn bộ bằng `part` (bản Worker đã gộp hoặc bản vừa sửa), giữ kết quả Kiểm tra của bản ghi không đổi token/ID nhóm/bot.
   * Không tự mở giao dịch (TgService.replaceDoc gọi trong giao dịch của nó; sửa tại chỗ thì `apply` bọc giao dịch).
   */
  write(part: ZlPart): void {
    const keepBots = new Set<string>()
    for (const b of part.bots) {
      keepBots.add(b.id)
      const ex = this.db.prepare('SELECT * FROM zl_bots WHERE id = ?').get(b.id) as BotRow | undefined
      if (b.deleted) {
        if (ex) this.db.prepare("UPDATE zl_bots SET deleted = 1, name = '', token = '', account_name = NULL, can_join_groups = NULL, check_json = NULL, updated = ? WHERE id = ?").run(b.updated, b.id)
        else this.db.prepare("INSERT INTO zl_bots (id, name, token, updated, deleted) VALUES (?, '', '', ?, 1)").run(b.id, b.updated)
        continue
      }
      if (!ex) this.db.prepare('INSERT INTO zl_bots (id, name, token, updated) VALUES (?,?,?,?)').run(b.id, b.name, b.token, b.updated)
      else if (ex.token !== b.token || ex.deleted)
        this.db.prepare('UPDATE zl_bots SET name = ?, token = ?, updated = ?, deleted = 0, account_name = NULL, can_join_groups = NULL, check_at = 0, check_json = NULL WHERE id = ?').run(b.name, b.token, b.updated, b.id)
      else this.db.prepare('UPDATE zl_bots SET name = ?, updated = ? WHERE id = ?').run(b.name, b.updated, b.id)
    }
    const keepGroups = new Set(part.groups.map((g) => g.id))
    // Giải phóng chat_id trước (chỉ mục UNIQUE), rồi ghi lại từng dòng.
    this.db.prepare('UPDATE zl_groups SET deleted = 2 WHERE deleted = 0').run()
    for (const g of part.groups) {
      const ex = this.db.prepare('SELECT * FROM zl_groups WHERE id = ?').get(g.id) as GroupRow | undefined
      if (g.deleted) {
        if (ex) this.db.prepare("UPDATE zl_groups SET deleted = 1, name = '', chat_id = '', bot = NULL, check_json = NULL, updated = ? WHERE id = ?").run(g.updated, g.id)
        else this.db.prepare("INSERT INTO zl_groups (id, name, chat_id, updated, deleted) VALUES (?, '', '', ?, 1)").run(g.id, g.updated)
        continue
      }
      const vals = [g.name, g.chat_id, g.bot, g.enabled ? 1 : 0, g.quote_prev ? 1 : 0, g.card ? 1 : 0, g.need_entry === false ? 0 : 1, g.tpl === undefined ? null : JSON.stringify(g.tpl), g.syms === undefined ? null : JSON.stringify(g.syms), g.follow === undefined ? null : g.follow, g.updated]
      if (!ex) {
        this.db.prepare('INSERT INTO zl_groups (name, chat_id, bot, enabled, quote_prev, card, need_entry, tpl_json, syms_json, follow_url, updated, id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)').run(...(vals as never[]), g.id)
      } else {
        const reset = ex.chat_id !== g.chat_id || ex.bot !== g.bot || ex.deleted === 1
        this.db
          .prepare(`UPDATE zl_groups SET name = ?, chat_id = ?, bot = ?, enabled = ?, quote_prev = ?, card = ?, need_entry = ?, tpl_json = ?, syms_json = ?, follow_url = ?, updated = ?, deleted = 0${reset ? ', check_at = 0, check_json = NULL' : ''} WHERE id = ?`)
          .run(...(vals as never[]), g.id)
      }
      // Bỏ qua loại tin (msg-skip): câu riêng, không đụng danh sách cột ở trên.
      this.db.prepare('UPDATE zl_groups SET skip_json = ? WHERE id = ?').run(skipJson(g.skip), g.id)
      // Ảnh chart (chart-capture): bản cũ không gửi `chart` thì giữ công tắc đang có.
      if (g.chart !== undefined) this.db.prepare('UPDATE zl_groups SET chart = ? WHERE id = ?').run(g.chart ? 1 : 0, g.id)
      // Kiểu ảnh chart (chart-style): bản cũ không gửi `chart_style` thì giữ kiểu đang có.
      if (g.chart_style !== undefined) this.db.prepare('UPDATE zl_groups SET chart_style_json = ? WHERE id = ?').run(chartStyleJson(g.chart_style), g.id)
      // Tùy chọn gửi (send-options, 0.2.2): bản cũ không gửi thì giữ phần đang có.
      if (sanitizeSendOpts(g) !== undefined) this.db.prepare('UPDATE zl_groups SET send_opts_json = ? WHERE id = ?').run(sendOptsJson(sanitizeSendOpts(g)), g.id)
    }
    for (const r of this.db.prepare('SELECT id FROM zl_groups').all() as { id: string }[]) if (!keepGroups.has(r.id)) this.db.prepare('DELETE FROM zl_groups WHERE id = ?').run(r.id)
    for (const r of this.db.prepare('SELECT id FROM zl_bots').all() as { id: string }[]) if (!keepBots.has(r.id)) this.db.prepare('DELETE FROM zl_bots WHERE id = ?').run(r.id)
    // Lần thấy nhóm qua "Lấy ID nhóm" (không đồng bộ, chỉ ở VPS).
    this.db.prepare('UPDATE zl_groups SET last_seen = (SELECT at FROM zl_seen s WHERE s.chat_id = zl_groups.chat_id) WHERE deleted = 0').run()
  }

  /** Nhóm sẽ nhận tín hiệu (đường đẩy đọc). */
  routes(): ZlRoute[] {
    return zlRoutesOf(this.part())
  }

  // ------------------------------------------------------------------ cho giao diện (zalo-manage)

  view(): { bots: ZlBotView[]; groups: ZlGroupView[]; limits: { bots: number; groups: number } } {
    const bots = this.db.prepare('SELECT * FROM zl_bots WHERE deleted = 0 ORDER BY name COLLATE NOCASE, id').all() as BotRow[]
    const groups = this.db.prepare('SELECT * FROM zl_groups WHERE deleted = 0 ORDER BY name COLLATE NOCASE, id').all() as GroupRow[]
    const used = new Map<string, number>()
    for (const g of groups) if (g.bot) used.set(g.bot, (used.get(g.bot) ?? 0) + 1)
    return {
      limits: { bots: MAX_ZL_BOTS, groups: MAX_ZL_GROUPS },
      bots: bots.map((b) => ({
        id: b.id,
        name: b.name,
        token_hint: zlTokenHint(b.token),
        account_name: b.account_name,
        can_join_groups: b.can_join_groups === null ? null : b.can_join_groups === 1,
        groups: used.get(b.id) ?? 0,
        check: parseJson<ZlCheck>(b.check_json),
        token_ok: true,
      })),
      groups: groups.map((g) => this.groupView(g)),
    }
  }

  private groupView(g: GroupRow): ZlGroupView {
    const syms = symsOf(g.syms_json)
    return {
      id: g.id,
      name: g.name,
      chat_id: g.chat_id,
      bot: g.bot,
      enabled: g.enabled === 1,
      quote_prev: g.quote_prev === 1,
      card: g.card === 1,
      need_entry: g.need_entry !== 0,
      tpl: tplOf(g.tpl_json) ?? {},
      syms: tgSymsOf(syms === undefined ? {} : { syms }),
      syms_default: syms === undefined,
      follow: zlFollowOf({ follow: followOfRow(g.follow_url) }),
      follow_default: followOfRow(g.follow_url) === undefined,
      skip: skipOfJson(g.skip_json) ?? [],
      check: parseJson<ZlCheck>(g.check_json),
      last_seen: g.last_seen,
      chart: g.chart === 1,
      chart_style: chartStyleOf(chartStyleOfJson(g.chart_style_json)),
      ...sendOptsView(sendOptsOfJson(g.send_opts_json), 'zl'),
    }
  }

  private apply(fn: (p: ZlPart) => ZlEdit): ZlResult {
    const r = fn(this.part())
    if (!r.ok) return r
    if (r.changed) {
      this.db.exec('BEGIN')
      try {
        this.write(normalizeZlPart(r.part, this.now))
        this.db.exec('COMMIT')
      } catch (e) {
        this.db.exec('ROLLBACK')
        throw e
      }
      this.d.onChange()
    }
    return { ok: true, id: r.id, changed: r.changed, ...(r.unassigned !== undefined ? { unassigned: r.unassigned } : {}) }
  }

  createBot(b: Record<string, unknown>): ZlResult {
    return this.apply((p) => zlCreateBot(p, b, this.now))
  }
  updateBot(id: string, b: Record<string, unknown>): ZlResult {
    return this.apply((p) => zlUpdateBot(p, id, b, this.now))
  }
  deleteBot(id: string): ZlResult {
    return this.apply((p) => zlDeleteBot(p, id, this.now))
  }
  createGroup(b: Record<string, unknown>): ZlResult {
    return this.apply((p) => zlCreateGroup(p, b, this.now))
  }
  updateGroup(id: string, b: Record<string, unknown>): ZlResult {
    return this.apply((p) => zlUpdateGroup(p, id, b, this.now))
  }
  deleteGroup(id: string): ZlResult {
    return this.apply((p) => zlDeleteGroup(p, id, this.now))
  }

  private bot(id: string): BotRow | undefined {
    return this.db.prepare('SELECT * FROM zl_bots WHERE id = ? AND deleted = 0').get(id) as BotRow | undefined
  }
  private group(id: string): GroupRow | undefined {
    return this.db.prepare('SELECT * FROM zl_groups WHERE id = ? AND deleted = 0').get(id) as GroupRow | undefined
  }

  /** Kiểm tra bot (getMe). Không gửi tin. */
  async checkBot(id: string): Promise<ZlResult> {
    const ex = this.bot(id)
    if (!ex) return { ok: false, status: 404, error: 'Không có bot Zalo này.' }
    const check = await checkZlBot(this.d.fetchFn(), ex.token, this.now)
    this.db
      .prepare('UPDATE zl_bots SET check_at = ?, check_json = ?, account_name = COALESCE(?, account_name), can_join_groups = COALESCE(?, can_join_groups) WHERE id = ? AND token = ? AND deleted = 0')
      .run(check.at, JSON.stringify(check), check.bot?.name ?? null, check.bot?.can_join_groups === undefined || check.bot.can_join_groups === null ? null : check.bot.can_join_groups ? 1 : 0, id, ex.token)
    return { ok: true, check }
  }

  /** "Lấy ID nhóm": các chat bot vừa nhận tin (getUpdates). Không gửi tin. Ghi lại để Kiểm tra nhóm biết ID này đã thấy. */
  async discover(id: string): Promise<ZlResult> {
    const ex = this.bot(id)
    if (!ex) return { ok: false, status: 404, error: 'Không có bot Zalo này.' }
    const r = await discoverZlChats(this.d.fetchFn(), ex.token)
    if (!r.ok) return { ok: false, status: r.webhook ? 409 : 502, error: r.error }
    const known = new Map((this.db.prepare('SELECT id, name, chat_id FROM zl_groups WHERE deleted = 0').all() as { id: string; name: string; chat_id: string }[]).map((g) => [g.chat_id, g]))
    const at = this.now
    for (const c of r.chats) {
      this.db
        .prepare('INSERT INTO zl_seen (chat_id, bot, chat_type, from_name, text, at) VALUES (?,?,?,?,?,?) ON CONFLICT(chat_id) DO UPDATE SET bot = excluded.bot, chat_type = excluded.chat_type, from_name = excluded.from_name, text = excluded.text, at = excluded.at')
        .run(c.chat_id, id, c.chat_type, c.from_name, c.text, at)
      this.db.prepare('UPDATE zl_groups SET last_seen = ? WHERE chat_id = ? AND deleted = 0').run(at, c.chat_id)
    }
    const chats: (ZlSeenChat & { saved: { id: string; name: string } | null })[] = r.chats.map((c) => ({ ...c, saved: known.has(c.chat_id) ? { id: (known.get(c.chat_id) as { id: string }).id, name: (known.get(c.chat_id) as { name: string }).name } : null }))
    return { ok: true, chats, hint: chats.length === 0 ? 'Chưa thấy tin nào. Thêm bot vào nhóm, gõ "@Tên bot id" trong nhóm rồi bấm lại.' : '' }
  }

  /** Kiểm tra nhóm: không gửi tin (Zalo không có getChat). */
  async checkGroup(id: string): Promise<ZlResult> {
    const g = this.group(id)
    if (!g) return { ok: false, status: 404, error: 'Không có nhóm Zalo này.' }
    const bot = g.bot ? this.bot(g.bot) : undefined
    const seen = this.db.prepare('SELECT at FROM zl_seen WHERE chat_id = ?').get(g.chat_id) as { at: number } | undefined
    const check = await checkZlGroup(this.d.fetchFn(), bot?.token ?? null, g.chat_id, seen?.at ?? null, this.now)
    this.db.prepare('UPDATE zl_groups SET check_at = ?, check_json = ? WHERE id = ? AND deleted = 0').run(check.at, JSON.stringify(check), id)
    const row = this.group(id)
    return { ok: true, check, group: row ? this.groupView(row) : null }
  }

  /** Gửi thử một tin vào nhóm (tính vào hạn mức tin hàng tháng của bot). */
  async testGroup(id: string): Promise<ZlResult> {
    const g = this.group(id)
    if (!g) return { ok: false, status: 404, error: 'Không có nhóm Zalo này.' }
    if (!g.bot) return { ok: false, status: 400, error: 'Nhóm này chưa gán bot Zalo. Chọn bot rồi bấm Gửi thử.' }
    const bot = this.bot(g.bot)
    if (!bot) return { ok: false, status: 400, error: 'Bot của nhóm này không còn. Chọn bot khác.' }
    const fmt = this.d.format()
    const out = await zlSendText(this.d.fetchFn(), bot.token, g.chat_id, zlTestMessage(g.name, fmt.brand, this.now, fmt.tz))
    if (out.kind === 'ok') {
      this.db.prepare('UPDATE zl_groups SET last_seen = ? WHERE id = ?').run(this.now, id)
      this.d.log.info(`zalo: đã gửi tin thử vào nhóm "${g.name}"`)
      return { ok: true, sent: true }
    }
    const text = zlSendErrorText(out.error)
    return { ok: false, status: 502, error: text }
  }
}

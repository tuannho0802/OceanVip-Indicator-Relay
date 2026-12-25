import { routeSendOpts } from '../shared/send-options'
import { CHAT_RE, TOKEN_RE, type TgRoute, zaloTgRoutes } from '../shared/telegram-push'
import type { ChartStyle } from '../shared/chart-style'
import type { SendOpts } from '../shared/send-options'
import type { TgFormat, TgTemplates } from '../shared/tg-format'
import type { LocalTgResolver } from './telegram-push'
import type { ZlRoute } from '../shared/zalo'

/** Dạng phần quản lý bot/nhóm trả ra (contracts/telegram-model.md mục 6): `app.telegram`. */
export type TgManagerLike = {
  routes(): {
    chat: { id: string; name?: string; chat_id: string; reply_prev: boolean; need_entry?: boolean; tpl?: TgTemplates; syms?: string[]; skip?: string[]; chart?: boolean; chart_style?: ChartStyle; send_opts?: SendOpts }
    bot: { id: string; name?: string; token: string } | null
    fmt?: TgFormat
  }[]
  migrateChat(id: string, newChatId: string): unknown
  /** Bot + nhóm Zalo (src/server/zalo.ts). Vắng = chưa có Zalo. */
  zalo?: { routes(): ZlRoute[] }
  /** Từ khóa/brand/múi giờ chung (áp cho nhóm Zalo như Telegram). */
  format?(): TgFormat
}

/**
 * Cầu nối duy nhất giữa đường đẩy Telegram trên VPS và phần quản lý bot/nhóm (thread khác). Chỉ đọc `routes()` (chat bật, có bot, chưa xóa)
 * và chỉ gọi `migrateChat` khi Telegram báo nhóm đã lên siêu nhóm. Chưa có phần quản lý thì không có nhóm nào (đường đẩy đứng yên).
 */
export function localTgResolver(get: () => TgManagerLike | undefined): LocalTgResolver {
  return {
    routes(): TgRoute[] {
      const m = get()
      if (!m) return []
      const out: TgRoute[] = []
      for (const r of m.routes()) {
        if (!r?.chat || !r.bot || !TOKEN_RE.test(r.bot.token) || !CHAT_RE.test(r.chat.chat_id)) continue
        out.push({
        group: r.chat.id,
        chat: r.chat.chat_id,
        thread: null,
        token: r.bot.token,
        reply: r.chat.reply_prev !== false,
        // Symbol gửi Telegram của nhóm (mặc định chỉ XAUUSD; [] = mọi symbol).
        symbols: Array.isArray(r.chat.syms) ? r.chat.syms : ['XAUUSD'],
        needEntry: r.chat.need_entry !== false,
        ...(r.chat.chart === true ? { chart: true } : {}),
        ...(r.chat.chart_style ? { chartStyle: r.chat.chart_style } : {}),
        ...(r.chat.tpl ? { tpl: r.chat.tpl } : {}),
        ...(r.fmt ? { fmt: r.fmt } : {}),
        // Loại tin nhóm không nhận (msg-skip). Entry luôn gửi.
        ...(r.chat.skip && r.chat.skip.length > 0 ? { skip: r.chat.skip } : {}),
        // Tùy chọn gửi (0.2.2 Beta): ảnh chart chung tin Entry, tự thả emoji.
        ...routeSendOpts(r.chat.send_opts, 'tg'),
      })
      }
      // Nhóm Zalo đi chung đường đẩy (VPS chính, Worker dự phòng).
      if (m.zalo) {
        try {
          out.push(...zaloTgRoutes(m.zalo.routes(), m.format?.()))
        } catch {
          /* lỗi đọc Zalo không được chặn Telegram */
        }
      }
      return out
    },
    migrate(group: string, newChat: string): void {
      get()?.migrateChat(group, newChat)
    },
  }
}

import { CHAT_RE, TOKEN_RE, type TgRoute } from '../../src/shared/telegram-push'
import type { Env } from './handler'
import { tgMigrateChat, tgRoutes } from './telegram'
import type { TgResolver } from './telegram-push'

/**
 * Cầu nối duy nhất giữa đường đẩy Telegram và phần quản lý bot/nhóm (worker/src/telegram.ts, thread khác; hợp đồng: contracts/telegram-model.md).
 * Chỉ đọc qua `tgRoutes` (chat bật, có bot, chưa xóa, token đã giải mã) và chỉ ghi qua `tgMigrateChat` khi nhóm lên siêu nhóm.
 */
export const defaultTgResolver: TgResolver = {
  async routes(env: Env, server: string): Promise<TgRoute[]> {
    const list = await tgRoutes(env, server)
    const out: TgRoute[] = []
    for (const r of list) {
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
        ...(r.chat.tpl ? { tpl: r.chat.tpl } : {}),
        ...(r.fmt ? { fmt: r.fmt } : {}),
      })
    }
    return out
  },
  migrate: (env: Env, server: string, group: string, newChat: string) => tgMigrateChat(env, server, group, newChat),
}

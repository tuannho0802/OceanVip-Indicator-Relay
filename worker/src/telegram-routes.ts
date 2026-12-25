import { routeSendOpts } from '../../src/shared/send-options'
import { CHAT_RE, TOKEN_RE, type TgRoute, zaloTgRoutes } from '../../src/shared/telegram-push'
import type { Env } from './handler'
import { tgFormatOf, tgMigrateChat, tgRoutes } from './telegram'
import { zlRoutes } from './zalo'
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
        // Loại tin nhóm không nhận (msg-skip). Entry luôn gửi.
        ...(r.chat.skip && r.chat.skip.length > 0 ? { skip: r.chat.skip } : {}),
        // Tùy chọn gửi (0.2.2 Beta): ảnh chart chung tin Entry, tự thả emoji.
        ...routeSendOpts(r.chat.send_opts, 'tg'),
      })
    }
    // Nhóm Zalo (bảng chưa có / lỗi đọc thì bỏ qua, không chặn Telegram).
    try {
      const zl = await zlRoutes(env, server)
      if (zl.length > 0) out.push(...zaloTgRoutes(zl, await tgFormatOf(env, server)))
    } catch {
      /* chưa chạy migration 0017 */
    }
    return out
  },
  migrate: (env: Env, server: string, group: string, newChat: string) => tgMigrateChat(env, server, group, newChat),
}

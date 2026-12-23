import { describe, expect, it } from 'vitest'
import {
  type TgDoc,
  checkTgBot,
  checkTgChat,
  cleanToken,
  mergeTgDocs,
  normalizeChatId,
  normalizeTgDoc,
  sanitizeTgDoc,
  tgCall,
  tgRoutesOf,
  tokenHint,
} from '../src/shared/telegram'
import { BOT_ID, TOKEN, fail, fakeTelegram, me, ok, scenario } from './tg-fake'

const NOW = 1_800_000_000
const SENDERS = /^(send|forward|copy|edit|delete|pin|unpin|set|ban|leave|promote|restrict|approve|decline|create|answer)/i

describe('chuẩn hóa token và chat ID', () => {
  it('token: bỏ khoảng trắng, bỏ chữ "bot" dính ở đầu, sai dạng thì null; hint không lộ token', () => {
    expect(cleanToken(` ${TOKEN} `)).toBe(TOKEN)
    expect(cleanToken(`bot${TOKEN}`)).toBe(TOKEN)
    expect(cleanToken('123:abc')).toBeNull()
    expect(cleanToken('7123456789-AAEhBP0av28lTtrb3XjVbWPAbzzRgN8Ab3x')).toBeNull()
    expect(tokenHint(TOKEN)).toBe('7123456789:…Ab3x')
    expect(tokenHint(TOKEN)).not.toContain('AAEhBP0av28')
  })
  it('chat ID: số âm/dương, @username (chữ thường), link t.me; số 0 và chữ lạ thì null', () => {
    expect(normalizeChatId('-1001234567890')).toBe('-1001234567890')
    expect(normalizeChatId(' -4012345678 ')).toBe('-4012345678')
    expect(normalizeChatId('123456789')).toBe('123456789')
    expect(normalizeChatId(-1001234567890)).toBe('-1001234567890')
    expect(normalizeChatId('@OceanVIP_Channel')).toBe('@oceanvip_channel')
    expect(normalizeChatId('https://t.me/OceanVIP')).toBe('@oceanvip')
    expect(normalizeChatId('0')).toBeNull()
    expect(normalizeChatId('-100abc')).toBeNull()
    expect(normalizeChatId('@ab')).toBeNull()
    expect(normalizeChatId('https://t.me/+AbCdEf123')).toBeNull()
  })
})

describe('gộp bản VPS và Worker (1 bot nhiều nhóm, 1 nhóm 1 bot)', () => {
  const bot = (id: string, updated: number, name = 'Bot') => ({ id, name, token: TOKEN, updated })
  const chat = (id: string, chatId: string, bot: string | null, updated: number) => ({ id, name: id, chat_id: chatId, bot, reply_prev: true, enabled: true, updated })
  it('bản ghi mới hơn thắng theo từng ID; tombstone xóa được bản cũ ở bên kia', () => {
    const w: TgDoc = { v: 1, bots: [bot('b_aaaaaaaaaaaa', 100, 'Tên cũ')], chats: [chat('c_aaaaaaaaaaaa', '-1001', 'b_aaaaaaaaaaaa', 100), chat('c_bbbbbbbbbbbb', '-1002', null, 100)] }
    const v: TgDoc = {
      v: 1,
      bots: [bot('b_aaaaaaaaaaaa', 200, 'Tên mới')],
      chats: [{ id: 'c_bbbbbbbbbbbb', name: '', chat_id: '', bot: null, reply_prev: true, enabled: true, updated: 150, deleted: true }],
    }
    const m = mergeTgDocs(w, v, 1000)
    expect(m.bots[0]?.name).toBe('Tên mới')
    expect(m.chats.find((c) => c.id === 'c_bbbbbbbbbbbb')?.deleted).toBe(true)
    expect(tgRoutesOf(m).map((r) => r.chat.id)).toEqual(['c_aaaaaaaaaaaa'])
  })
  it('hai bản ghi cùng chat ID (thêm ở hai nơi): giữ bản mới hơn, bản kia thành tombstone; không bao giờ 1 nhóm 2 bot', () => {
    const w: TgDoc = { v: 1, bots: [bot('b_aaaaaaaaaaaa', 1), bot('b_bbbbbbbbbbbb', 1)], chats: [chat('c_aaaaaaaaaaaa', '-1009', 'b_aaaaaaaaaaaa', 100)] }
    const v: TgDoc = { v: 1, bots: [], chats: [chat('c_bbbbbbbbbbbb', '-1009', 'b_bbbbbbbbbbbb', 120)] }
    const m = mergeTgDocs(w, v, 1000)
    const live = m.chats.filter((c) => !c.deleted)
    expect(live).toHaveLength(1)
    expect(live[0]).toMatchObject({ id: 'c_bbbbbbbbbbbb', bot: 'b_bbbbbbbbbbbb' })
    // Gộp lại lần nữa với bản cũ của Worker: không hồi sinh bản đã thua.
    const again = mergeTgDocs(m, w, 1000)
    expect(again.chats.filter((c) => !c.deleted).map((c) => c.id)).toEqual(['c_bbbbbbbbbbbb'])
  })
  it('chat trỏ tới bot đã xóa về "chưa gán"; tombstone quá 30 ngày được dọn', () => {
    const d = normalizeTgDoc(
      { v: 1, bots: [{ id: 'b_aaaaaaaaaaaa', name: '', token: '', updated: 10, deleted: true }], chats: [chat('c_aaaaaaaaaaaa', '-1001', 'b_aaaaaaaaaaaa', 10)] },
      10 + 31 * 86400,
    )
    expect(d.bots).toEqual([])
    expect(d.chats[0]?.bot).toBeNull()
  })
  it('dữ liệu lạ từ mạng: bỏ bản ghi hỏng, không ném lỗi', () => {
    const d = sanitizeTgDoc({ bots: [{ id: 'x', name: 'a', token: TOKEN, updated: 1 }, { id: 'b_aaaaaaaaaaaa', name: 'ok', token: 'sai', updated: 1 }, { id: 'b_bbbbbbbbbbbb', name: 'ok', token: TOKEN, updated: 1 }], chats: 'x' })
    expect(d.bots.map((b) => b.id)).toEqual(['b_bbbbbbbbbbbb'])
    expect(sanitizeTgDoc(null)).toEqual({ v: 1, bots: [], chats: [] })
  })
})

describe('nút Kiểm tra (chỉ getMe, getChat, getChatMember: không gửi tin)', () => {
  const noSend = (calls: { method: string }[]) => {
    expect(calls.map((c) => c.method).filter((m) => SENDERS.test(m))).toEqual([])
    for (const c of calls) expect(['getMe', 'getChat', 'getChatMember']).toContain(c.method)
  }

  it('kênh: bot là quản trị có quyền Đăng bài → đạt', async () => {
    const t = scenario({ id: -1001234567890, type: 'channel', title: 'OCEAN VIP' }, { status: 'administrator', user: { id: BOT_ID }, can_post_messages: true, can_edit_messages: true })
    const r = await checkTgChat(t.fetchFn, TOKEN, '-1001234567890', NOW)
    expect(r).toMatchObject({ ok: true, level: 'ok', status: 'administrator', chat: { id: '-1001234567890', type: 'channel', title: 'OCEAN VIP' }, bot: { id: BOT_ID, username: 'ocean_signal_bot' } })
    expect(r.summary).toContain('đủ quyền')
    expect(t.calls.find((c) => c.method === 'getChatMember')?.params).toEqual({ chat_id: '-1001234567890', user_id: BOT_ID })
    noSend(t.calls)
  })
  it('kênh: quản trị nhưng thiếu quyền Đăng bài → chưa đạt, nói rõ bật quyền nào', async () => {
    const t = scenario({ id: -1001, type: 'channel', title: 'K' }, { status: 'administrator', can_post_messages: false })
    const r = await checkTgChat(t.fetchFn, TOKEN, '-1001', NOW)
    expect(r).toMatchObject({ ok: false, level: 'bad' })
    expect(r.summary).toContain('Đăng bài')
  })
  it('kênh: bot chỉ là thành viên → chưa đạt', async () => {
    const t = scenario({ id: -1001, type: 'channel', title: 'K' }, { status: 'member' })
    expect((await checkTgChat(t.fetchFn, TOKEN, '-1001', NOW)).ok).toBe(false)
  })
  it('supergroup: thành viên thường, nhóm cho phép gửi → đạt; nhóm tắt quyền gửi → chưa đạt', async () => {
    const a = scenario({ id: -1002, type: 'supergroup', title: 'G', permissions: { can_send_messages: true } }, { status: 'member' })
    expect(await checkTgChat(a.fetchFn, TOKEN, '-1002', NOW)).toMatchObject({ ok: true, level: 'ok' })
    const b = scenario({ id: -1002, type: 'supergroup', title: 'G', permissions: { can_send_messages: false } }, { status: 'member' })
    const r = await checkTgChat(b.fetchFn, TOKEN, '-1002', NOW)
    expect(r.ok).toBe(false)
    expect(r.summary).toContain('tắt quyền gửi tin')
    // Quản trị thì vẫn gửi được dù nhóm tắt quyền gửi của thành viên.
    const c = scenario({ id: -1002, type: 'supergroup', title: 'G', permissions: { can_send_messages: false } }, { status: 'administrator' })
    expect((await checkTgChat(c.fetchFn, TOKEN, '-1002', NOW)).ok).toBe(true)
  })
  it('bị hạn chế không được gửi / đã rời / bị cấm → chưa đạt', async () => {
    for (const m of [{ status: 'restricted', is_member: true, can_send_messages: false }, { status: 'left' }, { status: 'kicked', until_date: 0 }, { status: 'restricted', is_member: false, can_send_messages: true }]) {
      const t = scenario({ id: -1003, type: 'group', title: 'G' }, m)
      expect((await checkTgChat(t.fetchFn, TOKEN, '-1003', NOW)).level).toBe('bad')
    }
  })
  it('chế độ chậm và Chủ đề (Topics): vẫn đạt nhưng có lưu ý', async () => {
    const t = scenario({ id: -1004, type: 'supergroup', title: 'G', slow_mode_delay: 30, is_forum: true }, { status: 'member' })
    const r = await checkTgChat(t.fetchFn, TOKEN, '-1004', NOW)
    expect(r).toMatchObject({ ok: true, level: 'warn' })
    expect(r.items.map((i) => i.key)).toEqual(expect.arrayContaining(['slow', 'forum']))
  })
  it('không thấy chat (sai ID hoặc bot chưa vào nhóm) / bot bị kick → nói rõ', async () => {
    const a = scenario(fail(400, 'Bad Request: chat not found'), { status: 'member' })
    const r = await checkTgChat(a.fetchFn, TOKEN, '-1005', NOW)
    expect(r).toMatchObject({ ok: false, level: 'bad' })
    expect(r.summary).toContain('chat ID sai')
    expect(a.calls.map((c) => c.method)).toEqual(['getMe', 'getChat'])
    const b = scenario(fail(403, 'Forbidden: bot was kicked from the supergroup chat'), { status: 'member' })
    expect((await checkTgChat(b.fetchFn, TOKEN, '-1005', NOW)).summary).toContain('kick')
  })
  it('token sai (401): dừng ngay ở getMe', async () => {
    const t = fakeTelegram(() => fail(401, 'Unauthorized'))
    const r = await checkTgChat(t.fetchFn, TOKEN, '-1006', NOW)
    expect(r).toMatchObject({ ok: false, level: 'bad' })
    expect(r.summary).toContain('Token sai')
    expect(t.calls).toHaveLength(1)
  })
  it('nhóm thường đã lên supergroup: tự đi theo migrate_to_chat_id và báo chat ID mới', async () => {
    const t = fakeTelegram((method, p) => {
      if (method === 'getMe') return me
      if (method === 'getChat') return p.chat_id === '-4012345678' ? fail(400, 'Bad Request: group chat was upgraded to a supergroup chat', { migrate_to_chat_id: -1009876543210 }) : ok({ id: -1009876543210, type: 'supergroup', title: 'G' })
      return ok({ status: 'administrator' })
    })
    const r = await checkTgChat(t.fetchFn, TOKEN, '-4012345678', NOW)
    expect(r).toMatchObject({ ok: true, migrated_to: '-1009876543210' })
    expect(t.calls.find((c) => c.method === 'getChatMember')?.params.chat_id).toBe('-1009876543210')
  })
  it('nhập @username: báo chat ID số để lưu thay', async () => {
    const t = scenario({ id: -1001112223334, type: 'channel', title: 'Pub', username: 'oceanpub' }, { status: 'administrator', can_post_messages: true })
    expect((await checkTgChat(t.fetchFn, TOKEN, '@oceanpub', NOW)).migrated_to).toBe('-1001112223334')
  })
  it('chat riêng: không gọi getChatMember, nói rõ giới hạn (không biết bị chặn khi chưa gửi)', async () => {
    const t = scenario({ id: 555666777, type: 'private', first_name: 'Đạt' }, fail(400, 'x'))
    const r = await checkTgChat(t.fetchFn, TOKEN, '555666777', NOW)
    expect(r.ok).toBe(true)
    expect(t.calls.map((c) => c.method)).toEqual(['getMe', 'getChat'])
  })
  it('mạng lỗi / giới hạn tốc độ: "chưa chắc", không phải "chưa đạt"; lỗi không lộ token', async () => {
    const a = fakeTelegram(() => new Error(`connect ECONNREFUSED https://api.telegram.org/bot${TOKEN}/getMe`))
    const r = await checkTgChat(a.fetchFn, TOKEN, '-1007', NOW)
    expect(r).toMatchObject({ ok: false, level: 'warn' })
    expect(JSON.stringify(r)).not.toContain(TOKEN)
    const b = scenario(fail(429, 'Too Many Requests: retry after 7', { retry_after: 7 }), {})
    const r2 = await checkTgChat(b.fetchFn, TOKEN, '-1007', NOW)
    expect(r2.level).toBe('warn')
    expect(r2.summary).toContain('7 giây')
  })
  it('kiểm tra bot: token đúng → đạt; bot tắt Allow Groups → lưu ý', async () => {
    const a = fakeTelegram(() => me)
    expect(await checkTgBot(a.fetchFn, TOKEN, NOW)).toMatchObject({ ok: true, level: 'ok', bot: { username: 'ocean_signal_bot' } })
    const b = fakeTelegram(() => ok({ id: BOT_ID, is_bot: true, first_name: 'X', can_join_groups: false }))
    expect(await checkTgBot(b.fetchFn, TOKEN, NOW)).toMatchObject({ ok: true, level: 'warn' })
  })
  it('tgCall trả migrate_to_chat_id và retry_after cho đường gửi tin dùng', async () => {
    const t = fakeTelegram(() => fail(400, 'Bad Request: group chat was upgraded to a supergroup chat', { migrate_to_chat_id: -100777 }))
    expect(await tgCall(t.fetchFn, TOKEN, 'getChat', { chat_id: -1 })).toMatchObject({ ok: false, code: 400, migrate_to_chat_id: '-100777' })
  })
})

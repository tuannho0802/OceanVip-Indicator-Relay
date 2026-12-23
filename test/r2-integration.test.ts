import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { TgRoute } from '../src/shared/telegram-push'
import type { Env } from '../worker/src/handler'
import { type TgResolver, claimForVps, planMissed, planTelegram } from '../worker/src/telegram-push'
import { SYNC_KEY, fakeD1 } from './helpers'

/**
 * Kiểm tra chéo giữa các phần của đợt cải tiến 2 (đường nóng Worker × Telegram dự phòng × chống trùng khi nhóm lên siêu nhóm).
 * Chạy mã Worker thật trên D1 giả (node:sqlite), không gọi Telegram/Cloudflare thật.
 */
const BUY = 'OCEAN VIP by Duong | BUY ENTRY | XAUUSD | M3 | Entry: 4094.540 | SL: 4088.700 | TP1 40%: 4099.212 | TP2 80%: 4103.884 | TP3 100%: 4106.220'
const TOKEN = '123456789:AAEhBP0av28d0aDqSaaaaaaaaaaaaaaaaaa'
const CHAT = '-1001111111111'
const schema = readFileSync('worker/schema.sql', 'utf8')
const now = 6_000_000
const route: TgRoute = { group: 'c_aaaaaaaaaaaa', chat: CHAT, thread: null, token: TOKEN, reply: true, symbols: [] }
const withRoute: TgResolver = { routes: async () => [route], migrate: async () => {} }
const noRoute: TgResolver = { routes: async () => [], migrate: async () => {} }

function stored(created: number, servers = ['vps-a']) {
  const db = fakeD1(schema)
  db.raw.prepare('INSERT INTO signals (id, created, raw) VALUES (1, ?, ?)').run(created, BUY)
  for (const s of servers) db.raw.prepare('INSERT INTO deliveries (sid, server, pushed) VALUES (1, ?, 0)').run(s)
  return { DB: db, SYNC_KEY } as Env & { DB: ReturnType<typeof fakeD1> }
}
const count = (env: Env & { DB: ReturnType<typeof fakeD1> }) => (env.DB.raw.prepare('SELECT COUNT(*) AS n FROM tg_deliveries').get() as { n: number }).n

describe('Cron lập lượt Telegram còn sót khi waitUntil của webhook lỗi (đường nóng × dự phòng)', () => {
  it('tín hiệu trẻ chưa có lượt nào: Cron lập lượt để Worker còn gửi thay khi VPS sập', async () => {
    const env = stored(now - 20)
    expect(await planMissed(env, withRoute, now)).toBe(1)
    expect(env.DB.raw.prepare('SELECT sid, chat, state FROM tg_deliveries').all()).toEqual([{ sid: 1, chat: CHAT, state: 'pending' }])
  })

  it('đã có lượt (waitUntil chạy được) thì Cron không đụng tới, chạy nhiều lần không sinh dòng thứ hai', async () => {
    const env = stored(now - 20)
    await planTelegram(env, withRoute, 1, BUY, ['vps-a'], now - 20)
    expect(await planMissed(env, withRoute, now)).toBe(0)
    expect(await planMissed(env, withRoute, now + 30)).toBe(0)
    expect(count(env)).toBe(1)
  })

  it('tín hiệu quá 60 giây: không lập (VPS có thể đã nhận "unknown" và tự gửi một mình; lập muộn sẽ gửi trùng)', async () => {
    const env = stored(now - 61)
    expect(await planMissed(env, withRoute, now)).toBe(0)
    expect(count(env)).toBe(0)
  })

  it('không có nhóm nào hoặc không có VPS đích: không ghi gì', async () => {
    expect(await planMissed(stored(now - 5), noRoute, now)).toBe(0)
    const env = stored(now - 5, [])
    expect(await planMissed(env, withRoute, now)).toBe(0)
    expect(count(env)).toBe(0)
  })

  it('Cron lập trước, VPS xin giữ chỗ sau: VPS được cấp chỗ trên chính dòng đó (một dòng, không trùng)', async () => {
    const env = stored(now - 10)
    await planMissed(env, withRoute, now)
    const r = (await (await claimForVps(env, 'vps-a', { items: [{ wid: 1, chat: CHAT }] }, now, withRoute)).json()) as { results: Record<string, unknown>[] }
    expect(r.results[0]).toMatchObject({ grant: true })
    expect(count(env)).toBe(1)
  })

  it('D1 chưa áp migration Telegram (không có bảng): Cron bỏ qua, không ném lỗi', async () => {
    const db = fakeD1('CREATE TABLE signals (id INTEGER PRIMARY KEY, created INTEGER, raw TEXT); CREATE TABLE deliveries (sid INTEGER, server TEXT, pushed INTEGER);')
    db.raw.prepare('INSERT INTO signals (id, created, raw) VALUES (1, ?, ?)').run(now, BUY)
    expect(await planMissed({ DB: db, SYNC_KEY } as Env, withRoute, now)).toBe(0)
  })
})

describe('Giữ chỗ khi nhóm đã lên siêu nhóm và lượt chưa kịp lập (audit-tests × đường nóng)', () => {
  it('VPS xin giữ chỗ bằng chat CŨ sau khi nhóm đổi chat id: tìm qua bí danh, lập lượt tại chỗ theo chat MỚI, không thành hai dòng', async () => {
    const NEW = '-1002222222222'
    const env = stored(now - 5)
    env.DB.raw.prepare("INSERT INTO kv (k, v) VALUES (?, ?)").run(`tgmove:${CHAT}`, NEW)
    const moved: TgResolver = { routes: async () => [{ ...route, chat: NEW }], migrate: async () => {} }
    const r = (await (await claimForVps(env, 'vps-a', { items: [{ wid: 1, chat: CHAT }] }, now, moved)).json()) as { results: Record<string, unknown>[] }
    expect(r.results[0]).toMatchObject({ grant: true })
    expect(env.DB.raw.prepare('SELECT chat FROM tg_deliveries').all()).toEqual([{ chat: NEW }])
    await planMissed(env, moved, now)
    await planTelegram(env, moved, 1, BUY, ['vps-a'], now - 5)
    expect(count(env)).toBe(1)
  })
})

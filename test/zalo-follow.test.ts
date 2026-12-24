import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { type App, createApp } from '../src/server/app'
import { deriveServerKey } from '../src/shared/connect'
import { DEFAULT_FOLLOW_URL } from '../src/shared/telegram'
import { type ZlPart, emptyZlPart, sanitizeZlPart, zlCreateBot, zlCreateGroup, zlRoutesOf, zlUpdateGroup } from '../src/shared/zalo'
import { type Env, handle as workerHandle } from '../worker/src/handler'
import { tgChanged } from '../worker/src/telegram'
import { zlUpdateGroupW, zlView } from '../worker/src/zalo'
import { SYNC_KEY, baseCfg, fakeD1 } from './helpers'
import { ZGROUP, ZTOKEN, fakeZalo } from './zalo-fake'

/** Link theo dõi riêng từng nhóm Zalo ở dải cuối ảnh tổng kết, như nhóm Telegram (bản 0.1.7). */
const NOW = 1_800_000_000
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe('link theo dõi của nhóm Zalo', () => {
  it('mặc định như Telegram; @kenh → https://t.me/kenh; trống = không vẽ dải; "mặc định" = về mặc định; link sai bị từ chối', () => {
    let p: ZlPart = emptyZlPart()
    const b = zlCreateBot(p, { name: 'Bot', token: ZTOKEN }, NOW, 'zb_aaaaaaaaaaaa')
    if (!b.ok) throw new Error(b.error)
    const g = zlCreateGroup(b.part, { name: 'Nhóm', chat_id: ZGROUP, bot: b.id }, NOW, 'zg_aaaaaaaaaaaa')
    if (!g.ok) throw new Error(g.error)
    p = g.part
    expect(p.groups[0]?.follow).toBeUndefined()
    expect(zlRoutesOf(p)[0]?.group.follow).toBe(DEFAULT_FOLLOW_URL)
    const set = zlUpdateGroup(p, g.id, { follow: '@kenhvipzalo' }, NOW + 1)
    if (!set.ok) throw new Error(set.error)
    expect(set.changed).toBe(true)
    expect(zlRoutesOf(set.part)[0]?.group.follow).toBe('https://t.me/kenhvipzalo')
    expect(zlUpdateGroup(set.part, g.id, { follow: 'https://t.me/kenhvipzalo' }, NOW + 2)).toMatchObject({ ok: true, changed: false })
    const none = zlUpdateGroup(set.part, g.id, { follow: '' }, NOW + 3)
    if (!none.ok) throw new Error(none.error)
    expect(zlRoutesOf(none.part)[0]?.group.follow).toBe('')
    const back = zlUpdateGroup(none.part, g.id, { follow: 'mặc định' }, NOW + 4)
    if (!back.ok) throw new Error(back.error)
    expect(back.part.groups[0]?.follow).toBeUndefined()
    expect(zlUpdateGroup(p, g.id, { follow: 'javascript:alert(1)' }, NOW + 5)).toMatchObject({ ok: false, status: 400 })
    // Đi qua mạng (đồng bộ): giữ link hợp lệ, bỏ link hỏng.
    expect(sanitizeZlPart(JSON.parse(JSON.stringify(set.part)))?.groups[0]?.follow).toBe('https://t.me/kenhvipzalo')
    expect(sanitizeZlPart({ bots: [], groups: [{ ...p.groups[0], follow: 'ftp://x' }] })?.groups[0]?.follow).toBeUndefined()
  })

  describe('bản cài ↔ Worker', () => {
    const VPS = 'vps-zl-follow'
    let app: App
    let now = NOW
    afterEach(() => app.close())

    it('lưu link ở VPS → Worker nhận cột follow_url → sửa ở Worker → VPS tải về; đường gửi ảnh dùng link của nhóm', async () => {
      const zalo = fakeZalo()
      const workerEnv: Env & { DB: ReturnType<typeof fakeD1> } = { DB: fakeD1(readFileSync('worker/schema.sql', 'utf8')), SYNC_KEY }
      const key = await deriveServerKey(SYNC_KEY, VPS)
      const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
        const u = new URL(String(input))
        if (u.origin === 'https://bot-api.zaloplatforms.com') return zalo.fetchFn(input, init)
        if (u.origin === 'https://api.telegram.org') throw new Error('không gọi Telegram trong test này')
        return workerHandle(new Request(String(input), init), workerEnv, { waitUntil() {} }, { now: () => now })
      }) as typeof fetch
      app = createApp(baseCfg({ workerUrl: 'https://worker.test', syncKey: key, serverId: VPS }), { clock: () => now, telegramFetch: fetchFn })
      await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r))
      const zs = app.telegram.zalo
      const b = zs.createBot({ name: 'Bot Zalo', token: ZTOKEN })
      if (!b.ok) throw new Error('bot')
      const g = zs.createGroup({ name: 'Nhóm Zalo VIP', chat_id: ZGROUP, bot: b.id, follow: 'https://zalo.me/g/abcdef' })
      if (!g.ok) throw new Error('group')
      const gid = g.id as string
      expect(zs.view().groups[0]).toMatchObject({ follow: 'https://zalo.me/g/abcdef', follow_default: false })
      expect(zs.routes()[0]?.group.follow).toBe('https://zalo.me/g/abcdef')
      await sleep(400)
      await app.telegram.syncNow()
      expect(workerEnv.DB.raw.prepare('SELECT follow_url FROM zl_groups').all()).toEqual([{ follow_url: 'https://zalo.me/g/abcdef' }])
      expect(((await zlView(workerEnv, VPS)) as { groups: unknown[] }).groups[0]).toMatchObject({ follow: 'https://zalo.me/g/abcdef', follow_default: false })

      now += 10
      const w = await zlUpdateGroupW(workerEnv, VPS, gid, { follow: '' }, { now, fetchFn: zalo.fetchFn, ctx: { waitUntil() {} }, changed: tgChanged })
      expect(w.ok).toBe(true)
      now += 20
      app.telegram.onPull({ tg_rev: 99 })
      await sleep(400)
      await app.telegram.syncNow()
      expect(zs.view().groups[0]).toMatchObject({ follow: '', follow_default: false })
      expect(zs.routes()[0]?.group.follow).toBe('')
      expect(zalo.calls).toHaveLength(0)
    })
  })
})

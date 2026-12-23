import { readFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { JSDOM } from 'jsdom'
import { afterEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/server/app'
import { type Env, handle } from '../worker/src/handler'
import { EA_KEY, SYNC_KEY, WEBHOOK_KEY, baseCfg, fakeD1 } from './helpers'
import { closePages, trackPage } from './dom'

// Giao diện hiện độ trễ từng chặng + cảnh báo lệch giờ: trang của VPS và trang quản lý của Worker (jsdom, mã thật).
const WORKER = 'https://relay.example.workers.dev'
const windows: { close: () => void }[] = []
afterEach(async () => {
  await closePages(windows)
})
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const BUY = 'OCEAN VIP by Duong | BUY ENTRY | XAUUSD | M3 | Entry: 4094.540 | SL: 4088.700 | TP1 40%: 4099.212 | TP2 80%: 4103.884 | TP3 100%: 4106.220'

describe('trang VPS: độ trễ và lệch giờ', () => {
  it('hiện thống kê 24h, độ trễ trên thẻ tín hiệu và terminal, và nhãn lệch giờ khi vượt 30 giây', async () => {
    let ms = 1_700_000_000_000
    const app = createApp(baseCfg(), { clock: () => 7_000_000, msClock: () => ms })
    await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r))
    const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
    try {
      const ping = (extra: Record<string, unknown> = {}) => fetch(`${base}/api/gw/ping`, { method: 'POST', headers: { authorization: `Bearer ${EA_KEY}` }, body: JSON.stringify({ tid: '900001@Demo', login: '900001', server: 'Demo', ...extra }) })
      await ping()
      await fetch(`${base}/webhook?key=${WEBHOOK_KEY}`, { method: 'POST', body: BUY })
      ms += 600
      await ping()
      ms += 1400
      await ping({ acks: [{ id: 1, result: 'opened:3' }] })
      app.latency.noteSkew(-45_000, 'pull')

      const dom = new JSDOM(readFileSync('ui/index.html', 'utf8').replace(/<script[^>]*><\/script>/, ''), { runScripts: 'outside-only', url: `${base}/` })
      const w = dom.window as unknown as { fetch: typeof fetch; eval: (s: string) => unknown; close: () => void }
      trackPage(w)
      w.fetch = ((u: string, o?: RequestInit) => fetch(`${base}${u}`, o)) as typeof fetch
      w.eval(readFileSync('ui/app.js', 'utf8'))
      windows.push(w)
      await sleep(400)
      const doc = dom.window.document
      const ls = doc.getElementById('latSum') as HTMLElement
      expect(ls.hidden).toBe(false)
      expect(ls.textContent).toContain('VPS→EA nhận 600ms / 600ms')
      expect(ls.textContent).toContain('VPS→EA báo vào lệnh 2.0s / 2.0s')
      const ck = doc.getElementById('clock') as HTMLElement
      expect(ck.hidden).toBe(false)
      expect(ck.textContent).toBe('Lệch giờ: VPS chậm 45s')
      expect(ck.className).toContain('warn')
      expect(doc.querySelector('#signals .lat')?.textContent).toBe('Độ trễ: EA nhận +600ms · EA báo vào lệnh +2.0s')
      expect(doc.querySelector('#terms .lat')?.textContent).toContain('EA nhận 600ms')
    } finally {
      app.close()
    }
  })
})

describe('trang quản lý Worker: độ trễ và lệch giờ', () => {
  it('thẻ VPS hiện độ trễ 24h + cảnh báo lệch giờ; tab Tín hiệu hiện độ trễ từng tín hiệu', async () => {
    const env: Env & { DB: ReturnType<typeof fakeD1> } = { DB: fakeD1(readFileSync('worker/schema.sql', 'utf8')), SYNC_KEY, ADMIN_PASSWORD: 'admin-initial-pass' }
    const pending: Promise<unknown>[] = []
    const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p) }
    const res = await handle(new Request(`${WORKER}/`), env, ctx)
    const page = await res.text()
    const script = /<script nonce="[^"]+">([\s\S]*)<\/script>/.exec(page)?.[1] ?? ''
    const now = Math.floor(Date.now() / 1000)
    env.DB.raw.exec(`INSERT INTO servers (id, url, seen, owner, name, created) VALUES ('vps-a', 'https://vps.test', ${now}, 1, 'VPS A', ${now});
      INSERT INTO signals (id, created, raw, owner, recv_ms) VALUES (1, ${now}, 'alert', 1, 1000);
      INSERT INTO deliveries (sid, server, pushed, at_ms, via, ea_ms, fill_ms) VALUES (1, 'vps-a', 1, 1350, 'push', 420, 1900);
      INSERT INTO kv (k, v) VALUES ('push:vps-a', '{"at":${now},"ok":true,"tries":1,"status":200,"error":null,"ms":350,"skew_ms":125000,"skew_at":${now}}');`)
    const dom = new JSDOM(page.replace(/<script[\s\S]*<\/script>/, ''), { runScripts: 'outside-only', url: `${WORKER}/` })
    const w = dom.window as unknown as { fetch: typeof fetch; eval: (s: string) => unknown; close: () => void; Event: typeof Event }
    trackPage(w)
    let cookie = ''
    w.fetch = (async (u: string, o: RequestInit = {}) => {
      const r = await handle(new Request(`${WORKER}${u}`, { ...o, headers: { ...(o.headers as object), origin: WORKER, ...(cookie ? { cookie } : {}) } }), env, ctx)
      const sc = r.headers.get('set-cookie')
      if (sc) cookie = sc.split(';')[0] ?? ''
      return r
    }) as typeof fetch
    w.eval(script)
    windows.push(w)
    const doc = dom.window.document
    const text = () => doc.body.textContent ?? ''
    const until = async (cond: () => boolean, what: string) => {
      for (let i = 0; i < 200; i++) {
        if (cond()) return
        await sleep(15)
      }
      throw new Error(`Chờ quá lâu: ${what}\n${text().slice(0, 600)}`)
    }
    const form = (name: string) => doc.querySelector(`form[data-form="${name}"]`) as HTMLFormElement
    const fill = (f: Element, values: Record<string, string>) => {
      for (const [k, v] of Object.entries(values)) ((f as HTMLFormElement).elements.namedItem(k) as HTMLInputElement).value = v
    }
    const submit = (f: Element) => f.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }))
    await until(() => !!form('login'), 'form đăng nhập')
    fill(form('login'), { username: 'admin', password: 'admin-initial-pass' })
    submit(form('login'))
    await until(() => !!form('password'), 'đổi mật khẩu')
    fill(form('password'), { current: 'admin-initial-pass', next: 'admin-real-pass-9', again: 'admin-real-pass-9' })
    submit(form('password'))
    await until(() => !!doc.querySelector('[data-role="latency"]'), 'dòng độ trễ của VPS')
    expect(doc.querySelector('[data-role="latency"]')?.textContent).toBe('Độ trễ 24h (1 tín hiệu, trung vị / p95): Worker nhận → VPS nhận 350ms / 350ms · VPS → EA nhận 420ms / 420ms · VPS → EA báo vào lệnh 1.9s / 1.9s')
    expect(doc.querySelector('[data-role="clock"]')?.textContent).toContain('Đồng hồ VPS nhanh hơn Worker 125 giây (sắp chạm ngưỡng 300 giây')
    ;(doc.querySelector('button[data-act="tab"][data-v="sigs"]') as HTMLElement).click()
    await until(() => !!doc.querySelector('[data-role="hops"]'), 'độ trễ tín hiệu')
    expect(doc.querySelector('[data-role="hops"]')?.textContent).toBe('Độ trễ: tới VPS 350ms, EA nhận +420ms, vào lệnh +1.9s')
  })
})

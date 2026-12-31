import { readFileSync } from 'node:fs'
import { JSDOM } from 'jsdom'
import { afterEach, describe, expect, it } from 'vitest'
import { deriveServerKey } from '../src/shared/connect'
import { type Env, handle } from '../worker/src/handler'
import { SYNC_KEY, WEBHOOK_KEY, fakeD1 } from './helpers'
import { closePages, trackPage } from './dom'

/** 0.2.3: ô "Chỉ nhận tín hiệu ở các khung thời gian" trên trang Worker (mở ở nút Tuỳ chỉnh input của từng tài khoản). */
const WORKER = 'https://relay.example.workers.dev'
const VPS = 'bot-a21-cabc'
const LOGIN = '6128952'
const windows: { close: () => void }[] = []
afterEach(async () => {
  await closePages(windows)
})
const stubFetch = (async () => new Response('{"ok":true}', { status: 200 })) as typeof fetch
const ctx = { waitUntil: (_p: Promise<unknown>) => {} }

/** Input hiện tại EA báo: khung 1 qua nửa đêm 19:30 → 01:00 (bật), khung 2 07:30 → 08:03 (tắt). */
const SETUP = {
  InpUsePauseFilter: '1', InpFilterTimeSource: '0',
  InpPause1On: '1', InpPause1StartH: '19', InpPause1StartM: '30', InpPause1EndH: '1', InpPause1EndM: '0',
  InpPause2On: '0', InpPause2StartH: '7', InpPause2StartM: '30', InpPause2EndH: '8', InpPause2EndM: '3',
}

async function seed() {
  const env: Env & { DB: ReturnType<typeof fakeD1> } = { DB: fakeD1(readFileSync('worker/schema.sql', 'utf8')), WEBHOOK_KEY, SYNC_KEY, ADMIN_PASSWORD: 'admin-initial-pass' }
  const api = async (method: string, path: string, body?: unknown, cookie = '') => {
    const r = await handle(new Request(`${WORKER}${path}`, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined }), env, ctx, { fetchFn: stubFetch })
    return { r, j: (await r.json().catch(() => ({}))) as Record<string, any> }
  }
  const first = await api('POST', '/api/login', { username: 'admin', password: 'admin-initial-pass' })
  const admin = (first.r.headers.get('set-cookie') ?? '').split(';')[0] as string
  await api('POST', '/api/password', { current: 'admin-initial-pass', next: 'admin-real-pass-9' }, admin)
  const key = await deriveServerKey(SYNC_KEY, VPS)
  const rep = await handle(
    new Request(`${WORKER}/api/accounts`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'x-ocean-server': VPS }, body: JSON.stringify({ accounts: [{ login: LOGIN, broker: 'Demo', enabled: true, rev: 0, params_rev: 0, ea_rev: 0, setup: SETUP }] }) }),
    env, ctx, { fetchFn: stubFetch },
  )
  expect(rep.status).toBe(200)
  return { env, api, admin }
}

async function open(env: Env) {
  const deps = { fetchFn: stubFetch }
  const page = await (await handle(new Request(`${WORKER}/`), env, ctx, deps)).text()
  const script = /<script nonce="[^"]+">([\s\S]*)<\/script>/.exec(page)?.[1] ?? ''
  const dom = new JSDOM(page.replace(/<script[\s\S]*<\/script>/, ''), { runScripts: 'outside-only', url: `${WORKER}/` })
  const w = dom.window as unknown as { fetch: typeof fetch; eval: (s: string) => unknown; close: () => void; confirm: () => boolean; Event: typeof Event }
  trackPage(w)
  let cookie = ''
  w.confirm = () => true
  w.fetch = (async (u: string, o: RequestInit = {}) => {
    const r = await handle(new Request(`${WORKER}${u}`, { ...o, headers: { ...(o.headers as object), origin: WORKER, ...(cookie ? { cookie } : {}) } }), env, ctx, deps)
    const sc = r.headers.get('set-cookie')
    if (sc) cookie = sc.split(';')[0] ?? ''
    return r
  }) as typeof fetch
  w.eval(script)
  windows.push(w)
  const doc = dom.window.document
  const until = async (cond: () => boolean, what: string) => {
    for (let i = 0; i < 200; i++) {
      if (cond()) return
      await new Promise((r) => setTimeout(r, 15))
    }
    throw new Error(`Chờ quá lâu: ${what}\n${(doc.body.textContent ?? '').slice(0, 500)}`)
  }
  const form = (name: string) => doc.querySelector(`form[data-form="${name}"]`) as HTMLFormElement
  const login = async () => {
    await until(() => !!form('login'), 'form đăng nhập')
    ;(form('login').elements.namedItem('username') as HTMLInputElement).value = 'admin'
    ;(form('login').elements.namedItem('password') as HTMLInputElement).value = 'admin-real-pass-9'
    form('login').dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }))
    await until(() => !form('login'), 'đã đăng nhập')
  }
  const openParams = async () => {
    await login()
    ;(doc.querySelector('button[data-act="tab"][data-v="ea"]') as HTMLElement).click()
    await until(() => !!doc.querySelector('button[data-act="eaParams"]'), 'nút Tuỳ chỉnh input')
    ;(doc.querySelector('button[data-act="eaParams"]') as HTMLElement).click()
    await until(() => !!form('eaParamsSave'), 'form input')
    // nhóm Lọc giờ mặc định gập (chỉ nhóm đầu mở): mở ra để xem
    ;(doc.querySelector('details.pg[data-g="Lọc giờ"]') as HTMLDetailsElement).open = true
  }
  const ctl = (name: string) => form('eaParamsSave').elements.namedItem(name) as HTMLInputElement
  const type = (name: string, v: string) => {
    ctl(name).value = v
    ctl(name).dispatchEvent(new w.Event('input', { bubbles: true }))
  }
  const toggle = (name: string, on: boolean) => {
    ctl(name).checked = on
    ctl(name).dispatchEvent(new w.Event('change', { bubbles: true }))
  }
  const segs = (n: number) => [...doc.querySelectorAll(`.tl-bar[data-n="${n}"] i`)].map((i) => ({ left: Number.parseFloat((i as HTMLElement).style.left), width: Number.parseFloat((i as HTMLElement).style.width) }))
  const desc = (n: number) => doc.querySelector(`.pt[data-n="${n}"] [data-role="desc"]`)?.textContent ?? ''
  const submit = () => form('eaParamsSave').dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }))
  return { doc, until, form, openParams, ctl, type, toggle, segs, desc, submit }
}


async function tfsInD1(env: Env & { DB: ReturnType<typeof fakeD1> }, ok: (v: string | null) => boolean) {
  let v: string | null = null
  for (let i = 0; i < 200; i++) {
    const r = (await env.DB.prepare('SELECT tfs FROM account_params WHERE login = ?').bind(LOGIN).first()) as { tfs: string | null } | null
    v = r?.tfs ?? null
    if (ok(v)) return v
    await new Promise((x) => setTimeout(x, 15))
  }
  return v
}

describe('Worker: ô lọc khung theo tài khoản', () => {
  it('ô trống (mọi khung), bấm chip M3 + M15 rồi Lưu → D1 lưu ["M3","M15"], nhãn "Khung: M3,M15" trên hàng; bấm ALL; Bỏ đặt → về mặc định', async () => {
    const { env } = await seed()
    const a = await open(env)
    await a.openParams()
    const W = a.doc.defaultView as unknown as { Event: typeof Event }
    const f = () => a.form('eaTfsSave')
    await a.until(() => !!f(), 'ô lọc khung')
    const box = () => f().elements.namedItem('tfs') as HTMLInputElement
    // 0.2.4: chip của bộ chọn bấm-chọn (ui/pick.js) thay cho chip eaTfPick cũ; ô chữ gốc vẫn giữ giá trị gửi đi.
    const chip = (v: string) => f().querySelector(`.pk button.pk-chip[data-v="${v}"]`) as HTMLButtonElement
    await a.until(() => !!f() && !!chip('M3'), 'bộ chọn khung')
    expect(box().value).toBe('')
    expect(box().placeholder).toMatch(/ALL/)
    expect(f().textContent).toMatch(/Đang áp dụng: mọi khung \(mặc định\)/)
    expect([...f().querySelectorAll('.pk button.pk-chip')].map((b) => b.getAttribute('data-v'))).toEqual(['', 'ALL', 'M1', 'M3', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1', 'W1', 'MN1'])
    expect(chip('').classList.contains('on')).toBe(true) // ô trống = theo bản cài VPS
    chip('M3').click()
    chip('M15').click()
    expect(box().value).toBe('M3,M15')
    expect(chip('M3').classList.contains('on')).toBe(true)
    expect(chip('M5').classList.contains('on')).toBe(false)
    // Bấm lại thì bỏ chọn.
    chip('M15').click()
    expect(box().value).toBe('M3')
    chip('M15').click()
    f().dispatchEvent(new W.Event('submit', { bubbles: true, cancelable: true }))
    expect(await tfsInD1(env, (v) => v !== null)).toBe('["M3","M15"]')
    await a.until(() => (a.doc.body.textContent ?? '').includes('Khung: M3,M15'), 'nhãn khung')
    await a.until(() => !!f() && box().value === 'M3,M15' && !!chip('M3') && chip('M3').classList.contains('on'), 'ô hiện lại giá trị đã lưu')
    chip('ALL').click()
    expect(box().value).toBe('ALL')
    expect(chip('ALL').classList.contains('on')).toBe(true)
    expect(chip('M3').classList.contains('on')).toBe(false)
    f().dispatchEvent(new W.Event('submit', { bubbles: true, cancelable: true }))
    expect(await tfsInD1(env, (v) => v === '[]')).toBe('[]')
    await a.until(() => !!a.doc.querySelector('button[data-act="eaTfsClear"]') && !(a.doc.body.textContent ?? '').includes('Khung: M3'), 'nút bỏ đặt')
    ;(a.doc.querySelector('button[data-act="eaTfsClear"]') as HTMLElement).click()
    expect(await tfsInD1(env, (v) => v === null)).toBeNull()
  })

  it('gõ sai (X9) → báo lỗi tiếng Việt, không lưu', async () => {
    const { env } = await seed()
    const a = await open(env)
    await a.openParams()
    const f = () => a.form('eaTfsSave')
    await a.until(() => !!f(), 'ô lọc khung')
    ;(f().elements.namedItem('tfs') as HTMLInputElement).value = 'M3, X9'
    f().dispatchEvent(new (a.doc.defaultView as unknown as { Event: typeof Event }).Event('submit', { bubbles: true, cancelable: true }))
    await a.until(() => (a.doc.body.textContent ?? '').includes('Khung "X9" không hợp lệ'), 'thông báo lỗi')
    const row = (await env.DB.prepare('SELECT tfs FROM account_params WHERE login = ?').bind(LOGIN).first()) as { tfs: string | null } | null
    expect(row?.tfs ?? null).toBeNull()
  })
})

import { readFileSync } from 'node:fs'
import { JSDOM } from 'jsdom'
import { afterEach, describe, expect, it } from 'vitest'
import { deriveServerKey } from '../src/shared/connect'
import { type Env, handle } from '../worker/src/handler'
import { SYNC_KEY, WEBHOOK_KEY, fakeD1 } from './helpers'
import { closePages, trackPage } from './dom'

/** 0.2.4 (filter-ui): trang Worker dùng cùng bộ chọn bấm-chọn (PICK_JS) ở Tuỳ chỉnh input (symbol, khung) và tab Cài đặt VPS. */
const WORKER = 'https://relay.example.workers.dev'
const windows: { close: () => void }[] = []
afterEach(async () => {
  await closePages(windows)
})
const stubFetch = (async () => new Response('{"ok":true}', { status: 200 })) as typeof fetch
const ctx = { waitUntil: (_p: Promise<unknown>) => {} }
type DB = ReturnType<typeof fakeD1>

async function seed() {
  const env: Env & { DB: DB } = { DB: fakeD1(readFileSync('worker/schema.sql', 'utf8')), WEBHOOK_KEY, SYNC_KEY, ADMIN_PASSWORD: 'admin-initial-pass' }
  const api = async (method: string, path: string, body?: unknown, cookie = '') => {
    const r = await handle(new Request(`${WORKER}${path}`, { method, headers: { origin: WORKER, ...(body ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined }), env, ctx, { fetchFn: stubFetch })
    return { r, j: (await r.json().catch(() => ({}))) as Record<string, any> }
  }
  const first = await api('POST', '/api/login', { username: 'admin', password: 'admin-initial-pass' })
  const admin = (first.r.headers.get('set-cookie') ?? '').split(';')[0] as string
  await api('POST', '/api/password', { current: 'admin-initial-pass', next: 'admin-real-pass-9' }, admin)
  const again = await api('POST', '/api/login', { username: 'admin', password: 'admin-real-pass-9' })
  const ck = (again.r.headers.get('set-cookie') ?? '').split(';')[0] as string
  const sv = await api('POST', '/api/servers', { name: 'VPS A' }, ck)
  const sid = String(sv.j.id)
  const key = await deriveServerKey(SYNC_KEY, sid)
  const acc = (login: string, broker: string) => ({ login, broker, enabled: true, rev: 0, params_rev: 0, ea_rev: 0, setup: {} })
  const rep = await handle(new Request(`${WORKER}/api/accounts`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'x-ocean-server': sid }, body: JSON.stringify({ accounts: [acc('6128952', 'Exness'), acc('6128953', 'IC')] }) }), env, ctx, { fetchFn: stubFetch })
  expect(rep.status).toBe(200)
  return { env, sid }
}

async function open(env: Env) {
  const deps = { fetchFn: stubFetch }
  const page = await (await handle(new Request(`${WORKER}/`), env, ctx, deps)).text()
  const script = /<script nonce="[^"]+">([\s\S]*)<\/script>/.exec(page)?.[1] ?? ''
  expect(page).toContain('.pk button.pk-chip')
  const dom = new JSDOM(page.replace(/<script[\s\S]*<\/script>/, ''), { runScripts: 'outside-only', url: `${WORKER}/` })
  const w = dom.window as unknown as { fetch: typeof fetch; eval: (s: string) => unknown; close: () => void; confirm: () => boolean; Event: typeof Event; KeyboardEvent: typeof KeyboardEvent }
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
    throw new Error(`Chờ quá lâu: ${what}\n${(doc.body.textContent ?? '').slice(0, 400)}`)
  }
  const form = (name: string) => doc.querySelector(`form[data-form="${name}"]`) as HTMLFormElement
  const click = (e: Element | null) => (e as HTMLElement).click()
  await until(() => !!form('login'), 'form đăng nhập')
  ;(form('login').elements.namedItem('username') as HTMLInputElement).value = 'admin'
  ;(form('login').elements.namedItem('password') as HTMLInputElement).value = 'admin-real-pass-9'
  form('login').dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }))
  await until(() => !form('login'), 'đã đăng nhập')
  const submit = (f: HTMLFormElement) => f.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }))
  return { doc, w, until, form, click, submit }
}

async function col(env: Env & { DB: DB }, sql: string, ok: (v: unknown) => boolean) {
  let v: unknown = null
  for (let i = 0; i < 200; i++) {
    const r = (await env.DB.prepare(sql).first()) as Record<string, unknown> | null
    v = r ? Object.values(r)[0] : null
    if (ok(v)) return v
    await new Promise((x) => setTimeout(x, 15))
  }
  return v
}

describe('Worker: bộ chọn bấm-chọn', () => {
  it('Tuỳ chỉnh input: symbol thêm bằng gợi ý / gõ, Enter không gửi form; Lưu → D1 như cũ; "Theo bản cài VPS" = bỏ đặt', async () => {
    const { env } = await seed()
    const a = await open(env)
    a.click(a.doc.querySelector('button[data-act="tab"][data-v="ea"]'))
    await a.until(() => !!a.doc.querySelector('button[data-act="eaParams"]'), 'nút Tuỳ chỉnh input')
    a.click(a.doc.querySelector('button[data-act="eaParams"]'))
    const f = () => a.form('eaSymbolsSave')
    await a.until(() => !!f() && !!f().querySelector('.pk-syms'), 'bộ chọn symbol')
    const box = () => f().elements.namedItem('symbols') as HTMLInputElement
    expect(box().classList.contains('pk-src')).toBe(true)
    expect(f().querySelector('button.pk-chip.on')?.getAttribute('data-v')).toBe('')
    a.click(f().querySelector('button.pk-sug[data-v="XAUUSD"]'))
    expect(box().value).toBe('XAUUSD')
    const inp = f().querySelector('input.pk-in') as HTMLInputElement
    inp.focus()
    inp.value = 'usdj'
    inp.dispatchEvent(new a.w.Event('input', { bubbles: true }))
    const ev = new a.w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    inp.dispatchEvent(ev)
    expect(ev.defaultPrevented).toBe(true)
    expect(box().value).toBe('XAUUSD,USDJ')
    a.click(f().querySelector('.pk-tag[data-v="USDJ"] button.pk-x'))
    a.click(f().querySelector('button.pk-sug[data-v="USDJPY"]'))
    expect(box().value).toBe('XAUUSD,USDJPY')
    a.submit(f())
    expect(await col(env, 'SELECT symbols FROM account_params WHERE login = \'6128952\'', (v) => v !== null)).toBe('["XAUUSD","USDJPY"]')
    await a.until(() => (a.doc.body.textContent ?? '').includes('Symbol: XAUUSD,USDJPY'), 'nhãn symbol')
    await a.until(() => !!f() && box().value === 'XAUUSD,USDJPY' && !!f().querySelector('.pk-tag[data-v="USDJPY"]'), 'ô hiện lại')
    a.click(f().querySelector('button.pk-chip[data-v=""]'))
    expect(box().value).toBe('')
    a.submit(f())
    expect(await col(env, 'SELECT symbols FROM account_params WHERE login = \'6128952\'', (v) => v === null)).toBeNull()
  })

  it('Cài đặt VPS: tài khoản bấm từ danh sách đã kết nối, khung chung bằng chip, đổi tên symbol theo cặp, lọc trùng bằng chip', async () => {
    const { env } = await seed()
    const a = await open(env)
    a.click(a.doc.querySelector('button[data-act="tab"][data-v="vps"]'))
    const f = () => a.form('vsSave')
    await a.until(() => !!f() && !!f().querySelector('.pk-accounts button.pk-sug[data-v="6128953"]'), 'gợi ý tài khoản')
    // Tiêu đề không phải <label> (bấm chữ không bấm nhầm chip).
    expect(f().querySelector('.pk-accounts')?.closest('label')).toBeNull()
    a.click(f().querySelector('.pk-accounts button.pk-sug[data-v="6128953"]'))
    expect((f().elements.namedItem('accounts') as HTMLInputElement).value).toBe('6128953')
    a.click(f().querySelector('.pk-tfs button.pk-chip[data-v="M3"]'))
    a.click(f().querySelector('.pk-tfs button.pk-chip[data-v="H1"]'))
    expect((f().elements.namedItem('tfs') as HTMLInputElement).value).toBe('M3, H1')
    a.click(f().querySelector('.pk-symmap button.pk-new'))
    const [from, to] = [...f().querySelectorAll('.pk-symmap input.pk-in')] as HTMLInputElement[]
    from!.value = 'xauusd'
    from!.dispatchEvent(new a.w.Event('blur'))
    to!.value = 'GOLD'
    to!.dispatchEvent(new a.w.Event('blur'))
    expect((f().elements.namedItem('symbolMap') as HTMLInputElement).value).toBe('XAUUSD=GOLD')
    a.click(f().querySelector('.pk-presets button.pk-chip[data-v="30"]'))
    expect((f().elements.namedItem('retentionDays') as HTMLInputElement).value).toBe('30')
    a.submit(f())
    await a.until(() => (a.doc.getElementById('toast')?.textContent ?? '').includes('Đã lưu'), 'đã lưu')
    await a.until(() => !!f() && (f().elements.namedItem('tfs') as HTMLInputElement).defaultValue === 'M3, H1', 'đã lưu khung giờ')
    expect((f().elements.namedItem('accounts') as HTMLInputElement).defaultValue).toBe('6128953')
    expect((f().elements.namedItem('symbolMap') as HTMLInputElement).defaultValue).toBe('XAUUSD=GOLD')
    expect((f().elements.namedItem('retentionDays') as HTMLInputElement).defaultValue).toBe('30')
    // Lọc trùng: chip 60 phút.
    const dd = () => a.form('vsDedup')
    a.click(dd().querySelector('button.pk-chip[data-v="60"]'))
    expect((dd().elements.namedItem('dedupMin') as HTMLInputElement).value).toBe('60')
    a.submit(dd())
    await a.until(() => !!dd() && (dd().elements.namedItem('dedupMin') as HTMLInputElement).defaultValue === '60', 'đã lưu lọc trùng')
  })
})

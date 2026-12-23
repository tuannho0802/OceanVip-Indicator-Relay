import { readFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { type App, createApp } from '../src/server/app'
import { deriveServerKey } from '../src/shared/connect'
import { parseAlert } from '../src/shared/parse'
import { type TgChatDoc, type TgDoc, mergeTgDocs, sanitizeTgDoc } from '../src/shared/telegram'
import { buildMessage } from '../src/shared/telegram-push'
import {
  DEFAULT_TG_KEYWORDS,
  SAMPLE_ALERTS,
  TG_KINDS,
  type TgKind,
  applyFormatEdit,
  applyTemplateEdit,
  cleanKeywordList,
  cleanTemplate,
  defaultTemplate,
  defaultTgFormat,
  detectKind,
  foldText,
  formatSignal,
  htmlRuns,
  keywordClashes,
  matchKinds,
  previewTemplate,
  renderTemplate,
  templateVars,
  visibleLength,
} from '../src/shared/tg-format'
import { type Env, handle as workerHandle } from '../worker/src/handler'
import { tgRoutes } from '../worker/src/telegram'
import { SYNC_KEY, baseCfg, fakeD1 } from './helpers'
import { TOKEN, fakeTelegram, me } from './tg-fake'

// Mẫu THẬT (ảnh nhóm 23/12/2026) + khuôn của docs/ALERT-FORMAT.md.
const ENTRY = 'OCEAN VIP by Duong | SELL ENTRY | XAUUSD | M3 | Entry: 3603.680 | SL: 3612.245 | TP1 40%: 3597.828 | TP2 80%: 3591.976 | TP3 100%: 3589.050'
const PROT = 'OCEAN VIP by Duong | SELL | TP 30% PROTECTED | XAUUSD | M3 | Entry: 3603.680 | SL: 3612.245'
const TP1 = 'OCEAN VIP by Duong | SELL | TP1 40% | XAUUSD | M3 | Entry: 3603.680 | SL: 3603.680 | TP: 3597.828'
const TP2 = 'OCEAN VIP by Duong | SELL | TP2 80% | XAUUSD | M3 | Entry: 3603.680 | SL: 3597.828 | TP: 3591.976'
const TP3 = 'OCEAN VIP by Duong | SELL | TP3 100% | XAUUSD | M3 | Entry: 3603.680 | SL: 3597.828 | TP: 3589.050'
const SL = 'OCEAN VIP by Duong | SELL | SL HIT | XAUUSD | M3 | Entry: 3603.680 | SL: 3612.245 | TP: 3589.050'
const AT = Date.UTC(2026, 11, 23, 3, 25) / 1000 // 03:25 UTC = 10:25 giờ Việt Nam
const nfd = (s: string) => s.normalize('NFD')

describe('nhận diện loại thông báo bằng từ khóa', () => {
  it('từ khóa mặc định nhận đúng 6 loại trên mẫu thật', () => {
    expect([ENTRY, PROT, TP1, TP2, TP3, SL].map((a) => detectKind(a))).toEqual(['entry', 'protect', 'tp1', 'tp2', 'tp3', 'sl'])
    expect(detectKind(ENTRY.replace('SELL ENTRY', 'BUY ENTRY'))).toBe('entry')
    expect(detectKind('OCEAN VIP by Duong | BUY | TP1 HIT | XAUUSD | M3 | Entry: 1 | SL: 1 | TP: 2')).toBe('tp1')
  })

  it('bỏ qua các trường giá: tin vào lệnh có "TP1 40%: …" không bị nhận là TP1; tin cập nhật có "Entry: …" không bị nhận là Entry', () => {
    expect(matchKinds(ENTRY, DEFAULT_TG_KEYWORDS)).toEqual(['entry'])
    const kw = { ...DEFAULT_TG_KEYWORDS, entry: ['ENTRY'] }
    expect(detectKind('OCEAN VIP by Duong | SELL | RANDOM STATUS | XAUUSD | M3 | Entry: 1 | SL: 2 | TP: 0.5', kw)).toBeNull()
  })

  it('không khớp từ khóa nào → null (tin vẫn đi theo định dạng mặc định)', () => {
    const odd = 'OCEAN VIP by Duong | SELL | BREAKEVEN MOVED | XAUUSD | M3 | Entry: 3603.680 | SL: 3603.680 | TP: 3597.828'
    expect(detectKind(odd)).toBeNull()
    const p = parseAlert(odd)
    expect(formatSignal(odd, p, 0, { tpl: { tp1: 'X' } }, AT)).toBe(buildMessage(odd, p, 0))
  })

  it('từ khóa tùy chỉnh, không phân biệt hoa thường, có dấu / không dấu, gõ dạng dấu tách rời (NFD)', () => {
    const kw = { ...DEFAULT_TG_KEYWORDS, tp1: ['chạm mục tiêu 1'], protect: [nfd('Bảo vệ vốn')] }
    const a = 'OCEAN VIP by Duong | SELL | CHAM MUC TIEU 1 | XAUUSD | M3 | Entry: 1 | SL: 2 | TP: 0.5'
    const b = `OCEAN VIP by Duong | SELL | ${nfd('Chạm mục tiêu 1')} | XAUUSD | M3 | Entry: 1 | SL: 2 | TP: 0.5`
    const c = 'OCEAN VIP by Duong | SELL | đã BẢO VỆ VỐN | XAUUSD | M3 | Entry: 1 | SL: 2 | TP: 0.5'
    expect(detectKind(a, kw)).toBe('tp1')
    expect(detectKind(b, kw)).toBe('tp1')
    expect(detectKind(c, kw)).toBe('protect')
    expect(foldText('  Đã  chạm   SL ')).toBe('DA CHAM SL')
  })

  it('không dính chữ/số hai bên: "TP1" không khớp "TP10", "SL" không khớp "SLOW"', () => {
    const kw = { ...DEFAULT_TG_KEYWORDS, tp1: ['TP1'], sl: ['SL'] }
    expect(detectKind('N | BUY | TP10 HIT | XAUUSD | M3 | Entry: 1 | SL: 0.5 | TP: 2', kw)).toBeNull()
    expect(detectKind('N | BUY | SLOW MARKET | XAUUSD | M3 | Entry: 1 | SL: 0.5 | TP: 2', kw)).toBeNull()
    expect(detectKind('N | BUY | TP1 | XAUUSD | M3 | Entry: 1 | SL: 0.5 | TP: 2', kw)).toBe('tp1')
  })

  it('khớp nhiều loại: ưu tiên SL > TP3 > TP2 > TP1 > 30% > Entry; tên indicator không tính', () => {
    const a = 'N | BUY | TP1 HIT · SL HIT | XAUUSD | M3 | Entry: 1 | SL: 0.5 | TP: 2'
    expect(matchKinds(a, DEFAULT_TG_KEYWORDS)).toEqual(['sl', 'tp1'])
    expect(detectKind(a)).toBe('sl')
    expect(detectKind('N | BUY | TP2 HIT after TP 30% PROTECTED | XAUUSD | M3 | Entry: 1 | SL: 0.5 | TP: 2')).toBe('tp2')
    expect(detectKind('SL HIT Indicator | BUY ENTRY | XAUUSD | M3 | Entry: 1 | SL: 0.5 | TP1 40%: 2 | TP2 80%: 3 | TP3 100%: 4')).toBe('entry')
    expect(keywordClashes({ ...DEFAULT_TG_KEYWORDS, tp2: ['TP1 HIT', ...DEFAULT_TG_KEYWORDS.tp2] })).toEqual([{ keyword: 'TP1 HIT', kinds: ['tp2', 'tp1'] }])
  })

  it('làm sạch danh sách từ khóa: chuỗi phẩy/xuống dòng, bỏ trùng (kể cả khác dấu), NFC, tối đa 12 × 60 ký tự', () => {
    expect(cleanKeywordList(`TP1 HIT, tp1 hit,\n${nfd('Chạm TP1')};Cham TP1 , ,`)).toEqual(['TP1 HIT', 'Chạm TP1'])
    expect(cleanKeywordList(Array.from({ length: 20 }, (_, i) => `K${i}`))).toHaveLength(12)
    expect(cleanKeywordList(['x'.repeat(100)])[0]).toHaveLength(60)
  })

  it('sửa từ khóa / múi giờ: null = mặc định của loại đó, reset = mặc định hết, múi giờ sai thì báo lỗi', () => {
    const cur = defaultTgFormat(1)
    const r = applyFormatEdit(cur, { keywords: { sl: 'Cắt lỗ, STOP', tp1: null }, tz: 0 }, 5)
    expect(r).toMatchObject({ ok: true, value: { updated: 5, tz: 0, keywords: { sl: ['Cắt lỗ', 'STOP'], tp1: DEFAULT_TG_KEYWORDS.tp1 } } })
    expect(applyFormatEdit(cur, { tz: 9999 }, 5)).toMatchObject({ ok: false })
    expect(applyFormatEdit(cur, { reset: true }, 9)).toEqual({ ok: true, value: defaultTgFormat(9) })
  })
})

describe('mẫu tin: làm sạch, dựng tin, thoát HTML, tiếng Việt', () => {
  it('chỉ nhận thẻ định dạng đơn giản, đóng mở đủ cặp; < và & lẻ được thoát; báo lỗi tiếng Việt', () => {
    expect(cleanTemplate('<b>Vào lệnh</b> <i>{symbol}</i> & lãi > 0 <3')).toEqual({ ok: true, value: '<b>Vào lệnh</b> <i>{symbol}</i> &amp; lãi &gt; 0 &lt;3' })
    expect(cleanTemplate('<B>x</B> &amp; &#128512;')).toEqual({ ok: true, value: '<b>x</b> &amp; &#128512;' })
    expect(cleanTemplate('<script>x</script>')).toMatchObject({ ok: false, error: expect.stringContaining('<script>') })
    expect(cleanTemplate('<b>x')).toMatchObject({ ok: false, error: 'Thẻ <b> chưa đóng.' })
    expect(cleanTemplate('<b><i>x</b></i>')).toMatchObject({ ok: false })
    expect(cleanTemplate('<code><b>x</b></code>')).toMatchObject({ ok: false })
    expect(cleanTemplate('<a href="https://x">x</a>')).toMatchObject({ ok: false })
    expect(cleanTemplate('   ')).toMatchObject({ ok: false })
  })

  it('NFD → NFC; độ dài đếm theo ký tự (tiếng Việt 1500 ký tự vẫn nhận), quá thì báo lỗi', () => {
    const vi = 'Chạm mục tiêu lợi nhuận '
    const r = cleanTemplate(nfd(vi))
    expect(r).toEqual({ ok: true, value: vi.normalize('NFC') })
    expect(nfd(vi).length).toBeGreaterThan(vi.length)
    const ok1500 = 'ệ'.repeat(1500)
    expect(cleanTemplate(nfd(ok1500))).toMatchObject({ ok: true })
    expect(cleanTemplate('ệ'.repeat(1501))).toMatchObject({ ok: false, error: expect.stringContaining('1500') })
  })

  it('giá trị luôn được thoát; chỗ trống lạ giữ nguyên; dòng chỉ gồm chỗ trống rỗng bị bỏ', () => {
    const vars = { symbol: 'X<b>&Y', tp1: '', tp2: '', entry: '1.5' }
    const out = renderTemplate('<b>{symbol}</b>\nTP1: {tp1}\nTP1/TP2: {tp1} {tp2}\nEntry {entry} {la}\nDòng chữ', vars)
    expect(out).toBe('<b>X&lt;b&gt;&amp;Y</b>\nEntry 1.5 {la}\nDòng chữ')
  })

  it('bỏ dòng làm lệch cặp thẻ thì giữ mọi dòng (Telegram không từ chối tin)', () => {
    const out = renderTemplate('<blockquote>Entry {entry}\nTP1 {tp1}</blockquote>', { entry: '1', tp1: '' })
    expect(out).toBe('<blockquote>Entry 1\nTP1 </blockquote>')
  })

  it('chỗ trống của tin vào lệnh và tin cập nhật; giờ theo múi giờ (mặc định UTC+7)', () => {
    const v = templateVars(ENTRY, parseAlert(ENTRY) as never, 'entry', AT)
    expect(v).toMatchObject({ icon: '🔴', side: 'SELL', side_vn: 'BÁN', symbol: 'XAUUSD', tf: 'M3', entry: '3603.680', sl: '3612.245', tp1: '3597.828', tp3: '3589.050', rr: '1.71', time: '10:25', date: '23/12/2026', kind: 'Vào lệnh (Entry)' })
    const u = templateVars(TP1, parseAlert(TP1) as never, 'tp1', AT, 0)
    expect(u).toMatchObject({ icon: '🎯', status: 'TP1 40%', tp: '3597.828', tp1: '', rr: '', time: '03:25' })
  })

  it('mẫu mặc định cho ra đúng định dạng mặc định hiện nay (trừ biểu tượng 🛡️ của tin 30%)', () => {
    for (const k of TG_KINDS) {
      const raw = SAMPLE_ALERTS[k]
      const p = parseAlert(raw)
      const viaTpl = formatSignal(raw, p, 0, { tpl: { [k]: defaultTemplate(k) } }, AT)
      const plain = buildMessage(raw, p, 0) as string
      expect(viaTpl).toBe(k === 'protect' ? plain.replace('🎯', '🛡️') : plain)
    }
  })

  it('nhóm không có mẫu nào: tin y hệt trước đây (kể cả dòng gửi trễ)', () => {
    for (const a of [ENTRY, PROT, TP1, SL]) {
      const p = parseAlert(a)
      expect(formatSignal(a, p, 600, undefined, AT)).toBe(buildMessage(a, p, 600))
      expect(formatSignal(a, p, 0, { tpl: {} }, AT)).toBe(buildMessage(a, p, 0))
    }
  })

  it('mẫu tiếng Việt + biểu tượng: dựng đúng, NFC, có dòng gửi trễ; mẫu cho ra tin quá 4000 ký tự thì dùng định dạng mặc định', () => {
    const tpl = { protect: nfd('🛡️ <b>{symbol}</b> đã dời SL về hòa vốn (bảo vệ 30%)\nGiờ: {time} · {side_vn}'), sl: 'Chạm SL ❌ {sl}' }
    const out = formatSignal(PROT, parseAlert(PROT), 300, { tpl }, AT) as string
    expect(out).toBe('🛡️ <b>XAUUSD</b> đã dời SL về hòa vốn (bảo vệ 30%)\nGiờ: 10:25 · BÁN\n⏱ Gửi trễ 5 phút so với lúc nhận tín hiệu'.normalize('NFC'))
    expect(out).toBe(out.normalize('NFC'))
    expect(formatSignal(SL, parseAlert(SL), 0, { tpl }, AT)).toBe('Chạm SL ❌ 3612.245')
    const huge = '{kind}'.repeat(250)
    expect(cleanTemplate(huge)).toMatchObject({ ok: true })
    const p = parseAlert(PROT)
    expect(formatSignal(PROT, p, 0, { tpl: { protect: huge } }, AT)).toBe(buildMessage(PROT, p, 0))
    expect(previewTemplate({ kind: 'protect', template: huge }, undefined, AT)).toMatchObject({ ok: true, used: 'default', warn: [expect.stringContaining('dài quá')] })
  })

  it('mỗi nhóm một bộ mẫu riêng: cùng một alert, hai nhóm ra hai tin khác nhau', () => {
    const p = parseAlert(TP2)
    const a = formatSignal(TP2, p, 0, { tpl: { tp2: 'Nhóm A: {symbol} chạm TP2' } }, AT)
    const b = formatSignal(TP2, p, 0, { tpl: { tp2: 'Nhóm B 🎯 {tp}' } }, AT)
    const c = formatSignal(TP2, p, 0, { tpl: { tp1: 'Chỉ có TP1' } }, AT)
    expect([a, b]).toEqual(['Nhóm A: XAUUSD chạm TP2', 'Nhóm B 🎯 3591.976'])
    expect(c).toBe(buildMessage(TP2, p, 0))
  })

  it('từ khóa riêng của VPS quyết định mẫu nào được dùng', () => {
    const fmt = { ...defaultTgFormat(1), keywords: { ...DEFAULT_TG_KEYWORDS, tp1: ['KHÔNG BAO GIỜ'] } }
    const p = parseAlert(TP1)
    expect(formatSignal(TP1, p, 0, { tpl: { tp1: 'mẫu TP1' }, fmt }, AT)).toBe(buildMessage(TP1, p, 0))
    const fmt2 = { ...fmt, keywords: { ...fmt.keywords, tp1: ['40%'] } }
    expect(formatSignal(TP1, p, 0, { tpl: { tp1: 'mẫu TP1' }, fmt: fmt2 }, AT)).toBe('mẫu TP1')
  })

  it('sửa mẫu của nhóm: null/"" = về mặc định loại đó, null cả cụm = về mặc định hết, mẫu sai báo lỗi kèm tên loại', () => {
    expect(applyTemplateEdit({ tp1: 'a' }, { tp2: 'b', tp1: null })).toEqual({ ok: true, value: { tp2: 'b' } })
    expect(applyTemplateEdit({ tp1: 'a' }, { tp1: '' })).toEqual({ ok: true, value: {} })
    expect(applyTemplateEdit({ tp1: 'a' }, null)).toEqual({ ok: true, value: {} })
    expect(applyTemplateEdit({}, { sl: '<b>x' })).toMatchObject({ ok: false, error: 'Mẫu "Chạm Stop Loss": Thẻ <b> chưa đóng.' })
  })

  it('xem trước: nhận diện, dựng tin, tách đoạn có kiểu để giao diện hiện (không cần innerHTML)', () => {
    const r = previewTemplate({ kind: 'protect', template: '🛡️ <b>{symbol}</b> {foo}' }, undefined, AT)
    expect(r).toMatchObject({ ok: true, kind: 'protect', used: 'template', runs: [{ text: '🛡️ ', st: [] }, { text: 'XAUUSD', st: ['b'] }, { text: ' {foo}', st: [] }] })
    expect((r as { warn: string[] }).warn[0]).toContain('{foo}')
    const s = previewTemplate({ sample: 'OCEAN VIP by Duong | SELL | ĐÃ CHẠM SL | XAUUSD | M3 | Entry: 1 | SL: 2 | TP: 0.5', keywords: { sl: 'đã chạm sl' } }, undefined, AT)
    expect(s).toMatchObject({ ok: true, kind: 'sl', used: 'default' })
    expect(previewTemplate({ sample: 'rác' }, undefined, AT)).toMatchObject({ ok: false })
    expect(previewTemplate({ kind: 'tp1', template: '<b>' }, undefined, AT)).toMatchObject({ ok: false })
    expect(htmlRuns('a &lt;b&gt; &amp; <i>đ</i>')).toEqual([{ text: 'a <b> & ', st: [] }, { text: 'đ', st: ['i'] }])
  })
})

describe('bản đồng bộ (TgDoc): mẫu, công tắc mốc Entry, từ khóa', () => {
  const chat = (over: Partial<TgChatDoc> = {}): TgChatDoc => ({ id: 'c_aaaaaaaaaaaa', name: 'Nhóm', chat_id: '-1001', bot: null, reply_prev: true, enabled: true, updated: 100, ...over })
  const doc = (chats: TgChatDoc[], fmt?: TgDoc['fmt']): TgDoc => ({ v: 1, bots: [], chats, ...(fmt ? { fmt } : {}) })

  it('sanitize giữ mẫu hợp lệ (NFC), bỏ mẫu hỏng, giữ need_entry=false; bản cũ không có trường thì không thêm', () => {
    const d = sanitizeTgDoc({ v: 1, bots: [], chats: [{ ...chat(), tpl: { tp1: nfd('Chạm TP1 {symbol}'), sl: '<b>hỏng', bogus: 'x' }, need_entry: false }], fmt: { updated: 3, keywords: { sl: ['Cắt lỗ'] }, tz: 0 } })
    expect(d.chats[0]).toEqual({ ...chat(), tpl: { tp1: 'Chạm TP1 {symbol}' }, need_entry: false })
    // Bản cũ không có brand: lấy mặc định OCEAN VIP.
    expect(d.fmt).toEqual({ updated: 3, keywords: { ...DEFAULT_TG_KEYWORDS, sl: ['Cắt lỗ'] }, tz: 0, brand: 'OCEAN VIP' })
    const old = sanitizeTgDoc({ v: 1, bots: [], chats: [chat()] })
    expect(old.chats[0]).toEqual(chat())
    expect(old.fmt).toBeUndefined()
  })

  it('gộp: bản mới hơn thắng; bản thắng từ phiên bản cũ (không có mẫu) không xóa mẫu của bên kia', () => {
    const worker = doc([chat({ tpl: { tp1: 'A' }, updated: 100 })], defaultTgFormat(50))
    const oldVps = doc([chat({ name: 'Đổi tên ở VPS cũ', updated: 200 })])
    const m = mergeTgDocs(worker, oldVps, 300)
    expect(m.chats[0]).toMatchObject({ name: 'Đổi tên ở VPS cũ', tpl: { tp1: 'A' } })
    expect(m.fmt?.updated).toBe(50)
    // Bản mới xóa mẫu ({}) thì xóa thật.
    expect(mergeTgDocs(worker, doc([chat({ tpl: {}, updated: 200 })]), 300).chats[0]?.tpl).toEqual({})
    // Từ khóa: bản mới hơn thắng.
    const f2 = { ...defaultTgFormat(60), tz: 0 }
    expect(mergeTgDocs(worker, doc([], f2), 300).fmt).toEqual(f2)
  })
})

// ---------- API của bản cài và Worker ----------
const J = { 'content-type': 'application/json', 'x-ocean-setup': '1' }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
let app: App
let base = ''
let now = 1_800_000_000
async function req(method: string, path: string, body?: unknown, raw?: string) {
  const r = await fetch(`${base}${path}`, { method, headers: method === 'GET' ? {} : J, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) })
  const text = await r.text()
  return { status: r.status, text, json: JSON.parse(text) as Record<string, any> }
}
async function start(over: Parameters<typeof baseCfg>[0] = {}, fetchFn?: typeof fetch) {
  app = createApp(baseCfg(over), { clock: () => now, telegramFetch: fetchFn ?? fakeTelegram(() => me).fetchFn })
  await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
}
afterEach(() => app?.close())

describe('bản cài: API mẫu tin, từ khóa, xem trước', () => {
  beforeEach(async () => {
    now = 1_800_000_000
    await start()
  })

  it('lưu mẫu tiếng Việt (gửi dạng NFD) → lưu NFC; mẫu sai 400; routes() mang mẫu + công tắc cho đường gửi', async () => {
    const b = (await req('POST', '/api/tg/bots', { name: 'Bot', token: TOKEN })).json.id
    const c = (await req('POST', '/api/tg/chats', { name: nfd('Nhóm Vàng'), chat_id: '-1001', bot: b })).json.id
    const v0 = await req('GET', '/api/tg')
    expect(v0.json.chats[0]).toMatchObject({ name: 'Nhóm Vàng', need_entry: true, tpl: {} })
    expect(v0.json.fmt).toEqual(defaultTgFormat(0))
    expect(v0.json.fmt_meta.kinds.map((k: { key: TgKind }) => k.key)).toEqual([...TG_KINDS])
    const r = await req('PATCH', `/api/tg/chats/${c}`, { tpl: { protect: nfd('🛡️ <b>{symbol}</b> bảo vệ vốn 30%'), sl: 'Cắt lỗ {sl}' } })
    expect(r.json).toMatchObject({ ok: true, changed: true })
    const v = await req('GET', '/api/tg')
    expect(v.json.chats[0].tpl).toEqual({ protect: '🛡️ <b>{symbol}</b> bảo vệ vốn 30%', sl: 'Cắt lỗ {sl}' })
    expect(v.text).toContain('bảo vệ vốn')
    const bad = await req('PATCH', `/api/tg/chats/${c}`, { tpl: { tp1: '<b>chưa đóng' } })
    expect(bad.status).toBe(400)
    expect(bad.json.error).toBe('Mẫu "Chạm TP1": Thẻ <b> chưa đóng.')
    expect((await req('PATCH', `/api/tg/chats/${c}`, { tpl: { sl: 'Cắt lỗ {sl}' } })).json.changed).toBe(false)
    await req('PATCH', `/api/tg/chats/${c}`, { tpl: { sl: null }, need_entry: false })
    const rt = app.telegram.routes()[0]
    expect(rt?.chat).toMatchObject({ need_entry: false, tpl: { protect: '🛡️ <b>{symbol}</b> bảo vệ vốn 30%' } })
    // Mẫu dài tiếng Việt: thân yêu cầu vượt 4 KB vẫn nhận.
    const long = `${'Chạm mục tiêu ✅ '.repeat(90)}{symbol}`
    expect(Buffer.byteLength(JSON.stringify({ tpl: { tp1: long, tp2: long, tp3: long } }))).toBeGreaterThan(4096)
    expect((await req('PATCH', `/api/tg/chats/${c}`, { tpl: { tp1: long, tp2: long, tp3: long } })).status).toBe(200)
  })

  it('từ khóa + múi giờ: lưu, về mặc định; xem trước dùng từ khóa đã lưu', async () => {
    const r = await req('PATCH', '/api/tg/format', { keywords: { sl: nfd('Cắt lỗ, đã chạm sl') }, tz: 0 })
    expect(r.json).toMatchObject({ ok: true, changed: true, fmt: { tz: 0, keywords: { sl: ['Cắt lỗ', 'đã chạm sl'] } } })
    const p = await req('POST', '/api/tg/preview', { sample: 'OCEAN VIP by Duong | SELL | ĐÃ CHẠM SL | XAUUSD | M3 | Entry: 1 | SL: 2 | TP: 0.5' })
    expect(p.json).toMatchObject({ ok: true, kind: 'sl' })
    expect((await req('PATCH', '/api/tg/format', { tz: 5000 })).status).toBe(400)
    await req('PATCH', '/api/tg/format', { reset: true })
    expect((await req('GET', '/api/tg')).json.fmt.keywords).toEqual(DEFAULT_TG_KEYWORDS)
    const prev = await req('POST', '/api/tg/preview', { kind: 'tp1', template: 'Chạm TP1 {symbol} lúc {time}' })
    expect(prev.json).toMatchObject({ ok: true, kind: 'tp1', used: 'template' })
    expect(prev.json.runs[0].text).toMatch(/^Chạm TP1 XAUUSD lúc \d\d:\d\d$/)
  })
})

describe('Worker: API mẫu tin và đồng bộ với bản cài', () => {
  const VPS = 'vps-tpl-01'
  let wenv: Env & { DB: ReturnType<typeof fakeD1> }
  beforeEach(async () => {
    now = 1_800_000_000
    wenv = { DB: fakeD1(readFileSync('worker/schema.sql', 'utf8')), SYNC_KEY }
    const key = await deriveServerKey(SYNC_KEY, VPS)
    const tg = fakeTelegram(() => me)
    const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
      const u = new URL(String(input))
      if (u.origin === 'https://api.telegram.org') return tg.fetchFn(input, init)
      return workerHandle(new Request(String(input), init), wenv, { waitUntil() {} }, { now: () => now })
    }) as typeof fetch
    await start({ workerUrl: 'https://worker.test', syncKey: key, serverId: VPS }, fetchFn)
  })

  it('mẫu, công tắc mốc Entry và từ khóa sửa ở VPS lên Worker (UTF-8 nguyên vẹn trong D1), Worker dùng cho đường dự phòng', async () => {
    const b = (await req('POST', '/api/tg/bots', { name: 'Bot', token: TOKEN })).json.id
    const c = (await req('POST', '/api/tg/chats', { name: 'Nhóm', chat_id: '-1001', bot: b })).json.id
    await req('PATCH', `/api/tg/chats/${c}`, { tpl: { tp3: nfd('🏆 Chốt lời TP3 {symbol}') }, need_entry: false })
    await req('PATCH', '/api/tg/format', { keywords: { tp3: 'Về đích, TP3 100%' } })
    await sleep(400)
    await app.telegram.syncNow()
    const row = wenv.DB.raw.prepare('SELECT tpl_json, need_entry FROM tg_chats').get() as { tpl_json: string; need_entry: number }
    expect(JSON.parse(row.tpl_json)).toEqual({ tp3: '🏆 Chốt lời TP3 {symbol}' })
    expect(row.need_entry).toBe(0)
    const fmt = JSON.parse((wenv.DB.raw.prepare('SELECT fmt_json FROM tg_state').get() as { fmt_json: string }).fmt_json)
    expect(fmt.keywords.tp3).toEqual(['Về đích', 'TP3 100%'])
    const routes = await tgRoutes(wenv, VPS, now)
    expect(routes[0]).toMatchObject({ chat: { need_entry: false, tpl: { tp3: '🏆 Chốt lời TP3 {symbol}' } }, fmt: { keywords: { tp3: ['Về đích', 'TP3 100%'] } } })
  })

  it('sửa ở Worker về VPS; Worker bản cũ không gửi `tpl`/`fmt` thì VPS giữ mẫu của mình', async () => {
    const b = (await req('POST', '/api/tg/bots', { name: 'Bot', token: TOKEN })).json.id
    const c = (await req('POST', '/api/tg/chats', { name: 'Nhóm', chat_id: '-1001', bot: b })).json.id
    await sleep(400)
    await app.telegram.syncNow()
    // Sửa trên Worker (như trang Worker), rev + 1.
    wenv.DB.raw.prepare('UPDATE tg_chats SET tpl_json = ?, updated = ?').run(JSON.stringify({ entry: 'Lệnh mới {symbol} 🚀' }), now + 10)
    wenv.DB.raw.prepare('UPDATE tg_state SET rev = rev + 1').run()
    app.telegram.onPull({ tg_rev: 99 })
    await sleep(400)
    await app.telegram.syncNow()
    expect((await req('GET', '/api/tg')).json.chats[0].tpl).toEqual({ entry: 'Lệnh mới {symbol} 🚀' })
    // Worker cũ (cột NULL = không gửi tpl): VPS giữ mẫu đang có.
    wenv.DB.raw.prepare('UPDATE tg_chats SET tpl_json = NULL, name = ?, updated = ?').run('Đổi tên', now + 20)
    wenv.DB.raw.prepare('UPDATE tg_state SET rev = rev + 1').run()
    app.telegram.onPull({ tg_rev: 100 })
    await sleep(400)
    await app.telegram.syncNow()
    const v = (await req('GET', '/api/tg')).json.chats[0]
    expect(v).toMatchObject({ id: c, name: 'Đổi tên', tpl: { entry: 'Lệnh mới {symbol} 🚀' } })
  })
})

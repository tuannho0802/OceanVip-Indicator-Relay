import { describe, expect, it } from 'vitest'
import { svgToPng } from '../src/server/png'
import { PROFIT_TEXTS, applyProfitEdit, cardLabel, defaultProfitCfg, sanitizeProfitCfg } from '../src/server/profit-report'
import { fmtRR, parseAlert } from '../src/shared/parse'
import { type CardData, DEFAULT_CAPTION, GOLD, LEGACY_CAPTION_VI, OCEAN, buildCaption, buildCardSvg, demoDeals } from '../src/shared/profit-card'
import { DEFAULT_TG_BRAND, applyFormatEdit, defaultTgFormat, formatSignal, previewTemplate, sanitizeTgFormat, stripAuthor } from '../src/shared/tg-format'
import { buildMessage } from '../src/shared/telegram-push'

/**
 * Bản 0.1.6 (card-fix): ảnh tổng kết tiếng Anh mặc định, tên thương hiệu "OCEAN VIP" thay cho "Ocean Relay",
 * tin tín hiệu bỏ " by Duong" và ghi R:R gọn (1:2). Lỗi ảnh xem trước vỡ nằm ở test/profit-ui.test.ts.
 */

// Tin người dùng gửi (23/12/2026): "🔴 SELL XAUUSD · M3 … R:R 1:2.00 / OCEAN VIP by Duong".
const SELL = 'OCEAN VIP by Duong | SELL ENTRY | XAUUSD | M3 | Entry: 3602.785 | SL: 3609.350 | TP1 40%: 3597.533 | TP2 80%: 3592.281 | TP3 100%: 3589.655'
const AT = 1_800_000_000

describe('tin tín hiệu: bỏ "by Duong", R:R 1:2', () => {
  it('tin mặc định đúng như người dùng muốn', () => {
    const p = parseAlert(SELL)
    expect(formatSignal(SELL, p, 0, undefined, AT)).toBe(
      ['🔴 <b>SELL XAUUSD</b> · M3', 'Entry: <code>3602.785</code>', 'SL: <code>3609.350</code>', 'TP1: <code>3597.533</code>', 'TP2: <code>3592.281</code>', 'TP3: <code>3589.655</code>', 'R:R 1:2', '<i>OCEAN VIP</i>'].join('\n'),
    )
  })
  it('R:R bỏ số 0 thừa, giữ số lẻ có nghĩa', () => {
    expect(fmtRR(2)).toBe('2')
    expect(fmtRR(1.9999999)).toBe('2')
    expect(fmtRR(1.5)).toBe('1.5')
    expect(fmtRR(1.714)).toBe('1.71')
    expect(fmtRR(2.1)).toBe('2.1')
  })
  it('chữ "OCEAN VIP by Duong" là tên indicator gửi trong alert: bỏ phần " by …" khi chuyển sang Telegram', () => {
    expect(stripAuthor('OCEAN VIP by Duong')).toBe('OCEAN VIP')
    expect(stripAuthor('OCEAN VIP BY Duong Nguyen')).toBe('OCEAN VIP')
    expect(stripAuthor('Gold Scalper')).toBe('Gold Scalper')
    // Không có cấu hình (gọi thẳng buildMessage): vẫn bỏ " by …".
    expect(buildMessage(SELL, parseAlert(SELL))).not.toContain('Duong')
  })
  it('tên cuối tin tùy chỉnh (mục từ khóa): đổi tên, để trống thì bỏ dòng', () => {
    const p = parseAlert(SELL)
    const fmt = (brand: string) => ({ fmt: { ...defaultTgFormat(), brand } })
    expect(formatSignal(SELL, p, 0, fmt('OCEAN GOLD'), AT)?.endsWith('R:R 1:2\n<i>OCEAN GOLD</i>')).toBe(true)
    const none = formatSignal(SELL, p, 0, fmt(''), AT) as string
    expect(none.endsWith('R:R 1:2')).toBe(true)
    expect(none).not.toContain('<i>')
    // Mẫu riêng của nhóm: {indicator} = tên thương hiệu, {indicator_raw} = tên gốc.
    const t = formatSignal(SELL, p, 0, { ...fmt('OCEAN VIP'), tpl: { entry: '{icon} {side} {symbol}\nR:R 1:{rr}\n<i>{indicator}</i> ({indicator_raw})' } }, AT)
    expect(t).toBe('🔴 SELL XAUUSD\nR:R 1:2\n<i>OCEAN VIP</i> (OCEAN VIP by Duong)')
    // Tên có ký tự HTML: được thoát.
    expect(formatSignal(SELL, p, 0, fmt('A<b>'), AT)).toContain('<i>A&lt;b&gt;</i>')
  })
  it('lưu tên: kiểm, cắt 40 ký tự, "Về từ khóa mặc định" giữ tên; cấu hình cũ không có tên = OCEAN VIP', () => {
    const cur = defaultTgFormat(1)
    expect(cur.brand).toBe(DEFAULT_TG_BRAND)
    const r = applyFormatEdit(cur, { brand: '  OCEAN   GOLD ' }, 2)
    expect(r.ok && r.value.brand).toBe('OCEAN GOLD')
    const long = applyFormatEdit(cur, { brand: 'x'.repeat(60) }, 2)
    expect(long.ok && long.value.brand.length).toBe(40)
    expect(applyFormatEdit(cur, { brand: 5 }, 2)).toMatchObject({ ok: false })
    const reset = applyFormatEdit({ ...cur, brand: 'OCEAN GOLD', tz: 0 }, { reset: true }, 3)
    expect(reset.ok && reset.value).toMatchObject({ brand: 'OCEAN GOLD', tz: 420 })
    expect(sanitizeTgFormat({ updated: 5, keywords: {}, tz: 420 })?.brand).toBe('OCEAN VIP')
    expect(sanitizeTgFormat({ updated: 5, keywords: {}, tz: 420, brand: '' })?.brand).toBe('')
    // Xem trước trên giao diện dùng tên đang gõ (chưa lưu).
    const pv = previewTemplate({ kind: 'entry', sample: SELL, brand: 'NEW NAME' }, cur, AT)
    expect(pv.ok && pv.runs.map((x) => x.text).join('')).toContain('NEW NAME')
  })
})

const card = (over: Partial<CardData> = {}): CardData => {
  const d = defaultProfitCfg()
  return {
    kind: 'period',
    label: cardLabel(d, 'period', 'USD'),
    at: AT,
    tz: 420,
    currency: 'USD',
    deals: demoDeals(AT),
    base_balance: 12_000,
    challenge: { name: 'Challenge #02', day: 3, days: 5, pct: 35.8 },
    brand: { title: d.title, badge: d.badge, logo: null, footer_lead: d.footer_lead, footer_site: d.footer_site, footer_btn: d.footer_btn, disclaimer: d.disclaimer },
    ...over,
  }
}
const VI_WORDS = /lệnh|Tổng|TỔNG|Ngày|tài khoản|giờ VN|Tham gia|Theo dõi|Relay/

describe('ảnh tổng kết: tiếng Anh mặc định, tên OCEAN VIP', () => {
  it('mặc định: chữ tiếng Anh, không còn "Ocean Relay" hay chữ Việt', () => {
    const d = defaultProfitCfg()
    expect(d).toMatchObject({ lang: 'en', theme: 'ocean', show_pips: true, show_pct: true, max_rows: 8, title: 'OCEAN VIP · XAUUSD Signals', badge: 'OCEAN VIP', footer_btn: 'Join now' })
    const svg = buildCardSvg(card())
    for (const t of ['OCEAN VIP · XAUUSD Signals', '6-HOUR SUMMARY', '+94 pips', '3/3 wins', 'TOTAL PROFIT', '+1,555.28 $', '3 trades · +94 pips · +13.0% of account', 'Challenge #02 · Day 3/5 · Challenge to date +35.8%', 'FOLLOW OUR SIGNALS EVERY DAY AT', 'Join now', 'For reference only', '(UTC+7)', '>OCEAN</text>', '>VIP</text>'])
      expect(svg).toContain(t)
    expect(svg).not.toMatch(VI_WORDS)
    const cap = buildCaption(DEFAULT_CAPTION, card())
    expect(cap).toBe('<b>OCEAN VIP · XAUUSD Signals</b>\n✅ 6-hour summary · SELL XAUUSD.s\n3 trades · +94 pips · +1,555.28 $ (+13.0% of account)')
    const lose = buildCardSvg(card({ deals: [{ ...demoDeals(AT)[0]!, profit: -50 }], challenge: null }))
    expect(lose).toContain('TOTAL LOSS')
    expect(lose).toContain('0/1 win')
    expect(buildCardSvg(card({ deals: [] }))).toContain('No closed trades in this period')
  })
  it('nhãn theo loại ảnh', () => {
    const d = defaultProfitCfg()
    expect(cardLabel(d, 'goal', 'USD')).toBe('Target +1% in 12h')
    expect(cardLabel({ ...d, goal_mode: 'amount', goal_amount: 500 }, 'goal', 'USC')).toBe('Target +500.00 USC in 12h')
    expect(cardLabel(d, 'test', 'USD')).toBe('Trade results')
    expect(cardLabel({ ...d, lang: 'vi' }, 'period', 'USD')).toBe('Tổng kết 6 giờ')
  })
  it('chọn tiếng Việt: chữ Việt như bản 0.1.5', () => {
    const svg = buildCardSvg(card({ lang: 'vi', label: 'Tổng kết 6 giờ', brand: { ...card().brand, ...PROFIT_TEXTS.vi } }))
    // Dòng "3/3 lệnh chốt lãi · …" dài: xuống dưới để không đè lên chữ SELL.
    expect(svg).toContain('y="264" font-family="Be Vietnam Pro" font-size="24" font-weight="500"')
    for (const t of ['TỔNG KẾT 6 GIỜ', '3/3 lệnh chốt lãi', 'TỔNG LÃI', 'Challenge #02 · Ngày 3/5 · Challenge tới giờ +35,8%', '+13,0% tài khoản', 'THEO DÕI TÍN HIỆU', 'Tham gia ngay', '(giờ VN)']) expect(svg).toContain(t)
  })
  it('trường tùy chỉnh mới: màu Gold, ẩn pip, ẩn %, số dòng lệnh', () => {
    const gold = buildCardSvg(card({ theme: 'gold' }))
    expect(gold).toContain(GOLD.aqua)
    expect(gold).not.toContain(OCEAN.aqua)
    const noPips = buildCardSvg(card({ show_pips: false, show_pct: false }))
    expect(noPips).not.toContain('pips')
    expect(noPips).not.toContain('of account')
    expect(noPips).toContain('3/3 wins')
    expect(buildCaption(DEFAULT_CAPTION, card({ show_pct: false }))).not.toContain('of account')
    const many = Array.from({ length: 6 }, (_, i) => ({ ...demoDeals(AT)[0]!, ticket: i + 1, close_time: AT - i, profit: 10 }))
    const three = buildCardSvg(card({ deals: many, max_rows: 3 }))
    expect(three).toContain('… and 4 more trades (4/4 in profit)')
  })
  it('cấu hình: kiểm lang/theme/max_rows; đổi ngôn ngữ thì chữ còn mặc định đổi theo, chữ tự sửa giữ nguyên', () => {
    const ctx = { logins: null, liveChats: null, balanceOf: () => null }
    const d = defaultProfitCfg()
    expect(applyProfitEdit(d, { lang: 'fr' }, ctx)).toMatchObject({ ok: false })
    expect(applyProfitEdit(d, { theme: 'red' }, ctx)).toMatchObject({ ok: false })
    expect(applyProfitEdit(d, { max_rows: 9 }, ctx)).toMatchObject({ ok: false })
    const vi = applyProfitEdit({ ...d, title: 'Kênh của tôi' }, { lang: 'vi', theme: 'gold', max_rows: '5', show_pips: false }, ctx)
    expect(vi.ok && vi.cfg).toMatchObject({ lang: 'vi', theme: 'gold', max_rows: 5, show_pips: false, show_pct: true, title: 'Kênh của tôi', footer_lead: 'Theo dõi tín hiệu mỗi ngày tại', footer_btn: 'Tham gia ngay' })
    // Giao diện gửi lại cả chữ mặc định cũ cùng lúc đổi ngôn ngữ: vẫn đổi theo.
    const back = applyProfitEdit(vi.ok ? vi.cfg : d, { lang: 'en', footer_btn: 'Tham gia ngay', disclaimer: 'Lời của tôi' }, ctx)
    expect(back.ok && back.cfg).toMatchObject({ lang: 'en', footer_btn: 'Join now', footer_lead: 'Follow our signals every day at', disclaimer: 'Lời của tôi' })
  })
  it('cấu hình đã lưu của bản 0.1.5 (Ocean Relay, chữ Việt mặc định): sau khi cập nhật là OCEAN VIP tiếng Anh; chữ đã tự sửa giữ nguyên', () => {
    const old = {
      enabled: true,
      login: '111',
      chats: [],
      every_h: 6,
      title: 'Ocean Relay · XAUUSD Signals',
      badge: 'OCEAN RELAY',
      footer_lead: 'Theo dõi tín hiệu mỗi ngày tại',
      footer_site: 'https://t.me/oceansignalgood',
      footer_btn: 'Tham gia ngay',
      disclaimer: 'Tham khảo, không phải lời khuyên đầu tư.',
      caption: LEGACY_CAPTION_VI,
    }
    expect(sanitizeProfitCfg(old)).toMatchObject({ lang: 'en', login: '111', title: 'OCEAN VIP · XAUUSD Signals', badge: 'OCEAN VIP', footer_lead: 'Follow our signals every day at', footer_btn: 'Join now', disclaimer: 'For reference only. Not investment advice.', caption: DEFAULT_CAPTION })
    const custom = sanitizeProfitCfg({ ...old, title: 'Ocean Gold Signal', caption: '<b>{title}</b> {total}' })
    expect(custom).toMatchObject({ title: 'Ocean Gold Signal', badge: 'OCEAN VIP', caption: '<b>{title}</b> {total}' })
    // Đã chọn tiếng Việt: chữ mặc định cũ thành mặc định tiếng Việt mới (OCEAN VIP).
    expect(sanitizeProfitCfg({ ...old, lang: 'vi' })).toMatchObject({ lang: 'vi', title: 'OCEAN VIP · XAUUSD Signals', badge: 'OCEAN VIP', footer_btn: 'Tham gia ngay' })
  })
  it('PNG thật (resvg + phông đóng kèm) cho cả Ocean và Gold', async () => {
    for (const theme of ['ocean', 'gold'] as const) {
      const png = await svgToPng(buildCardSvg(card({ theme })))
      expect([...png.slice(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10])
      expect(png.length).toBeGreaterThan(20_000)
    }
  })
})

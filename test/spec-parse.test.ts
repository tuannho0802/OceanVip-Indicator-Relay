import { describe, expect, it } from 'vitest'
import { cleanBody, dedupeKey, parseAlert } from '../src/shared/parse'
import { formatSignal } from '../src/shared/tg-format'

/**
 * Spec bộ đọc alert (dùng chung cho Server, Worker, Telegram, Zalo): các biến thể body gặp ngoài đời.
 * Nguyên tắc: đọc được thì đọc đúng; không chắc thì xếp "khuôn lạ" (chỉ lưu, không giao), KHÔNG đoán.
 */
const BUY = 'OCEAN VIP by Duong | BUY ENTRY | XAUUSD | M15 | Entry: 4100.000 | SL: 4092.000 | TP1 40%: 4106.400 | TP2 80%: 4112.800 | TP3 100%: 4116.000'
const UPD = 'OCEAN VIP by Duong | BUY | TP1 HIT | XAUUSD | M15 | Entry: 4100.000 | SL: 4092.000 | TP: 4106.400'

describe('cleanBody', () => {
  it('bỏ một cặp nháy bao ngoài (", \', `, nháy cong) và ký tự vô hình', () => {
    for (const q of [['"', '"'], ["'", "'"], ['`', '`'], ['\u201C', '\u201D'], ['\u2018', '\u2019']]) expect(cleanBody(`${q[0]}${BUY}${q[1]}`)).toBe(BUY)
    expect(cleanBody(`\uFEFF${BUY}\u200B\r\n`)).toBe(BUY)
    expect(cleanBody(` "${BUY}" \n`)).toBe(BUY)
  })
  it('không bỏ nháy khi hai đầu khác loại hoặc bên trong còn nháy cùng loại', () => {
    expect(cleanBody(`"${BUY}'`)).toBe(`"${BUY}'`)
    expect(cleanBody('"a" | "b"')).toBe('"a" | "b"')
  })
})

describe('parseAlert: biến thể body', () => {
  const entry = parseAlert(BUY)
  it.each([
    ['nháy kép bao ngoài (người dùng gõ nháy vào ô Message)', `"${BUY}"`],
    ['nháy đơn', `'${BUY}'`],
    ['BOM + CRLF cuối', `\uFEFF${BUY}\r\n`],
    ['zero-width space dính vào symbol', BUY.replace('XAUUSD', 'XAU\u200BUSD')],
    ['khoảng trắng không ngắt (NBSP)', BUY.replace(/ /g, '\u00A0')],
    ['tiền tố sàn OANDA:', BUY.replace('XAUUSD', 'OANDA:XAUUSD')],
    ['chữ thường', BUY.replace('BUY ENTRY', 'buy entry').replace('Entry:', 'entry:')],
  ])('vào lệnh — %s: đọc như body chuẩn, cùng khóa chống trùng', (_name, body) => {
    const p = parseAlert(body)
    expect(p).toMatchObject({ kind: 'entry', side: 'buy', symbol: 'XAUUSD', entry: 4100, sl: 4092, tp1: 4106.4, tp2: 4112.8, tp3: 4116 })
    expect(dedupeKey(p as never)).toBe(dedupeKey(entry as never))
  })
  it('tin cập nhật có nháy bao ngoài vẫn đọc được', () => {
    expect(parseAlert(`"${UPD}"`)).toMatchObject({ kind: 'update', status: 'TP1 HIT', symbol: 'XAUUSD', tp: 4106.4 })
  })
  it.each([
    ['dấu phẩy nghìn (4,100.000: không đoán, kiểu châu Âu 4,100 = 4.1)', BUY.replace('4100.000', '4,100.000')],
    ['dấu + trước số', BUY.replace('4100.000', '+4100.000')],
    ['TP1 bằng Entry (không có lời)', BUY.replace('TP1 40%: 4106.400', 'TP1 40%: 4100.000')],
    ['dấu | toàn khổ', BUY.replace(/\|/g, '｜')],
    ['JSON', JSON.stringify({ message: BUY })],
    ['trống', '   '],
  ])('khuôn lạ — %s', (_name, body) => {
    expect(parseAlert(body).kind).toBe('unknown')
  })
})

describe('tin Telegram từ body có nháy: giữ nguyên số chữ số thập phân của indicator', () => {
  it('TP3 4116.000 (không thành 4116, không mất vì dính dấu nháy)', () => {
    const raw = `"${BUY}"`
    const text = formatSignal(raw, parseAlert(raw), 0, { chat: '1', group: 'g', token: 't', reply: false } as never, 1_700_000_000) ?? ''
    expect(text).toContain('4116.000')
    expect(text).toContain('4100.000')
  })
})

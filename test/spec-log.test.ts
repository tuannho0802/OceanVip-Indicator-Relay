import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LogControl, LogRing, createLogger, redactSecrets } from '../src/server/log'

/**
 * Spec: log của bản cài (server.log trên VPS) là nơi duy nhất để tìm lỗi khi Server chạy nền. Phải:
 *  - không bao giờ lộ token bot / khóa webhook / mã kết nối (kể cả khi thông báo lỗi của thư viện mạng chứa URL);
 *  - giữ N dòng gần nhất trong bộ nhớ cho trang Chẩn đoán;
 *  - bật được "log chi tiết" có hạn giờ;
 *  - xoay tệp 2 MB, và không phình mãi khi Windows khóa tệp log.
 */

const TOKEN = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsawQ'
const dirs: string[] = []
const tmp = () => {
  const d = mkdtempSync(path.join(os.tmpdir(), 'ocean-log-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  vi.restoreAllMocks()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})
const quietConsole = () => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
}

describe('redactSecrets: che khóa trong mọi dòng log', () => {
  it('token bot Telegram/Zalo, đứng riêng hoặc trong URL /bot<token>/', () => {
    expect(redactSecrets(`gửi lỗi: https://api.telegram.org/bot${TOKEN}/sendMessage`)).toBe('gửi lỗi: https://api.telegram.org/bot123456789:***/sendMessage')
    expect(redactSecrets(`token ${TOKEN} sai`)).not.toContain('AAHdq')
  })
  it('khóa trong query (key, token, secret, sig, code), Bearer, mã kết nối ocean1.', () => {
    const s = redactSecrets('POST /webhook?key=webhook-key-1234567890&to=a Bearer sync-key-0123456789abcdef mã ocean1.eyJ1IjoiaHR0cHM6Ly94In0.abcdef')
    expect(s).toBe('POST /webhook?key=***&to=a Bearer *** mã ocean1.***')
    expect(redactSecrets('https://x/api?token=abc&secret=def&sig=0a1b&code=123456')).toBe('https://x/api?token=***&secret=***&sig=***&code=***')
  })
  it('không đụng vào dòng bình thường (giá, giờ, số tài khoản, chat id)', () => {
    const line = 'worker wid=12: nhận entry #5 XAUUSD M15 Entry 4100.000 lúc 12:30:45, chat -1001234567890, tài khoản 900001'
    expect(redactSecrets(line)).toBe(line)
  })
})

describe('LogRing: bộ nhớ log cho trang Chẩn đoán', () => {
  it('giữ đúng N dòng mới nhất, lọc theo mức, đếm theo mức, cắt dòng quá dài', () => {
    const r = new LogRing(3)
    r.push({ at: 1, level: 'info', msg: 'a' })
    r.push({ at: 2, level: 'warn', msg: 'b' })
    r.push({ at: 3, level: 'error', msg: 'c' })
    r.push({ at: 4, level: 'debug', msg: 'x'.repeat(1000) })
    expect(r.list().map((l) => l.at)).toEqual([2, 3, 4])
    expect(r.list('warn').map((l) => l.msg)).toEqual(['b', 'c'])
    expect(r.list('debug', 1)[0]?.msg.length).toBeLessThanOrEqual(601)
    expect(r.counts()).toEqual({ debug: 1, info: 0, warn: 1, error: 1 })
  })
})

describe('LogControl: log chi tiết có hạn giờ', () => {
  it('bật debug N phút rồi tự về mức cũ; 0 phút = tắt; tối đa 240 phút', () => {
    let t = 1_000_000
    const c = new LogControl('info', () => t)
    expect(c.level()).toBe('info')
    expect(c.setDebug(30)).toBe(t + 30 * 60_000)
    expect(c.level()).toBe('debug')
    t += 30 * 60_000 + 1
    expect(c.level()).toBe('info')
    c.setDebug(10)
    expect(c.setDebug(0)).toBe(0)
    expect(c.level()).toBe('info')
    expect(c.setDebug(10_000)).toBe(t + 240 * 60_000)
  })
})

describe('createLogger', () => {
  it('ghi tệp + bộ nhớ đã che khóa; mức log đổi lúc chạy theo LogControl', () => {
    quietConsole()
    const dir = tmp()
    const ring = new LogRing()
    const control = new LogControl('info')
    const log = createLogger('info', dir, 'server', { ring, control })
    log.debug('không được ghi (mức info)')
    log.warn(`telegram: lỗi gọi https://api.telegram.org/bot${TOKEN}/sendMessage`)
    control.setDebug(5)
    log.debug('giờ thì ghi')
    const file = readFileSync(path.join(dir, 'server.log'), 'utf8')
    expect(file).not.toContain('AAHdq')
    expect(file).toContain('bot123456789:***/sendMessage')
    expect(file).not.toContain('không được ghi')
    expect(file).toContain('DEBUG giờ thì ghi')
    expect(ring.list().map((l) => l.level)).toEqual(['warn', 'debug'])
    expect(ring.list()[0]?.msg).not.toContain('AAHdq')
  })

  it('xoay tệp khi đủ cỡ: server.log → server.1.log …, giữ tối đa N tệp', () => {
    quietConsole()
    const dir = tmp()
    const log = createLogger('info', dir, 'server', { maxBytes: 200, files: 3 })
    for (let i = 0; i < 40; i++) log.info(`dòng số ${i} ${'.'.repeat(30)}`)
    const files = readdirSync(dir).sort()
    expect(files).toEqual(['server.1.log', 'server.2.log', 'server.log'])
    for (const f of files) expect(statSync(path.join(dir, f)).size).toBeLessThan(400)
    expect(readFileSync(path.join(dir, 'server.log'), 'utf8')).toContain('dòng số 39')
  })

  it('Windows khóa tệp log (không đổi tên được): không chết, vẫn ghi tiếp vào server.log', () => {
    quietConsole()
    const dir = tmp()
    // server.1.log là thư mục có nội dung: xóa/đổi tên khi xoay luôn lỗi (giống tệp bị khóa trên Windows).
    mkdirSync(path.join(dir, 'server.1.log'))
    writeFileSync(path.join(dir, 'server.1.log', 'x'), 'x')
    const log = createLogger('info', dir, 'server', { maxBytes: 100, files: 2 })
    for (let i = 0; i < 30; i++) log.info(`dòng ${i} ${'-'.repeat(20)}`)
    const text = readFileSync(path.join(dir, 'server.log'), 'utf8')
    expect(text).toContain('dòng 0 ')
    expect(text).toContain('dòng 29 ')
  })

  it('thư mục log không tạo được: vẫn chạy (chỉ ra console), không ném lỗi', () => {
    quietConsole()
    const dir = tmp()
    const blocker = path.join(dir, 'file')
    writeFileSync(blocker, 'x')
    const log = createLogger('info', path.join(blocker, 'logs'))
    expect(() => log.error('vẫn chạy')).not.toThrow()
  })
})

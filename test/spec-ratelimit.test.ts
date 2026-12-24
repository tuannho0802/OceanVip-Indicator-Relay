import { describe, expect, it } from 'vitest'
import { FailLimiter } from '../src/server/ratelimit'

/** Spec: chặn dò khóa webhook/EA/sync theo IP (20 lần sai / 5 phút trên Server). */
describe('FailLimiter', () => {
  it('chặn sau đủ số lần sai trong cửa sổ, tự mở khi hết cửa sổ', () => {
    const f = new FailLimiter(3, 60)
    for (let i = 0; i < 3; i++) {
      expect(f.blocked('1.1.1.1', 100)).toBe(false)
      f.fail('1.1.1.1', 100)
    }
    expect(f.blocked('1.1.1.1', 100)).toBe(true)
    expect(f.blocked('2.2.2.2', 100)).toBe(false)
    expect(f.blocked('1.1.1.1', 159)).toBe(true)
    expect(f.blocked('1.1.1.1', 160)).toBe(false)
  })

  it('bảng đầy (bị quét từ rất nhiều IP): IP đang bị chặn KHÔNG được thả ra (trước đây cả bảng bị xóa sạch)', () => {
    const f = new FailLimiter(3, 300, 100)
    for (let i = 0; i < 3; i++) f.fail('attacker', 10)
    expect(f.blocked('attacker', 10)).toBe(true)
    for (let i = 0; i < 500; i++) f.fail(`10.0.${i >> 8}.${i & 255}`, 11)
    expect(f.size).toBeLessThanOrEqual(100)
    expect(f.blocked('attacker', 12)).toBe(true)
  })

  it('khóa hết hạn bị dọn trước khi phải bỏ khóa còn hạn', () => {
    const f = new FailLimiter(3, 60, 10)
    for (let i = 0; i < 10; i++) f.fail(`old${i}`, 0)
    f.fail('fresh', 100)
    expect(f.size).toBe(1)
  })

  it('một IP sai liên tục không làm phình bộ nhớ', () => {
    const f = new FailLimiter(5, 300)
    for (let i = 0; i < 10_000; i++) f.fail('x', 1)
    expect(f.size).toBe(1)
    expect(f.blocked('x', 1)).toBe(true)
  })
})

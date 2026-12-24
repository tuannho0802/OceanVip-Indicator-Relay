import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { type FsOps, renameRetry, writeFileAtomic } from '../src/server/fsx'
import { readSettings, writeSettings } from '../src/server/settings'

/**
 * Spec: lưu cài đặt / trạng thái cập nhật trên Windows Server 2012 R2. Diệt virus hay Windows Search mở tệp vừa ghi trong vài chục ms,
 * làm `rename` lỗi EPERM/EBUSY. Trước đây "Lưu cài đặt" báo lỗi ngay; giờ thử lại rồi mới chép đè.
 */
const err = (code: string) => Object.assign(new Error(code), { code })
const fake = (renameFails: string[], copyFails = false) => {
  const calls: string[] = []
  const sleeps: number[] = []
  const ops: FsOps = {
    rename: () => {
      calls.push('rename')
      const c = renameFails.shift()
      if (c) throw err(c)
    },
    copy: () => {
      calls.push('copy')
      if (copyFails) throw err('EPERM')
    },
    remove: () => void calls.push('remove'),
    sleep: (ms) => void sleeps.push(ms),
  }
  return { ops, calls, sleeps }
}

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('renameRetry', () => {
  it('được ngay: không chờ', () => {
    const f = fake([])
    expect(renameRetry('a.tmp', 'a', f.ops)).toBe(0)
    expect(f.sleeps).toEqual([])
  })
  it('Windows khóa tệp tạm thời (EPERM, EBUSY): thử lại với khoảng chờ tăng dần', () => {
    const f = fake(['EPERM', 'EBUSY', 'EACCES'])
    expect(renameRetry('a.tmp', 'a', f.ops)).toBe(3)
    expect(f.calls).toEqual(['rename', 'rename', 'rename', 'rename'])
    expect(f.sleeps).toEqual([10, 25, 50])
  })
  it('khóa mãi: chép đè rồi xóa tệp tạm (không mất cài đặt)', () => {
    const f = fake(Array(10).fill('EPERM'))
    expect(renameRetry('a.tmp', 'a', f.ops)).toBe(6)
    expect(f.calls.slice(-2)).toEqual(['copy', 'remove'])
  })
  it('chép đè cũng lỗi: ném lỗi gốc của rename', () => {
    const f = fake(Array(10).fill('EBUSY'), true)
    expect(() => renameRetry('a.tmp', 'a', f.ops)).toThrow('EBUSY')
  })
  it('lỗi không phải do khóa (ENOENT, ENOSPC): ném ngay, không chờ', () => {
    const f = fake(['ENOSPC'])
    expect(() => renameRetry('a.tmp', 'a', f.ops)).toThrow('ENOSPC')
    expect(f.sleeps).toEqual([])
  })
})

describe('writeFileAtomic + settings.json', () => {
  it('ghi thật vào thư mục mới (tạo thư mục), không để lại tệp .tmp; đọc lại đúng', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'ocean-fsx-'))
    dirs.push(dir)
    const file = path.join(dir, 'sub', 'settings.json')
    writeSettings(file, { accounts: ['900001'], retentionDays: 14 })
    expect(existsSync(`${file}.tmp`)).toBe(false)
    expect(readSettings(file)).toEqual({ accounts: ['900001'], retentionDays: 14 })
    writeFileAtomic(file, '{"tfs":["M15"]}\n')
    expect(readFileSync(file, 'utf8')).toBe('{"tfs":["M15"]}\n')
  })
  it('settings.json hỏng (mất điện giữa chừng ở bản cũ, có BOM do Notepad): coi như chưa cài đặt, Server vẫn lên', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'ocean-fsx-'))
    dirs.push(dir)
    const file = path.join(dir, 'settings.json')
    writeFileAtomic(file, '{"accounts": ["9000')
    expect(readSettings(file)).toEqual({})
    writeFileAtomic(file, '\uFEFF{"retentionDays": 3}')
    expect(readSettings(file)).toEqual({ retentionDays: 3 })
  })
})

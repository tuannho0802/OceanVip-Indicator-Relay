import { copyFileSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'

/**
 * Ghi tệp nguyên tử, chịu được Windows.
 *
 * Trên Windows (nhất là Server 2012 R2 có Windows Defender / phần mềm diệt virus quét tệp vừa ghi), `rename` đè lên tệp đang bị
 * chương trình khác mở tạm sẽ lỗi EPERM / EBUSY / EACCES trong vài chục mili giây. Trước đây lỗi đó làm "Lưu cài đặt" báo lỗi
 * (và trình cập nhật mất trạng thái) dù chỉ cần thử lại. Ở đây thử lại vài lần với khoảng chờ tăng dần; vẫn không được thì
 * chép đè (không nguyên tử nhưng vẫn hơn mất cài đặt), cuối cùng mới ném lỗi.
 */
const RETRY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES', 'ENOTEMPTY', 'EEXIST'])
const WAITS_MS = [10, 25, 50, 100, 200]

const sleepSync = (ms: number): void => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

export type FsOps = {
  rename: (from: string, to: string) => void
  copy: (from: string, to: string) => void
  remove: (file: string) => void
  sleep: (ms: number) => void
}

const realOps: FsOps = {
  rename: renameSync,
  copy: copyFileSync,
  remove: (f) => rmSync(f, { force: true }),
  sleep: sleepSync,
}

/** Đổi tên tmp → file, thử lại khi Windows khóa tệp tạm thời. Trả về số lần thử thêm (0 = được ngay). */
export function renameRetry(from: string, to: string, ops: FsOps = realOps): number {
  let last: unknown
  for (let i = 0; i <= WAITS_MS.length; i++) {
    try {
      ops.rename(from, to)
      return i
    } catch (e) {
      last = e
      const code = (e as NodeJS.ErrnoException).code ?? ''
      if (!RETRY_CODES.has(code)) throw e
      if (i < WAITS_MS.length) ops.sleep(WAITS_MS[i] as number)
    }
  }
  // Vẫn bị khóa: chép đè rồi xóa tệp tạm (copy mở tệp đích để ghi, thường vẫn được khi chương trình kia chỉ mở để đọc).
  try {
    ops.copy(from, to)
    ops.remove(from)
    return WAITS_MS.length + 1
  } catch {
    throw last
  }
}

/** Ghi JSON/chữ ra tệp tạm rồi đổi tên (nguyên tử khi có thể). */
export function writeFileAtomic(file: string, data: string, ops: FsOps = realOps): void {
  mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  writeFileSync(tmp, data, { encoding: 'utf8', mode: 0o600 })
  renameRetry(tmp, file, ops)
}

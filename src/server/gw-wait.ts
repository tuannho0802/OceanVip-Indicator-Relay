import { randomBytes } from 'node:crypto'

/** Thời gian giữ tối đa một yêu cầu chờ của Gateway (ms). Dưới mọi timeout mặc định của Node (requestTimeout 300 giây). */
export const GW_WAIT_MAX_MS = 25_000
/** Số yêu cầu chờ tối đa giữ cùng lúc (mỗi Gateway chỉ giữ 1; phòng client lạ mở hàng loạt). */
export const GW_WAIT_MAX_WAITERS = 32

type Waiter = { done: (v: string) => void; timer: NodeJS.Timeout }

/**
 * "Có gì mới cho EA không?": một số phiên bản trong bộ nhớ, tăng mỗi khi có thứ làm thay đổi câu trả lời /api/gw/ping
 * (tín hiệu mới, công tắc tài khoản, bộ input từ xa). Gateway giữ một yêu cầu chờ dài (long-poll) tới Server; Server trả
 * ngay khi phiên bản đổi. Nhờ vậy Gateway trả lời ping nhẹ của EA từ bộ nhớ (không gọi Server, không ghi SQLite) khi
 * không có gì mới, và chỉ hỏi Server khi phiên bản đổi.
 *
 * Phiên bản có dạng `<boot>:<n>`: `boot` ngẫu nhiên mỗi lần Server chạy lại, nên Gateway so khác/bằng (không so lớn/nhỏ)
 * và tự nhận ra Server vừa khởi động lại.
 */
export class GwVersion {
  private readonly boot = randomBytes(4).toString('hex')
  private n = 0
  private waiters = new Set<Waiter>()

  get version(): string {
    return `${this.boot}:${this.n}`
  }

  /** Có thay đổi: tăng phiên bản và trả lời mọi yêu cầu đang chờ. */
  bump(): void {
    this.n++
    const v = this.version
    for (const w of [...this.waiters]) w.done(v)
  }

  get waiting(): number {
    return this.waiters.size
  }

  /**
   * Chờ tới khi phiên bản khác `seen` hoặc hết `ms`. Trả phiên bản hiện tại. `seen` khác phiên bản hiện tại thì trả ngay.
   * `cancel` cho phép hủy (client đóng kết nối) để không giữ waiter mồ côi.
   */
  wait(seen: string, ms: number): { promise: Promise<string>; cancel: () => void } {
    if (seen !== this.version || ms <= 0 || this.waiters.size >= GW_WAIT_MAX_WAITERS) {
      return { promise: Promise.resolve(this.version), cancel: () => {} }
    }
    let w!: Waiter
    const promise = new Promise<string>((resolve) => {
      w = {
        done: (v) => {
          clearTimeout(w.timer)
          this.waiters.delete(w)
          resolve(v)
        },
        timer: setTimeout(() => w.done(this.version), Math.min(ms, GW_WAIT_MAX_MS)),
      }
      this.waiters.add(w)
    })
    return { promise, cancel: () => w.done(this.version) }
  }

  /** Server tắt: trả lời hết các yêu cầu đang chờ. */
  close(): void {
    for (const w of [...this.waiters]) w.done(this.version)
  }
}

/** Giới hạn số lần sai khóa theo khóa (thường là IP) trong một cửa sổ thời gian. Trong bộ nhớ: khởi động lại thì xóa. */
export class FailLimiter {
    private hits = new Map<string, number[]>()
    constructor(
        private readonly max: number,
        private readonly windowSec: number,
        private readonly maxKeys = 5000,
    ) { }

    private live(key: string, now: number): number[] {
        const arr = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowSec)
        if (arr.length > 0) this.hits.set(key, arr)
        else this.hits.delete(key)
        return arr
    }

    blocked(key: string, now: number): boolean {
        return this.live(key, now).length >= this.max
    }

    fail(key: string, now: number): void {
        const arr = this.live(key, now)
        arr.push(now)
        // Chỉ giữ tối đa `max` mốc gần nhất cho mỗi khóa (đủ để biết có bị chặn không).
        if (arr.length > this.max) arr.splice(0, arr.length - this.max)
        // Xóa rồi đặt lại để khóa vừa sai nằm cuối Map (Map giữ thứ tự chèn = thứ tự "mới dùng").
        this.hits.delete(key)
        this.hits.set(key, arr)
        // Chặn phình bộ nhớ khi bị quét từ rất nhiều IP. Trước đây xóa SẠCH cả bảng ở đây, nên kẻ dò khóa chỉ cần đổi qua 5001 IP
        // là gỡ được lệnh chặn của chính mình. Giờ chỉ bỏ các khóa đã hết hạn, rồi tới các khóa cũ nhất.
        if (this.hits.size > this.maxKeys) {
            for (const k of [...this.hits.keys()]) this.live(k, now)
            // Bỏ trước các khóa CHƯA bị chặn (cũ nhất trước), để IP đang bị chặn không được "thả" chỉ vì bảng đầy.
            for (const [k, v] of [...this.hits]) {
                if (this.hits.size <= this.maxKeys) break
                if (k !== key && v.length < this.max) this.hits.delete(k)
            }
            for (const k of [...this.hits.keys()]) {
                if (this.hits.size <= this.maxKeys) break
                if (k !== key) this.hits.delete(k)
            }
        }
    }

    /** Số khóa đang theo dõi (chẩn đoán/test). */
    get size(): number {
        return this.hits.size
    }
}

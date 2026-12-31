import { appendFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs'
import path from 'node:path'

export type LogLevel = 'debug' | 'info' | 'warn' | 'error'
export type Logger = Record<LogLevel, (msg: string) => void>
const ORDER: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 }

export const nullLogger: Logger = { debug() { }, info() { }, warn() { }, error() { } }

/**
 * Che khóa bí mật trong một dòng log (lớp phòng thủ thứ hai: mã nguồn đã cố không đưa khóa vào log, nhưng thông báo lỗi
 * của thư viện mạng có thể chứa cả URL `api.telegram.org/bot<token>/...` hay `?key=...`). Áp cho mọi dòng trước khi ghi
 * ra màn hình, tệp và bộ nhớ chẩn đoán, nên gói chẩn đoán gửi cho người hỗ trợ không bao giờ lộ token.
 */
export function redactSecrets(s: string): string {
    return s
        // Token bot Telegram / Zalo: <số>:<chuỗi dài> (đứng riêng hoặc trong /bot<token>/).
        .replace(/(\d{5,15}):[A-Za-z0-9_-]{20,}/g, '$1:***')
        // Khóa trong query (?key=, &token=, secret=, sig=, code=).
        .replace(/([?&](?:key|token|secret|sig|signature|code|password)=)[^&\s"'#]+/gi, '$1***')
        // Bearer <khóa>.
        .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{6,}/gi, '$1***')
        // Mã kết nối Worker (chứa khóa riêng của VPS).
        .replace(/\b(ocean1\.)[A-Za-z0-9._~+/=-]{8,}/g, '$1***')
}

export type LogLine = { at: number; level: LogLevel; msg: string }

/**
 * Giữ N dòng log gần nhất trong bộ nhớ (đã che khóa) cho trang Chẩn đoán: xem lỗi ngay trên giao diện, không phải mở tệp log
 * trên VPS. Dòng quá dài bị cắt để bộ nhớ không phình.
 */
export class LogRing {
    private buf: LogLine[] = []
    constructor(private readonly cap = 300) { }

    push(l: LogLine): void {
        this.buf.push({ ...l, msg: l.msg.length > 600 ? `${l.msg.slice(0, 600)}…` : l.msg })
        if (this.buf.length > this.cap) this.buf.splice(0, this.buf.length - this.cap)
    }

    /** Các dòng từ mức `min` trở lên, cũ trước mới sau, tối đa `limit` dòng mới nhất. */
    list(min: LogLevel = 'debug', limit = this.cap): LogLine[] {
        const out = this.buf.filter((l) => ORDER[l.level] >= ORDER[min])
        return out.slice(Math.max(0, out.length - limit))
    }

    /** Đếm theo mức (để trang Chẩn đoán hiện "3 lỗi, 12 cảnh báo gần đây"). */
    counts(): Record<LogLevel, number> {
        const c: Record<LogLevel, number> = { debug: 0, info: 0, warn: 0, error: 0 }
        for (const l of this.buf) c[l.level]++
        return c
    }
}

/**
 * Mức log đổi được lúc chạy: bật "log chi tiết" (debug) trong N phút từ trang Chẩn đoán để bắt lỗi khó, hết giờ tự về mức cũ
 * (không ai phải nhớ tắt, tệp log không phình mãi).
 */
export class LogControl {
    debugUntil = 0
    constructor(
        public base: LogLevel,
        private readonly nowMs: () => number = () => Date.now(),
    ) { }

    level(): LogLevel {
        return this.debugUntil > this.nowMs() ? 'debug' : this.base
    }

    /** Bật debug trong `minutes` phút (0 = tắt ngay). Trả về mốc hết hạn (ms, 0 = đang tắt). */
    setDebug(minutes: number): number {
        const m = Math.max(0, Math.min(240, Math.floor(minutes)))
        this.debugUntil = m > 0 ? this.nowMs() + m * 60_000 : 0
        return this.debugUntil
    }
}

export type LoggerOptions = { ring?: LogRing; control?: LogControl; maxBytes?: number; files?: number }

/**
 * Logger ra console và tệp xoay vòng (`<name>.log`, `<name>.1.log`... 5 tệp x 2 MB).
 * Chạy nền không có cửa sổ nên tệp log là nơi xem lỗi. Lỗi ghi tệp bị nuốt để log hỏng không làm tiến trình chết.
 * KHÔNG bao giờ truyền khóa (webhook, EA, sync) vào đây; nếu lỡ có, `redactSecrets` che lại.
 */
export function createLogger(level: LogLevel, dir: string | null, base = 'server', opts: LoggerOptions = {}): Logger {
    const maxBytes = opts.maxBytes ?? 2_000_000
    const files = opts.files ?? 5
    const name = (i: number) => path.join(dir ?? '.', i === 0 ? `${base}.log` : `${base}.${i}.log`)
    let size = 0
    let rotateBlockedUntil = 0
    if (dir) {
        try {
            mkdirSync(dir, { recursive: true })
            size = existsSync(name(0)) ? statSync(name(0)).size : 0
        } catch {
            /* thử lại ở lần ghi sau */
        }
    }
    const rotate = () => {
        try {
            rmSync(name(files - 1), { force: true })
            for (let i = files - 2; i >= 0; i--) if (existsSync(name(i))) renameSync(name(i), name(i + 1))
            size = 0
        } catch {
            // Windows: tệp log đang bị mở (Notepad, Get-Content -Wait, diệt virus) nên đổi tên lỗi. Đo lại kích thước thật để lần
            // ghi sau thử xoay tiếp (cách 30 giây), thay vì coi như đã xoay (trước đây đặt size = 0 nên tệp phình thêm 2 MB mỗi lần hụt).
            rotateBlockedUntil = Date.now() + 30_000
            try {
                size = existsSync(name(0)) ? statSync(name(0)).size : 0
            } catch {
                size = 0
            }
        }
    }
    const current = (): LogLevel => opts.control?.level() ?? level
    const make = (l: LogLevel) => (raw: string) => {
        if (ORDER[l] < ORDER[current()]) return
        const msg = redactSecrets(raw)
        const at = Date.now()
        const line = `${new Date(at).toISOString()} ${l.toUpperCase()} ${msg}`
        opts.ring?.push({ at, level: l, msg })
        if (l === 'warn' || l === 'error') console.error(line)
        else console.log(line)
        if (!dir) return
        try {
            if (size >= maxBytes && Date.now() >= rotateBlockedUntil) rotate()
            // 0.2.4: tệp mới bắt đầu bằng BOM UTF-8 để `Get-Content` của PowerShell 5 đọc đúng tiếng Việt (không có BOM thì PowerShell 5
            // đọc theo bảng mã ANSI và hiện "lá»—i" thay cho "lỗi"). Tệp cũ không có BOM: đọc bằng `Get-Content -Encoding UTF8`.
            const head = size === 0 ? '\uFEFF' : ''
            appendFileSync(name(0), `${head}${line}\n`)
            size += Buffer.byteLength(head) + Buffer.byteLength(line) + 1
        } catch {
            /* bỏ qua */
        }
    }
    return { debug: make('debug'), info: make('info'), warn: make('warn'), error: make('error') }
}

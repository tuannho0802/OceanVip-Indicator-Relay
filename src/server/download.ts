import { createHash } from 'node:crypto'
import { closeSync, mkdirSync, openSync, renameSync, rmSync, writeSync } from 'node:fs'
import path from 'node:path'

/**
 * Tải tệp có kiểm tra: chỉ HTTPS, chỉ đi qua các máy chủ trong danh sách cho phép (kể cả mọi lần chuyển hướng),
 * giới hạn dung lượng, tính SHA-256 trong lúc tải và so với giá trị mong đợi TRƯỚC khi đặt tệp vào chỗ.
 * Sai bất kỳ điều gì thì xóa tệp tạm và báo lỗi; tệp đích (nếu có từ trước) không bị đụng tới.
 */
export type VerifiedDownload = {
  url: string
  /** Tệp đích; ghi tạm `<dest>.part` rồi mới đổi tên. */
  dest: string
  /** SHA-256 mong đợi (64 ký tự hex, không phân biệt hoa/thường). */
  sha256: string
  /** Tên máy chủ được phép (so khớp chính xác, chữ thường). */
  allowHosts: readonly string[]
  /** Giới hạn dung lượng (byte). */
  maxBytes: number
  /** Dung lượng mong đợi (nếu biết): lệch thì từ chối. */
  size?: number
  fetchFn?: typeof fetch
  timeoutMs?: number
  headers?: Record<string, string>
}

export const SHA256_RE = /^[0-9a-f]{64}$/

export class DownloadError extends Error {}

/** URL có được tải không: phải https, không có user:pass, máy chủ nằm trong danh sách. */
export function isAllowedUrl(raw: string, allowHosts: readonly string[]): boolean {
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    return false
  }
  if (u.protocol !== 'https:' || u.username !== '' || u.password !== '' || (u.port !== '' && u.port !== '443')) return false
  return allowHosts.includes(u.hostname.toLowerCase())
}

const MAX_REDIRECTS = 5

/** Đi theo chuyển hướng bằng tay để kiểm từng chặng (fetch tự đi theo thì không kiểm được máy chủ trung gian). */
export async function fetchAllowed(
  url: string,
  allowHosts: readonly string[],
  fetchFn: typeof fetch,
  init: { headers?: Record<string, string>; signal?: AbortSignal } = {},
): Promise<Response> {
  let cur = url
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!isAllowedUrl(cur, allowHosts)) throw new DownloadError(`địa chỉ tải không được phép: ${safeHost(cur)}`)
    const res = await fetchFn(cur, { headers: init.headers, signal: init.signal, redirect: 'manual' })
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const loc = res.headers.get('location')
      if (!loc) throw new DownloadError(`chuyển hướng không có địa chỉ (HTTP ${res.status})`)
      cur = new URL(loc, cur).toString()
      await res.body?.cancel().catch(() => undefined)
      continue
    }
    return res
  }
  throw new DownloadError('chuyển hướng quá nhiều lần')
}

const safeHost = (raw: string): string => {
  try {
    const u = new URL(raw)
    return `${u.protocol}//${u.hostname}`
  } catch {
    return '(địa chỉ lỗi)'
  }
}

/** Tải và kiểm SHA-256. Trả về số byte đã tải. */
export async function downloadVerified(o: VerifiedDownload): Promise<number> {
  const want = o.sha256.toLowerCase()
  if (!SHA256_RE.test(want)) throw new DownloadError('thiếu SHA-256 hợp lệ để kiểm tệp tải về')
  if (o.size !== undefined && o.size > o.maxBytes) throw new DownloadError(`tệp quá lớn (${o.size} byte)`)
  const fetchFn = o.fetchFn ?? fetch
  const res = await fetchAllowed(o.url, o.allowHosts, fetchFn, {
    headers: o.headers,
    signal: AbortSignal.timeout(o.timeoutMs ?? 300_000),
  })
  if (!res.ok) throw new DownloadError(`tải lỗi HTTP ${res.status}`)
  const len = Number(res.headers.get('content-length') ?? NaN)
  if (Number.isFinite(len) && len > o.maxBytes) throw new DownloadError(`tệp quá lớn (${len} byte)`)
  mkdirSync(path.dirname(o.dest), { recursive: true })
  const tmp = `${o.dest}.part`
  const hash = createHash('sha256')
  let total = 0
  const fd = openSync(tmp, 'w')
  let closed = false
  try {
    if (res.body) {
      const reader = res.body.getReader()
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        total += value.byteLength
        if (total > o.maxBytes) {
          await reader.cancel().catch(() => undefined)
          throw new DownloadError(`tệp quá lớn (hơn ${o.maxBytes} byte)`)
        }
        hash.update(value)
        writeSync(fd, value)
      }
    }
    closeSync(fd)
    closed = true
    if (o.size !== undefined && total !== o.size) throw new DownloadError(`tệp tải về thiếu/thừa dữ liệu (${total}/${o.size} byte)`)
    const got = hash.digest('hex')
    if (got !== want) throw new DownloadError(`SHA-256 không khớp (mong đợi ${want.slice(0, 12)}…, nhận ${got.slice(0, 12)}…): đã bỏ tệp tải về`)
    renameSync(tmp, o.dest)
    return total
  } finally {
    if (!closed) {
      try {
        closeSync(fd)
      } catch {
        /* đã đóng */
      }
    }
    rmSync(tmp, { force: true })
  }
}

/** Đọc SHA256SUMS.txt (định dạng `sha256sum`: "<hex>  <tên>" hoặc "<hex> *<tên>"). Tên giữ nguyên hoa/thường. */
export function parseSha256Sums(text: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const line of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const m = /^\s*([0-9a-fA-F]{64})\s+\*?(.+?)\s*$/.exec(line)
    if (m?.[1] && m[2]) out.set(m[2], m[1].toLowerCase())
  }
  return out
}

/** `digest` của tài sản GitHub Release ("sha256:<hex>") -> hex, hoặc null. */
export function digestSha256(digest: unknown): string | null {
  if (typeof digest !== 'string') return null
  const m = /^sha256:([0-9a-fA-F]{64})$/.exec(digest.trim())
  return m?.[1] ? m[1].toLowerCase() : null
}

/** Máy chủ GitHub dùng để phát tệp Release (github.com chuyển hướng sang các máy chủ lưu trữ này). */
export const GITHUB_DOWNLOAD_HOSTS = [
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'github-releases.githubusercontent.com',
] as const

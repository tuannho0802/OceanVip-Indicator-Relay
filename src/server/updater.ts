import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'
import { GITHUB_DOWNLOAD_HOSTS, digestSha256, downloadVerified, fetchAllowed, parseSha256Sums } from './download'
import type { Logger } from './log'

/**
 * Tự cập nhật bộ cài trên VPS.
 *
 * 1. Định kỳ (mặc định 6 tiếng, chỉnh hoặc tắt được trên trang Cài đặt) hỏi GitHub Releases của kho xem có bản
 *    `server-vX.Y.Z` mới hơn bản đang chạy không. Dùng API không cần đăng nhập (60 lần/giờ/IP) nên gửi kèm ETag
 *    (trả 304 thì không tốn lượt) và tôn trọng thời điểm GitHub cho hỏi lại khi hết lượt.
 * 2. Có bản mới thì tải OceanRelay-Setup.exe về <dữ liệu>\updates (chỉ SYSTEM + Administrators ghi được), chỉ từ
 *    đúng địa chỉ phát hành của kho qua HTTPS, kiểm SHA-256 với SHA256SUMS.txt của cùng bản phát hành (và với
 *    `digest` GitHub tự tính nếu có). Sai là bỏ tệp, không chạy.
 * 3. Chờ lúc rảnh (không có tín hiệu nào về trong 60 giây gần nhất) để không cắt ngang lúc đang giao lệnh cho EA.
 * 4. Giao cho scripts\update-apply.ps1 chạy trong một tác vụ SYSTEM riêng ("Ocean Relay Updater", nằm ngoài tác vụ
 *    Server nên không bị tắt theo Server): sao lưu bản đang chạy, chạy bộ cài im lặng (/VERYSILENT, giữ nguyên
 *    server.env và dữ liệu ở ProgramData), đợi Server mới báo đúng phiên bản, hỏng thì khôi phục bản cũ.
 *    Kết quả ghi vào updates\result.json; Server (mới hoặc cũ) đọc khi lên và ghi log.
 * Bản nào đã cài hỏng (phải khôi phục) thì không tự cài lại bản đó nữa; người dùng vẫn bấm "Cập nhật ngay" được.
 */

export const DEFAULT_UPDATE_REPO = 'tuannho0802/OceanVip-Indicator-Relay'
export const REPO_RE = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/
export const TAG_RE = /^server-v(\d{1,4})\.(\d{1,4})\.(\d{1,6})$/
export const SETUP_ASSET = 'OceanRelay-Setup.exe'
export const SUMS_ASSET = 'SHA256SUMS.txt'
export const DEFAULT_CHECK_HOURS = 6
export const MAX_CHECK_HOURS = 168
export const MAX_SETUP_BYTES = 400 * 1024 * 1024
/** Rảnh = không có tín hiệu nào về trong chừng này giây (EA hỏi Gateway mỗi 2 giây nên 60 giây là giao xong). */
export const IDLE_QUIET_SEC = 60
/** Chờ rảnh tối đa chừng này rồi bỏ, để lần kiểm sau thử lại. */
export const IDLE_WAIT_MAX_MS = 30 * 60_000
/** Nút "Kiểm tra ngay" không hỏi GitHub dày hơn mức này. */
export const MANUAL_CHECK_MIN_MS = 60_000
/** Trình cập nhật đã chạy quá lâu mà không có kết quả: coi như hỏng. */
export const INSTALL_STALE_MS = 20 * 60_000
const API = 'https://api.github.com'
const API_HOSTS = ['api.github.com'] as const

export type UpdateSettings = {
  /** Kiểm bản mới mỗi chừng này giờ; 0 = tắt tự kiểm (vẫn bấm Kiểm tra ngay được). */
  checkHours: number
  /** true: có bản mới là tự cài (lúc rảnh); false: chỉ báo, người dùng bấm "Cập nhật ngay". */
  autoInstall: boolean
}
export const DEFAULT_UPDATE_SETTINGS: UpdateSettings = { checkHours: DEFAULT_CHECK_HOURS, autoInstall: true }

export type ReleaseInfo = {
  version: string
  tag: string
  name: string
  publishedAt: string
  htmlUrl: string
  setup: { url: string; size: number; digest: string | null }
  sums: { url: string; size: number }
}

export type InstallOutcome = 'ok' | 'rolled_back' | 'rollback_failed' | 'failed' | 'unknown'
export type InstallResult = { from: string; to: string; at: number; result: InstallOutcome; message: string }

export type UpdateState = {
  etag: string
  lastCheckAt: number
  lastCheckOk: boolean
  lastError: string
  rateLimitedUntil: number
  latest: ReleaseInfo | null
  /** Bản đã cài hỏng (phải khôi phục): không tự cài lại. */
  failedVersion: string
  lastInstall: InstallResult | null
  installing: { version: string; from: string; startedAt: number } | null
}

export type Phase = 'idle' | 'checking' | 'downloading' | 'waiting_idle' | 'installing'

const EMPTY_STATE: UpdateState = {
  etag: '',
  lastCheckAt: 0,
  lastCheckOk: false,
  lastError: '',
  rateLimitedUntil: 0,
  latest: null,
  failedVersion: '',
  lastInstall: null,
  installing: null,
}

export function parseVersion(v: string): [number, number, number] | null {
  const m = /^(\d{1,4})\.(\d{1,4})\.(\d{1,6})$/.exec(v.trim())
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
}

/** So sánh X.Y.Z: >0 khi a mới hơn b. Phiên bản không đọc được coi như 0.0.0. */
export function compareVersions(a: string, b: string): number {
  const x = parseVersion(a) ?? [0, 0, 0]
  const y = parseVersion(b) ?? [0, 0, 0]
  for (let i = 0; i < 3; i++) if ((x[i] as number) !== (y[i] as number)) return (x[i] as number) - (y[i] as number)
  return 0
}

export const releaseAssetUrl = (repo: string, tag: string, name: string): string =>
  `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(name)}`

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/**
 * Chọn bản phát hành mới nhất của Server từ danh sách GitHub trả về: tag server-vX.Y.Z, không phải nháp/thử nghiệm,
 * có đủ OceanRelay-Setup.exe + SHA256SUMS.txt, và địa chỉ tải đúng là của chính kho này (không nhận địa chỉ lạ).
 */
export function pickRelease(list: unknown, repo: string): ReleaseInfo | null {
  if (!Array.isArray(list)) return null
  let best: ReleaseInfo | null = null
  for (const r of list) {
    if (!isObj(r) || r.draft === true || r.prerelease === true) continue
    const tag = typeof r.tag_name === 'string' ? r.tag_name : ''
    const m = TAG_RE.exec(tag)
    if (!m) continue
    const version = `${Number(m[1])}.${Number(m[2])}.${Number(m[3])}`
    const assets = Array.isArray(r.assets) ? r.assets.filter(isObj) : []
    const find = (name: string) => assets.find((a) => a.name === name && a.state !== 'starter')
    const setup = find(SETUP_ASSET)
    const sums = find(SUMS_ASSET)
    if (!setup || !sums) continue
    const setupUrl = releaseAssetUrl(repo, tag, SETUP_ASSET)
    const sumsUrl = releaseAssetUrl(repo, tag, SUMS_ASSET)
    if (setup.browser_download_url !== setupUrl || sums.browser_download_url !== sumsUrl) continue
    const size = typeof setup.size === 'number' && Number.isInteger(setup.size) && setup.size > 0 ? setup.size : 0
    if (size === 0 || size > MAX_SETUP_BYTES) continue
    const info: ReleaseInfo = {
      version,
      tag,
      name: typeof r.name === 'string' ? r.name.slice(0, 120) : tag,
      publishedAt: typeof r.published_at === 'string' ? r.published_at : '',
      htmlUrl: `https://github.com/${repo}/releases/tag/${encodeURIComponent(tag)}`,
      setup: { url: setupUrl, size, digest: digestSha256(setup.digest) },
      sums: { url: sumsUrl, size: typeof sums.size === 'number' ? sums.size : 0 },
    }
    if (!best || compareVersions(info.version, best.version) > 0) best = info
  }
  return best
}

export type NormalizedUpdate = { ok: true; value: Partial<UpdateSettings> } | { ok: false; error: string }

export function normalizeUpdateSettings(input: unknown): NormalizedUpdate {
  if (!isObj(input)) return { ok: false, error: 'Dữ liệu cài đặt cập nhật không hợp lệ.' }
  const value: Partial<UpdateSettings> = {}
  if ('checkHours' in input) {
    const v = input.checkHours
    const n = typeof v === 'string' ? (/^\d{1,3}$/.test(v.trim()) ? Number(v.trim()) : NaN) : v
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > MAX_CHECK_HOURS) {
      return { ok: false, error: `Chu kỳ kiểm tra phải là số giờ nguyên từ 1 đến ${MAX_CHECK_HOURS}, hoặc 0 để tắt (mặc định ${DEFAULT_CHECK_HOURS}).` }
    }
    value.checkHours = n
  }
  if ('autoInstall' in input) {
    if (typeof input.autoInstall !== 'boolean') return { ok: false, error: 'Tùy chọn tự cài phải là bật hoặc tắt.' }
    value.autoInstall = input.autoInstall
  }
  return { ok: true, value }
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
  } catch {
    return null
  }
}

function writeJson(file: string, v: unknown): void {
  mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  writeFileSync(tmp, `${JSON.stringify(v, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  renameSync(tmp, file)
}

function sha256File(file: string): string | null {
  try {
    return createHash('sha256').update(readFileSync(file)).digest('hex')
  } catch {
    return null
  }
}

export type UpdaterOptions = {
  dataDir: string
  currentVersion: string
  log: Logger
  /** Cổng HTTP của Server (trình cập nhật dùng để kiểm Server mới lên chưa). */
  port: number
  repo?: string
  fetchFn?: typeof fetch
  /** Đồng hồ (ms). */
  now?: () => number
  /** Thời điểm (giây) tín hiệu gần nhất về Server; null = chưa có. */
  lastSignalAt?: () => number | null
  /** Thư mục cài Server (chứa run-server.cmd, scripts\update-apply.ps1); null = không rõ. */
  installDir?: string | null
  platform?: NodeJS.Platform
  /** Tắt hẳn (OCEAN_UPDATE=0). */
  disabled?: boolean
  /** Chạy trình cập nhật; mặc định gọi `update-apply.ps1 -Mode Launch`. */
  launch?: (jobFile: string, installDir: string) => Promise<void>
  firstCheckDelayMs?: number
  idlePollMs?: number
  idleWaitMaxMs?: number
  resultPollMs?: number
}

export type UpdateView = {
  current: string
  latest: { version: string; tag: string; name: string; publishedAt: string; url: string } | null
  newer: boolean
  settings: UpdateSettings
  phase: Phase
  lastCheckAt: number | null
  lastCheckOk: boolean
  lastError: string
  rateLimitedUntil: number | null
  nextCheckAt: number | null
  canInstall: boolean
  cannotInstallReason: string
  failedVersion: string
  lastInstall: InstallResult | null
  installing: UpdateState['installing']
  now: number
}

export class Updater {
  readonly repo: string
  private state: UpdateState
  private cfg: UpdateSettings
  private phase: Phase = 'idle'
  private timer: NodeJS.Timeout | null = null
  private nextAt = 0
  private stopped = false
  private busy = false
  private wake: (() => void) | null = null
  private watch: NodeJS.Timeout | null = null
  private readonly now: () => number
  private readonly dir: string

  constructor(private readonly o: UpdaterOptions) {
    const repo = o.repo ?? DEFAULT_UPDATE_REPO
    this.repo = REPO_RE.test(repo) ? repo : DEFAULT_UPDATE_REPO
    this.now = o.now ?? Date.now
    this.dir = path.join(o.dataDir, 'updates')
    this.state = this.loadState()
    this.cfg = this.loadSettings()
  }

  private get stateFile() {
    return path.join(this.o.dataDir, 'update-state.json')
  }
  private get settingsFile() {
    return path.join(this.o.dataDir, 'update-settings.json')
  }

  private loadState(): UpdateState {
    const raw = readJson(this.stateFile)
    if (!isObj(raw)) return { ...EMPTY_STATE }
    return { ...EMPTY_STATE, ...(raw as Partial<UpdateState>) }
  }
  private saveState(): void {
    try {
      writeJson(this.stateFile, this.state)
    } catch (e) {
      this.o.log.warn(`cập nhật: không ghi được ${this.stateFile}: ${String(e).slice(0, 120)}`)
    }
  }
  private loadSettings(): UpdateSettings {
    const r = normalizeUpdateSettings(readJson(this.settingsFile) ?? {})
    return { ...DEFAULT_UPDATE_SETTINGS, ...(r.ok ? r.value : {}) }
  }

  settings(): UpdateSettings {
    return { ...this.cfg }
  }

  saveSettings(input: unknown): { ok: true } | { ok: false; error: string } {
    const r = normalizeUpdateSettings(input)
    if (!r.ok) return r
    this.cfg = { ...this.cfg, ...r.value }
    writeJson(this.settingsFile, this.cfg)
    this.o.log.info(`cập nhật: đổi cài đặt, kiểm mỗi ${this.cfg.checkHours || 'tắt'} giờ, tự cài ${this.cfg.autoInstall ? 'bật' : 'tắt'}`)
    this.schedule()
    return { ok: true }
  }

  /** Lý do máy này không tự cài được ('' = cài được). Vẫn kiểm và báo bản mới. */
  cannotInstallReason(): string {
    if (this.o.disabled) return 'Tự cập nhật đã bị tắt bằng OCEAN_UPDATE=0 trong server.env.'
    if ((this.o.platform ?? process.platform) !== 'win32') return 'Chỉ tự cài được trên Windows (VPS cài bằng bộ cài).'
    const dir = this.o.installDir
    if (!dir || !existsSync(path.join(dir, 'run-server.cmd'))) return 'Server không chạy từ bộ cài (bản portable hoặc chạy tay): tải bộ cài mới và chạy lại để cập nhật.'
    if (!existsSync(path.join(dir, 'scripts', 'update-apply.ps1'))) return 'Thiếu scripts\\update-apply.ps1 trong thư mục cài: chạy lại bộ cài một lần.'
    return ''
  }

  view(): UpdateView {
    this.ingestResult()
    const l = this.state.latest
    const now = this.now()
    const reason = this.cannotInstallReason()
    return {
      current: this.o.currentVersion,
      latest: l ? { version: l.version, tag: l.tag, name: l.name, publishedAt: l.publishedAt, url: l.htmlUrl } : null,
      newer: !!l && compareVersions(l.version, this.o.currentVersion) > 0,
      settings: this.settings(),
      phase: this.phase,
      lastCheckAt: this.state.lastCheckAt || null,
      lastCheckOk: this.state.lastCheckOk,
      lastError: this.state.lastError,
      rateLimitedUntil: this.state.rateLimitedUntil > now ? this.state.rateLimitedUntil : null,
      nextCheckAt: this.nextAt || null,
      canInstall: reason === '',
      cannotInstallReason: reason,
      failedVersion: this.state.failedVersion,
      lastInstall: this.state.lastInstall,
      installing: this.state.installing,
      now,
    }
  }

  start(): void {
    this.stopped = false
    this.ingestResult()
    this.schedule(this.o.firstCheckDelayMs ?? 120_000)
  }

  stop(): void {
    this.stopped = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.nextAt = 0
    if (this.watch) clearInterval(this.watch)
    this.watch = null
    this.wake?.()
  }

  /** Hẹn lần kiểm kế tiếp. `minDelay`: chờ ít nhất chừng này (lúc khởi động cho Server ổn định trước). */
  private schedule(minDelay = 0): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.nextAt = 0
    if (this.stopped || this.o.disabled || this.cfg.checkHours <= 0) return
    const now = this.now()
    const due = Math.max(this.state.lastCheckAt + this.cfg.checkHours * 3_600_000, this.state.rateLimitedUntil, now + minDelay)
    const delay = Math.max(5_000, due - now)
    this.nextAt = now + delay
    this.timer = setTimeout(() => void this.tick(), Math.min(delay, 2 ** 31 - 1))
    this.timer.unref?.()
  }

  /** Một nhịp tự động: kiểm, có bản mới và được phép thì cài. */
  async tick(): Promise<void> {
    if (this.stopped) return
    try {
      await this.check(false)
      const l = this.state.latest
      if (
        l &&
        this.cfg.autoInstall &&
        compareVersions(l.version, this.o.currentVersion) > 0 &&
        l.version !== this.state.failedVersion &&
        this.cannotInstallReason() === ''
      ) {
        await this.install(false)
      }
    } catch (e) {
      this.o.log.error(`cập nhật: ${String(e).slice(0, 200)}`)
    } finally {
      this.schedule()
    }
  }

  /** Hỏi GitHub bản mới nhất. `manual`: người dùng bấm Kiểm tra ngay (vẫn giới hạn 1 lần/phút). */
  async check(manual: boolean): Promise<UpdateView> {
    const now = this.now()
    if (this.busy && this.phase !== 'idle') return this.view()
    if (this.state.rateLimitedUntil > now) {
      this.state.lastError = `GitHub tạm giới hạn số lần hỏi, thử lại sau ${new Date(this.state.rateLimitedUntil).toISOString().slice(11, 16)} UTC.`
      return this.view()
    }
    if (manual && now - this.state.lastCheckAt < MANUAL_CHECK_MIN_MS) return this.view()
    this.phase = 'checking'
    try {
      const headers: Record<string, string> = {
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'user-agent': `OceanRelay-Server/${this.o.currentVersion}`,
      }
      // Chỉ gửi ETag khi còn giữ kết quả cũ (304 mà không có gì để dùng lại thì vô ích).
      if (this.state.etag && this.state.latest) headers['if-none-match'] = this.state.etag
      const res = await fetchAllowed(`${API}/repos/${this.repo}/releases?per_page=20`, API_HOSTS, this.o.fetchFn ?? fetch, {
        headers,
        signal: AbortSignal.timeout(30_000),
      })
      this.state.lastCheckAt = this.now()
      if (res.status === 304) {
        this.state.lastCheckOk = true
        this.state.lastError = ''
      } else if (res.status === 403 || res.status === 429) {
        const reset = Number(res.headers.get('x-ratelimit-reset') ?? NaN)
        const retry = Number(res.headers.get('retry-after') ?? NaN)
        const until =
          res.headers.get('x-ratelimit-remaining') === '0' && Number.isFinite(reset)
            ? reset * 1000
            : Number.isFinite(retry)
              ? this.now() + retry * 1000
              : this.now() + 3_600_000
        this.state.rateLimitedUntil = Math.min(until, this.now() + 24 * 3_600_000)
        this.state.lastCheckOk = false
        this.state.lastError = `GitHub tạm giới hạn số lần hỏi (HTTP ${res.status}), sẽ thử lại sau.`
        this.o.log.warn(`cập nhật: GitHub giới hạn số lần hỏi, chờ tới ${new Date(this.state.rateLimitedUntil).toISOString()}`)
      } else if (!res.ok) {
        this.state.lastCheckOk = false
        this.state.lastError =
          res.status === 404 ? 'Không thấy kho phát hành trên GitHub (kho đổi tên hoặc chuyển sang riêng tư?).' : `GitHub trả lỗi HTTP ${res.status}.`
        this.o.log.warn(`cập nhật: kiểm bản mới lỗi HTTP ${res.status}`)
      } else {
        const text = await res.text()
        if (text.length > 4 * 1024 * 1024) throw new Error('phản hồi GitHub quá lớn')
        const latest = pickRelease(JSON.parse(text), this.repo)
        this.state.latest = latest
        this.state.etag = res.headers.get('etag') ?? ''
        this.state.lastCheckOk = true
        this.state.lastError = ''
        if (latest && compareVersions(latest.version, this.o.currentVersion) > 0) {
          this.o.log.info(`cập nhật: có bản mới ${latest.version} (đang chạy ${this.o.currentVersion})`)
        }
      }
    } catch (e) {
      this.state.lastCheckAt = this.now()
      this.state.lastCheckOk = false
      this.state.lastError = `Không hỏi được GitHub: ${String((e as Error).message ?? e).slice(0, 150)}`
      this.o.log.warn(`cập nhật: ${this.state.lastError}`)
    } finally {
      this.phase = 'idle'
      this.saveState()
    }
    if (manual) this.schedule()
    return this.view()
  }

  /**
   * Tải, kiểm, chờ rảnh rồi giao cho trình cập nhật. `manual`: người dùng bấm "Cập nhật ngay" (cài cả bản từng
   * hỏng và cả khi tắt tự cài). Trả về khi đã giao xong (hoặc bỏ cuộc); lỗi ghi vào lastError.
   */
  async install(manual: boolean): Promise<{ ok: boolean; error: string }> {
    const fail = (error: string) => {
      this.state.lastError = error
      this.saveState()
      this.o.log.warn(`cập nhật: ${error}`)
      return { ok: false, error }
    }
    if (this.busy) return { ok: false, error: 'Đang cập nhật, chờ một chút.' }
    const reason = this.cannotInstallReason()
    if (reason) return fail(reason)
    const l = this.state.latest
    if (!l || compareVersions(l.version, this.o.currentVersion) <= 0) return fail('Không có bản mới hơn bản đang chạy.')
    if (!manual && l.version === this.state.failedVersion) return fail(`Bản ${l.version} từng cài hỏng nên không tự cài lại; bấm Cập nhật ngay nếu muốn thử lại.`)
    if (this.state.installing && this.now() - this.state.installing.startedAt < INSTALL_STALE_MS) return fail('Trình cập nhật đang chạy.')
    this.busy = true
    try {
      this.phase = 'downloading'
      const file = path.join(this.dir, `OceanRelay-Setup-${l.version}.exe`)
      const sha = await this.download(l, file)
      this.cleanOld(path.basename(file))

      this.phase = 'waiting_idle'
      if (!(await this.waitIdle())) {
        return fail(this.stopped ? 'Server đang tắt, hủy cập nhật.' : `Chờ lúc rảnh quá ${Math.round((this.o.idleWaitMaxMs ?? IDLE_WAIT_MAX_MS) / 60_000)} phút (tín hiệu về liên tục); lần kiểm sau sẽ thử lại.`)
      }
      // Tệp có thể bị thay giữa lúc chờ: kiểm lại ngay trước khi giao (update-apply.ps1 còn kiểm thêm lần nữa).
      if (sha256File(file) !== sha) return fail('Tệp cài đặt đã tải bị thay đổi trong lúc chờ: đã hủy cập nhật.')

      this.phase = 'installing'
      const installDir = this.o.installDir as string
      const job = {
        version: l.version,
        from: this.o.currentVersion,
        tag: l.tag,
        setup: file,
        sha256: sha,
        installDir,
        gatewayDir: path.join(path.dirname(installDir), 'OceanRelayGateway'),
        dataDir: this.o.dataDir,
        port: this.o.port,
        createdAt: new Date(this.now()).toISOString(),
      }
      const jobFile = path.join(this.dir, 'job.json')
      writeJson(jobFile, job)
      rmSync(path.join(this.dir, 'result.json'), { force: true })
      this.state.installing = { version: l.version, from: this.o.currentVersion, startedAt: this.now() }
      this.state.lastError = ''
      this.saveState()
      this.o.log.info(`cập nhật: cài bản ${l.version} (SHA-256 ${sha.slice(0, 16)}…), Server sẽ khởi động lại trong ít phút`)
      try {
        await (this.o.launch ?? defaultLaunch)(jobFile, installDir)
      } catch (e) {
        this.state.installing = null
        return fail(`Không chạy được trình cập nhật: ${String((e as Error).message ?? e).slice(0, 150)}`)
      }
      this.watchResult()
      return { ok: true, error: '' }
    } catch (e) {
      return fail(`Tải bản ${l.version} lỗi: ${String((e as Error).message ?? e).slice(0, 180)}`)
    } finally {
      this.busy = false
      this.phase = 'idle'
    }
  }

  /** Tải Setup.exe và SHA256SUMS.txt của cùng bản phát hành, kiểm SHA-256. Đã có tệp đúng thì dùng lại. */
  private async download(l: ReleaseInfo, file: string): Promise<string> {
    const fetchFn = this.o.fetchFn ?? fetch
    const headers = { 'user-agent': `OceanRelay-Server/${this.o.currentVersion}`, accept: 'application/octet-stream' }
    const res = await fetchAllowed(l.sums.url, GITHUB_DOWNLOAD_HOSTS, fetchFn, { headers, signal: AbortSignal.timeout(60_000) })
    if (!res.ok) throw new Error(`tải ${SUMS_ASSET} lỗi HTTP ${res.status}`)
    const text = await res.text()
    if (text.length > 64 * 1024) throw new Error(`${SUMS_ASSET} quá lớn`)
    const sha = parseSha256Sums(text).get(SETUP_ASSET)
    if (!sha) throw new Error(`${SUMS_ASSET} không có dòng cho ${SETUP_ASSET}`)
    // GitHub tự tính digest cho tệp đính kèm: phải trùng với SHA256SUMS.txt (hai nguồn độc lập).
    if (l.setup.digest && l.setup.digest !== sha) throw new Error(`SHA-256 trong ${SUMS_ASSET} khác digest GitHub báo cho ${SETUP_ASSET}`)
    if (existsSync(file) && sha256File(file) === sha) return sha
    await downloadVerified({ url: l.setup.url, dest: file, sha256: sha, size: l.setup.size, allowHosts: GITHUB_DOWNLOAD_HOSTS, maxBytes: MAX_SETUP_BYTES, fetchFn, headers })
    this.o.log.info(`cập nhật: đã tải ${SETUP_ASSET} ${l.version} (${l.setup.size} byte), SHA-256 khớp`)
    return sha
  }

  /**
   * Sau khi giao cho trình cập nhật: thường bộ cài sẽ tắt chính Server này. Nếu trình cập nhật dừng sớm (SHA-256 lệch,
   * không sao lưu được...) thì Server vẫn chạy: đọc kết quả mỗi 15 giây để giao diện và nhật ký thấy ngay.
   */
  private watchResult(): void {
    if (this.watch) clearInterval(this.watch)
    this.watch = setInterval(() => {
      this.ingestResult()
      if (!this.state.installing && this.watch) {
        clearInterval(this.watch)
        this.watch = null
      }
    }, this.o.resultPollMs ?? 15_000)
    this.watch.unref?.()
  }

  /** Xóa bản tải cũ để không đầy ổ (giữ tệp vừa dùng và kết quả/sao lưu). */
  private cleanOld(keep: string): void {
    try {
      for (const f of readdirSync(this.dir)) if (/^OceanRelay-Setup-.*\.exe(\.part)?$/.test(f) && f !== keep) rmSync(path.join(this.dir, f), { force: true })
    } catch {
      /* không dọn được thì thôi */
    }
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((r) => {
      const t = setTimeout(() => {
        this.wake = null
        r()
      }, ms)
      t.unref?.()
      this.wake = () => {
        clearTimeout(t)
        this.wake = null
        r()
      }
    })
  }

  /** Chờ tới khi không có tín hiệu nào về trong IDLE_QUIET_SEC giây. false = quá giờ chờ hoặc đang tắt. */
  private async waitIdle(): Promise<boolean> {
    const start = this.now()
    const max = this.o.idleWaitMaxMs ?? IDLE_WAIT_MAX_MS
    for (;;) {
      if (this.stopped) return false
      const last = this.o.lastSignalAt?.() ?? null
      const nowSec = Math.floor(this.now() / 1000)
      if (last === null || nowSec - last >= IDLE_QUIET_SEC) return true
      if (this.now() - start >= max) return false
      await this.sleep(this.o.idlePollMs ?? 10_000)
    }
  }

  /**
   * Đọc kết quả trình cập nhật ghi lại (updates\result.json) và dọn trạng thái "đang cài".
   * Gọi lúc khởi động và mỗi lần xem trạng thái (Server mới lên trước khi trình cập nhật kịp ghi kết quả).
   */
  ingestResult(): void {
    const file = path.join(this.dir, 'result.json')
    const raw = existsSync(file) ? readJson(file) : null
    let changed = false
    if (isObj(raw)) {
      const result = (['ok', 'rolled_back', 'rollback_failed', 'failed'] as const).find((x) => x === raw.result) ?? 'unknown'
      const r: InstallResult = {
        from: String(raw.from ?? '').slice(0, 20),
        to: String(raw.to ?? '').slice(0, 20),
        at: typeof raw.at === 'number' ? raw.at : this.now(),
        result,
        message: String(raw.message ?? '').slice(0, 300),
      }
      this.state.lastInstall = r
      if (result !== 'ok' && r.to) this.state.failedVersion = r.to
      if (result === 'ok' && this.state.failedVersion === r.to) this.state.failedVersion = ''
      this.state.installing = null
      rmSync(file, { force: true })
      changed = true
      const line = `cập nhật ${r.from} -> ${r.to}: ${result}${r.message ? ` (${r.message})` : ''}`
      if (result === 'ok') this.o.log.info(line)
      else this.o.log.error(line)
    }
    const ins = this.state.installing
    if (ins) {
      if (ins.version === this.o.currentVersion) {
        // Server mới đã lên: coi là xong; result.json (nếu tới sau) chỉ ghi lại chi tiết.
        this.state.lastInstall = { from: ins.from, to: ins.version, at: this.now(), result: 'ok', message: '' }
        if (this.state.failedVersion === ins.version) this.state.failedVersion = ''
        this.state.installing = null
        changed = true
        this.o.log.info(`cập nhật ${ins.from} -> ${ins.version}: đã chạy bản mới`)
      } else if (this.now() - ins.startedAt > INSTALL_STALE_MS) {
        this.state.lastInstall = { from: ins.from, to: ins.version, at: this.now(), result: 'unknown', message: 'Trình cập nhật không báo kết quả.' }
        this.state.failedVersion = ins.version
        this.state.installing = null
        changed = true
        this.o.log.error(`cập nhật ${ins.from} -> ${ins.version}: không có kết quả sau ${INSTALL_STALE_MS / 60_000} phút, vẫn chạy bản ${this.o.currentVersion}`)
      }
    }
    if (changed) this.saveState()
  }

  /**
   * Đường HTTP của trang Cài đặt: GET /api/update (trạng thái), POST /api/update {action:'check'|'install'|'settings'}.
   * Chỉ từ chính VPS (như /api/setup); POST phải có x-ocean-setup và là JSON. Trả true nếu đã xử lý.
   */
  async http(
    req: IncomingMessage,
    res: ServerResponse,
    p: string,
    h: { json: (res: ServerResponse, code: number, body: unknown) => void; readBody: (req: IncomingMessage, max: number) => Promise<string>; local: boolean },
  ): Promise<boolean> {
    if (p !== '/api/update') return false
    const send = (code: number, body: unknown): true => {
      h.json(res, code, body)
      return true
    }
    if (!h.local) return send(403, { error: 'local_only' })
    if (req.method === 'GET') return send(200, this.view())
    if (req.method !== 'POST') return send(405, { error: 'method_not_allowed' })
    if (req.headers['x-ocean-setup'] !== '1' || !String(req.headers['content-type'] ?? '').startsWith('application/json')) {
      return send(400, { error: 'bad_request' })
    }
    let b: Record<string, unknown>
    try {
      const v = JSON.parse(await h.readBody(req, 2048)) as unknown
      if (!isObj(v)) throw new Error('x')
      b = v
    } catch {
      return send(400, { ok: false, error: 'Dữ liệu gửi lên không đọc được.' })
    }
    if (b.action === 'check') {
      const v = await this.check(true)
      return send(200, { ok: true, view: v })
    }
    if (b.action === 'install') {
      const reason = this.cannotInstallReason()
      if (reason) return send(400, { ok: false, error: reason, view: this.view() })
      const l = this.state.latest
      if (!l || compareVersions(l.version, this.o.currentVersion) <= 0) return send(400, { ok: false, error: 'Không có bản mới hơn bản đang chạy. Bấm Kiểm tra ngay trước.', view: this.view() })
      if (this.busy) return send(409, { ok: false, error: 'Đang cập nhật, chờ một chút.', view: this.view() })
      // Chạy nền: tải + chờ rảnh có thể mất vài phút; giao diện hỏi lại trạng thái.
      void this.install(true)
      return send(202, { ok: true, view: this.view() })
    }
    if (b.action === 'settings') {
      const { action: _a, ...rest } = b
      const r = this.saveSettings(rest)
      return send(r.ok ? 200 : 400, r.ok ? { ok: true, view: this.view() } : r)
    }
    return send(400, { ok: false, error: 'Yêu cầu không hợp lệ.' })
  }
}

/**
 * Lấy lý do lỗi từ stderr của update-apply.ps1 -Mode Launch.
 * Windows PowerShell ghi stderr theo bảng mã OEM của máy (437/850 trên VPS tiếng Anh), chữ Việt thành "?". Script mới ghi kèm
 * dòng `OCEAN-ERROR: "..."` chỉ gồm ASCII (\uXXXX) nên giải lại đúng chữ. Script cũ (0.1.5 trở về trước) thì lấy dòng đầu,
 * bỏ phần vị trí lỗi "At C:\...:16 char:129 + ..." của PowerShell.
 */
export function launchErrorText(stderr: string): string {
  const m = /OCEAN-ERROR: ("(?:[^"\\\r\n]|\\.)*")/.exec(stderr)
  if (m) {
    try {
      const v = JSON.parse(m[1]!)
      if (typeof v === 'string' && v.trim()) return v.trim().slice(0, 300)
    } catch {
      // dòng hỏng: dùng cách cũ bên dưới
    }
  }
  const text = stderr.replace(/\r/g, '').trim()
  const first = text.split('\n').find((l) => l.trim()) ?? ''
  return first
    .replace(/\s+At (?:[A-Za-z]:\\|line:).*$/, '')
    .replace(/\s+(?:Tại|At) .*\.ps1:\d+ char:\d+.*$/, '')
    .trim()
    .slice(0, 300)
}

/** Gọi update-apply.ps1 -Mode Launch: nó tạo tác vụ SYSTEM "Ocean Relay Updater" rồi thoát ngay. */
function defaultLaunch(jobFile: string, installDir: string): Promise<void> {
  const script = path.join(installDir, 'scripts', 'update-apply.ps1')
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-Mode', 'Launch', '-Job', jobFile], {
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe'],
    })
    let err = ''
    child.stderr?.on('data', (d: Buffer) => {
      if (err.length < 4000) err += d.toString('utf8')
    })
    const t = setTimeout(() => {
      child.kill()
      reject(new Error('update-apply.ps1 không trả lời sau 90 giây'))
    }, 90_000)
    child.on('error', (e) => {
      clearTimeout(t)
      reject(e)
    })
    child.on('exit', (code) => {
      clearTimeout(t)
      if (code === 0) resolve()
      else {
        const why = launchErrorText(err)
        reject(new Error(`update-apply.ps1 thoát mã ${code}${why ? `: ${why}` : ''}`))
      }
    })
  })
}

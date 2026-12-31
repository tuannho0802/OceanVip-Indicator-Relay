import { execFile } from 'node:child_process'
import { request } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'
import type { Logger } from './log'

/**
 * Chẩn đoán và tự sửa đường chuyển cổng 80 cho MT4 (bản 0.2.3).
 *
 * MT4 không gọi được địa chỉ có cổng (`http://127.0.0.1:47860` → err=5200), nên EA MT4 dùng `InpGateway=http://127.0.0.1` và Windows
 * chuyển 127.0.0.1:80 sang cổng Gateway bằng `netsh interface portproxy` (dịch vụ IP Helper = iphlpsvc làm việc này).
 * Đường này hỏng theo nhiều cách mà nhìn bên ngoài giống hệt nhau (Experts báo "Gateway loi"):
 *  - Gateway không chạy / không mở được cổng của nó;
 *  - chưa có rule, hoặc rule trỏ sai cổng (đổi cổng Gateway ở mục Nâng cao mà chưa chạy lại lệnh);
 *  - dịch vụ IP Helper bị dừng hoặc bị tắt (Disabled);
 *  - cổng 80 đang bị chương trình khác giữ (IIS, nginx, HTTP.sys...);
 *  - rule có, IP Helper chạy, svchost vẫn nghe 127.0.0.1:80 mà gọi vào không thông ("rule chết", gặp trên Windows Server 2012 R2
 *    ngày 2026-12-31: chỉ hết khi xóa rule, khởi động lại IP Helper, thêm lại rule, khởi động lại IP Helper lần nữa).
 *
 * Module này đọc tình trạng bằng một bộ lệnh CỐ ĐỊNH (netsh / netstat / PowerShell đọc dịch vụ), quyết định lỗi nào bằng hàm thuần
 * `diagnose` (test được với đầu ra giả, kể cả Windows tiếng Việt) và chỉ sửa bằng các bước lập sẵn trong `FIX_STEPS`. Giao diện không
 * bao giờ gửi lệnh: nút Sửa chỉ bảo Server chẩn đoán lại rồi chạy đúng kế hoạch của lỗi vừa thấy. Server chạy bằng SYSTEM nên đủ quyền.
 */

export const IPHLP = 'iphlpsvc'
export const GATEWAY_TASK = 'Ocean Relay Gateway'
/** Nhịp tự kiểm (chỉ gọi thử http://127.0.0.1/v1/status, rất nhẹ; lệnh Windows chỉ chạy khi gọi thử hỏng). */
export const AUTO_CHECK_MS = 120_000
/** Hai lần TỰ sửa cách nhau ít nhất 15 phút; hỏng 3 lần liền thì ngừng tự sửa cho tới khi người dùng bấm Kiểm tra/Sửa. */
export const AUTO_FIX_GAP_SEC = 900
export const AUTO_FIX_MAX_FAILS = 3
/** Đã thấy terminal MT4 trong 7 ngày qua = máy này đang dùng MT4 (được tự thêm rule khi rule mất). */
export const MT4_RECENT_SEC = 7 * 86400

export type CmdResult = { code: number | null; stdout: string; stderr: string; error?: string; ms: number }
/** Chạy một lệnh. `id` là tên lệnh trong bộ cố định (test thay runner theo id). */
export type Runner = (id: string, file: string, args: string[], timeoutMs: number) => Promise<CmdResult>
export type ProbeResult = { ok: boolean; status: number | null; gateway: boolean; port: number | null; body: string; error: string; ms: number }
export type Probe = (port: number, timeoutMs: number) => Promise<ProbeResult>

export type Rule = { listenAddress: string; listenPort: number; connectAddress: string; connectPort: number }
export type Listener = { address: string; port: number; pid: number }
export type ProcInfo = { pid: number; name: string; services: string[] }
export type SvcInfo = { state: string; start: string; pid: number }

// ---------- Đọc đầu ra lệnh (thuần, không phụ thuộc ngôn ngữ Windows) ----------

/**
 * `netsh interface portproxy show v4tov4`: tiêu đề đổi theo ngôn ngữ Windows ("Listen on ipv4:" / "Nghe trên ipv4:"...), nhưng dòng dữ liệu
 * luôn là `địa_chỉ cổng địa_chỉ cổng`. Chỉ nhận dòng có đúng 4 cột, cột 2 và 4 là số.
 */
export function parsePortproxy(out: string): Rule[] {
  const rules: Rule[] = []
  for (const line of out.split(/\r?\n/)) {
    const m = /^\s*(\S+)\s+(\d{1,5})\s+(\S+)\s+(\d{1,5})\s*$/.exec(line)
    if (!m) continue
    const [, la, lp, ca, cp] = m as unknown as [string, string, string, string, string]
    if (!/^[A-Za-z0-9.:*[\]-]+$/.test(la) || !/^[A-Za-z0-9.:*[\]-]+$/.test(ca) || /^-+$/.test(la)) continue
    rules.push({ listenAddress: la, listenPort: Number(lp), connectAddress: ca, connectPort: Number(cp) })
  }
  return rules
}

/**
 * `netstat -ano -p TCP`: chữ trạng thái đổi theo ngôn ngữ (LISTENING / ABHÖREN / ...), nên nhận ra socket đang nghe bằng địa chỉ đầu kia
 * `0.0.0.0:0` (hoặc `[::]:0`), giống nhau ở mọi ngôn ngữ. Chỉ lấy socket nghe đúng cổng `port`.
 */
export function parseNetstatListeners(out: string, port: number): Listener[] {
  const res: Listener[] = []
  for (const line of out.split(/\r?\n/)) {
    const m = /^\s*TCP\S*\s+(\S+)\s+(\S+)\s+.*?(\d+)\s*$/i.exec(line)
    if (!m) continue
    const [, local, remote, pid] = m as unknown as [string, string, string, string]
    if (!/^(0\.0\.0\.0|\[::\]|\*):(0|\*)$/.test(remote)) continue
    const i = local.lastIndexOf(':')
    if (i <= 0) continue
    const p = Number(local.slice(i + 1))
    if (p !== port) continue
    res.push({ address: local.slice(0, i), port: p, pid: Number(pid) })
  }
  return res
}

/** Dòng netstat của các cổng quan tâm (cho nút Debug), không in cả bảng dài. */
export function netstatLinesFor(out: string, ports: number[]): string[] {
  return out.split(/\r?\n/).filter((l) => ports.some((p) => new RegExp(`:${p}\\s`).test(l))).map((l) => l.trim()).slice(0, 40)
}

const toStrArr = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : typeof v === 'string' && v ? [v] : [])

/** JSON của script PowerShell đọc dịch vụ (Win32_Service, giá trị State/StartMode là tiếng Anh ở mọi ngôn ngữ). */
export function parseSvcJson(out: string): { svc: SvcInfo | null; procs: ProcInfo[] } | null {
  const t = out.trim().replace(/^\uFEFF/, '')
  if (!t) return null
  let j: unknown
  try {
    j = JSON.parse(t.slice(t.indexOf('{')))
  } catch {
    return null
  }
  if (typeof j !== 'object' || j === null) return null
  const o = j as { svc?: unknown; procs?: unknown }
  let svc: SvcInfo | null = null
  if (o.svc && typeof o.svc === 'object') {
    const s = o.svc as Record<string, unknown>
    svc = { state: String(s.state ?? ''), start: String(s.start ?? ''), pid: Number(s.pid ?? 0) || 0 }
  }
  const raw = Array.isArray(o.procs) ? o.procs : o.procs && typeof o.procs === 'object' ? [o.procs] : []
  const procs: ProcInfo[] = []
  for (const p of raw as Record<string, unknown>[]) {
    if (!p || typeof p !== 'object') continue
    const pid = Number(p.pid)
    if (!Number.isInteger(pid) || pid < 0) continue
    procs.push({ pid, name: typeof p.name === 'string' ? p.name : '', services: toStrArr(p.services) })
  }
  return { svc, procs }
}

// ---------- Quyết định ----------

export type Code =
  | 'ok'
  | 'not_windows'
  | 'gateway_down'
  | 'gateway_port_error'
  | 'svc_disabled'
  | 'svc_stopped'
  | 'port_busy'
  | 'rule_missing'
  | 'rule_wrong_target'
  | 'rule_dead'
  | 'unknown'

export type StepId = 'delete' | 'add' | 'restart_iphlp' | 'start_iphlp' | 'enable_iphlp' | 'start_gateway' | 'wait'

export type Mt4Term = { tid: string; online: boolean; lastSeenAgoSec: number }

export type GwStatusBody = { run: number | null; uptimeSec: number | null; lastExit: number | null; aborted: number | null; lastError: string }

/** Đọc các trường 0.2.4 trong /v1/status của Gateway (Gateway cũ không có thì null). */
export function parseGwStatus(body: string): GwStatusBody | null {
  try {
    const j = JSON.parse(body) as Record<string, unknown>
    const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
    return { run: n(j.run), uptimeSec: n(j.uptimeSec), lastExit: n(j.lastExit), aborted: n(j.aborted), lastError: typeof j.lastError === 'string' ? j.lastError.slice(0, 200) : '' }
  } catch {
    return null
  }
}

/** Server canh Gateway (gw-watchdog.ts, 0.2.4) nhìn thấy gì: hiện thêm một dòng trong Kiểm tra kết nối MT4. */
export type GwWatchFacts = { active: boolean; starts: number; lastStart: { agoSec: number; ok: boolean; out: string } | null; taskState: string | null; downSec: number }

export type Facts = {
  windows: boolean
  gwPort: number
  /** Gateway tự báo về Server (gwLink): null = chưa báo lần nào từ lúc Server chạy. */
  gwReportAgoSec: number | null
  gwError: string
  direct: ProbeResult | null
  via80: ProbeResult | null
  rules: Rule[] | null
  svc: SvcInfo | null
  listeners80: Listener[] | null
  procs: ProcInfo[]
  mt4: Mt4Term[]
  /** 0.2.4: Server canh Gateway (vắng = Server cũ / test). */
  watch?: GwWatchFacts | null
}

export type CheckRow = { id: string; state: 'ok' | 'bad' | 'warn' | 'skip'; text: string }
export type Verdict = {
  code: Code
  ok: boolean
  title: string
  detail: string
  /** Kế hoạch sửa (null = không tự sửa được, xem `manual`). */
  fix: StepId[] | null
  /** Có được tự sửa khi bật "Tự sửa" không (chỉ các lỗi chắc chắn của đường chuyển cổng; không bao giờ đụng chương trình khác). */
  auto: boolean
  manual: string
  checks: CheckRow[]
  /** Việc người dùng vẫn phải làm trong MT4 (không tự làm được từ bản cài). */
  mt4Todo: string[]
}

const LISTEN_ALL = new Set(['127.0.0.1', '0.0.0.0', 'localhost', '*'])
const LOCAL_TARGET = new Set(['127.0.0.1', 'localhost'])
/** Địa chỉ dùng được trong lệnh `netsh ... delete listenaddress=` (chỉ IPv4 hoặc localhost, không ký tự lạ). */
export const safeListenAddr = (a: string): boolean => /^(\d{1,3}\.){3}\d{1,3}$/.test(a) || a.toLowerCase() === 'localhost'

/** Rule đang chiếm cổng 80 cho MT4 (nghe 127.0.0.1/0.0.0.0/localhost, cổng 80). */
export const ruleFor80 = (rules: Rule[]): Rule | null => rules.find((r) => r.listenPort === 80 && LISTEN_ALL.has(r.listenAddress.toLowerCase())) ?? null

export function procLabel(pid: number, procs: ProcInfo[]): string {
  if (pid === 4) return 'System (PID 4, HTTP.sys: IIS, WinRM, Web Deploy hoặc dịch vụ web khác của Windows)'
  const p = procs.find((x) => x.pid === pid)
  if (!p) return `PID ${pid}`
  const sv = p.services.length ? ` (dịch vụ: ${p.services.slice(0, 4).join(', ')})` : ''
  return `${p.name || 'chương trình'} PID ${pid}${sv}`
}

const MT4_TODO = (): string[] => [
  'Trong MT4: Tools › Options › Expert Advisors › Allow WebRequest for listed URL, thêm http://127.0.0.1 (không cổng, không dấu / cuối).',
  'Ở thẻ Inputs của EA (chuột phải chart › Expert Advisors › Properties), đặt InpGateway = http://127.0.0.1 rồi bấm OK.',
]

export function diagnose(f: Facts): Verdict {
  const checks: CheckRow[] = []
  const out = (code: Code, ok: boolean, title: string, detail: string, fix: StepId[] | null, auto: boolean, manual = ''): Verdict => ({ code, ok, title, detail, fix, auto, manual, checks, mt4Todo: mt4Todo(ok) })
  const mt4Todo = (ok: boolean): string[] => {
    if (!ok) return MT4_TODO()
    const off = f.mt4.filter((t) => !t.online)
    if (f.mt4.length === 0) return MT4_TODO()
    return off.length ? MT4_TODO() : []
  }
  if (!f.windows) {
    checks.push({ id: 'os', state: 'skip', text: 'Máy này không phải Windows: không có chuyển cổng netsh để kiểm.' })
    return out('not_windows', false, 'Chỉ kiểm được trên VPS Windows', 'Chuyển cổng 80 cho MT4 dùng netsh của Windows.', null, false)
  }
  const gw = f.gwPort
  // 1) Gateway trả lời ở cổng riêng chưa?
  if (f.direct?.gateway) {
    // 0.2.4: Gateway tự báo chạy được bao lâu, lần chạy thứ mấy của vòng giám sát, số kết nối EA bỏ dở.
    const b = parseGwStatus(f.direct.body)
    const more = [
      b?.uptimeSec != null ? `chạy được ${fmtAgo(b.uptimeSec)}` : '',
      b?.run != null && b.run > 1 ? `đã tự chạy lại ${b.run - 1} lần (lần trước thoát mã ${b.lastExit ?? '?'})` : '',
      b?.aborted ? `EA bỏ dở ${b.aborted} kết nối (Gateway bỏ qua, không tắt)` : '',
    ].filter(Boolean)
    checks.push({ id: 'gateway', state: b?.run != null && b.run > 1 ? 'warn' : 'ok', text: `Gateway trả lời ở http://127.0.0.1:${gw} (${f.direct.ms} ms)${more.length ? `: ${more.join(', ')}` : ''}` })
  }
  else checks.push({ id: 'gateway', state: 'bad', text: `Gateway không trả lời ở http://127.0.0.1:${gw}${f.direct?.error ? `: ${f.direct.error}` : ''}${f.gwError ? ` (Gateway báo: ${f.gwError})` : ''}` })
  if (f.watch?.active) {
    const w = f.watch
    const ls = w.lastStart
    checks.push({
      id: 'gwwatch',
      state: ls && !ls.ok ? 'bad' : w.starts > 0 ? 'warn' : 'ok',
      text: `Server canh Gateway mỗi 30 giây: ${w.starts ? `đã tự bật lại tác vụ ${w.starts} lần, gần nhất ${fmtAgo(ls?.agoSec ?? 0)} trước${ls && !ls.ok ? ` và bị lỗi (${ls.out || 'không rõ'})` : ''}` : 'chưa phải tự bật lại lần nào'}${w.taskState ? `; tác vụ ${GATEWAY_TASK}: ${w.taskState}` : ''}`,
    })
  }
  // 2) Dịch vụ IP Helper.
  const svc = f.svc
  if (!svc) checks.push({ id: 'svc', state: 'warn', text: 'Không đọc được dịch vụ IP Helper (iphlpsvc)' })
  else if (svc.start.toLowerCase() === 'disabled') checks.push({ id: 'svc', state: 'bad', text: `Dịch vụ IP Helper bị tắt hẳn (Disabled, ${svc.state})` })
  else if (svc.state.toLowerCase() !== 'running') checks.push({ id: 'svc', state: 'bad', text: `Dịch vụ IP Helper đang dừng (${svc.state}, khởi động ${svc.start})` })
  else checks.push({ id: 'svc', state: svc.start.toLowerCase() === 'auto' ? 'ok' : 'warn', text: `Dịch vụ IP Helper đang chạy (PID ${svc.pid}, khởi động ${svc.start}${svc.start.toLowerCase() === 'auto' ? '' : ': nên để Auto để rule còn sau khi khởi động lại VPS'})` })
  // 3) Rule chuyển cổng.
  const rule = f.rules ? ruleFor80(f.rules) : null
  const ruleOk = !!rule && LOCAL_TARGET.has(rule.connectAddress.toLowerCase()) && rule.connectPort === gw
  if (f.rules === null) checks.push({ id: 'rule', state: 'warn', text: 'Không đọc được danh sách chuyển cổng (netsh)' })
  else if (!rule) checks.push({ id: 'rule', state: 'bad', text: 'Chưa có rule chuyển cổng 80 → Gateway' })
  else if (!ruleOk) checks.push({ id: 'rule', state: 'bad', text: `Rule ${rule.listenAddress}:80 đang trỏ tới ${rule.connectAddress}:${rule.connectPort}, phải là 127.0.0.1:${gw}` })
  else checks.push({ id: 'rule', state: 'ok', text: `Rule ${rule.listenAddress}:80 → 127.0.0.1:${gw} có trong netsh` })
  // 4) Ai đang nghe cổng 80.
  const isProxy = (l: Listener) => (svc !== null && svc.pid > 0 && l.pid === svc.pid) || !!f.procs.find((p) => p.pid === l.pid && p.services.some((s) => s.toLowerCase() === IPHLP))
  const others = (f.listeners80 ?? []).filter((l) => !isProxy(l))
  const proxyListening = (f.listeners80 ?? []).some(isProxy)
  if (f.listeners80 === null) checks.push({ id: 'port80', state: 'warn', text: 'Không đọc được cổng đang nghe (netstat)' })
  else if (others.length) checks.push({ id: 'port80', state: 'bad', text: `Cổng 80 đang bị chương trình khác giữ: ${[...new Set(others.map((l) => l.pid))].map((p) => procLabel(p, f.procs)).join('; ')}` })
  else if (proxyListening) checks.push({ id: 'port80', state: 'ok', text: 'IP Helper đang nghe 127.0.0.1:80' })
  else checks.push({ id: 'port80', state: rule ? 'bad' : 'warn', text: 'Không có chương trình nào nghe cổng 80' })
  // 5) Gọi thử đúng đường MT4 dùng.
  if (f.via80?.gateway) checks.push({ id: 'via80', state: 'ok', text: `Gọi http://127.0.0.1/v1/status (đường MT4 dùng) thông, tới đúng Gateway (${f.via80.ms} ms)` })
  else if (f.via80 && f.via80.status !== null) checks.push({ id: 'via80', state: 'bad', text: `Gọi http://127.0.0.1/v1/status có trả lời nhưng KHÔNG phải Gateway (HTTP ${f.via80.status})` })
  else checks.push({ id: 'via80', state: 'bad', text: `Gọi http://127.0.0.1/v1/status không thông${f.via80?.error ? `: ${f.via80.error}` : ''}` })
  // 6) Terminal MT4 bản cài đã thấy.
  if (f.mt4.length) {
    const on = f.mt4.filter((t) => t.online).length
    checks.push({ id: 'mt4', state: on === f.mt4.length ? 'ok' : on ? 'warn' : 'bad', text: `Terminal MT4: ${on}/${f.mt4.length} đang online${f.mt4.filter((t) => !t.online).map((t) => ` · ${t.tid} mất liên lạc ${fmtAgo(t.lastSeenAgoSec)}`).join('')}` })
  } else checks.push({ id: 'mt4', state: 'skip', text: 'Chưa thấy terminal MT4 nào nối vào (EA MT4 chưa gắn, hoặc chưa thông đường cổng 80)' })

  const svcFix: StepId[] = []
  if (svc && svc.start.toLowerCase() === 'disabled') svcFix.push('enable_iphlp', 'start_iphlp', 'wait')
  else if (svc && svc.state.toLowerCase() !== 'running') svcFix.push(...(svc.start.toLowerCase() === 'auto' ? [] : (['enable_iphlp'] as StepId[])), 'start_iphlp', 'wait')
  const busyText = others.length ? [...new Set(others.map((l) => l.pid))].map((p) => procLabel(p, f.procs)).join('; ') : ''

  if (f.via80?.gateway) {
    if (svc && svc.start.toLowerCase() !== 'auto') return out('ok', true, 'Đường cổng 80 cho MT4 đang thông', 'IP Helper đang để khởi động Manual: sau khi khởi động lại VPS có thể không tự chạy. Bấm Sửa để đặt Auto.', ['enable_iphlp'], false)
    return out('ok', true, 'Đường cổng 80 cho MT4 đang thông', `MT4 gọi http://127.0.0.1 sẽ tới Gateway (cổng ${gw}).`, null, false)
  }
  if (!f.direct?.gateway) {
    if (f.gwError) return out('gateway_port_error', false, 'Gateway không mở được cổng của nó', `Gateway báo: ${f.gwError}. Đổi Cổng Gateway ở mục Nâng cao (cổng mới sẽ được dùng cho rule chuyển cổng).`, null, false, 'Đổi Cổng Gateway ở mục Nâng cao rồi bấm Kiểm tra lại.')
    if (f.gwReportAgoSec === null || f.gwReportAgoSec > 30) return out('gateway_down', false, 'Gateway không chạy', `Gateway là bộ nhận EA trên VPS (cả MT4 và MT5), nên EA báo "Gateway loi" (err=5203) dù rule cổng 80 vẫn đúng. Bấm Sửa để khởi động lại tác vụ "${GATEWAY_TASK}".${f.watch?.active ? ' Server cũng tự bật lại tác vụ sau khoảng 1 phút.' : ''} Gateway tắt lại nhiều lần thì xem dòng ERROR trong C:\\ProgramData\\OceanRelayGateway\\logs\\gateway.log.`, ['start_gateway', 'wait'], true)
    return out('gateway_down', false, 'Gateway có báo về nhưng không gọi được cổng của nó', `Có thể tường lửa/phần mềm diệt virus chặn 127.0.0.1:${gw}. Bấm Debug, chép kết quả gửi người hỗ trợ.`, null, false, 'Kiểm tra phần mềm chặn kết nối nội bộ trên VPS.')
  }
  if (rule && !ruleOk) {
    const del: StepId[] = safeListenAddr(rule.listenAddress) ? ['delete'] : []
    if (!del.length) return out('rule_wrong_target', false, 'Rule chuyển cổng 80 trỏ sai chỗ', `Rule ${rule.listenAddress}:80 → ${rule.connectAddress}:${rule.connectPort}. Địa chỉ nghe lạ nên không tự gỡ được.`, null, false, `Gỡ rule đó bằng tay rồi bấm Sửa: netsh interface portproxy delete v4tov4 listenaddress=${rule.listenAddress} listenport=80`)
    return out('rule_wrong_target', false, 'Rule chuyển cổng 80 trỏ sai cổng', `Rule đang trỏ tới ${rule.connectAddress}:${rule.connectPort}, Gateway đang ở cổng ${gw} (thường do đổi Cổng Gateway ở mục Nâng cao). Bấm Sửa để trỏ lại.`, [...svcFix, ...del, 'add', 'restart_iphlp', 'wait'], true)
  }
  if (others.length) {
    return out('port_busy', false, 'Cổng 80 đang bị chương trình khác dùng', `${busyText}. Windows không chuyển cổng 80 cho MT4 được khi cổng đã có chủ. Bản cài không tự tắt chương trình của bạn.`, null, false, 'Tắt hoặc đổi cổng chương trình đó (ví dụ IIS: Stop-Service W3SVC và đặt Disabled), rồi bấm Kiểm tra lại.')
  }
  if (svcFix.length) {
    const code: Code = svc && svc.start.toLowerCase() === 'disabled' ? 'svc_disabled' : 'svc_stopped'
    return out(code, false, code === 'svc_disabled' ? 'Dịch vụ IP Helper bị tắt hẳn' : 'Dịch vụ IP Helper đang dừng', 'Chuyển cổng của Windows chỉ chạy khi IP Helper (iphlpsvc) chạy. Bấm Sửa để đặt Auto và bật dịch vụ.', [...svcFix, ...(rule ? [] : (['add', 'restart_iphlp', 'wait'] as StepId[]))], true)
  }
  if (f.rules !== null && !rule) {
    return out('rule_missing', false, 'Chưa cài chuyển cổng 80 cho MT4', `Bấm Sửa để thêm rule 127.0.0.1:80 → 127.0.0.1:${gw} (lệnh netsh ở bước 2 bên dưới). MT5 không cần bước này.`, ['add', 'restart_iphlp', 'wait'], true)
  }
  if (rule && ruleOk) {
    return out('rule_dead', false, 'Rule chuyển cổng có nhưng không thông', 'Rule có trong netsh và IP Helper đang chạy, mà gọi http://127.0.0.1 không tới Gateway. Bấm Sửa: xóa rule, khởi động lại IP Helper, thêm lại rule, khởi động lại IP Helper.', ['delete', 'restart_iphlp', 'wait', 'add', 'restart_iphlp', 'wait'], true)
  }
  return out('unknown', false, 'Chưa xác định được lỗi', 'Không đọc đủ thông tin từ Windows. Bấm Debug, chép kết quả gửi người hỗ trợ.', null, false)
}

export const fmtAgo = (s: number) => (s < 90 ? `${s} giây` : s < 5400 ? `${Math.round(s / 60)} phút` : s < 172800 ? `${Math.round(s / 3600)} giờ` : `${Math.round(s / 86400)} ngày`)

// ---------- Lệnh cố định ----------

const sysDir = () => path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')
export const PS = () => path.join(sysDir(), 'WindowsPowerShell', 'v1.0', 'powershell.exe')
export const psArgs = (script: string) => ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script]

/** Script đọc dịch vụ IP Helper + tên chương trình/dịch vụ của các PID đang nghe cổng 80. PID là số do Server tự đọc từ netstat. */
export function svcScript(pids: number[]): string {
  const list = pids.filter((p) => Number.isInteger(p) && p >= 0 && p < 4_294_967_296).slice(0, 10)
  return [
    "$ErrorActionPreference='SilentlyContinue'",
    '[Console]::OutputEncoding=[Text.Encoding]::UTF8',
    `$s=Get-CimInstance Win32_Service -Filter "Name='${IPHLP}'"`,
    '$o=@{svc=$null;procs=@()}',
    'if($s){$o.svc=@{state=[string]$s.State;start=[string]$s.StartMode;pid=[int]$s.ProcessId}}',
    `foreach($p in @(${list.join(',')})){$pr=Get-CimInstance Win32_Process -Filter "ProcessId=$p";$sv=@(Get-CimInstance Win32_Service -Filter "ProcessId=$p" | ForEach-Object {[string]$_.Name});$o.procs+=@{pid=$p;name=[string]$pr.Name;services=$sv}}`,
    '$o | ConvertTo-Json -Compress -Depth 4',
  ].join(';')
}

export type CmdSpec = { id: string; label: string; file: string; args: string[]; timeoutMs: number }

export const READ_CMDS = {
  portproxy: (): CmdSpec => ({ id: 'portproxy', label: 'netsh interface portproxy show v4tov4', file: path.join(sysDir(), 'netsh.exe'), args: ['interface', 'portproxy', 'show', 'v4tov4'], timeoutMs: 15_000 }),
  netstat: (): CmdSpec => ({ id: 'netstat', label: 'netstat -ano -p TCP', file: path.join(sysDir(), 'NETSTAT.EXE'), args: ['-ano', '-p', 'TCP'], timeoutMs: 20_000 }),
  svc: (pids: number[]): CmdSpec => ({ id: 'svc', label: `Get-CimInstance Win32_Service ${IPHLP} + chủ cổng 80 (PID ${pids.join(', ') || '-'})`, file: PS(), args: psArgs(svcScript(pids)), timeoutMs: 30_000 }),
}

/** Bước sửa: lệnh dựng ở Server từ số cổng Gateway (số nguyên đã kiểm) và địa chỉ nghe đã kiểm (`safeListenAddr`). */
export function stepCmd(id: StepId, gwPort: number, listenAddress = '127.0.0.1'): CmdSpec | null {
  if (!Number.isInteger(gwPort) || gwPort < 1 || gwPort > 65535) throw new Error('cổng Gateway không hợp lệ')
  const la = safeListenAddr(listenAddress) ? listenAddress : '127.0.0.1'
  const netsh = path.join(sysDir(), 'netsh.exe')
  switch (id) {
    case 'delete':
      return { id, label: `netsh interface portproxy delete v4tov4 listenaddress=${la} listenport=80`, file: netsh, args: ['interface', 'portproxy', 'delete', 'v4tov4', `listenaddress=${la}`, 'listenport=80'], timeoutMs: 15_000 }
    case 'add':
      return { id, label: `netsh interface portproxy add v4tov4 listenaddress=127.0.0.1 listenport=80 connectaddress=127.0.0.1 connectport=${gwPort}`, file: netsh, args: ['interface', 'portproxy', 'add', 'v4tov4', 'listenaddress=127.0.0.1', 'listenport=80', 'connectaddress=127.0.0.1', `connectport=${gwPort}`], timeoutMs: 15_000 }
    case 'restart_iphlp':
      return { id, label: `Restart-Service ${IPHLP} -Force`, file: PS(), args: psArgs(`$ErrorActionPreference='Stop';Restart-Service ${IPHLP} -Force`), timeoutMs: 60_000 }
    case 'start_iphlp':
      return { id, label: `Start-Service ${IPHLP}`, file: PS(), args: psArgs(`$ErrorActionPreference='Stop';Start-Service ${IPHLP}`), timeoutMs: 60_000 }
    case 'enable_iphlp':
      return { id, label: `sc.exe config ${IPHLP} start= auto`, file: path.join(sysDir(), 'sc.exe'), args: ['config', IPHLP, 'start=', 'auto'], timeoutMs: 15_000 }
    case 'start_gateway':
      return { id, label: `Start-ScheduledTask -TaskName '${GATEWAY_TASK}'`, file: PS(), args: psArgs(`$ErrorActionPreference='Stop';Start-ScheduledTask -TaskName '${GATEWAY_TASK}'`), timeoutMs: 30_000 }
    case 'wait':
      return null
  }
}

// ---------- Chạy thật ----------

const decode = (b: Buffer | string | undefined): string => (b === undefined ? '' : typeof b === 'string' ? b : new TextDecoder('utf-8').decode(b))

export const execRunner: Runner = (_id, file, args, timeoutMs) =>
  new Promise((resolve) => {
    const t0 = Date.now()
    execFile(file, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024, encoding: 'buffer' }, (err, stdout, stderr) => {
      const e = err as (NodeJS.ErrnoException & { code?: number | string }) | null
      resolve({
        code: e ? (typeof e.code === 'number' ? e.code : null) : 0,
        stdout: decode(stdout),
        stderr: decode(stderr),
        error: e ? String(e.message ?? e).slice(0, 300) : undefined,
        ms: Date.now() - t0,
      })
    })
  })

/** Gọi GET http://127.0.0.1:<port>/v1/status (không qua proxy), nhận ra Gateway OCEAN qua JSON `{ok:true, port}`. */
export const httpProbe: Probe = (port, timeoutMs) =>
  new Promise((resolve) => {
    const t0 = Date.now()
    let done = false
    const finish = (r: Omit<ProbeResult, 'ms'>) => {
      if (done) return
      done = true
      resolve({ ...r, ms: Date.now() - t0 })
    }
    const req = request({ host: '127.0.0.1', port, path: '/v1/status', method: 'GET', timeout: timeoutMs, headers: { host: port === 80 ? '127.0.0.1' : `127.0.0.1:${port}` } }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (c: string) => {
        if (body.length < 4096) body += c
      })
      res.on('end', () => {
        let gateway = false
        let gp: number | null = null
        try {
          const j = JSON.parse(body) as { ok?: unknown; port?: unknown }
          gateway = j.ok === true && typeof j.port === 'number'
          gp = typeof j.port === 'number' ? j.port : null
        } catch {
          gateway = false
        }
        finish({ ok: (res.statusCode ?? 0) < 400, status: res.statusCode ?? null, gateway, port: gp, body: body.slice(0, 500), error: '' })
      })
      res.on('error', (e) => finish({ ok: false, status: res.statusCode ?? null, gateway: false, port: null, body: '', error: e.message }))
    })
    req.on('timeout', () => {
      req.destroy()
      finish({ ok: false, status: null, gateway: false, port: null, body: '', error: `không trả lời sau ${timeoutMs} ms` })
    })
    req.on('error', (e: NodeJS.ErrnoException) => finish({ ok: false, status: null, gateway: false, port: null, body: '', error: e.code === 'ECONNREFUSED' ? 'bị từ chối kết nối (không có gì nghe cổng này)' : e.code === 'ECONNRESET' ? 'kết nối bị cắt (ECONNRESET)' : e.message }))
    req.end()
  })

// ---------- Dịch vụ ----------

export type RawOut = { id: string; cmd: string; code: number | null; ms: number; out: string; err: string }
export type Report = { at: number; verdict: Verdict; facts: Facts; raw: RawOut[] }
export type StepRun = { id: StepId; cmd: string; code: number | null; ok: boolean; ms: number; out: string }
export type FixReport = { at: number; source: 'manual' | 'auto'; before: Code; steps: StepRun[]; after: Report; fixed: boolean }

export type Mt4PortCfg = { autoFix: boolean; mt4SeenAt: number; ruleSeenAt: number; autoFails: number; lastAutoFixAt: number }
export const defaultMt4PortCfg = (): Mt4PortCfg => ({ autoFix: true, mt4SeenAt: 0, ruleSeenAt: 0, autoFails: 0, lastAutoFixAt: 0 })

type Meta = { getMeta(k: string): string | null; setMeta(k: string, v: string): void }
type HttpHelpers = { json: (res: ServerResponse, code: number, body: unknown) => void; readBody: (req: IncomingMessage, max?: number) => Promise<string>; local: boolean }

export type Mt4PortOptions = {
  meta: Meta
  log: Logger
  /** Giây. */
  clock: () => number
  /** Cổng Gateway đang dùng (rule phải trỏ tới cổng này). */
  gwPort: () => number
  /** Gateway tự báo về Server: lúc báo (giây, 0 = chưa), lỗi mở cổng. */
  gwLink: () => { at: number; port: number; error: string }
  /** Terminal MT4 (EA báo `mt4` trong cap) mà Server biết. */
  mt4Terminals: () => Mt4Term[]
  /** 0.2.4: Server canh Gateway (gw-watchdog.ts). */
  gwWatch?: () => GwWatchFacts | null
  runner?: Runner
  probe?: Probe
  platform?: string
  sleep?: (ms: number) => Promise<void>
  /** Chỉ để test: nhịp tự kiểm (ms). */
  intervalMs?: number
}

const clip = (s: string, n = 6000) => (s.length > n ? `${s.slice(0, n)}\n… (cắt bớt ${s.length - n} ký tự)` : s)
const META_KEY = 'mt4port_cfg'

export class Mt4Port {
  private running: Promise<unknown> | null = null
  private timer: NodeJS.Timeout | null = null
  last: Report | null = null
  lastFix: FixReport | null = null
  /** Lần tự kiểm nhẹ gần nhất (gọi thử cổng 80). */
  lastQuick: { at: number; ok: boolean; error: string } | null = null

  constructor(private o: Mt4PortOptions) {}

  private get windows() {
    return (this.o.platform ?? process.platform) === 'win32'
  }
  private get run(): Runner {
    return this.o.runner ?? execRunner
  }
  private get probe(): Probe {
    return this.o.probe ?? httpProbe
  }
  private sleep(ms: number) {
    return this.o.sleep ? this.o.sleep(ms) : new Promise<void>((r) => setTimeout(r, ms))
  }

  cfg(): Mt4PortCfg {
    const d = defaultMt4PortCfg()
    try {
      const j = JSON.parse(this.o.meta.getMeta(META_KEY) ?? '{}') as Partial<Mt4PortCfg>
      return {
        autoFix: typeof j.autoFix === 'boolean' ? j.autoFix : d.autoFix,
        mt4SeenAt: Number(j.mt4SeenAt) || 0,
        ruleSeenAt: Number(j.ruleSeenAt) || 0,
        autoFails: Number(j.autoFails) || 0,
        lastAutoFixAt: Number(j.lastAutoFixAt) || 0,
      }
    } catch {
      return d
    }
  }
  private save(patch: Partial<Mt4PortCfg>) {
    this.o.meta.setMeta(META_KEY, JSON.stringify({ ...this.cfg(), ...patch }))
  }

  /** Máy này có dùng MT4 không: đang/đã thấy terminal MT4 hoặc từng thấy rule cổng 80. */
  mt4InUse(now = this.o.clock()): { inUse: boolean; recentMt4: boolean } {
    const c = this.cfg()
    const terms = this.o.mt4Terminals()
    if (terms.length && now - c.mt4SeenAt > 60) this.save({ mt4SeenAt: now })
    const recentMt4 = terms.length > 0 || (c.mt4SeenAt > 0 && now - c.mt4SeenAt <= MT4_RECENT_SEC)
    return { inUse: recentMt4 || c.ruleSeenAt > 0, recentMt4 }
  }

  private async cmd(spec: CmdSpec, raw: RawOut[]): Promise<CmdResult> {
    const r = await this.run(spec.id, spec.file, spec.args, spec.timeoutMs)
    raw.push({ id: spec.id, cmd: spec.label, code: r.code, ms: r.ms, out: clip(r.stdout), err: clip([r.stderr, r.error ?? ''].filter(Boolean).join('\n'), 2000) })
    return r
  }

  /** Đọc toàn bộ tình trạng (chỉ đọc, không đổi gì). */
  async collect(): Promise<{ facts: Facts; raw: RawOut[] }> {
    const now = this.o.clock()
    const gwPort = this.o.gwPort()
    const link = this.o.gwLink()
    const raw: RawOut[] = []
    const [direct, via80] = await Promise.all([this.probe(gwPort, 3000), this.probe(80, 3000)])
    raw.push({ id: 'probe_gateway', cmd: `GET http://127.0.0.1:${gwPort}/v1/status`, code: direct.status, ms: direct.ms, out: direct.body, err: direct.error })
    raw.push({ id: 'probe_80', cmd: 'GET http://127.0.0.1/v1/status', code: via80.status, ms: via80.ms, out: via80.body, err: via80.error })
    const facts: Facts = {
      windows: this.windows,
      gwPort,
      gwReportAgoSec: link.at > 0 ? Math.max(0, now - link.at) : null,
      gwError: link.error,
      direct,
      via80,
      rules: null,
      svc: null,
      listeners80: null,
      procs: [],
      mt4: this.o.mt4Terminals(),
      watch: this.o.gwWatch?.() ?? null,
    }
    if (!this.windows) return { facts, raw }
    const pp = await this.cmd(READ_CMDS.portproxy(), raw)
    facts.rules = pp.code === 0 ? parsePortproxy(pp.stdout) : null
    const ns = await this.run('netstat', READ_CMDS.netstat().file, READ_CMDS.netstat().args, READ_CMDS.netstat().timeoutMs)
    raw.push({ id: 'netstat', cmd: `${READ_CMDS.netstat().label} (chỉ dòng cổng 80 và ${gwPort})`, code: ns.code, ms: ns.ms, out: netstatLinesFor(ns.stdout, [80, gwPort]).join('\n'), err: clip([ns.stderr, ns.error ?? ''].filter(Boolean).join('\n'), 2000) })
    facts.listeners80 = ns.code === 0 ? parseNetstatListeners(ns.stdout, 80) : null
    const pids = [...new Set((facts.listeners80 ?? []).map((l) => l.pid))]
    const sv = await this.cmd(READ_CMDS.svc(pids), raw)
    const parsed = parseSvcJson(sv.stdout)
    facts.svc = parsed?.svc ?? null
    facts.procs = parsed?.procs ?? []
    if (facts.rules && ruleFor80(facts.rules)) this.save({ ruleSeenAt: now })
    return { facts, raw }
  }

  async check(): Promise<Report> {
    const { facts, raw } = await this.collect()
    const r: Report = { at: this.o.clock(), verdict: diagnose(facts), facts, raw }
    this.last = r
    return r
  }

  /** Chẩn đoán lại rồi chạy đúng kế hoạch sửa của lỗi vừa thấy; mỗi bước ghi log; xong kiểm lại. */
  async fix(source: 'manual' | 'auto'): Promise<FixReport> {
    const before = await this.check()
    const plan = before.verdict.fix
    const steps: StepRun[] = []
    if (!plan || (source === 'auto' && !before.verdict.auto)) {
      const fr: FixReport = { at: this.o.clock(), source, before: before.verdict.code, steps, after: before, fixed: before.verdict.ok }
      this.lastFix = fr
      return fr
    }
    const gwPort = before.facts.gwPort
    const rule = before.facts.rules ? ruleFor80(before.facts.rules) : null
    this.o.log.warn(`MT4 cổng 80: ${source === 'auto' ? 'tự sửa' : 'sửa theo yêu cầu'} lỗi ${before.verdict.code} (${plan.join(' → ')})`)
    for (const id of plan) {
      if (id === 'wait') {
        await this.sleep(2500)
        steps.push({ id, cmd: 'chờ 2,5 giây', code: 0, ok: true, ms: 2500, out: '' })
        continue
      }
      const spec = stepCmd(id, gwPort, id === 'delete' && rule ? rule.listenAddress : '127.0.0.1')
      if (!spec) continue
      const r = await this.run(spec.id, spec.file, spec.args, spec.timeoutMs)
      const out = clip([r.stdout.trim(), r.stderr.trim(), r.error ?? ''].filter(Boolean).join('\n'), 2000)
      // Xóa rule không có (đã mất) không phải lỗi; các bước khác lỗi thì vẫn đi tiếp để bước sau còn cơ hội (kết quả cuối do lần kiểm lại quyết).
      const ok = r.code === 0
      steps.push({ id, cmd: spec.label, code: r.code, ok, ms: r.ms, out })
      this.o.log[ok ? 'info' : 'warn'](`MT4 cổng 80: ${spec.label} → mã ${r.code ?? 'lỗi'}${out ? `: ${out.replace(/\s+/g, ' ').slice(0, 200)}` : ''}`)
    }
    const after = await this.check()
    const fixed = after.verdict.ok
    this.o.log[fixed ? 'info' : 'warn'](`MT4 cổng 80: sau khi sửa ${fixed ? 'đã thông' : `vẫn lỗi ${after.verdict.code}`}`)
    const fr: FixReport = { at: this.o.clock(), source, before: before.verdict.code, steps, after, fixed }
    this.lastFix = fr
    return fr
  }

  /** Một lượt tự kiểm (gọi theo nhịp). Trả về việc đã làm, để test. */
  async tick(): Promise<'off' | 'not_windows' | 'not_mt4' | 'busy' | 'ok' | 'reported' | 'paused' | 'cooldown' | 'fixed' | 'fix_failed'> {
    const c = this.cfg()
    if (!c.autoFix) return 'off'
    if (!this.windows) return 'not_windows'
    if (this.running) return 'busy'
    const now = this.o.clock()
    const use = this.mt4InUse(now)
    if (!use.inUse) return 'not_mt4'
    const q = await this.probe(80, 3000)
    this.lastQuick = { at: now, ok: q.gateway, error: q.gateway ? '' : q.error || (q.status !== null ? `HTTP ${q.status}` : 'không thông') }
    if (q.gateway) {
      if (c.autoFails) this.save({ autoFails: 0 })
      return 'ok'
    }
    return this.exclusive(async () => {
      const rep = await this.check()
      const v = rep.verdict
      if (v.ok) return 'ok' as const
      // Rule mất mà không thấy MT4 gần đây: có thể người dùng tự gỡ; không tự thêm lại.
      const allowed = v.auto && !!v.fix && (v.code !== 'rule_missing' || use.recentMt4)
      if (!allowed) return 'reported' as const
      const cc = this.cfg()
      if (cc.autoFails >= AUTO_FIX_MAX_FAILS) return 'paused' as const
      if (now - cc.lastAutoFixAt < AUTO_FIX_GAP_SEC) return 'cooldown' as const
      this.save({ lastAutoFixAt: now })
      const fr = await this.fix('auto')
      this.save({ autoFails: fr.fixed ? 0 : this.cfg().autoFails + 1 })
      return fr.fixed ? ('fixed' as const) : ('fix_failed' as const)
    })
  }

  private async exclusive<T>(fn: () => Promise<T>): Promise<T> {
    while (this.running) await this.running.catch(() => undefined)
    const p = fn()
    this.running = p
    try {
      return await p
    } finally {
      this.running = null
    }
  }

  start() {
    if (this.timer) return
    this.timer = setInterval(() => {
      void this.tick().catch((e) => this.o.log.warn(`MT4 cổng 80: tự kiểm lỗi ${String((e as Error)?.message ?? e).slice(0, 200)}`))
    }, this.o.intervalMs ?? AUTO_CHECK_MS)
    this.timer.unref?.()
  }
  stop() {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  view() {
    const c = this.cfg()
    const now = this.o.clock()
    const use = this.mt4InUse(now)
    return {
      windows: this.windows,
      gwPort: this.o.gwPort(),
      autoFix: c.autoFix,
      autoPaused: c.autoFails >= AUTO_FIX_MAX_FAILS,
      autoFails: c.autoFails,
      mt4InUse: use.inUse,
      mt4Terminals: this.o.mt4Terminals(),
      busy: this.running !== null,
      last: this.last ? { at: this.last.at, agoSec: Math.max(0, now - this.last.at), verdict: this.last.verdict } : null,
      lastQuick: this.lastQuick ? { ...this.lastQuick, agoSec: Math.max(0, now - this.lastQuick.at) } : null,
      lastFix: this.lastFix ? { at: this.lastFix.at, agoSec: Math.max(0, now - this.lastFix.at), source: this.lastFix.source, before: this.lastFix.before, fixed: this.lastFix.fixed, steps: this.lastFix.steps, after: this.lastFix.after.verdict.code } : null,
    }
  }

  /** Cho gói chẩn đoán (/api/diag). */
  diag() {
    const v = this.view()
    return { ...v, last_raw: this.last?.raw ?? null }
  }

  /**
   * Route (chỉ từ chính VPS): GET /api/mt4port (tình trạng), POST /api/mt4port/check (kiểm, kèm đầu ra thô cho Debug),
   * POST /api/mt4port/fix (sửa theo chẩn đoán mới nhất của Server, body không chứa lệnh), PATCH /api/mt4port {autoFix}.
   */
  async http(req: IncomingMessage, res: ServerResponse, p: string, h: HttpHelpers): Promise<boolean> {
    if (p !== '/api/mt4port' && !p.startsWith('/api/mt4port/')) return false
    if (!h.local) return h.json(res, 403, { error: 'local_only' }), true
    const m = req.method ?? 'GET'
    if (m !== 'GET' && (req.headers['x-ocean-setup'] !== '1' || !String(req.headers['content-type'] ?? '').startsWith('application/json'))) return h.json(res, 400, { error: 'bad_request' }), true
    let body: Record<string, unknown> = {}
    if (m !== 'GET') {
      try {
        const t = await h.readBody(req, 1024)
        const v: unknown = t.trim() === '' ? {} : JSON.parse(t)
        if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Error('x')
        body = v as Record<string, unknown>
      } catch {
        return h.json(res, 400, { ok: false, error: 'Dữ liệu gửi lên không đọc được.' }), true
      }
    }
    if (p === '/api/mt4port') {
      if (m === 'GET') return h.json(res, 200, this.view()), true
      if (m !== 'PATCH') return h.json(res, 405, { error: 'method_not_allowed' }), true
      if (typeof body.autoFix !== 'boolean') return h.json(res, 400, { ok: false, error: 'autoFix phải là bật hoặc tắt.' }), true
      // Bật lại = cho tự sửa lại từ đầu (xóa đếm lần hỏng).
      this.save({ autoFix: body.autoFix, autoFails: 0 })
      this.o.log.info(`MT4 cổng 80: ${body.autoFix ? 'bật' : 'tắt'} tự sửa`)
      return h.json(res, 200, { ok: true, ...this.view() }), true
    }
    if (m !== 'POST') return h.json(res, 405, { error: 'method_not_allowed' }), true
    if (this.running) return h.json(res, 409, { ok: false, error: 'Đang kiểm tra/sửa, đợi vài giây rồi bấm lại.' }), true
    if (p === '/api/mt4port/check') {
      const r = await this.exclusive(() => this.check())
      if (r.verdict.ok && this.cfg().autoFails) this.save({ autoFails: 0 })
      return h.json(res, 200, { ok: true, report: r, view: this.view() }), true
    }
    if (p === '/api/mt4port/fix') {
      const fr = await this.exclusive(() => this.fix('manual'))
      if (fr.fixed) this.save({ autoFails: 0 })
      return h.json(res, 200, { ok: true, fix: fr, view: this.view() }), true
    }
    return h.json(res, 404, { error: 'not_found' }), true
  }
}

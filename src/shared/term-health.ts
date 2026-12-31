/**
 * Bảng tình trạng terminal (bản 0.2.4, terminal-health): phần THUẦN dùng chung cho bản cài (VPS) và trang Worker.
 *
 * Mỗi terminal (một EA nối qua Gateway) được chấm một trạng thái dễ đọc: Đang chạy tốt / Cần xem / Có lỗi / Mất kết nối, kèm
 * danh sách vấn đề viết bằng lời (vì sao, cách sửa, bản cài đang tự sửa gì). Hàm `termBoard` chỉ nhận dữ liệu đã đọc sẵn
 * (không đụng DB, mạng hay đồng hồ) nên test được hết các trường hợp.
 *
 * Lưu ý: lỗi "Gateway loi ... err=5203" (MT4/MT5 không gọi được Gateway) chỉ hiện trong tab Experts của MT: EA không gửi được
 * gì lên khi đường tới Gateway đứt, nên bảng SUY RA nguyên nhân từ những gì Server thấy (Gateway còn báo không, cổng 80 của MT4
 * thông không, các terminal khác còn nối không) và ghi rõ đó là suy đoán.
 */

/** Ping gần nhất mới hơn chừng này giây = đang kết nối (EA ping đầy đủ mỗi 2 giây). Khớp ONLINE_SEC của app.ts. */
export const TERM_ONLINE_SEC = 20
/** Chỉ cho xóa terminal đã im lặng ít nhất chừng này giây (rớt mạng thoáng qua vài giây thì không xóa được). */
export const TERM_DELETE_MIN_SEC = 60
/** Tự gỡ terminal im lặng quá N ngày (0 = tắt). Terminal nối lại thì tự hiện lại, cài đặt riêng của tài khoản vẫn giữ. */
export const AUTO_FORGET_DEFAULT_DAYS = 7
export const AUTO_FORGET_MAX_DAYS = 365
/** Rớt từ chừng này lần trong 24 giờ thì coi là "hay rớt". */
export const FLAP_WARN = 3
/** EA mới nhất (khớp EA_VER trong ea/OceanRelay.mq4 / .mq5). */
export const EA_LATEST = { MT4: '0.11.0', MT5: '0.12.0' } as const

export type Level = 'ok' | 'warn' | 'bad'
export type TermState = 'ok' | 'warn' | 'bad' | 'off'

export type TermIssue = {
  level: Level
  /** Mã ngắn để test / giao diện chọn biểu tượng (offline, gateway_down, mt4_port, algo_off, broker_off, remote_off, ...). */
  code: string
  /** Chuyện gì đang xảy ra (một câu). */
  text: string
  /** Người dùng làm gì để sửa (nếu có). */
  fix?: string
  /** Bản cài đang tự làm gì (nếu có). */
  auto?: string
}

/** Dữ liệu đã đọc sẵn của một terminal. */
export type TermFacts = {
  rid: number
  tid: string
  login: string | null
  server: string | null
  ea_ver: string | null
  first_seen: number
  last_seen: number
  platform: 'MT4' | 'MT5' | ''
  /** EA báo có gửi nến không (null = chưa biết từ lần chạy Server này). */
  bars_cap: boolean | null
  /** Cờ EA báo trong ping (EA đời mới): Algo Trading, kết nối máy chủ sàn; `at` = giờ ping mang cờ. */
  flags: { algo?: boolean; conn?: boolean; at: number } | null
  remote_off: boolean
  daily_stop: boolean
  /** Input ghi đè từ xa: EA đã áp chưa, rev Server đổi từ lúc nào. */
  params: { rev: number; applied: boolean; since: number } | null
  /** Kết quả EA báo có vấn đề gần nhất trong 24 giờ (failed:10019, no_symbol, trading_off...). */
  last_problem: { result: string; at: number; signal: number } | null
  /** Kết quả tốt gần nhất (opened/pending) để biết lỗi đã qua chưa. */
  last_good_at: number | null
  /** Số lần rớt (đang nối → mất) trong 24 giờ qua. */
  drops24h: number
}

export type GwFacts = {
  /** Gateway báo Server lần cuối cách đây bao lâu (null = chưa báo lần nào từ khi Server chạy). */
  reportAgoSec: number | null
  /** Cổng Gateway đang nghe (null = chưa biết). */
  port: number | null
  /** Lỗi Gateway báo (không mở được cổng...). */
  error: string
  /** Server chạy được bao lâu (mới chạy lại thì Gateway chưa kịp báo cũng không phải lỗi). */
  serverUpSec: number
  /** Bộ canh Gateway (gateway-crash, 0.2.4) nếu có: số lần đã tự bật lại, Gateway chạy lại mấy lần. */
  watch?: { starts?: number; lastStartAgoSec?: number | null; lastStartOk?: boolean | null; downSec?: number | null; run?: number | null; lastExit?: number | null } | null
}

export type Mt4Facts = {
  inUse: boolean
  autoFix: boolean
  autoPaused: boolean
  /** Lần tự kiểm cổng 80 gần nhất: thông không. null = chưa kiểm. */
  quick: { ok: boolean; agoSec: number; error: string } | null
  lastFix: { agoSec: number; fixed: boolean; source: 'auto' | 'manual' } | null
  /** Mã lỗi của lần chẩn đoán đầy đủ gần nhất (rule_dead, svc_stopped...) nếu chưa ổn. */
  verdict: { ok: boolean; code: string; title: string; agoSec: number } | null
}

export type BoardRow = {
  /** Khóa ổn định cho giao diện (t + rowid), không đổi khi terminal ping. */
  key: string
  tid: string
  login: string | null
  server: string | null
  platform: 'MT4' | 'MT5' | ''
  ea_ver: string | null
  ea_current: boolean | null
  online: boolean
  last_seen: number
  ago_sec: number
  first_seen: number
  state: TermState
  /** Một dòng tóm tắt (hiện cạnh tên terminal). */
  title: string
  issues: TermIssue[]
  drops24h: number
  can_delete: boolean
  /** Vì sao chưa xóa được (đang kết nối / vừa mất chưa đủ 60 giây). '' khi xóa được. */
  delete_why: string
}

export type Board = {
  now: number
  total: number
  online: number
  offline: number
  warn: number
  bad: number
  gateway: { state: Level; text: string }
  /** Vấn đề chung của cả VPS (Gateway tắt, cổng 80 MT4 hỏng...) đã gắn vào từng terminal liên quan; liệt kê lại ở đây cho phần đầu bảng. */
  common: TermIssue[]
  rows: BoardRow[]
}

/** "45 giây", "12 phút", "3 giờ 5 phút", "2 ngày". */
export function fmtAgo(sec: number): string {
  const s = Math.max(0, Math.floor(sec))
  if (s < 60) return `${s} giây`
  if (s < 3600) return `${Math.floor(s / 60)} phút`
  if (s < 86400) {
    const h = Math.floor(s / 3600)
    const m = Math.floor((s % 3600) / 60)
    return m ? `${h} giờ ${m} phút` : `${h} giờ`
  }
  return `${Math.floor(s / 86400)} ngày`
}

const verParts = (v: string): number[] | null => {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(v.trim())
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
}

/** EA có phải bản mới nhất của nền tảng không (null = không biết nền tảng hoặc số bản). */
export function eaCurrent(platform: 'MT4' | 'MT5' | '', ver: string | null): boolean | null {
  if (!platform || !ver) return null
  const a = verParts(ver)
  const b = verParts(EA_LATEST[platform])
  if (!a || !b) return null
  for (let i = 0; i < 3; i++) if ((a[i] as number) !== (b[i] as number)) return (a[i] as number) > (b[i] as number)
  return true
}

/** Mã lỗi giao dịch MT4/MT5 hay gặp → lời. */
const RC_TEXT: Record<number, string> = {
  4: 'máy chủ sàn bận',
  6: 'mất kết nối tới sàn',
  8: 'gửi lệnh quá dày',
  64: 'tài khoản bị khóa giao dịch',
  65: 'số tài khoản sai',
  128: 'hết thời gian chờ sàn',
  129: 'giá không hợp lệ',
  130: 'SL/TP quá gần giá',
  131: 'khối lượng (lot) không hợp lệ',
  132: 'thị trường đang đóng cửa',
  133: 'giao dịch bị tắt',
  134: 'không đủ tiền (ký quỹ)',
  135: 'giá đã đổi',
  136: 'không có giá',
  138: 'báo giá lại (requote)',
  146: 'hệ thống giao dịch đang bận',
  148: 'quá nhiều lệnh',
  10004: 'báo giá lại (requote)',
  10006: 'sàn từ chối lệnh',
  10013: 'yêu cầu không hợp lệ',
  10014: 'khối lượng (lot) không hợp lệ',
  10015: 'giá không hợp lệ',
  10016: 'SL/TP không hợp lệ',
  10017: 'giao dịch bị tắt ở tài khoản',
  10018: 'thị trường đang đóng cửa',
  10019: 'không đủ tiền (ký quỹ)',
  10021: 'không có giá',
  10024: 'gửi lệnh quá dày',
  10026: 'sàn tắt AutoTrading',
  10027: 'nút Algo Trading đang tắt',
  10030: 'kiểu khớp lệnh không được sàn hỗ trợ',
  10031: 'mất kết nối tới sàn',
  10033: 'đạt giới hạn số lệnh chờ',
  10040: 'đạt giới hạn số vị thế',
}

const WORD_TEXT: Record<string, string> = {
  no_connection: 'terminal mất kết nối tới sàn lúc nhận tín hiệu',
  retry_timeout: 'thử lại hết hạn mà vẫn chưa vào được lệnh',
  no_quote: 'không có giá của symbol',
  trading_off: 'EA đang ở chế độ chỉ theo dõi (InpAllowTrading = false)',
  no_symbol: 'sàn không có symbol này (cần đổi tên symbol ở mục Nâng cao)',
  bad_sig: 'chữ ký tín hiệu sai (EA dùng khóa khác với bản cài)',
  bad_stops: 'SL/TP không hợp lệ với sàn',
  bad_levels: 'giá Entry/SL/TP trong tín hiệu không hợp lệ',
  max_lots: 'đã chạm Tổng lot tối đa của EA',
  risk_calc: 'không tính được lot theo % rủi ro',
  risk_lot_small: 'lot theo % rủi ro nhỏ hơn lot tối thiểu',
  daily_stop: 'đang ngừng vào lệnh vì lỗ trong ngày chạm giới hạn',
  fill_dev: 'giá khớp lệch quá mức, EA đã đóng lệnh',
  price_dev: 'giá đã chạy quá xa Entry',
  too_old: 'tín hiệu đến EA quá trễ',
}

/** Kết quả EA báo → lời (ví dụ `failed:10019` → "không đủ tiền (ký quỹ), mã 10019"). */
export function resultText(result: string): string {
  const r = result.trim()
  const m = /^(?:failed|partial:\d+\/\d+_failed)[:_](\d+)$/.exec(r)
  if (m) {
    const code = Number(m[1])
    return `${RC_TEXT[code] ?? 'sàn báo lỗi'}, mã ${code}`
  }
  const p = /^partial:(\d+)\/(\d+)_(.+)$/.exec(r)
  if (p) return `chỉ vào được ${p[1]}/${p[2]} lệnh: ${resultText(p[3] as string)}`
  return WORD_TEXT[r] ?? r
}

/** Kết quả EA báo có phải "có vấn đề cần người xem" không (lọc symbol/khung, tắt từ xa, lệnh đã vào... thì không). */
export function isProblemResult(result: string): boolean {
  const r = result.trim()
  if (/^(failed|partial)[:_]/.test(r)) return true
  return r in WORD_TEXT && r !== 'daily_stop' && r !== 'price_dev' && r !== 'fill_dev'
}

/** Nhãn ngắn của từng vấn đề (tiêu đề một dòng của thẻ terminal). */
export const SHORT: Record<string, string> = {
  algo_off: 'Algo Trading đang tắt',
  broker_off: 'mất kết nối máy chủ sàn',
  remote_off: 'đang tắt từ xa',
  daily_stop: 'ngừng vì lỗ trong ngày',
  params_pending: 'input từ xa chưa áp',
  ea_error: 'EA báo lỗi khi vào lệnh',
  flapping: 'hay rớt kết nối',
  ea_old: 'EA cũ, nên cập nhật',
  ea_unknown: 'chưa rõ bản EA',
}

/** Lời cho trạng thái Gateway. */
function gatewayLine(g: GwFacts): { state: Level; text: string; down: boolean } {
  const w = g.watch ?? null
  const restarts = w && typeof w.starts === 'number' && w.starts > 0
    ? ` Bản cài đã tự bật lại Gateway ${w.starts} lần${typeof w.lastStartAgoSec === 'number' ? ` (lần gần nhất ${fmtAgo(w.lastStartAgoSec)} trước${w.lastStartOk === false ? ', bật lại lỗi' : ''})` : ''}.`
    : ''
  if (g.error) return { state: 'bad', text: `Gateway báo lỗi: ${g.error}.${restarts}`, down: false }
  if (g.reportAgoSec === null) {
    if (g.serverUpSec < 30) return { state: 'warn', text: 'Bản cài vừa chạy lại, đang chờ Gateway báo.', down: false }
    return { state: 'bad', text: `Gateway chưa báo lần nào từ khi bản cài chạy: Gateway không chạy hoặc không gọi được bản cài.${restarts}`, down: true }
  }
  if (g.reportAgoSec > 30) return { state: 'bad', text: `Gateway im lặng ${fmtAgo(g.reportAgoSec)}: Gateway đã tắt hoặc treo, mọi EA mất đường gửi tín hiệu.${restarts}`, down: true }
  return { state: restarts ? 'warn' : 'ok', text: `Gateway đang chạy${g.port ? ` ở cổng ${g.port}` : ''}.${restarts}`, down: false }
}

/**
 * Dựng bảng tình trạng. `now` = giờ Server (giây). Thứ tự hàng giữ như `terms` (terminal nối trước đứng trước).
 */
export function termBoard(now: number, terms: readonly TermFacts[], gw: GwFacts, mt4: Mt4Facts | null): Board {
  const g = gatewayLine(gw)
  const common: TermIssue[] = []
  const gwIssue: TermIssue | null = g.state === 'bad'
    ? {
        level: 'bad',
        code: g.down ? 'gateway_down' : 'gateway_error',
        text: g.text,
        fix: g.down ? 'Mở Task Scheduler xem tác vụ "Ocean Relay Gateway" có đang chạy không, hoặc chạy lại bộ cài.' : 'Đổi Cổng Gateway ở mục Nâng cao nếu cổng đang bị chương trình khác giữ.',
        auto: gw.watch ? 'Bộ canh Gateway của bản cài tự bật lại Gateway khi nó tắt.' : undefined,
      }
    : null
  if (gwIssue) common.push(gwIssue)
  const mt4Bad = !!mt4 && mt4.inUse && ((mt4.quick !== null && !mt4.quick.ok) || (mt4.verdict !== null && !mt4.verdict.ok && mt4.verdict.code !== 'not_windows'))
  let mt4Issue: TermIssue | null = null
  if (mt4 && mt4Bad) {
    const what = mt4.verdict && !mt4.verdict.ok ? mt4.verdict.title : `gọi thử http://127.0.0.1/v1/status không thông${mt4.quick?.error ? ` (${mt4.quick.error})` : ''}`
    mt4Issue = {
      level: 'bad',
      code: 'mt4_port',
      text: `Đường cổng 80 cho MT4 đang hỏng: ${what}. EA MT4 sẽ báo "Gateway loi ... err=5203" trong tab Experts.`,
      fix: 'Bấm "Kiểm tra kết nối MT4" rồi "Sửa ngay" ở mục 3 (Việc trong MT5 → Dùng MT4?).',
      auto: !mt4.autoFix
        ? 'Tự sửa cổng 80 đang TẮT: bật công tắc Tự sửa ở mục Dùng MT4? để bản cài tự sửa.'
        : mt4.autoPaused
          ? 'Tự sửa đang tạm ngừng vì đã thử 3 lần chưa thông: bấm Sửa ngay để thử lại.'
          : `Bản cài tự kiểm mỗi 2 phút và tự sửa (rule chết, IP Helper dừng)${mt4.lastFix ? `; lần sửa gần nhất ${fmtAgo(mt4.lastFix.agoSec)} trước: ${mt4.lastFix.fixed ? 'đã thông' : 'chưa thông'}` : ''}.`,
    }
    common.push(mt4Issue)
  }

  const onlineCount = terms.filter((t) => now - t.last_seen <= TERM_ONLINE_SEC).length
  const rows: BoardRow[] = terms.map((t) => {
    const ago = Math.max(0, now - t.last_seen)
    const online = ago <= TERM_ONLINE_SEC
    const issues: TermIssue[] = []
    const cur = eaCurrent(t.platform, t.ea_ver)
    if (!online) {
      // Đoán nguyên nhân theo thứ tự chắc chắn nhất.
      if (gwIssue && gwIssue.code === 'gateway_down') issues.push({ ...gwIssue, code: 'offline_gateway', text: `Mất kết nối ${fmtAgo(ago)}. Nguyên nhân gần như chắc chắn: ${gwIssue.text}` })
      else if (t.platform === 'MT4' && mt4Issue) issues.push({ ...mt4Issue, code: 'offline_mt4_port', text: `Mất kết nối ${fmtAgo(ago)}. Nhiều khả năng do ${mt4Issue.text.charAt(0).toLowerCase()}${mt4Issue.text.slice(1)}` })
      else if (onlineCount === 0 && terms.length > 1)
        issues.push({ level: 'bad', code: 'offline_all', text: `Mất kết nối ${fmtAgo(ago)}, và mọi terminal khác cũng mất: thường do Gateway hoặc VPS vừa trục trặc.`, fix: 'Xem dòng Gateway ở đầu bảng và tab Experts của MT (dòng "Gateway loi ... err=...").' })
      else
        issues.push({
          level: 'bad',
          code: 'offline',
          text: `Mất kết nối ${fmtAgo(ago)}. Gateway vẫn chạy và terminal khác vẫn nối, nên lỗi nằm ở chính terminal này.`,
          fix: `Kiểm tra trên VPS: terminal ${t.platform || 'MT'} còn mở không, EA còn gắn trên chart (mặt cười) không, Algo Trading bật chưa; tab Experts có "Gateway loi ... err=5203" thì xem lại Allow WebRequest${t.platform === 'MT4' ? ' và đường cổng 80' : ''}. Không dùng terminal này nữa thì bấm Xóa.`,
        })
    } else {
      const f = t.flags
      const fresh = f !== null && now - f.at <= 30
      if (fresh && f.algo === false) issues.push({ level: 'bad', code: 'algo_off', text: 'Nút Algo Trading đang TẮT: EA nhận tín hiệu nhưng không vào lệnh được.', fix: 'Bấm nút Algo Trading trên thanh công cụ của terminal cho nó xanh lại.' })
      if (fresh && f.conn === false) issues.push({ level: 'bad', code: 'broker_off', text: 'Terminal mất kết nối tới máy chủ sàn (góc dưới phải báo "No connection"): EA chạy nhưng không vào lệnh được.', fix: 'Kiểm tra mạng của VPS, đăng nhập lại tài khoản trong terminal hoặc đổi máy chủ sàn.' })
    }
    if (t.remote_off) issues.push({ level: 'warn', code: 'remote_off', text: 'Đang TẮT từ xa (trang Worker, tab Bật/tắt EA): không nhận tín hiệu mới.', fix: 'Bật lại ở trang Worker nếu muốn tài khoản này nhận tín hiệu.' })
    if (t.daily_stop) issues.push({ level: 'warn', code: 'daily_stop', text: 'EA đang ngừng vào lệnh vì lỗ trong ngày đã chạm giới hạn (tự chạy lại khi sang ngày mới theo giờ sàn).' })
    if (t.params && !t.params.applied && online && now - t.params.since > 120)
      issues.push({ level: 'warn', code: 'params_pending', text: `Input do Worker đặt (bản ${t.params.rev}) chưa được EA áp sau ${fmtAgo(now - t.params.since)}.`, fix: 'EA cũ không nhận input từ xa: cập nhật EA lên bản mới.', auto: 'Bản cài gửi lại cho EA ở mỗi nhịp ping.' })
    if (t.last_problem && now - t.last_problem.at <= 86400 && (t.last_good_at === null || t.last_good_at < t.last_problem.at))
      issues.push({ level: 'warn', code: 'ea_error', text: `EA báo lỗi ở tín hiệu #${t.last_problem.signal} cách đây ${fmtAgo(now - t.last_problem.at)}: ${resultText(t.last_problem.result)} (${t.last_problem.result}).` })
    if (t.drops24h >= FLAP_WARN)
      issues.push({ level: 'warn', code: 'flapping', text: `Rớt kết nối ${t.drops24h} lần trong 24 giờ qua.`, fix: 'Terminal hay treo hoặc VPS thiếu RAM/CPU: thử đóng bớt chart, khởi động lại terminal.' })
    if (cur === false) issues.push({ level: 'warn', code: 'ea_old', text: `EA ${t.ea_ver} cũ hơn bản mới nhất (${t.platform} ${EA_LATEST[t.platform as 'MT4' | 'MT5']}).`, fix: 'Biên dịch lại EA mới trong MetaEditor và gắn lại vào chart.' })
    else if (!t.ea_ver) issues.push({ level: 'warn', code: 'ea_unknown', text: 'Chưa biết bản EA (EA đời cũ không báo).' })
    const worst: Level = issues.some((x) => x.level === 'bad') ? 'bad' : issues.some((x) => x.level === 'warn') ? 'warn' : 'ok'
    const state: TermState = !online ? 'off' : worst
    const labels = issues.filter((x) => x.level === (state === 'bad' ? 'bad' : 'warn')).map((x) => SHORT[x.code] ?? x.code)
    const title = !online
      ? `Mất kết nối ${fmtAgo(ago)}`
      : state === 'ok'
        ? 'Đang chạy tốt'
        : `${state === 'bad' ? 'Có lỗi' : 'Cần xem'}: ${labels.slice(0, 2).join(' · ')}`
    const canDelete = !online && ago >= TERM_DELETE_MIN_SEC
    return {
      key: `t${t.rid}`,
      tid: t.tid,
      login: t.login,
      server: t.server,
      platform: t.platform,
      ea_ver: t.ea_ver,
      ea_current: cur,
      online,
      last_seen: t.last_seen,
      ago_sec: ago,
      first_seen: t.first_seen,
      state,
      title,
      issues,
      drops24h: t.drops24h,
      can_delete: canDelete,
      delete_why: online ? 'Đang kết nối: chỉ xóa được terminal đã mất kết nối.' : canDelete ? '' : `Vừa mất kết nối ${fmtAgo(ago)}: chờ đủ ${TERM_DELETE_MIN_SEC} giây rồi xóa được.`,
    }
  })
  return {
    now,
    total: rows.length,
    online: rows.filter((r) => r.online).length,
    offline: rows.filter((r) => !r.online).length,
    warn: rows.filter((r) => r.state === 'warn').length,
    bad: rows.filter((r) => r.state === 'bad').length,
    gateway: { state: g.state, text: g.text },
    common,
    rows,
  }
}

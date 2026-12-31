/**
 * Hai tab mới của trang quản lý Worker (bản 0.1.7, worker-parity) để cài đặt đủ như bản cài trên VPS:
 *  - "Ảnh tổng kết": cấu hình ảnh tổng kết lợi nhuận (tài khoản mốc, nhóm nhận, lịch gửi, ngưỡng chạm mốc, ngôn ngữ, màu, chữ, logo,
 *    challenge), Xem trước ảnh (nhờ VPS vẽ PNG thật; VPS không trả lời thì vẽ bằng SVG ngay trong trình duyệt với số liệu mẫu), Gửi ngay.
 *  - "Cài đặt VPS": tài khoản MT5 được nhận tín hiệu, ánh xạ symbol, khung giờ, số ngày tự xóa (đồng bộ hai chiều với settings.json của VPS);
 *    các mục chỉ có nghĩa trên chính VPS (mã kết nối, cổng Gateway, cập nhật phần mềm) chỉ được nhắc tên và chỗ sửa.
 * Đoạn JS chèn vào CLIENT_JS (ui.ts) sau TG_JS / ZL_JS, dùng chung h(), add(), api(), call(), toast(), fail(), render(), val(), S, acts, forms, root.
 * Route: /api/pf/:server… và /api/vset/:server (worker/src/parity.ts). Danh sách VPS lấy từ /api/tg.
 * LƯU Ý: nằm trong String.raw nên KHÔNG dùng dấu huyền (`) và chuỗi "${" trong mã JS.
 */
export const PARITY_CSS = String.raw`
.pf-lay{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,430px);gap:14px;align-items:start}
.pf-side{position:sticky;top:10px}
@media (max-width:900px){.pf-lay{grid-template-columns:minmax(0,1fr)}.pf-side{position:static}}
.pf-sec{border:1px solid var(--line);border-radius:12px;margin:0 0 10px;background:var(--panel)}
.pf-sec>summary{cursor:pointer;padding:11px 14px;font-weight:600;color:var(--accent);list-style:none;display:flex;gap:8px;align-items:baseline;flex-wrap:wrap;user-select:none}
.pf-sec>summary::-webkit-details-marker{display:none}
.pf-sec>summary::before{content:"\25B8";font-size:11px;color:var(--muted)}.pf-sec[open]>summary::before{content:"\25BE"}
.pf-sec>summary .muted{font-weight:400}
.pf-b{padding:0 14px 12px;display:flex;flex-direction:column;gap:10px}
.pf-row{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,190px),1fr));gap:10px}
.pf-row label,.pf-b>label{min-width:0}
.pf-b textarea,.vs-f textarea{background:var(--bg);color:var(--text);border:1px solid var(--line2);border-radius:8px;padding:7px 10px;font:13px/1.45 Consolas,"Cascadia Mono",ui-monospace,monospace;width:100%;box-sizing:border-box}
.pf-sw{flex-direction:row!important;align-items:center;gap:8px!important;font-size:13px!important;color:var(--text)!important}
.pf-g{display:grid;grid-template-columns:minmax(0,1fr);gap:6px 10px;align-items:center;border:1px solid var(--line);border-radius:10px;padding:8px 10px;background:var(--panel2)}
.pf-g.on{border-color:var(--accent)}
.pf-gctl{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.pf-off{opacity:.55}
.pf-bar{height:6px;border-radius:99px;background:var(--line);overflow:hidden}.pf-bar>i{display:block;height:100%;background:var(--accent);transition:width .4s var(--ease,ease)}
.pf-pv{border:1px dashed var(--line2);border-radius:12px;min-height:220px;display:flex;align-items:center;justify-content:center;background:var(--panel2);overflow:hidden}
.pf-pv img{display:block;width:100%;height:auto}
.pf-acts{position:sticky;bottom:0;background:var(--bg);padding:8px 0;display:flex;gap:8px;flex-wrap:wrap;align-items:center;z-index:2}
.pf-dirty{font-size:12px;color:var(--warn-t)}
.pf-toks{display:flex;gap:4px;flex-wrap:wrap}.pf-toks button{font:11px ui-monospace,monospace;padding:2px 7px}
.pf-logo{display:flex;gap:10px;align-items:center;flex-wrap:wrap}.pf-logo img{width:48px;height:48px;border-radius:10px;object-fit:cover;border:1px solid var(--line)}
.pf-log{margin:6px 0 0;padding-left:18px;font-size:12px}.pf-log li{margin:2px 0}.pf-log li.bad{color:var(--bad-t)}
.vs-f{display:flex;flex-direction:column;gap:10px}.vs-f label input,.vs-f label textarea{width:100%;box-sizing:border-box}
.vs-now{font-size:12px;color:var(--text2)}
.vs-fld{display:flex;flex-direction:column;gap:3px;border:1px solid var(--line);border-radius:10px;padding:10px 12px;background:var(--panel2)}.vs-lb{font-size:13px;font-weight:600;color:var(--text)}
.vs-ct{display:flex;flex-direction:column;gap:10px}.vs-ct .tbl-wrap{overflow-x:auto}.ct-tbl{border-collapse:collapse;width:100%;font-size:13px}.ct-tbl th,.ct-tbl td{border-bottom:1px solid var(--line2);padding:5px 8px;text-align:left;white-space:nowrap}.ct-tbl td.ok{color:#22c55e}.ct-tbl td.bad{color:#f87171}.ct-tbl td.warn{color:#f59e0b}
.vs-only td:first-child{white-space:nowrap;font-weight:600}
`

export const PARITY_JS = String.raw`
  // ---------- Ảnh tổng kết lợi nhuận + Cài đặt VPS (worker/src/parity.ts) ----------
  var PF_EVERY = [[0, 'Tắt'], [1, 'Mỗi 1 giờ'], [2, 'Mỗi 2 giờ'], [3, 'Mỗi 3 giờ'], [4, 'Mỗi 4 giờ'], [5, 'Mỗi 5 giờ'], [6, 'Mỗi 6 giờ (mặc định)'], [8, 'Mỗi 8 giờ'], [12, 'Mỗi 12 giờ'], [24, 'Mỗi ngày']]
  var PF_THEME = { ocean: 'Ocean (xanh biển)', gold: 'Gold (vàng kim)' }
  var PF_TEXT_KEYS = ['title', 'badge', 'footer_lead', 'footer_btn', 'disclaimer', 'caption']
  var PF_CAP_PH = ['title', 'headline', 'symbol', 'side', 'count', 'trades_word', 'wins', 'pips', 'pips_word', 'total', 'pct', 'pct_line', 'date', 'time', 'challenge', 'site']
  function parNfc(v) { return typeof v === 'string' && v.normalize ? v.normalize('NFC') : v }
  function parAsk(text, yes, opt) {
    if (window.oceanFx && window.oceanFx.ask) return window.oceanFx.ask(text, yes, opt || {})
    if (window.confirm(text)) return yes()
  }
  // Danh sách VPS dùng chung với tab Telegram (/api/tg); chọn VPS ở một tab thì tab kia theo.
  function parServers() {
    return api('GET', '/api/tg').then(function (l) {
      S.tg = S.tg || { edit: {} }
      S.tg.list = l
      var ids = l.servers.map(function (s) { return s.id })
      if (!S.parServer || ids.indexOf(S.parServer) < 0) S.parServer = (S.tg.server && ids.indexOf(S.tg.server) >= 0) ? S.tg.server : (ids[0] || null)
      return l
    })
  }
  function parServerPick(kind) {
    var l = S.tg && S.tg.list
    if (!l || l.servers.length === 0) return null
    return h('div', { class: 'card row' },
      h('label', { text: 'VPS' }, h('select', { 'data-change': 'parServer', 'data-k': kind }, l.servers.map(function (s) {
        return h('option', { value: s.id, text: s.name + (s.owner_name ? ' · ' + s.owner_name : ''), selected: s.id === S.parServer ? true : null })
      }))))
  }
  function parSyncLine(d) {
    return d.sync && d.sync.vps_synced
      ? h('p', { class: 'muted', 'data-role': 'parSync', text: 'VPS đã nhận bản mới nhất. Sửa ở đây hay ở bản cài trên VPS đều được, hai bên tự cập nhật cho nhau.' })
      : h('div', { class: 'warn', 'data-role': 'parSync', text: 'VPS chưa nhận bản mới nhất (VPS đang tắt hoặc mất kết nối). VPS tự cập nhật khi liên lạc lại với Worker.' })
  }

  // ======================= Ảnh tổng kết =======================
  function pfLoad() {
    return parServers().then(function () {
      S.pf = S.pf || { draft: {}, open: { acc: true, when: true, look: true, text: false, ch: false } }
      if (!S.parServer) { S.pf.d = null; return }
      if (S.pf.server !== S.parServer) { S.pf.server = S.parServer; S.pf.d = null; S.pf.st = null; S.pf.draft = {}; S.pf.prev = null; S.pf.logo = undefined }
      return api('GET', '/api/pf/' + S.parServer).then(function (d) { S.pf.d = d; pfStatus() })
    })
  }
  function pfReload() { return pfLoad().then(render).catch(fail) }
  function pfPath(rest) { return '/api/pf/' + S.parServer + (rest || '') }
  // Tiến độ / số dư / nhật ký chỉ VPS có: hỏi riêng (chậm hơn), về thì vẽ lại.
  function pfStatus() {
    var sv = S.parServer
    S.pf.stLoading = true
    apiRaw('GET', pfPath('/status')).then(function (r) { if (S.pf && S.parServer === sv) { S.pf.st = r; S.pf.stLoading = false; if (S.tab === 'pf') render() } })
      .catch(function () { if (S.pf) { S.pf.st = { vps: false, why: 'Không hỏi được VPS.' }; S.pf.stLoading = false; if (S.tab === 'pf') render() } })
  }
  // Giá trị ô: bản nháp chưa lưu (giữ khi trang vẽ lại) hoặc giá trị đã lưu.
  function pfv(k, saved) { var d = S.pf.draft; return Object.prototype.hasOwnProperty.call(d, k) ? d[k] : saved }
  function pfDirty() { return Object.keys(S.pf.draft).length > 0 || S.pf.logo !== undefined }
  function pfIn(name, saved, attrs) {
    var a = { name: name, 'data-pf': name, value: pfv(name, saved === null || saved === undefined ? '' : String(saved)) }
    Object.keys(attrs || {}).forEach(function (k) { a[k] = attrs[k] })
    return h('input', a)
  }
  function pfChk(name, saved, label, title) {
    return h('label', { class: 'pf-sw', title: title || null }, h('input', { type: 'checkbox', class: 'sw', name: name, 'data-pf': name, checked: pfv(name, !!saved) ? true : null }), label)
  }
  function pfSel(name, opts, saved) {
    var cur = String(pfv(name, saved))
    return h('select', { name: name, 'data-pf': name }, opts.map(function (o) { return h('option', { value: String(o[0]), text: o[1], selected: String(o[0]) === cur ? true : null }) }))
  }
  function pfSec(key, title, sub) {
    var d = h('details', { class: 'pf-sec', 'data-pf-sec': key, open: S.pf.open[key] ? true : null }, h('summary', null, h('span', { text: title }), sub ? h('span', { class: 'muted', text: sub }) : null))
    var b = h('div', { class: 'pf-b' })
    add(d, b)
    return [d, b]
  }
  function pfMoney(v, cur) { return v === null || v === undefined ? '—' : (Math.round(v * 100) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' ' + (cur && String(cur).toUpperCase() !== 'USD' ? cur : '$') }

  function pfView() {
    var out = h('div', null)
    if (!S.pf || !S.tg || !S.tg.list) { add(out, h('p', { class: 'muted fx-skel', text: 'Đang tải…' })); return out }
    add(out, h('div', { class: 'note', text: 'Ảnh tổng kết lợi nhuận gửi vào nhóm Telegram (và nhóm Zalo bật "Nhận ảnh tổng kết"): định kỳ, và ngay khi lãi trong X giờ đạt mốc. Cài đặt ở đây giống hệt mục "Ảnh tổng kết lợi nhuận" của bản cài trên VPS và tự đồng bộ hai chiều. Ảnh do VPS vẽ và gửi (lịch sử lệnh đã đóng nằm ở VPS), nên Xem trước và Gửi ngay cần VPS đang online; VPS tắt thì Xem trước vẽ bằng số liệu mẫu ngay trên trình duyệt.' }))
    if (S.tg.list.servers.length === 0) { add(out, h('div', { class: 'card', text: 'Chưa có VPS nào bạn quản lý. Tạo VPS ở tab Kết nối trước.' })); return out }
    add(out, parServerPick('pf'))
    var d = S.pf.d
    if (!d) { add(out, h('p', { class: 'muted fx-skel', text: 'Đang tải…' })); return out }
    add(out, parSyncLine(d))
    var c = d.cfg
    var st = S.pf.st && S.pf.st.vps ? S.pf.st : null
    var lay = h('div', { class: 'pf-lay' })
    var form = h('form', { class: 'pf-form', 'data-form': 'pfSave' })
    var side = h('aside', { class: 'pf-side card' })
    add(lay, [form, side])
    add(out, lay)

    // 1. Tài khoản mốc + nhóm nhận
    var accs = {}
    ;(d.accounts || []).forEach(function (a) { accs[a.login] = { login: a.login, server: a.broker } })
    if (st && st.accounts) st.accounts.forEach(function (a) { accs[a.login] = { login: a.login, server: a.server, balance: a.balance, currency: a.currency, deals: a.deals } })
    if (c.login && !accs[c.login]) accs[c.login] = { login: c.login }
    var accOpts = [['', Object.keys(accs).length ? 'Chọn tài khoản…' : 'Chưa có tài khoản nào (EA chưa kết nối)']].concat(Object.keys(accs).map(function (k) {
      var a = accs[k]
      return [a.login, a.login + (a.server ? ' · ' + a.server : '') + (a.balance !== undefined && a.balance !== null ? ' · ' + pfMoney(a.balance, a.currency) : '') + (a.deals === 0 ? ' · EA chưa báo lịch sử lệnh' : '')]
    }))
    var nOn = (pfv('__chats', c.chats) || []).length
    var s1 = pfSec('acc', 'Tài khoản làm mốc và nhóm nhận ảnh', c.login ? ('#' + c.login + ' · ' + nOn + ' nhóm') : 'chưa chọn')
    add(form, s1[0])
    add(s1[1], h('label', { text: 'Tài khoản làm mốc (ảnh chỉ thống kê lệnh của tài khoản này)' }, pfSel('login', accOpts, c.login || '')))
    var curA = accs[c.login]
    if (curA && curA.deals === 0) add(s1[1], h('div', { class: 'warn', text: 'Tài khoản ' + curA.login + ' chưa báo lệnh đã đóng nào. EA phải là MT5 0.9.0 / MT4 0.8.0 trở lên (biên dịch lại OceanRelay rồi gắn lại lên biểu đồ).' }))
    var chosen = pfv('__chats', c.chats) || []
    var gbox = h('div', { class: 'pf-row', style: 'grid-template-columns:minmax(0,1fr)' })
    if (!d.chats.length) add(gbox, h('span', { class: 'muted', text: 'Chưa có nhóm Telegram nào. Thêm nhóm ở tab Telegram.' }))
    d.chats.forEach(function (ch) {
      var on = chosen.indexOf(ch.id) >= 0
      var g = pfv('g:' + ch.id, ch.opt)
      var symText = ch.syms && ch.syms.length ? ch.syms.join(', ') : 'mọi symbol'
      add(gbox, h('div', { class: 'pf-g' + (on ? ' on' : ''), 'data-pf-group': ch.id, 'data-fx-key': 'pfg-' + ch.id },
        h('label', { class: 'pf-sw' }, h('input', { type: 'checkbox', class: 'sw', 'data-pf-on': ch.id, checked: on ? true : null }), ch.name + (ch.bot ? '' : ' (chưa gán bot)') + (ch.enabled ? '' : ' (đang tắt)')),
        h('div', { class: 'pf-gctl' },
          h('select', { 'data-pf-mode': ch.id, 'aria-label': 'Thống kê của nhóm ' + ch.name }, [['group', 'Theo symbol của nhóm (' + symText + ')'], ['all', 'Mọi symbol']].map(function (o) { return h('option', { value: o[0], text: o[1], selected: g.mode === o[0] ? true : null }) })),
          h('label', { class: 'pf-sw', title: 'Bật = chỉ tính lệnh EA vào theo tín hiệu Indicator. Tắt = tính cả lệnh vào tay.' }, h('input', { type: 'checkbox', 'data-pf-ea': ch.id, checked: g.ea_only ? true : null }), 'Chỉ lệnh Indicator')),
        h('span', { class: 'muted', text: 'Link theo dõi: ' + (ch.follow || 'không vẽ dải cuối') + ' (sửa ở tab Telegram)' })))
    })
    add(s1[1], h('label', { text: 'Nhóm nhận ảnh (cài riêng từng nhóm)' }, gbox))
    if (d.zalo && d.zalo.length) add(s1[1], h('p', { class: 'muted', text: 'Nhóm Zalo cũng nhận ảnh (bật/tắt ở tab Zalo, công tắc "Nhận ảnh tổng kết"): ' + d.zalo.map(function (z) { return z.name.replace(/^Zalo: /, '') }).join(', ') + '.' }))
    if (d.missing && d.missing.length) add(s1[1], h('div', { class: 'warn', text: 'Có nhóm đã chọn nhưng chưa gán bot, đang tắt hoặc đã bị xóa: nhóm đó sẽ không nhận ảnh.' }))

    // 2. Khi nào gửi
    var en = pfv('enabled', c.enabled)
    var s2 = pfSec('when', 'Khi nào gửi', en ? (Number(pfv('every_h', c.every_h)) ? 'mỗi ' + pfv('every_h', c.every_h) + ' giờ' : 'không định kỳ') + (pfv('goal_on', c.goal_on) ? ' · chạm mốc' : '') : 'đang tắt')
    add(form, s2[0])
    add(s2[1], pfChk('enabled', c.enabled, 'Bật gửi ảnh tổng kết'))
    add(s2[1], h('label', { text: 'Tổng kết định kỳ' }, pfSel('every_h', PF_EVERY, c.every_h), h('span', { class: 'muted', text: st && st.next_period ? 'Kỳ tới: ' + st.next_period.text + '. Kỳ không có lệnh nào đóng thì không gửi.' : 'Mốc giờ tròn theo giờ ở mục từ khóa Telegram (mặc định giờ Việt Nam): 00:00, 06:00, 12:00, 18:00 với chu kỳ 6 giờ.' })))
    add(s2[1], [pfChk('skip_loss', c.skip_loss, 'Bỏ qua kỳ có tổng lỗ'), pfChk('goal_on', c.goal_on, 'Gửi ngay khi lãi đạt mốc')])
    var mode = pfv('goal_mode', c.goal_mode)
    var goal = h('div', { class: 'pf-row' + (pfv('goal_on', c.goal_on) ? '' : ' pf-off') },
      h('label', { text: 'Trong X giờ gần nhất (mặc định 12)' }, pfIn('window_h', c.window_h, { inputmode: 'numeric', maxlength: 3 })),
      h('label', { text: 'Ngưỡng theo' }, pfSel('goal_mode', [['pct', '% tài khoản'], ['amount', 'Số tiền (USD/USC)']], c.goal_mode)),
      mode === 'pct'
        ? h('label', { text: 'Ngưỡng % (mặc định 1% số dư)' }, pfIn('goal_pct', String(c.goal_pct).replace('.', ','), { inputmode: 'decimal', maxlength: 8 }))
        : h('label', { text: 'Ngưỡng số tiền (USD, hoặc USC với tài khoản cent)' }, pfIn('goal_amount', c.goal_amount || '', { inputmode: 'decimal', maxlength: 12, placeholder: 'ví dụ 500' })))
    add(s2[1], goal)
    if (st && st.goals) st.goals.forEach(function (g) {
      var pr = Math.max(0, Math.min(100, Math.round(g.progress || 0)))
      add(s2[1], h('div', null, h('div', { class: 'muted', text: g.name + ': lãi đã đóng tính tới giờ ' + g.total_text + (g.threshold_text ? ' / mốc ' + g.threshold_text + ' (' + pr + '%)' : ' (chưa tính được ngưỡng: chưa biết số dư)') + ' · ' + g.count + ' lệnh.' }),
        g.threshold_text ? h('div', { class: 'pf-bar' }, h('i', { style: 'width:' + pr + '%' })) : null))
    })

    // 3. Giao diện ảnh
    var lang = pfv('lang', c.lang)
    var s3 = pfSec('look', 'Giao diện ảnh', (lang === 'vi' ? 'Tiếng Việt' : 'English') + ' · ' + (PF_THEME[pfv('theme', c.theme)] || pfv('theme', c.theme)))
    add(form, s3[0])
    add(s3[1], h('div', { class: 'pf-row' },
      h('label', { text: 'Ngôn ngữ chữ trên ảnh' }, pfSel('lang', [['en', 'English (mặc định)'], ['vi', 'Tiếng Việt']], c.lang)),
      h('label', { text: 'Màu ảnh' }, pfSel('theme', (d.themes || ['ocean', 'gold']).map(function (t) { return [t, PF_THEME[t] || t] }), c.theme)),
      h('label', { text: 'Số dòng lệnh trên ảnh (còn lại gộp một dòng)' }, pfSel('max_rows', [1, 2, 3, 4, 5, 6, 7, 8].map(function (n) { return [n, n === 8 ? '8 (mặc định)' : String(n)] }), c.max_rows || 8))))
    add(s3[1], h('div', { class: 'row' }, pfChk('show_pips', c.show_pips, 'Hiện số pip'), pfChk('show_pct', c.show_pct, 'Hiện % tài khoản')))

    // 4. Chữ trên ảnh
    var s4 = pfSec('text', 'Chữ trên ảnh và chữ kèm ảnh', pfv('title', c.title))
    add(form, s4[0])
    add(s4[1], h('div', { class: 'pf-row' },
      h('label', { text: 'Dòng tiêu đề' }, pfIn('title', c.title, { maxlength: 48 })),
      h('label', { text: 'Chữ trên huy hiệu (khi không có logo)' }, pfIn('badge', c.badge, { maxlength: 24 }))))
    var logoNow = S.pf.logo !== undefined ? S.pf.logo : c.logo
    add(s4[1], h('label', { text: 'Logo (PNG/JPEG vuông, tối đa 300 KB)' }, h('div', { class: 'pf-logo' },
      logoNow ? h('img', { src: logoNow, alt: 'Logo đang dùng' }) : null,
      h('input', { type: 'file', accept: 'image/png,image/jpeg', 'data-pf-logo': '1', 'aria-label': 'Chọn logo' }),
      logoNow ? h('button', { type: 'button', 'data-act': 'pfLogoClear', text: 'Bỏ logo' }) : null,
      S.pf.logo !== undefined ? h('span', { class: 'pf-dirty', text: S.pf.logo ? 'Logo mới, bấm Lưu để dùng' : 'Sẽ bỏ logo khi bấm Lưu' }) : null)))
    add(s4[1], h('div', { class: 'pf-row' },
      h('label', { text: 'Dòng mời ở cuối ảnh' }, pfIn('footer_lead', c.footer_lead, { maxlength: 48 })),
      h('label', { text: 'Chữ trên nút' }, pfIn('footer_btn', c.footer_btn, { maxlength: 20 }))))
    add(s4[1], h('label', { text: 'Dòng lưu ý' }, pfIn('disclaimer', c.disclaimer, { maxlength: 90 })))
    add(s4[1], h('p', { class: 'muted', text: 'Link theo dõi ở dải cuối ảnh sửa riêng từng nhóm/kênh: ô "Link theo dõi" ở tab Telegram (mặc định https://t.me/oceansignalgood).' }))
    add(s4[1], h('label', { text: 'Chữ kèm ảnh (có thể dùng <b>đậm</b>, <i>nghiêng</i>)' }, h('textarea', { name: 'caption', 'data-pf': 'caption', rows: 4, maxlength: 1024, spellcheck: 'false', text: pfv('caption', c.caption) })))
    add(s4[1], h('div', { class: 'pf-toks' }, h('span', { class: 'muted', text: 'Bấm để chèn:' }), PF_CAP_PH.map(function (k) { return h('button', { type: 'button', 'data-act': 'pfTok', 'data-v': '{' + k + '}', text: '{' + k + '}' }) })))
    add(s4[1], h('label', { text: 'Kích thước pip riêng (để trống = tự đoán: vàng 0.1, JPY 0.01, forex 0.0001)' }, pfIn('pips', Object.keys(c.pips || {}).map(function (k) { return k + '=' + c.pips[k] }).join(', '), { maxlength: 300, placeholder: 'ví dụ XAUUSD=0.1' })))

    // 5. Challenge
    var chOn = pfv('ch_on', c.challenge.on)
    var s5 = pfSec('ch', 'Dòng challenge', chOn ? (pfv('ch_name', c.challenge.name) || 'đang bật') : 'đang tắt')
    add(form, s5[0])
    add(s5[1], pfChk('ch_on', c.challenge.on, 'Hiện dòng challenge (ví dụ "Challenge #02 · Day 3/5 · Challenge to date +35.8%")'))
    if (chOn) add(s5[1], h('div', { class: 'pf-row' },
      h('label', { text: 'Tên' }, pfIn('ch_name', c.challenge.name, { maxlength: 28 })),
      h('label', { text: 'Bắt đầu' }, pfIn('ch_start', c.challenge.start, { type: 'date' })),
      h('label', { text: 'Số ngày' }, pfIn('ch_days', c.challenge.days, { inputmode: 'numeric', maxlength: 3 })),
      h('label', { text: 'Số dư lúc bắt đầu (trống = số dư VPS báo lần gần nhất)' }, pfIn('ch_base', c.challenge.base === null ? '' : c.challenge.base, { inputmode: 'decimal', maxlength: 14 }))))
    if (st && st.challenge_text) add(s5[1], h('div', { class: 'muted', text: 'Hiện tại: ' + st.challenge_text }))

    add(form, h('div', { class: 'pf-acts' },
      h('button', { class: 'pri', type: 'submit', text: 'Lưu' }),
      h('button', { type: 'button', 'data-act': 'pfSend', text: 'Gửi ngay vào nhóm' }),
      pfDirty() ? h('button', { type: 'button', 'data-act': 'pfUndo', text: 'Bỏ thay đổi' }) : null,
      pfDirty() ? h('span', { class: 'pf-dirty', 'data-role': 'pfDirty', text: 'Có thay đổi chưa lưu' }) : null))

    // Cột phải: xem trước + tình trạng VPS + nhật ký
    add(side, h('h3', { text: 'Xem trước' }))
    var p = S.pf.prev
    add(side, h('div', { class: 'pf-pv', 'data-role': 'pfPv' },
      p && p.src ? h('img', { src: p.src, alt: 'Xem trước ảnh tổng kết', 'data-fx-key': 'pfimg' }) : h('p', { class: 'muted' + (S.pf.prevBusy ? ' fx-skel' : ''), style: 'padding:14px;text-align:center', text: S.pf.prevBusy ? 'Đang dựng ảnh…' : 'Bấm "Xem trước ảnh" để xem ảnh sẽ gửi. Không gửi gì vào nhóm.' })))
    if (p && p.note) add(side, h('div', { class: p.source === 'vps' ? 'muted' : 'warn', 'data-role': 'pfPrevNote', text: p.note }))
    add(side, h('div', { class: 'row', style: 'margin-top:8px' },
      h('button', { type: 'button', 'data-act': 'pfPreview', 'data-kind': 'period', text: 'Xem trước ảnh' }),
      h('button', { type: 'button', 'data-act': 'pfPreview', 'data-kind': 'goal', text: 'Xem ảnh chạm mốc' })))
    add(side, h('p', { class: 'muted', text: 'Ảnh dựng theo cài đặt đã lưu; có thay đổi chưa lưu thì được lưu trước rồi mới dựng.' }))
    if (S.pf.stLoading && !S.pf.st) add(side, h('p', { class: 'muted fx-skel', text: 'Đang hỏi VPS số dư và tiến độ…' }))
    else if (S.pf.st && !S.pf.st.vps) add(side, h('div', { class: 'warn', 'data-role': 'pfVps', text: 'Chưa hỏi được VPS: ' + (S.pf.st.why || '') + ' Cài đặt vẫn lưu và VPS nhận khi liên lạc lại; tiến độ chạm mốc, số dư và nhật ký gửi chỉ hiện khi VPS online.' }))
    if (st && st.log && st.log.length) {
      add(side, h('h3', { text: 'Đã gửi gần đây', style: 'margin-top:12px' }))
      add(side, h('ul', { class: 'pf-log' }, st.log.slice(0, 8).map(function (it) {
        var ok = it.results.filter(function (r) { return r.ok }).length === it.results.length
        return h('li', { class: ok ? '' : 'bad', text: new Date(it.at * 1000).toLocaleString('vi-VN') + ' · ' + (it.kind === 'goal' ? 'chạm mốc' : it.kind === 'period' ? 'định kỳ' : 'gửi tay') + ' · ' + it.results.map(function (r) { return r.chat + (r.ok ? '' : ' (lỗi ' + r.error + ')') }).join(', ') + ' · ' + it.count + ' lệnh · ' + it.total })
      })))
    }
    return out
  }

  // Ô nào người dùng sửa thì ghi vào bản nháp (giữ khi trang vẽ lại lúc tiến độ VPS về).
  function pfCapture(el) {
    if (!S.pf || !el || !el.closest || !el.closest('form[data-form="pfSave"]')) return false
    var k = el.getAttribute('data-pf')
    if (k) { S.pf.draft[k] = el.type === 'checkbox' ? el.checked : el.value; return true }
    var on = el.getAttribute('data-pf-on')
    if (on) {
      var cur = (pfv('__chats', S.pf.d.cfg.chats) || []).slice()
      var i = cur.indexOf(on)
      if (el.checked && i < 0) cur.push(on)
      if (!el.checked && i >= 0) cur.splice(i, 1)
      S.pf.draft.__chats = cur
      return true
    }
    var gm = el.getAttribute('data-pf-mode') || el.getAttribute('data-pf-ea')
    if (gm) {
      var ch = S.pf.d.chats.filter(function (x) { return x.id === gm })[0]
      var g = pfv('g:' + gm, ch ? ch.opt : { mode: 'group', ea_only: true })
      var n = { mode: g.mode, ea_only: g.ea_only }
      if (el.getAttribute('data-pf-mode')) n.mode = el.value
      else n.ea_only = el.checked
      S.pf.draft['g:' + gm] = n
      return true
    }
    return false
  }
  root.addEventListener('input', function (ev) { if (pfCapture(ev.target) && ev.target.tagName !== 'SELECT' && ev.target.type !== 'checkbox') pfDirtyTag() })
  function pfDirtyTag() {
    if (root.querySelector('[data-role="pfDirty"]')) return
    var bar = root.querySelector('.pf-acts')
    if (bar) bar.appendChild(h('span', { class: 'pf-dirty', 'data-role': 'pfDirty', text: 'Có thay đổi chưa lưu' }))
  }
  root.addEventListener('change', function (ev) {
    var el = ev.target
    if (el && el.getAttribute && el.getAttribute('data-change') === 'parServer') {
      S.parServer = el.value
      if (S.tg) S.tg.server = el.value
      if (el.getAttribute('data-k') === 'pf') { if (S.pf) { S.pf.d = null } render(); pfReload() } else { S.vs = null; render(); vsReload() }
      return
    }
    if (el && el.getAttribute && el.getAttribute('data-pf-logo')) {
      var f = el.files && el.files[0]
      if (!f) return
      if (f.size > 300 * 1024) { toast('Logo tối đa 300 KB', true); el.value = ''; return }
      var r = new FileReader()
      r.onload = function () { S.pf.logo = String(r.result); render() }
      r.readAsDataURL(f)
      return
    }
    if (!pfCapture(el)) return
    var k = el.getAttribute('data-pf')
    // Đổi ngôn ngữ: ô chữ nào còn đúng chữ mặc định của ngôn ngữ cũ thì đổi theo (giống bản cài).
    if (k === 'lang' && S.pf.d.defaults) {
      var c = S.pf.d.cfg
      var from = S.pf.d.defaults[pfv('__lang_prev', c.lang)]
      var to = S.pf.d.defaults[el.value]
      S.pf.draft.__lang_prev = el.value
      var n = 0
      PF_TEXT_KEYS.forEach(function (tk) { if (from && to && String(pfv(tk, c[tk])) === String(from[tk])) { S.pf.draft[tk] = to[tk]; n++ } })
      if (n) toast('Đã đổi ' + n + ' ô chữ mặc định sang ' + (el.value === 'en' ? 'tiếng Anh' : 'tiếng Việt') + '. Bấm Lưu để dùng.')
    }
    // Ô làm đổi bố cục (bật/tắt, kiểu ngưỡng, challenge, nhóm): vẽ lại ngay.
    if (el.type === 'checkbox' || el.tagName === 'SELECT') render()
  })
  function pfCollect() {
    var d = S.pf.draft
    var c = S.pf.d.cfg
    var b = {}
    var simple = ['login', 'enabled', 'every_h', 'skip_loss', 'goal_on', 'window_h', 'goal_mode', 'goal_pct', 'goal_amount', 'lang', 'theme', 'max_rows', 'show_pips', 'show_pct', 'title', 'badge', 'footer_lead', 'footer_btn', 'disclaimer', 'caption', 'pips']
    simple.forEach(function (k) { if (Object.prototype.hasOwnProperty.call(d, k)) b[k] = typeof d[k] === 'string' ? parNfc(d[k]) : d[k] })
    if ('login' in b && b.login === '') b.login = null
    if ('every_h' in b) b.every_h = Number(b.every_h)
    if ('max_rows' in b) b.max_rows = Number(b.max_rows)
    if (Object.prototype.hasOwnProperty.call(d, '__chats')) b.chats = d.__chats
    var groups = {}
    Object.keys(d).forEach(function (k) { if (k.indexOf('g:') === 0) groups[k.slice(2)] = d[k] })
    if (Object.keys(groups).length) b.groups = groups
    var ch = {}
    ;[['ch_on', 'on'], ['ch_name', 'name'], ['ch_start', 'start'], ['ch_days', 'days'], ['ch_base', 'base']].forEach(function (p) { if (Object.prototype.hasOwnProperty.call(d, p[0])) ch[p[1]] = d[p[0]] })
    if (Object.keys(ch).length) {
      if ('base' in ch && ch.base === '') ch.base = null
      // Bật challenge: gửi kèm các ô đang hiện để server kiểm đủ (ngày bắt đầu bắt buộc).
      if (ch.on && !('start' in ch)) ch.start = c.challenge.start
      b.challenge = ch
    }
    if (S.pf.logo !== undefined) b.logo = S.pf.logo
    return b
  }
  function pfSave(quiet) {
    var b = pfCollect()
    if (Object.keys(b).length === 0) { if (!quiet) toast('Bạn chưa đổi ô nào', true); return Promise.resolve(true) }
    return api('PATCH', pfPath(), b).then(function (r) {
      S.pf.d = r
      S.pf.draft = {}
      S.pf.logo = undefined
      if (!quiet) toast(r.changed === false ? 'Không có gì thay đổi' : 'Đã lưu. VPS nhận trong vài giây khi đang online.')
      pfStatus()
      render()
      return true
    }).catch(function (e) { fail(e); return false })
  }
  forms.pfSave = function () { pfSave(false) }
  acts.pfUndo = function () { S.pf.draft = {}; S.pf.logo = undefined; render() }
  acts.pfLogoClear = function () { S.pf.logo = null; render() }
  acts.pfTok = function (t) {
    var ta = root.querySelector('textarea[data-pf="caption"]')
    if (!ta) return
    var v = t.getAttribute('data-v')
    var a = ta.selectionStart === null || ta.selectionStart === undefined ? ta.value.length : ta.selectionStart
    var e = ta.selectionEnd === null || ta.selectionEnd === undefined ? a : ta.selectionEnd
    ta.value = ta.value.slice(0, a) + v + ta.value.slice(e)
    ta.focus()
    try { ta.setSelectionRange(a + v.length, a + v.length) } catch (x) { /* trình duyệt cũ */ }
    S.pf.draft.caption = ta.value
    pfDirtyTag()
  }
  acts.pfPreview = function (t) {
    var kind = t.getAttribute('data-kind')
    var go = function () {
      S.pf.prevBusy = true
      render()
      var first = (S.pf.d.cfg.chats || [])[0] || null
      return apiRaw('POST', pfPath('/preview'), { kind: kind, chat: first }).then(function (r) {
        S.pf.prevBusy = false
        var src = r.png ? 'data:image/png;base64,' + r.png : 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(r.svg || '')
        var note = r.source === 'vps'
          ? (r.demo ? 'Ảnh do VPS vẽ. Tài khoản mốc chưa có lệnh nào đóng trong kỳ nên dùng số liệu mẫu.' : 'Ảnh do VPS vẽ bằng lệnh thật của tài khoản mốc, đúng như ảnh sẽ gửi (chưa gửi gì).')
          : 'Ảnh vẽ ngay trên trình duyệt bằng số liệu mẫu vì ' + (r.why || 'VPS không trả lời.') + ' Phông chữ có thể khác ảnh thật một chút.'
        S.pf.prev = { src: src, source: r.source, note: note }
        render()
      }).catch(function (e) { S.pf.prevBusy = false; fail(e); render() })
    }
    if (pfDirty()) pfSave(true).then(function (ok) { if (ok) go() })
    else go()
  }
  acts.pfSend = function (t) {
    if (pfDirty()) { toast('Có thay đổi chưa lưu: bấm Lưu trước khi gửi', true); return }
    var c = S.pf.d.cfg
    parAsk('Gửi ảnh tổng kết ' + (c.every_h || 24) + ' giờ qua vào các nhóm đã chọn ngay bây giờ? VPS vẽ và gửi ảnh.', function () {
      return api('POST', pfPath('/send'), { kind: 'period' }).then(function (r) {
        var lines = (r.sent || []).map(function (it) { var x = it.results[0] || {}; return x.chat + ': ' + (x.ok ? 'đã gửi (' + it.count + ' lệnh, ' + it.total + ')' : 'lỗi ' + x.error) })
        if (r.skipped && r.skipped.length) lines.push(r.skipped.join(', ') + ': không có lệnh khớp cài đặt, không gửi')
        if (r.off && r.off.length) lines.push(r.off.join(', ') + ': nhóm tắt loại ảnh này, không gửi')
        toast(lines.join(' · ') || 'Không có nhóm nào để gửi.', !(r.sent || []).every(function (it) { return it.results.every(function (x) { return x.ok }) }))
        pfStatus()
      }).catch(fail)
    }, { ok: 'Gửi ngay' })
  }
  // Nhớ mục nào đang mở khi vẽ lại.
  root.addEventListener('toggle', function (ev) {
    var el = ev.target
    var k = el && el.getAttribute ? el.getAttribute('data-pf-sec') : null
    if (k && S.pf) S.pf.open[k] = el.open
  }, true)

  // ======================= Cài đặt VPS =======================
  function vsLoad() {
    return parServers().then(function () {
      if (!S.parServer) { S.vs = { d: null }; return }
      // 0.2.4: danh sách tài khoản (tab Bật/tắt EA) để bộ chọn gợi ý tài khoản đã kết nối; lỗi thì bỏ qua, chỉ thiếu gợi ý.
      if (!S.ea) loadEa().then(function () { if (window.oceanPick) window.oceanPick.refresh(true) }).catch(function () {})
      return api('GET', '/api/vset/' + S.parServer).then(function (d) { S.vs = { d: d, server: S.parServer } })
    })
  }
  function vsAgo(sec) { return sec < 60 ? sec + ' giây trước' : sec < 3600 ? Math.round(sec / 60) + ' phút trước' : Math.round(sec / 3600) + ' giờ trước' }
  function vsCandles(d) {
    var c = vsc()
    var s = d.settings || {}
    var box = h('div', { class: 'card vs-ct' })
    add(box, h('p', { class: 'muted', text: 'Ảnh chart kèm tin Entry chỉ gửi khi nến tới đúng giờ Entry, liền mạch và giá khớp. Mỗi terminal: bật/tắt Lấy nến, chọn Vai trò: Tự động (mặc định: ưu tiên terminal có nến khung thật, ví dụ MT5 có M3, rồi MT4 gộp từ M1), Vẽ ảnh, hoặc Kiểm chéo (tối đa 2: ảnh chỉ gửi khi nến khớp). EA cũ không gửi nến không bao giờ được dùng. Bấm Lưu để VPS nhận (vài giây). Mỗi nhóm đổi riêng được trong Kiểu ảnh ở tab Telegram/Zalo.' }))
    var t = c.terms
    if (!t && !c.loading) { c.loading = true; setTimeout(function () { acts.vsTerms() }, 0) }
    var L = t && !t.err ? t.last : null
    if (L) add(box, h('div', { class: 'note', text: 'Ảnh gần nhất (tín hiệu #' + L.signal + '): nến của tài khoản ' + (L.login || L.tid) + ' · ' + (L.srcMin === L.tfMin ? 'nến M' + L.tfMin + ' của chính terminal' : 'gộp M' + L.tfMin + ' từ nến M' + L.srcMin) }))
    var main = t && !t.err ? t.main : (s.chartMain || '')
    var check = t && !t.err ? t.check : (s.chartCheck || [])
    var off = t && !t.err ? (t.off || []) : (s.chartOff || [])
    if (!t) add(box, h('p', { class: 'muted fx-skel', text: 'Đang tải danh sách terminal từ VPS…' }))
    else if (t.err) add(box, h('div', { class: 'warn', text: t.err + ' Vẫn sửa được bằng tay ở ba ô dưới.' }))
    else if (!t.terminals.length) add(box, h('p', { class: 'muted', text: 'Chưa có terminal nào nối qua Gateway của VPS này.' }))
    else {
      var nowS = Math.floor(Date.now() / 1000)
      add(box, h('div', { class: 'tbl-wrap' }, h('table', { class: 'ct-tbl' },
        h('thead', null, h('tr', null, ['Lấy nến', 'Vai trò', 'Tài khoản', 'Sàn', 'MT4/MT5', 'Bản EA', 'Kết nối'].map(function (x) { return h('th', { text: x }) }))),
        h('tbody', null, t.terminals.map(function (r) {
          var role = off.indexOf(r.login) >= 0 ? 'off' : r.login && r.login === main ? 'main' : check.indexOf(r.login) >= 0 ? 'check' : 'auto'
          var canUse = !!r.login && r.bars_cap
          var ea = (r.ea_ver ? 'OceanRelay ' + r.ea_ver : 'chưa rõ') + (!r.bars_cap ? ' · EA không gửi nến, không dùng' : !r.ea_current ? ' · nên biên dịch EA mới (MT4 0.11.0 / MT5 0.12.0)' : '')
          return h('tr', { 'data-ct-login': r.login || '' },
            h('td', null, h('label', { class: 'row', style: 'flex-direction:row;gap:6px' }, h('input', { type: 'checkbox', class: 'sw ct-use', checked: canUse && role !== 'off' ? true : null, disabled: canUse ? null : true, 'aria-label': 'Lấy nến từ tài khoản ' + (r.login || r.tid) }))),
            h('td', null, h('select', { class: 'ct-role', 'aria-label': 'Vai trò của tài khoản ' + (r.login || r.tid), disabled: canUse && role !== 'off' ? null : true }, [['auto', 'Tự động'], ['main', 'Vẽ ảnh'], ['check', 'Kiểm chéo']].map(function (o) { return h('option', { value: o[0], text: o[1], selected: o[0] === (role === 'off' ? 'auto' : role) ? true : null }) }))),
            h('td', { text: r.login || '?' }), h('td', { text: r.server || '' }), h('td', { text: r.platform || '?' }),
            h('td', { class: !r.bars_cap ? 'bad' : !r.ea_current ? 'warn' : 'ok', text: ea }),
            h('td', { class: r.online ? 'ok' : 'bad', text: r.online ? 'Đang nối' : 'Mất kết nối · ' + vsAgo(Math.max(0, nowS - (r.last_seen || 0))) }))
        })))))
    }
    // Ba ô nhập tay (cũng là nơi bảng ghi khi bấm Lưu): dùng được cả khi VPS tạm không trả lời.
    add(box, h('form', { class: 'vs-f', 'data-form': 'vsCt' },
      h('label', { text: 'Tài khoản Vẽ ảnh (trống = Tự động)' }, h('input', { name: 'chartMain', class: 'num', value: main, inputmode: 'numeric', maxlength: 12, spellcheck: 'false' })),
      h('label', { text: 'Tài khoản Kiểm chéo (tối đa 2, cách nhau dấu phẩy)' }, h('input', { name: 'chartCheck', value: check.join(', '), maxlength: 40, spellcheck: 'false' })),
      h('label', { text: 'Tài khoản tắt Lấy nến (cách nhau dấu phẩy)' }, h('input', { name: 'chartOff', value: off.join(', '), maxlength: 700, spellcheck: 'false' })),
      h('div', { class: 'row' }, h('button', { class: 'pri', type: 'submit', text: 'Lưu' }), h('button', { type: 'button', 'data-act': 'vsTerms', text: 'Tải lại' }))))
    add(box, h('div', { class: 'row' },
      h('input', { id: 'vsCtSym', value: c.sym || 'XAUUSD', maxlength: 32, spellcheck: 'false', 'aria-label': 'Symbol để kiểm tra', style: 'max-width:9rem' }),
      h('select', { id: 'vsCtTf', 'aria-label': 'Khung nến để kiểm tra' }, ['M1', 'M3', 'M5', 'M15', 'M30', 'H1'].map(function (x) { return h('option', { value: x, text: x, selected: x === (c.tf || 'M3') ? true : null }) })),
      h('button', { type: 'button', class: 'pri', 'data-act': 'vsCheck', text: 'Kiểm tra nến' })))
    var k = c.check
    if (k && k.busy) add(box, h('p', { class: 'muted fx-skel', text: 'Đang xin nến của các terminal (chờ vài giây)…' }))
    else if (k && k.err) add(box, h('div', { class: 'warn', text: k.err }))
    else if (k && k.r) {
      var x = k.r
      var by = x.drawn_by
      add(box, h('div', { class: x.ok ? 'note' : 'warn', text: (x.ok ? 'Đạt: ' : 'Chưa đạt: ') + x.symbol + ' ' + x.tf + (by ? ' · ảnh sẽ vẽ bằng nến tài khoản ' + by.login + (by.native ? ' (nến ' + x.tf + ' của chính terminal)' : ' (gộp từ M' + by.src_tf + ')') : ' · không terminal nào dùng được') + (x.ok ? '' : ' · với cài đặt hiện tại ảnh chart sẽ bị bỏ') }))
      if (x.missing && x.missing.length) add(box, h('div', { class: 'warn', text: 'Tài khoản đã chọn nhưng không trả nến: ' + x.missing.join(', ') }))
      var roleTxt = { main: 'Vẽ ảnh', check: 'Kiểm chéo', auto: 'Vẽ ảnh (tự động)', off: 'Tắt lấy nến' }
      if (x.terminals.length) add(box, h('div', { class: 'tbl-wrap' }, h('table', { class: 'ct-tbl' },
        h('thead', null, h('tr', null, ['Tài khoản', 'Vai trò', 'Kết quả', 'Nến', 'Nến cuối', 'Giá đóng', 'Bản EA', 'Chi tiết'].map(function (y) { return h('th', { text: y }) }))),
        h('tbody', null, x.terminals.map(function (r) {
          return h('tr', null, h('td', { text: r.login || r.tid }), h('td', { text: roleTxt[r.role] || '—' }), h('td', { class: r.ok ? 'ok' : 'bad', text: r.reason_text }),
            h('td', { text: r.bars ? (r.native ? x.tf + ' của terminal' : 'gộp từ M' + r.src_tf) + ' · ' + r.bars + ' nến' : '' }), h('td', { text: r.last_time }),
            h('td', { text: r.last_close === null ? '' : String(r.last_close) }), h('td', { class: r.ea_current ? '' : 'warn', text: (r.ea_ver || '?') + (r.platform ? ' ' + r.platform : '') }), h('td', { text: r.detail || '' }))
        })))))
      else add(box, h('p', { class: 'muted', text: 'Không terminal nào trả nến trong thời gian chờ.' }))
      ;(x.cross || []).forEach(function (q) { add(box, h('div', { class: q.ok ? 'note' : 'warn', text: 'So ' + q.a + ' với ' + q.b + ': ' + q.detail })) })
    }
    return box
  }
  function vsc() { if (!S.vsc || S.vsc.server !== S.parServer) S.vsc = { server: S.parServer }; return S.vsc }
  // Bảng → ba ô: Tắt lấy nến / Vẽ ảnh / Kiểm chéo (đổi trong bảng thì ô nhập tay đổi theo, bấm Lưu mới gửi).
  root.addEventListener('change', function (ev) {
    var el = ev.target
    if (!el || !el.classList || (!el.classList.contains('ct-use') && !el.classList.contains('ct-role'))) return
    var tbl = el.closest('table')
    var f = root.querySelector('form[data-form="vsCt"]')
    if (!tbl || !f) return
    if (el.classList.contains('ct-role') && el.value === 'main') tbl.querySelectorAll('select.ct-role').forEach(function (x) { if (x !== el && x.value === 'main') x.value = 'auto' })
    var main = ''
    var check = []
    var off = []
    tbl.querySelectorAll('tr[data-ct-login]').forEach(function (tr) {
      var login = tr.getAttribute('data-ct-login')
      var use = tr.querySelector('input.ct-use')
      var sel = tr.querySelector('select.ct-role')
      if (!login || use.disabled) return
      sel.disabled = !use.checked
      if (!use.checked) { off.push(login); return }
      if (sel.value === 'main') main = login
      if (sel.value === 'check') check.push(login)
    })
    if (check.length > 2) { el.value = 'auto'; toast('Chọn tối đa 2 terminal Kiểm chéo', true); check = check.filter(function (x) { return x !== el.closest('tr').getAttribute('data-ct-login') }) }
    f.elements.namedItem('chartMain').value = main
    f.elements.namedItem('chartCheck').value = check.join(', ')
    f.elements.namedItem('chartOff').value = off.join(', ')
  })
  forms.vsCt = function (f) {
    var b = {}
    var list = function (v) { var a = v.split(/[\s,;]+/).filter(Boolean); return a.length ? a : null }
    b.chartMain = f.elements.namedItem('chartMain').value.trim()
    b.chartCheck = list(f.elements.namedItem('chartCheck').value)
    b.chartOff = list(f.elements.namedItem('chartOff').value)
    call('PATCH', '/api/vset/' + S.parServer, b).then(function (r) {
      if (!r) return
      S.vs = { d: r, server: S.parServer }
      toast(r.changed === false ? 'Không có gì thay đổi' : 'Đã lưu. VPS nhận trong vài giây khi đang online.')
      setTimeout(function () { acts.vsTerms() }, 4000)
      render()
    })
  }
  acts.vsTerms = function () {
    var c = vsc()
    c.loading = true
    api('POST', '/api/chart/' + S.parServer + '/terminals', {}).then(function (r) {
      c.terms = r.ok ? r.data : { err: 'Không lấy được danh sách terminal: ' + (r.why || 'VPS không trả lời') + '.' }
      render()
    }).catch(function (e) { c.terms = { err: 'Không lấy được danh sách terminal: ' + (e.message || 'lỗi') + '.' }; render() })
  }
  acts.vsCheck = function () {
    var c = vsc()
    var se = document.getElementById('vsCtSym')
    var te = document.getElementById('vsCtTf')
    c.sym = se ? se.value.trim() : 'XAUUSD'
    c.tf = te ? te.value : 'M3'
    c.check = { busy: true }
    render()
    api('POST', '/api/chart/' + S.parServer + '/check', { symbol: c.sym, tf: c.tf }).then(function (r) {
      c.check = r.ok ? { r: r.data } : { err: 'Không kiểm được: ' + (r.why || 'VPS không trả lời') }
      render()
    }).catch(function (e) { c.check = { err: e.message || 'Có lỗi' }; render() })
  }
  function vsReload() { return vsLoad().then(render).catch(fail) }
  function vsMapText(m) { return m ? Object.keys(m).map(function (k) { return k + '=' + m[k] }).join(', ') : '' }
  function vsView() {
    var out = h('div', null)
    if (!S.tg || !S.tg.list) { add(out, h('p', { class: 'muted fx-skel', text: 'Đang tải…' })); return out }
    add(out, h('div', { class: 'note', text: 'Các cài đặt chung của bản cài trên VPS (mục 2 và mục Nâng cao trong trang Cài đặt của VPS). Sửa ở đây thì VPS nhận khi đồng bộ (vài giây nếu VPS online), áp ngay không cần chạy lại; sửa trên VPS thì trang này cũng thấy. Ô để trống = dùng mặc định của bộ cài.' }))
    if (S.tg.list.servers.length === 0) { add(out, h('div', { class: 'card', text: 'Chưa có VPS nào bạn quản lý. Tạo VPS ở tab Kết nối trước.' })); return out }
    add(out, parServerPick('vs'))
    var d = S.vs && S.vs.d
    if (!d) { add(out, h('p', { class: 'muted fx-skel', text: 'Đang tải…' })); return out }
    add(out, parSyncLine(d))
    if (!d.known) add(out, h('div', { class: 'warn', text: 'VPS này chưa gửi cài đặt chung lên Worker (bản cài cũ hơn 0.1.7, hoặc VPS chưa liên lạc). Bạn vẫn đặt được; VPS bản mới nhận khi kết nối.' }))
    var s = d.settings
    var e = d.eff
    var now = function (t) { return e ? h('span', { class: 'vs-now', text: 'VPS đang dùng: ' + t }) : null }
    add(out, h('form', { class: 'card vs-f', 'data-form': 'vsSave' },
      // 0.2.4 (filter-ui): ba ô đầu là bộ chọn bấm-chọn (ui/pick.js) đặt trong khối div (không phải label, để bấm chữ tiêu đề
      // không bấm nhầm chip đầu tiên). Ô chữ gốc vẫn nằm trong form, giữ giá trị và cách gửi như cũ (so với defaultValue).
      h('div', { class: 'vs-fld' }, h('div', { class: 'vs-lb', id: 'vsAccL', text: 'Tài khoản MT5 được nhận tín hiệu' }),
        h('input', { name: 'accounts', 'aria-labelledby': 'vsAccL', value: (s.accounts || []).join(', '), maxlength: 800, spellcheck: 'false', 'data-pick': 'accounts', 'data-pick-label': 'Tài khoản MT5 được nhận tín hiệu', placeholder: 'ví dụ: 900001, 900002 (trống = mọi tài khoản trên VPS)' }),
        now(e && e.accounts.length ? e.accounts.join(', ') : 'mọi tài khoản')),
      h('div', { class: 'vs-fld' }, h('div', { class: 'vs-lb', id: 'vsMapL', text: 'Đổi tên symbol cho khớp sàn (TradingView → tên ở sàn)' }),
        h('input', { name: 'symbolMap', 'aria-labelledby': 'vsMapL', value: vsMapText(s.symbolMap), maxlength: 2000, spellcheck: 'false', 'data-pick': 'symmap', placeholder: 'ví dụ: XAUUSD=GOLD, EURUSD=EURUSDm (trống = giữ nguyên tên)' }),
        now(e && e.symbolMap && Object.keys(e.symbolMap).length ? vsMapText(e.symbolMap) : 'giữ nguyên tên')),
      h('div', { class: 'vs-fld' }, h('div', { class: 'vs-lb', id: 'vsTfsL', text: 'Khung giờ chung cho cả VPS (lọc theo từng tài khoản: tab Bật/tắt EA > Tuỳ chỉnh input)' }),
        h('input', { name: 'tfs', 'aria-labelledby': 'vsTfsL', value: s.tfs ? (s.tfs.length ? s.tfs.join(', ') : 'ALL') : '', maxlength: 200, spellcheck: 'false', 'data-pick': 'tfs', 'data-pick-sep': ', ', 'data-pick-label': 'Khung giờ chung cho cả VPS', placeholder: 'ví dụ M3, M15; trống hoặc ALL = mọi khung giờ' }),
        // VPS 0.2.3+ báo [] khi chưa đặt; null chỉ còn ở VPS đời cũ (Gateway rơi về gateway.env).
        now(e ? (e.tfs === null ? 'mặc định của bộ cài (VPS bản cũ)' : e.tfs.length ? e.tfs.join(', ') : 'mọi khung giờ') : '')),
      h('label', { text: 'Tự xóa tín hiệu đã xong trên VPS sau (ngày, 0 = không tự xóa)' },
        h('input', { name: 'retentionDays', class: 'num', value: s.retentionDays === null || s.retentionDays === undefined ? '' : String(s.retentionDays), inputmode: 'numeric', maxlength: 4, placeholder: 'mặc định ' + d.default_retention, 'data-pick': 'presets', 'data-pick-opts': '1,3,7,30,0', 'data-pick-unit': 'ngày', 'data-pick-zero': 'Không tự xóa', 'data-pick-default': String(d.default_retention) }),
        now(e ? e.retentionDays + ' ngày' : '')),
      h('p', { class: 'muted', text: 'Lọc symbol theo từng tài khoản MT: đặt ở tab Bật/tắt EA (mỗi tài khoản một ô; Worker đặt cho tài khoản nào thì Worker thắng bản cài). Ngày tự xóa ở đây là của VPS; Worker tự xóa tín hiệu của mình theo ô ở tab Tín hiệu.' }),
      h('div', { class: 'row' }, h('button', { class: 'pri', type: 'submit', text: 'Lưu cài đặt VPS' }))))
    // Lọc tín hiệu trùng giá giữa các indicator (bản 0.2.3, src/shared/sig-dedup.ts): cùng ba khóa với mục Nâng cao trên VPS.
    add(out, h('h2', { id: 'vsDd', text: 'Lọc tín hiệu trùng giá giữa các indicator' }))
    var dd = d.default_dedup || { on: true, tol: 0, min: 15 }
    var ddOn = s.dedupOn === null || s.dedupOn === undefined ? dd.on : s.dedupOn
    var ed = e && e.dedup
    add(out, h('form', { class: 'card vs-f vs-dd', 'data-form': 'vsDedup' },
      h('label', { class: 'row', style: 'flex-direction:row' }, h('input', { type: 'checkbox', class: 'sw', name: 'dedupOn', 'data-v0': ddOn ? '1' : '0', checked: ddOn ? true : null }), 'Hủy tín hiệu vào lệnh đến sau khi trùng giá với tín hiệu đến trước'),
      h('label', { text: 'Entry lệch tối đa (theo giá, 0 = phải đúng bằng nhau)' },
        h('input', { name: 'dedupTol', class: 'num', value: s.dedupTol === null || s.dedupTol === undefined ? '' : String(s.dedupTol), inputmode: 'decimal', maxlength: 16, spellcheck: 'false', placeholder: 'mặc định ' + dd.tol, 'data-pick': 'presets', 'data-pick-opts': '0,0.1,0.5,1', 'data-pick-default': String(dd.tol) }),
        e ? h('span', { class: 'vs-now', text: ed ? 'VPS đang dùng: ' + (ed.on ? 'bật, lệch tối đa ' + ed.tol + ', trong ' + ed.min + ' phút' : 'tắt') : 'VPS chưa báo (bản cài cũ hơn 0.2.3 không lọc trùng giá)' }) : null),
      h('label', { text: 'Xét trùng trong khoảng (phút)' },
        h('input', { name: 'dedupMin', class: 'num', value: s.dedupMin === null || s.dedupMin === undefined ? '' : String(s.dedupMin), inputmode: 'numeric', maxlength: 4, placeholder: 'mặc định ' + dd.min, 'data-pick': 'presets', 'data-pick-opts': '5,10,15,30,60', 'data-pick-unit': 'phút', 'data-pick-default': String(dd.min) })),
      h('p', { class: 'muted', text: 'Hai indicator (hoặc một indicator chạy ở hai khung) bắn tín hiệu cùng symbol, cùng hướng, Entry trùng nhau trong khoảng thời gian này: chỉ tín hiệu đến trước được giao cho EA và gửi Telegram/Zalo. Tín hiệu đến sau và các tin TP/SL của nó bị hủy, vẫn xem được ở danh sách tín hiệu trên VPS với nhãn TRÙNG. Ví dụ XAUUSD: lệch 0.5 = Entry cách nhau tối đa 0.5 giá vẫn coi là trùng.' }),
      h('div', { class: 'row' }, h('button', { class: 'pri', type: 'submit', text: 'Lưu lọc trùng' }))))
    // Nến cho ảnh chart (bản 0.2.1): bảng terminal MT4/MT5 trên VPS (bật/tắt Lấy nến, vai trò) + nút Kiểm tra nến (VPS xin nến ngay, không gửi gì).
    add(out, h('h2', { id: 'vsCt', 'data-beta': true, title: 'Tính năng thử nghiệm (Beta): ảnh chart vị thế dựng từ nến EA gửi lên, kiểm chéo nến giữa các terminal.', text: 'Nến cho ảnh chart: terminal lấy nến' }))
    add(out, vsCandles(d))
    // Cập nhật phần mềm (bản 0.1.8): chu kỳ tự kiểm bản mới + tự cài sửa được từ đây; nút Cập nhật ngay vẫn ở trên VPS.
    add(out, h('h2', { text: 'Cập nhật phần mềm của VPS' }))
    var u = e && e.upd
    var hrs = s.updHours === null || s.updHours === undefined ? 6 : s.updHours
    var hOpts = [[0, 'Tắt (chỉ kiểm khi bấm nút trên VPS)'], [1, 'Mỗi 1 giờ'], [3, 'Mỗi 3 giờ'], [6, 'Mỗi 6 giờ (mặc định)'], [12, 'Mỗi 12 giờ'], [24, 'Mỗi ngày'], [168, 'Mỗi tuần']]
    if (hOpts.every(function (o) { return o[0] !== hrs })) hOpts.push([hrs, 'Mỗi ' + hrs + ' giờ'])
    var when = function (t) { if (!t) return 'chưa có'; var ms = t > 1e12 ? t : t * 1000; try { return new Date(ms).toLocaleString('vi-VN') } catch (x) { return String(t) } }
    add(out, h('form', { class: 'card vs-f vs-upd', 'data-form': 'vsUpd' },
      u ? h('ul', { class: 'vs-upd-st' },
        h('li', { text: 'VPS đang chạy bản ' + (u.current || '?') + (u.latest ? ' · bản mới nhất trên GitHub: ' + u.latest + (u.newer ? ' (có bản mới)' : ' (đã mới nhất)') : '') }),
        h('li', { class: 'muted', text: 'Lần kiểm gần nhất: ' + when(u.lastCheckAt) + (u.nextCheckAt ? ' · lần tới: ' + when(u.nextCheckAt) : '') }),
        u.canInstall ? null : h('li', { class: 'muted', text: 'VPS này không tự cài được: ' + (u.reason || 'không rõ lý do') })) : h('p', { class: 'muted', text: 'VPS chưa gửi trạng thái cập nhật (bản cài cũ hơn 0.1.8). Cài đặt dưới đây VPS nhận khi lên 0.1.8.' }),
      h('label', { text: 'Tự kiểm tra bản mới trên GitHub' },
        h('select', { name: 'updHours', 'data-v0': String(hrs) }, hOpts.map(function (o) { return h('option', { value: String(o[0]), selected: o[0] === hrs ? true : null, text: o[1] }) }))),
      h('label', { class: 'row', style: 'flex-direction:row' }, h('input', { type: 'checkbox', class: 'sw', name: 'updAuto', 'data-v0': s.updAuto === false ? '0' : '1', checked: s.updAuto === false ? null : true }), 'Tự cài khi có bản mới'),
      h('p', { class: 'muted', text: 'Bộ cài chỉ tải từ trang phát hành GitHub của dự án và phải khớp SHA-256. VPS cài lúc không có tín hiệu trong 1 phút, giữ nguyên cài đặt và dữ liệu, bản mới lỗi thì tự quay lại bản cũ. Muốn cài ngay thì bấm Cập nhật ngay ở trang Cài đặt trên VPS.' }),
      h('div', { class: 'row' }, h('button', { class: 'pri', type: 'submit', text: 'Lưu cài đặt cập nhật' }))))
    add(out, h('h2', { text: 'Chỉ sửa được trên chính VPS' }))
    add(out, h('div', { class: 'card' }, h('table', { class: 'vs-only' }, h('tbody', null, [
      ['Mã kết nối', 'Đổi sai từ xa là VPS mất liên lạc với Worker. Lấy mã ở tab Kết nối, dán ở trang Cài đặt của VPS.'],
      ['Cổng Gateway', 'Cổng nội bộ giữa EA trong MT5 và VPS; đổi xong phải sửa InpGateway trong MT5 ngay trên VPS.'],
      ['Cập nhật ngay / Kiểm tra ngay', 'Cài bản mới phải chạy tại VPS (tải, kiểm SHA-256, chạy lại dịch vụ). Chu kỳ tự kiểm và Tự cài thì sửa được ở trên.'],
      ['Việc trong MT5', 'Allow WebRequest, gắn EA, chuyển cổng cho MT4: làm trong MT5 trên VPS (trang Cài đặt của VPS có hướng dẫn).'],
      ['Xóa tín hiệu ngay', 'Nút xóa tín hiệu của VPS chỉ hiện khi mở trang từ chính VPS; Worker có nút riêng cho dữ liệu của Worker ở tab Tín hiệu.']
    ].map(function (r) { return h('tr', null, h('td', { text: r[0] }), h('td', { class: 'muted', text: r[1] })) })))))
    return out
  }
  forms.vsUpd = function (f) {
    var b = {}
    var hs = f.elements.namedItem('updHours')
    var au = f.elements.namedItem('updAuto')
    if (hs && hs.value !== hs.getAttribute('data-v0')) b.updHours = Number(hs.value)
    if (au && (au.checked ? '1' : '0') !== au.getAttribute('data-v0')) b.updAuto = au.checked
    if (Object.keys(b).length === 0) { toast('Bạn chưa đổi ô nào', true); return }
    call('PATCH', '/api/vset/' + S.parServer, b).then(function (r) { if (r) { S.vs = { d: r, server: S.parServer }; toast(r.changed === false ? 'Không có gì thay đổi' : 'Đã lưu. VPS nhận trong vài giây khi đang online.'); render() } })
  }
  forms.vsDedup = function (f) {
    var b = {}
    var on = f.elements.namedItem('dedupOn')
    if (on && (on.checked ? '1' : '0') !== on.getAttribute('data-v0')) b.dedupOn = on.checked
    ;['dedupTol', 'dedupMin'].forEach(function (k) { var e = f.elements.namedItem(k); if (e && e.value.trim() !== e.defaultValue.trim()) b[k] = e.value.trim() })
    if (Object.keys(b).length === 0) { toast('Bạn chưa đổi ô nào', true); return }
    call('PATCH', '/api/vset/' + S.parServer, b).then(function (r) { if (r) { S.vs = { d: r, server: S.parServer }; toast(r.changed === false ? 'Không có gì thay đổi' : 'Đã lưu. VPS nhận trong vài giây khi đang online.'); render() } })
  }
  forms.vsSave = function (f) {
    // Chỉ gửi ô đã đổi so với lúc trang hiện (ô khác giữ mốc sửa cũ, nên sửa cùng lúc trên VPS ô khác không bị đè).
    var b = {}
    ;['accounts', 'symbolMap', 'tfs', 'retentionDays'].forEach(function (k) { var e = f.elements.namedItem(k); if (e && e.value.trim() !== e.defaultValue.trim()) b[k] = e.value.trim() })
    if (Object.keys(b).length === 0) { toast('Bạn chưa đổi ô nào', true); return }
    call('PATCH', '/api/vset/' + S.parServer, b).then(function (r) { if (r) { S.vs = { d: r, server: S.parServer }; toast(r.changed === false ? 'Không có gì thay đổi' : 'Đã lưu. VPS nhận trong vài giây khi đang online.'); render() } })
  }
`

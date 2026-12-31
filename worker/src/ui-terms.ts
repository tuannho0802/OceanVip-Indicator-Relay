/**
 * Tab "Terminal" của trang quản lý Worker (bản 0.2.4, terminal-health): bảng tình trạng từng terminal của VPS đang chọn (đang nối / mất
 * kết nối bao lâu, EA bản nào, lỗi đang gặp, cách sửa, bản cài đang tự sửa gì), nút Xóa terminal đã mất kết nối (VPS kiểm lại trước khi
 * xóa; terminal đang nối thì nút bị khóa kèm lý do), số ngày tự gỡ terminal im lặng. Tự tải lại mỗi 10 giây khi đang mở tab.
 * Đoạn JS chèn vào CLIENT_JS (ui.ts), dùng chung h(), add(), api(), toast(), fail(), ask(), render(), S, acts, root.
 * Route: /api/terms/:server (worker/src/terms.ts). LƯU Ý: nằm trong String.raw nên KHÔNG dùng dấu huyền và chuỗi "${" trong mã JS.
 */
export const TERMS_CSS = String.raw`
.th-sum{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin:0 0 12px}
@media (max-width:640px){.th-sum{grid-template-columns:repeat(2,minmax(0,1fr))}}
.th-tile{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:10px 12px;display:flex;flex-direction:column;gap:2px}
.th-tile b{font-size:22px;line-height:1.1}.th-tile span{font-size:12px;color:var(--text2)}
.th-tile.th-ok b{color:#22c55e}.th-tile.th-bad b{color:#f87171}.th-tile.th-warn b{color:#f59e0b}.th-tile.th-off b{color:#94a3b8}
.th-gw{display:flex;gap:8px;align-items:flex-start;border-radius:10px;padding:9px 12px;margin:0 0 10px;font-size:13px;border:1px solid var(--line)}
.th-gw.th-ok{background:rgba(34,197,94,.08);border-color:rgba(34,197,94,.35)}.th-gw.th-warn{background:rgba(245,158,11,.08);border-color:rgba(245,158,11,.4)}.th-gw.th-bad{background:rgba(248,113,113,.1);border-color:rgba(248,113,113,.45)}
.th-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,340px),1fr));gap:12px}
.th-card{background:var(--panel);border:1px solid var(--line);border-left:4px solid #22c55e;border-radius:12px;padding:12px 14px;display:flex;flex-direction:column;gap:8px;min-width:0}
.th-card.th-warn{border-left-color:#f59e0b}.th-card.th-bad{border-left-color:#f87171}.th-card.th-off{border-left-color:#94a3b8;background:var(--panel2)}
.th-head{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.th-head b{font-size:15px}
.th-dot{width:10px;height:10px;border-radius:50%;background:#94a3b8;flex:none}
.th-dot.th-ok{background:#22c55e;box-shadow:0 0 0 3px rgba(34,197,94,.18)}.th-dot.th-warn{background:#f59e0b}.th-dot.th-bad{background:#f87171}
.th-badge{font-size:11px;padding:1px 7px;border-radius:99px;border:1px solid var(--line2);color:var(--text2)}
.th-state{font-weight:600;font-size:13px}.th-state.th-ok{color:#22c55e}.th-state.th-warn{color:#d97706}.th-state.th-bad,.th-state.th-off{color:#ef4444}
.th-meta{display:grid;grid-template-columns:auto 1fr;gap:2px 10px;font-size:12px;color:var(--text2)}
.th-meta span:nth-child(odd){color:var(--muted)}
.th-iss{margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:6px}
.th-iss li{font-size:13px;border-radius:8px;padding:7px 9px;background:var(--panel2);border:1px solid var(--line2)}
.th-iss li.th-bad{border-color:rgba(248,113,113,.45)}.th-iss li.th-warn{border-color:rgba(245,158,11,.4)}
.th-iss small{display:block;color:var(--text2);margin-top:3px}
.th-del{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.th-del small{color:var(--muted);font-size:12px}
.th-set{display:flex;gap:8px;align-items:flex-end;flex-wrap:wrap}.th-set label{flex:0 0 auto}.th-set input{width:6rem}
.th-log{margin:4px 0 0;padding-left:18px;font-size:12px;color:var(--text2)}
`

export const TERMS_JS = String.raw`
  // ======================= Terminal (tình trạng, xóa terminal mất kết nối) =======================
  var TH_STATE = { ok: 'Đang chạy tốt', warn: 'Cần xem', bad: 'Có lỗi', off: 'Mất kết nối' }
  var thTimer = null
  function thC() { S.th = S.th || { d: null, busy: false }; return S.th }
  function thLoad() {
    return parServers().then(function () {
      var c = thC()
      if (!S.parServer) { c.d = null; return }
      if (c.server !== S.parServer) { c.server = S.parServer; c.d = null }
      return api('GET', '/api/terms/' + S.parServer).then(function (d) { c.d = d })
    })
  }
  function thReload() { return thLoad().then(render).catch(fail) }
  // Tự tải lại mỗi 10 giây khi đang mở tab (dừng khi rời tab; tab trình duyệt ẩn thì bỏ lượt đó).
  function thTick() {
    clearTimeout(thTimer)
    thTimer = setTimeout(function () {
      if (S.tab !== 'term') return
      if (document.hidden) { thTick(); return }
      thLoad().then(function () { if (S.tab === 'term') render() }).catch(function () {}).then(thTick)
    }, 10000)
  }
  function thAgo(s) { return s < 60 ? s + ' giây' : s < 3600 ? Math.floor(s / 60) + ' phút' : s < 86400 ? Math.floor(s / 3600) + ' giờ' : Math.floor(s / 86400) + ' ngày' }
  function thWhen(unix) { var d = new Date(unix * 1000); return d.toLocaleString('vi-VN', { hour12: false, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) }
  function thIssue(x) {
    var li = h('li', { class: 'th-' + x.level, 'data-code': x.code }, h('span', { text: x.text }))
    if (x.fix) add(li, h('small', { text: 'Cách sửa: ' + x.fix }))
    if (x.auto) add(li, h('small', { text: 'Tự sửa: ' + x.auto }))
    return li
  }
  function thCard(r) {
    var card = h('div', { class: 'th-card th-' + r.state, 'data-term': r.tid, 'data-fx-key': 'th-' + r.key })
    add(card, h('div', { class: 'th-head' },
      h('span', { class: 'th-dot th-' + (r.online ? r.state : 'off') }),
      h('b', { text: r.login ? '#' + r.login : r.tid }),
      r.platform ? h('span', { class: 'th-badge', text: r.platform }) : null,
      h('span', { class: 'th-badge', text: r.ea_ver ? 'EA ' + r.ea_ver : 'EA ?' }),
      r.drops24h ? h('span', { class: 'th-badge', title: 'Số lần rớt kết nối trong 24 giờ qua', text: 'rớt ' + r.drops24h + ' lần/24h' }) : null))
    add(card, h('div', { class: 'th-state th-' + r.state, text: r.title }))
    add(card, h('div', { class: 'th-meta' },
      h('span', { text: 'Sàn' }), h('span', { text: r.server || '?' }),
      h('span', { text: 'Ping cuối' }), h('span', { text: r.online ? 'vừa xong (' + thAgo(r.ago_sec) + ' trước)' : thWhen(r.last_seen) + ' · ' + thAgo(r.ago_sec) + ' trước' }),
      h('span', { text: 'Nối lần đầu' }), h('span', { text: thWhen(r.first_seen) }),
      r.login && r.tid !== r.login + '@' + (r.server || '') ? h('span', { text: 'Mã terminal' }) : null,
      r.login && r.tid !== r.login + '@' + (r.server || '') ? h('span', { text: r.tid }) : null))
    if (r.issues.length) add(card, h('ul', { class: 'th-iss' }, r.issues.map(thIssue)))
    var del = h('div', { class: 'th-del' })
    add(del, h('button', { type: 'button', class: 'dng', 'data-act': 'thDelete', 'data-tid': r.tid, 'data-name': r.login ? '#' + r.login : r.tid, disabled: r.can_delete ? null : true, title: r.can_delete ? 'Xóa terminal này khỏi danh sách' : r.delete_why, text: 'Xóa terminal' }))
    if (!r.can_delete) add(del, h('small', { text: r.delete_why }))
    add(card, del)
    return card
  }
  function thView() {
    var out = h('div', null)
    if (!S.tg || !S.tg.list) { add(out, h('p', { class: 'muted fx-skel', text: 'Đang tải…' })); return out }
    add(out, h('div', { class: 'note', text: 'Tình trạng từng terminal (EA trong MT4/MT5) nối qua Gateway của VPS: đang nối hay mất kết nối từ bao giờ, EA bản nào, lỗi đang gặp và cách sửa. Terminal không dùng nữa: đợi nó mất kết nối rồi bấm Xóa terminal (EA nối lại thì tự hiện lại). Trang tự cập nhật mỗi 10 giây.' }))
    if (S.tg.list.servers.length === 0) { add(out, h('div', { class: 'card', text: 'Chưa có VPS nào bạn quản lý. Tạo VPS ở tab Kết nối trước.' })); return out }
    var l = S.tg.list
    add(out, h('div', { class: 'card row' }, h('label', { text: 'VPS' }, h('select', { 'data-change': 'thServer' }, l.servers.map(function (s) {
      return h('option', { value: s.id, text: s.name + (s.owner_name ? ' · ' + s.owner_name : ''), selected: s.id === S.parServer ? true : null })
    }))), h('button', { type: 'button', 'data-act': 'thReload', text: 'Tải lại' })))
    var c = thC()
    var d = c.d
    if (!d) { add(out, h('p', { class: 'muted fx-skel', text: 'Đang hỏi VPS…' })); return out }
    if (!d.ok) { add(out, h('div', { class: 'warn', text: 'Không lấy được tình trạng terminal: ' + (d.why || 'VPS không trả lời') }), h('p', { class: 'muted', text: 'Bảng cần VPS đang online (bản cài 0.2.4 trở lên).' })); return out }
    var b = d.board
    if (!d.live) add(out, h('div', { class: 'warn', 'data-role': 'thStale', text: 'VPS không trả lời (' + (d.why || '') + '). Bảng dưới là lần chụp lúc ' + thWhen(d.at) + '.' }))
    add(out, h('div', { class: 'th-sum' },
      h('div', { class: 'th-tile th-' + (b.total && b.online === b.total ? 'ok' : b.online ? 'warn' : 'bad') }, h('b', { text: b.online + '/' + b.total }), h('span', { text: 'đang kết nối' })),
      h('div', { class: 'th-tile th-' + (b.bad ? 'bad' : 'ok') }, h('b', { text: String(b.bad) }), h('span', { text: 'có lỗi' })),
      h('div', { class: 'th-tile th-' + (b.warn ? 'warn' : 'ok') }, h('b', { text: String(b.warn) }), h('span', { text: 'cần xem' })),
      h('div', { class: 'th-tile th-' + (b.offline ? 'off' : 'ok') }, h('b', { text: String(b.offline) }), h('span', { text: 'mất kết nối' }))))
    add(out, h('div', { class: 'th-gw th-' + b.gateway.state, 'data-role': 'thGw' }, h('b', { text: 'Gateway' }), h('span', { text: b.gateway.text })))
    ;(b.common || []).filter(function (x) { return x.code !== 'gateway_down' && x.code !== 'gateway_error' }).forEach(function (x) {
      add(out, h('ul', { class: 'th-iss', style: 'margin:0 0 10px' }, thIssue(x)))
    })
    if (!b.rows.length) add(out, h('div', { class: 'card', text: 'Chưa có terminal nào nối qua Gateway của VPS này.' }))
    else add(out, h('div', { class: 'th-grid' }, b.rows.map(thCard)))
    var set = h('form', { class: 'card th-set', 'data-form': 'thForget' },
      h('label', { text: 'Tự gỡ sau (ngày, 0 = tắt)' }, h('input', { name: 'forgetDays', class: 'num', inputmode: 'numeric', value: String(b.forgetDays), maxlength: 3 })),
      h('button', { class: 'pri', type: 'submit', text: 'Lưu' }),
      h('p', { class: 'muted', style: 'flex-basis:100%;margin:0', text: 'Terminal mất kết nối quá số ngày này thì bản cài tự gỡ khỏi danh sách (đỡ thấy 3/4 mãi). EA nối lại thì terminal tự hiện lại, cài đặt riêng của tài khoản vẫn giữ.' }))
    add(out, set)
    if (b.recent && b.recent.length) add(out, h('div', { class: 'card' }, h('b', { text: 'Đã xóa gần đây' }), h('ul', { class: 'th-log' }, b.recent.map(function (x) {
      return h('li', { text: thWhen(x.at) + ': ' + (x.login ? '#' + x.login : x.tid) + ' (' + (x.by === 'auto' ? 'tự gỡ' : x.by === 'worker' ? 'xóa ở trang Worker' : 'xóa ở bản cài') + ', đã im lặng ' + thAgo(x.silentSec) + ')' })
    }))))
    return out
  }
  acts.thReload = function () { thReload() }
  acts.thDelete = function (t) {
    var tid = t.getAttribute('data-tid')
    var name = t.getAttribute('data-name')
    ask('Xóa terminal ' + name + ' khỏi danh sách của VPS? Chỉ xóa được khi EA đã mất kết nối. EA nối lại thì terminal tự hiện lại; cài đặt riêng của tài khoản (bật/tắt từ xa, input, lọc) vẫn giữ.', t, function () {
      return api('POST', '/api/terms/' + S.parServer + '/delete', { tid: tid }).then(function (r) {
        var c = thC()
        if (r.board) c.d = { ok: true, live: true, at: r.at || Math.floor(Date.now() / 1000), board: r.board }
        if (!r.ok) { toast(r.why || 'Không xóa được', true); render(); return }
        toast('Đã xóa terminal ' + name + (r.login_gone ? '. Tài khoản cũng đã gỡ khỏi tab Bật/tắt EA.' : '.'))
        S.ea = null
        render()
      }).catch(fail)
    }, { ok: 'Xóa', danger: true })
  }
  forms.thForget = function (f) {
    var v = val(f, 'forgetDays').trim()
    api('PATCH', '/api/terms/' + S.parServer, { forgetDays: v === '' ? 7 : Number(v) }).then(function (r) {
      if (!r.ok) { toast(r.why || 'Không lưu được', true); return }
      thC().d = { ok: true, live: true, at: r.at, board: r.board }
      toast(r.forgetDays > 0 ? 'Đã lưu: tự gỡ terminal im lặng quá ' + r.forgetDays + ' ngày.' : 'Đã tắt tự gỡ terminal.')
      render()
    }).catch(fail)
  }
  root.addEventListener('change', function (ev) {
    var el = ev.target
    if (el && el.getAttribute && el.getAttribute('data-change') === 'thServer') {
      S.parServer = el.value
      if (S.tg) S.tg.server = el.value
      thC().d = null
      render()
      thReload()
    }
  })
`

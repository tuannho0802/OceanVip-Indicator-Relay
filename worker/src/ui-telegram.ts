/**
 * Tab "Telegram" của trang quản lý Worker: đoạn JS chèn vào bên trong CLIENT_JS (ui.ts), dùng chung h(), add(), api(), call(), toast(), fail(),
 * render(), S, acts, forms của trang. Được chèn SAU khi acts/forms đã khai báo.
 * LƯU Ý: nằm trong String.raw nên KHÔNG dùng dấu huyền (`) và chuỗi "${" trong mã JS.
 */
export const TG_JS = String.raw`
  // ---------- Telegram: bot + nhóm theo từng VPS (worker/src/telegram.ts) ----------
  var TG_TYPE = { 'private': 'chat riêng', group: 'nhóm', supergroup: 'supergroup', channel: 'kênh' }
  function tgLoad() {
    return api('GET', '/api/tg').then(function (l) {
      S.tg = S.tg || { edit: {} }
      S.tg.list = l
      var ids = l.servers.map(function (s) { return s.id })
      if (!S.tg.server || ids.indexOf(S.tg.server) < 0) S.tg.server = ids[0] || null
      if (!S.tg.server) { S.tg.d = null; return }
      return api('GET', '/api/tg/' + S.tg.server).then(function (d) { S.tg.d = d })
    })
  }
  function tgReload() { return tgLoad().then(render).catch(fail) }
  function tgPath(rest) { return '/api/tg/' + S.tg.server + rest }
  function tgCheckView(c) {
    if (!c) return null
    var cls = c.level === 'ok' ? 'note' : c.level === 'bad' ? 'err' : 'warn'
    return h('div', { class: cls, 'data-role': 'tgCheck' },
      h('b', { text: (c.ok ? 'Đạt: ' : c.level === 'bad' ? 'Chưa đạt: ' : 'Chưa chắc: ') + c.summary }),
      h('ul', null, (c.items || []).map(function (it) { return h('li', { text: (it.ok === true ? '✓ ' : it.ok === false ? '✕ ' : '! ') + it.text }) })),
      c.at ? h('div', { class: 'muted', text: 'Kiểm tra ' + ago(Math.max(0, Math.floor(Date.now() / 1000) - c.at)) }) : null)
  }
  function tgBotSelect(d, cur, attrs) {
    return h('select', attrs, [h('option', { value: '', text: '— Chưa gán bot —', selected: cur ? null : true })].concat(d.bots.map(function (b) {
      return h('option', { value: b.id, text: b.name + (b.username ? ' (@' + b.username + ')' : ''), selected: b.id === cur ? true : null })
    })))
  }
  function tgView() {
    var out = h('div', null)
    if (!S.tg || !S.tg.list) { add(out, h('p', { class: 'muted', text: 'Đang tải…' })); return out }
    var l = S.tg.list
    add(out, h('div', { class: 'note', text: 'Lưu token bot và chat ID một lần, đặt tên để dễ nhận ra, rồi chọn bot cho từng nhóm. Một bot dùng cho nhiều nhóm, mỗi nhóm chỉ một bot. Cấu hình theo từng VPS và tự đồng bộ với bản cài trên VPS đó: VPS đẩy tín hiệu chính, Worker đẩy thay khi VPS mất kết nối. Nút Kiểm tra chỉ đọc thông tin từ Telegram, không gửi tin nhắn nào.' }))
    if (!l.crypto) add(out, h('div', { class: 'err', text: 'Worker chưa có secret SYNC_KEY nên chưa lưu được token (token được mã hóa bằng khóa suy ra từ SYNC_KEY).' }))
    if (l.servers.length === 0) { add(out, h('div', { class: 'card', text: 'Chưa có VPS nào bạn quản lý. Tạo VPS ở tab Kết nối trước.' })); return out }
    add(out, h('div', { class: 'card row' },
      h('label', { text: 'VPS' }, h('select', { 'data-change': 'tgServer' }, l.servers.map(function (s) {
        return h('option', { value: s.id, text: s.name + (s.owner_name ? ' · ' + s.owner_name : '') + ' (' + s.bots + ' bot, ' + s.chats + ' nhóm)', selected: s.id === S.tg.server ? true : null })
      })))))
    var d = S.tg.d
    if (!d) return out
    add(out, d.sync.vps_synced
      ? h('p', { class: 'muted', 'data-role': 'tgSync', text: 'VPS đã nhận bản mới nhất.' })
      : h('div', { class: 'warn', 'data-role': 'tgSync', text: 'VPS chưa nhận bản mới nhất (VPS đang tắt hoặc mất kết nối). VPS tự cập nhật khi liên lạc lại với Worker; trong lúc đó Worker vẫn dùng bản này.' }))

    add(out, h('h2', { text: 'Bot' }))
    if (d.bots.length === 0) add(out, h('p', { class: 'muted', text: 'Chưa có bot nào. Tạo bot ở @BotFather (/newbot) rồi dán token vào ô bên dưới.' }))
    d.bots.forEach(function (b) {
      var card = h('div', { class: 'card', 'data-tg-bot': b.id },
        h('div', { class: 'row' },
          h('h3', { text: b.name }),
          h('span', { class: 'mono', text: (b.username ? '@' + b.username + ' · ' : '') + b.token_hint }),
          h('span', { class: 'muted grow', text: b.chats + ' nhóm' }),
          h('button', { 'data-act': 'tgCheckBot', 'data-id': b.id, text: 'Kiểm tra' }),
          h('button', { 'data-act': 'tgEdit', 'data-k': 'b' + b.id, text: 'Sửa' }),
          h('button', { class: 'dng', 'data-act': 'tgDelBot', 'data-id': b.id, 'data-name': b.name, 'data-n': b.chats, text: 'Xóa' })),
        b.token_ok ? null : h('div', { class: 'err', text: 'Không đọc được token đã lưu (SYNC_KEY của Worker đã đổi?). Bấm Sửa và nhập lại token.' }))
      if (S.tg.edit['b' + b.id]) {
        add(card, h('form', { class: 'row', 'data-form': 'tgEditBot', 'data-id': b.id },
          h('label', { text: 'Tên' }, h('input', { name: 'name', value: b.name, maxlength: 60, required: true })),
          h('label', { text: 'Token mới (để trống = giữ)' }, h('input', { name: 'token', type: 'password', autocomplete: 'new-password' })),
          h('button', { class: 'pri', type: 'submit', text: 'Lưu' }),
          h('button', { type: 'button', 'data-act': 'tgEdit', 'data-k': 'b' + b.id, text: 'Hủy' })))
      }
      add(card, tgCheckView(b.check))
      add(out, card)
    })
    add(out, h('form', { class: 'card row', 'data-form': 'tgAddBot' },
      h('label', { text: 'Tên bot' }, h('input', { name: 'name', maxlength: 60, placeholder: 'Bot tín hiệu VIP', required: true })),
      h('label', { text: 'Token (BotFather)' }, h('input', { name: 'token', type: 'password', autocomplete: 'new-password', placeholder: '123456789:AAE…', required: true })),
      h('button', { class: 'pri', type: 'submit', text: 'Lưu bot' })))

    add(out, h('h2', { text: 'Nhóm / kênh' }))
    if (d.chats.length === 0) add(out, h('p', { class: 'muted', text: 'Chưa có nhóm/kênh nào.' }))
    d.chats.forEach(function (c) {
      var card = h('div', { class: 'card', 'data-tg-chat': c.id },
        h('div', { class: 'row' },
          h('h3', { text: c.name }),
          h('span', { class: 'mono grow', text: c.chat_id + (c.chat_type ? ' · ' + (TG_TYPE[c.chat_type] || c.chat_type) : '') + (c.title && c.title !== c.name ? ' · ' + c.title : '') })),
        h('div', { class: 'row' },
          tgBotSelect(d, c.bot, { 'data-change': 'tgChatBot', 'data-id': c.id, 'aria-label': 'Bot của nhóm' }),
          h('label', { class: 'row', style: 'flex-direction:row' }, h('input', { type: 'checkbox', class: 'sw', 'data-change': 'tgChatFlag', 'data-k': 'enabled', 'data-id': c.id, checked: c.enabled ? true : null }), 'Nhận tín hiệu'),
          h('label', { class: 'row', style: 'flex-direction:row' }, h('input', { type: 'checkbox', class: 'sw', 'data-change': 'tgChatFlag', 'data-k': 'reply_prev', 'data-id': c.id, checked: c.reply_prev ? true : null }), 'Trả lời tin cũ'),
          h('span', { class: 'grow' }),
          h('button', { class: 'pri', 'data-act': 'tgCheckChat', 'data-id': c.id, disabled: c.bot ? null : true, text: 'Kiểm tra' }),
          h('button', { 'data-act': 'tgEdit', 'data-k': 'c' + c.id, text: 'Sửa' }),
          h('button', { class: 'dng', 'data-act': 'tgDelChat', 'data-id': c.id, 'data-name': c.name, text: 'Xóa' })),
        c.bot ? null : h('div', { class: 'warn', text: 'Chưa gán bot: nhóm này chưa nhận tín hiệu.' }))
      if (S.tg.edit['c' + c.id]) {
        add(card, h('form', { class: 'row', 'data-form': 'tgEditChat', 'data-id': c.id },
          h('label', { text: 'Tên' }, h('input', { name: 'name', value: c.name, maxlength: 60, required: true })),
          h('label', { text: 'Chat ID' }, h('input', { name: 'chat_id', value: c.chat_id, maxlength: 64, required: true })),
          h('button', { class: 'pri', type: 'submit', text: 'Lưu' }),
          h('button', { type: 'button', 'data-act': 'tgEdit', 'data-k': 'c' + c.id, text: 'Hủy' })))
      }
      add(card, tgCheckView(c.check))
      add(out, card)
    })
    add(out, h('form', { class: 'card row', 'data-form': 'tgAddChat' },
      h('label', { text: 'Tên nhóm' }, h('input', { name: 'name', maxlength: 60, placeholder: 'Nhóm VIP XAUUSD', required: true })),
      h('label', { text: 'Chat ID' }, h('input', { name: 'chat_id', maxlength: 64, placeholder: '-100… hoặc @tên_kênh', required: true })),
      h('label', { text: 'Bot' }, tgBotSelect(d, d.bots.length === 1 ? d.bots[0].id : null, { name: 'bot' })),
      h('label', { class: 'row', style: 'flex-direction:row' }, h('input', { type: 'checkbox', name: 'reply_prev', checked: true }), 'Trả lời tin cũ'),
      h('button', { class: 'pri', type: 'submit', text: 'Thêm nhóm' })))
    add(out, h('p', { class: 'muted', text: 'Chat ID: thêm bot vào nhóm trước (kênh: thêm bot làm quản trị, bật quyền Đăng bài). Mở nhóm trên web.telegram.org/a, chat ID là phần sau dấu # trên thanh địa chỉ (supergroup và kênh có dạng -100…). Kênh công khai có thể nhập @tên_kênh. Nhóm thường được nâng lên supergroup thì đổi chat ID: bấm Kiểm tra là tự cập nhật.' }))
    return out
  }
  function tgDone(msg) { return function (r) { if (r) { if (msg) toast(msg); return tgReload() } } }
  acts.tgEdit = function (t) { var k = t.getAttribute('data-k'); if (S.tg.edit[k]) delete S.tg.edit[k]; else S.tg.edit[k] = true; render() }
  acts.tgCheckBot = function (t) {
    t.disabled = true
    call('POST', tgPath('/bots/' + t.getAttribute('data-id') + '/check')).then(function (r) { if (r) toast(r.check.ok ? 'Token đúng' : r.check.summary, !r.check.ok); return tgReload() })
  }
  acts.tgCheckChat = function (t) {
    t.disabled = true
    t.textContent = 'Đang kiểm tra…'
    call('POST', tgPath('/chats/' + t.getAttribute('data-id') + '/check')).then(function (r) {
      if (r) toast(r.migrated ? 'Nhóm đã đổi chat ID, đã tự cập nhật' : r.check.ok ? 'Đạt: bot đã ở trong nhóm và đủ quyền' : r.check.summary, !r.check.ok)
      return tgReload()
    })
  }
  acts.tgDelBot = function (t) {
    var n = Number(t.getAttribute('data-n'))
    if (!window.confirm('Xóa bot “' + t.getAttribute('data-name') + '”? ' + (n > 0 ? n + ' nhóm đang dùng bot này sẽ về “chưa gán bot” và ngừng nhận tín hiệu.' : 'Token sẽ bị xóa.'))) return
    call('DELETE', tgPath('/bots/' + t.getAttribute('data-id')), null).then(tgDone('Đã xóa bot'))
  }
  acts.tgDelChat = function (t) {
    if (!window.confirm('Xóa nhóm “' + t.getAttribute('data-name') + '” khỏi danh sách? Bot vẫn ở trong nhóm trên Telegram, chỉ là không đẩy tín hiệu vào đó nữa.')) return
    call('DELETE', tgPath('/chats/' + t.getAttribute('data-id')), null).then(tgDone('Đã xóa nhóm khỏi danh sách'))
  }
  forms.tgAddBot = function (f) { call('POST', tgPath('/bots'), { name: val(f, 'name'), token: val(f, 'token') }).then(tgDone('Đã lưu bot. Bấm Kiểm tra để xem token đúng chưa')) }
  forms.tgEditBot = function (f) {
    var id = f.getAttribute('data-id')
    var body = { name: val(f, 'name') }
    if (val(f, 'token').trim()) body.token = val(f, 'token')
    call('PATCH', tgPath('/bots/' + id), body).then(function (r) { if (r) { delete S.tg.edit['b' + id]; toast('Đã lưu bot'); return tgReload() } })
  }
  forms.tgAddChat = function (f) {
    var rp = f.elements.namedItem('reply_prev')
    call('POST', tgPath('/chats'), { name: val(f, 'name'), chat_id: val(f, 'chat_id'), bot: val(f, 'bot') || null, reply_prev: rp ? rp.checked : true }).then(tgDone('Đã thêm nhóm. Bấm Kiểm tra để xem bot đã vào nhóm và đủ quyền chưa'))
  }
  forms.tgEditChat = function (f) {
    var id = f.getAttribute('data-id')
    call('PATCH', tgPath('/chats/' + id), { name: val(f, 'name'), chat_id: val(f, 'chat_id') }).then(function (r) { if (r) { delete S.tg.edit['c' + id]; toast('Đã lưu nhóm'); return tgReload() } })
  }
  root.addEventListener('change', function (ev) {
    var el = ev.target
    var k = el && el.getAttribute ? el.getAttribute('data-change') : null
    if (k === 'tgServer') { S.tg.server = el.value; S.tg.d = null; S.tg.edit = {}; render(); tgReload() }
    else if (k === 'tgChatBot') call('PATCH', tgPath('/chats/' + el.getAttribute('data-id')), { bot: el.value || null }).then(tgDone(el.value ? 'Đã gán bot. Bấm Kiểm tra để xem bot đã vào nhóm và đủ quyền chưa' : 'Đã bỏ gán bot'))
    else if (k === 'tgChatFlag') {
      var body = {}
      body[el.getAttribute('data-k')] = el.checked
      call('PATCH', tgPath('/chats/' + el.getAttribute('data-id')), body).then(tgDone('Đã lưu'))
    }
  })
`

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
    if (!S.tg || !S.tg.list) { add(out, h('p', { class: 'muted fx-skel', text: 'Đang tải…' })); return out }
    var l = S.tg.list
    add(out, h('div', { class: 'note', text: 'Lưu token bot và chat ID một lần, đặt tên để dễ nhận ra, rồi chọn bot cho từng nhóm. Một bot dùng cho nhiều nhóm, mỗi nhóm chỉ một bot. Cấu hình theo từng VPS và tự đồng bộ với bản cài trên VPS đó: VPS đẩy tín hiệu chính, Worker đẩy thay khi VPS mất kết nối. Nút Kiểm tra chỉ đọc thông tin từ Telegram, không gửi tin nhắn nào.' }))
    if (!l.crypto) add(out, h('div', { class: 'err', text: 'Worker chưa có secret SYNC_KEY nên chưa lưu được token (token được mã hóa bằng khóa suy ra từ SYNC_KEY).' }))
    if (l.servers.length === 0) { add(out, h('div', { class: 'card', text: 'Chưa có VPS nào bạn quản lý. Tạo VPS ở tab Kết nối trước.' })); return out }
    add(out, h('div', { class: 'card row' },
      h('label', { text: 'VPS' }, h('select', { 'data-change': 'tgServer' }, l.servers.map(function (s) {
        return h('option', { value: s.id, text: s.name + (s.owner_name ? ' · ' + s.owner_name : '') + ' (' + s.bots + ' bot, ' + s.chats + ' nhóm)', selected: s.id === S.tg.server ? true : null })
      })))))
    var d = S.tg.d
    if (!d) { add(out, h('p', { class: 'muted fx-skel', text: 'Đang tải…' })); return out }
    add(out, d.sync.vps_synced
      ? h('p', { class: 'muted', 'data-role': 'tgSync', text: 'VPS đã nhận bản mới nhất.' })
      : h('div', { class: 'warn', 'data-role': 'tgSync', text: 'VPS chưa nhận bản mới nhất (VPS đang tắt hoặc mất kết nối). VPS tự cập nhật khi liên lạc lại với Worker; trong lúc đó Worker vẫn dùng bản này.' }))

    add(out, h('h2', { text: 'Bot' }))
    if (d.bots.length === 0) add(out, h('p', { class: 'muted', 'data-fx-key': 'empty-bots', text: 'Chưa có bot nào. Tạo bot ở @BotFather (/newbot) rồi dán token vào ô bên dưới.' }))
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
      // Bot này đang gửi cho nhóm nào (ui-groups.ts).
      add(card, gsPairs('tg', b, d.chats))
      add(out, card)
    })
    add(out, h('form', { class: 'card row', 'data-form': 'tgAddBot' },
      h('label', { text: 'Tên bot' }, h('input', { name: 'name', maxlength: 60, placeholder: 'Bot tín hiệu VIP', required: true })),
      h('label', { text: 'Token (BotFather)' }, h('input', { name: 'token', type: 'password', autocomplete: 'new-password', placeholder: '123456789:AAE…', required: true })),
      h('button', { class: 'pri', type: 'submit', text: 'Lưu bot' })))

    add(out, h('h2', { text: 'Nhóm / kênh' }))
    add(out, h('p', { class: 'muted', text: 'Symbol gửi Telegram: mỗi nhóm/kênh chỉ nhận tín hiệu của các symbol trong ô của nó. Mặc định XAUUSD; gõ thêm cách nhau bằng dấu phẩy (ví dụ XAUUSD,USDJPY,EURUSD); để trống = mọi symbol. Sửa ở đây hay ở bản cài trên VPS đều được.' }))
    if (d.chats.length === 0) add(out, h('p', { class: 'muted', 'data-fx-key': 'empty-chats', text: 'Chưa có nhóm/kênh nào.' }))
    add(out, gsTools('tg', d, d.chats))
    d.chats.forEach(function (c) {
      var card = h('div', { class: 'card gcard' + (c.bot && c.enabled ? '' : ' goff'), 'data-tg-chat': c.id },
        h('div', { class: 'row ghead' },
          h('h3', { text: c.name }),
          h('span', { class: 'mono grow', text: c.chat_id + (c.chat_type ? ' · ' + (TG_TYPE[c.chat_type] || c.chat_type) : '') + (c.title && c.title !== c.name ? ' · ' + c.title : '') }),
          h('span', { class: 'badge ' + (!c.bot ? 'warn' : c.enabled ? 'ok' : ''), text: !c.bot ? 'Chưa gán bot' : c.enabled ? 'Đang nhận tín hiệu' : 'Tạm tắt' })),
        h('div', { class: 'row gctl' },
          tgBotSelect(d, c.bot, { 'data-change': 'tgChatBot', 'data-id': c.id, 'aria-label': 'Bot của nhóm' }),
          h('label', { class: 'row', style: 'flex-direction:row' }, h('input', { type: 'checkbox', class: 'sw', 'data-change': 'tgChatFlag', 'data-k': 'enabled', 'data-id': c.id, checked: c.enabled ? true : null }), 'Nhận tín hiệu'),
          h('label', { class: 'row', style: 'flex-direction:row' }, h('input', { type: 'checkbox', class: 'sw', 'data-change': 'tgChatFlag', 'data-k': 'reply_prev', 'data-id': c.id, checked: c.reply_prev ? true : null }), 'Trả lời tin cũ'),
          h('label', { class: 'row', style: 'flex-direction:row', title: 'Tin 30%, TP, SL chỉ gửi khi nhóm đã nhận tin Entry của chính lệnh đó' }, h('input', { type: 'checkbox', class: 'sw', 'data-change': 'tgChatFlag', 'data-k': 'need_entry', 'data-id': c.id, checked: c.need_entry !== false ? true : null }), 'Cần tin Entry làm mốc'),
          h('span', { class: 'grow' }),
          h('span', { class: 'gacts' },
            h('button', { class: 'pri', 'data-act': 'tgCheckChat', 'data-id': c.id, disabled: c.bot ? null : true, text: 'Kiểm tra' }),
            h('button', { 'data-act': 'tgEdit', 'data-k': 't' + c.id, text: 'Mẫu tin' + (Object.keys(c.tpl || {}).length ? ' (' + Object.keys(c.tpl || {}).length + ')' : '') }),
            h('button', { 'data-act': 'tgEdit', 'data-k': 'c' + c.id, text: 'Sửa' }),
            h('button', { class: 'dng', 'data-act': 'tgDelChat', 'data-id': c.id, 'data-name': c.name, text: 'Xóa' }))),
        h('form', { class: 'row gf', 'data-form': 'tgChatSyms', 'data-id': c.id, 'data-tg-syms': c.id },
          h('label', { text: 'Symbol gửi Telegram', title: 'Cách nhau bằng dấu phẩy, ví dụ XAUUSD,USDJPY,EURUSD. Để trống = gửi mọi symbol.' }, h('input', { name: 'syms', value: (c.syms || ['XAUUSD']).join(', '), maxlength: 400, placeholder: 'Để trống = mọi symbol' })),
          h('button', { class: 'pri', type: 'submit', text: 'Lưu symbol' }),
          h('span', { class: 'muted', text: 'Đang gửi: ' + tgSymsLabel(c) })),
        h('form', { class: 'row gf', 'data-form': 'tgChatFollow', 'data-id': c.id, 'data-tg-follow': c.id },
          h('label', { text: 'Link theo dõi (dải cuối ảnh tổng kết)', title: 'Ví dụ https://t.me/oceansignalgood, @oceansignalgood hoặc trang web. Để trống = không vẽ dải cuối ảnh.' }, h('input', { name: 'follow', value: c.follow || '', maxlength: 120, placeholder: 'Để trống = không vẽ dải cuối ảnh' })),
          h('button', { class: 'pri', type: 'submit', text: 'Lưu link' }),
          c.follow_default ? h('span', { class: 'muted', text: '(mặc định)' }) : null),
        skipBlockW(c, 'tg'),
        c.bot ? null : h('div', { class: 'warn', text: 'Chưa gán bot: nhóm này chưa nhận tín hiệu.' }))
      if (S.tg.edit['c' + c.id]) {
        add(card, h('form', { class: 'row', 'data-form': 'tgEditChat', 'data-id': c.id },
          h('label', { text: 'Tên' }, h('input', { name: 'name', value: c.name, maxlength: 60, required: true })),
          h('label', { text: 'Chat ID' }, h('input', { name: 'chat_id', value: c.chat_id, maxlength: 64, required: true })),
          h('button', { class: 'pri', type: 'submit', text: 'Lưu' }),
          h('button', { type: 'button', 'data-act': 'tgEdit', 'data-k': 'c' + c.id, text: 'Hủy' })))
      }
      if (S.tg.edit['t' + c.id]) add(card, tgTplEditor(d, c))
      // Ảnh chart vị thế kèm tin Entry (chart-capture, ui-chart.ts).
      add(card, chartBlock('tg', S.tg.server, c))
      // Kiểu gửi ảnh chart + tự thả emoji (send-options 0.2.2 Beta, ui-send-opts.ts).
      add(card, sendOptsBlock('tg', c))
      add(card, tgCheckView(c.check))
      // Thẻ thu gọn, phần thu gọn, Sao chép cài đặt (ui-groups.ts).
      add(out, gsWrap('tg', d, c, card))
    })
    add(out, gsNone('tg', d, d.chats))
    add(out, h('form', { class: 'card row', 'data-form': 'tgAddChat' },
      h('label', { text: 'Tên nhóm' }, h('input', { name: 'name', maxlength: 60, placeholder: 'Nhóm VIP XAUUSD', required: true })),
      h('label', { text: 'Chat ID' }, h('input', { name: 'chat_id', maxlength: 64, placeholder: '-100… hoặc @tên_kênh', required: true })),
      h('label', { text: 'Bot' }, tgBotSelect(d, d.bots.length === 1 ? d.bots[0].id : null, { name: 'bot' })),
      h('label', { class: 'row', style: 'flex-direction:row' }, h('input', { type: 'checkbox', name: 'reply_prev', checked: true }), 'Trả lời tin cũ'),
      h('label', { class: 'row', style: 'flex-direction:row' }, h('input', { type: 'checkbox', name: 'need_entry', checked: true }), 'Cần tin Entry làm mốc'),
      h('label', { text: 'Symbol gửi Telegram', title: 'Cách nhau bằng dấu phẩy. Để trống = mọi symbol.' }, h('input', { name: 'syms', value: 'XAUUSD', maxlength: 400, placeholder: 'Để trống = mọi symbol' })),
      h('button', { class: 'pri', type: 'submit', text: 'Thêm nhóm' })))
    if (d.fmt_meta) {
      add(out, h('h2', { text: 'Nhận diện loại thông báo (từ khóa)' }))
      add(out, tgFmtView(d))
    }
    add(out, h('p', { class: 'muted', text: 'Chat ID: thêm bot vào nhóm trước (kênh: thêm bot làm quản trị, bật quyền Đăng bài). Mở nhóm trên web.telegram.org/a, chat ID là phần sau dấu # trên thanh địa chỉ (supergroup và kênh có dạng -100…). Kênh công khai có thể nhập @tên_kênh. Nhóm thường được nâng lên supergroup thì đổi chat ID: bấm Kiểm tra là tự cập nhật.' }))
    // Cảnh báo hệ thống (ui-health.ts)
    if (typeof hcView === 'function') add(out, hcView(d))
    return out
  }
  // ---------- Mẫu tin theo loại thông báo + từ khóa (src/shared/tg-format.ts) ----------
  function tgNfc(v) { return typeof v === 'string' && v.normalize ? v.normalize('NFC') : v }
  function tgKindLabel(d, k) { var x = d.fmt_meta.kinds.filter(function (y) { return y.key === k })[0]; return x ? x.label : k }
  function tgPrevView(d, key) {
    var r = S.tg.prev && S.tg.prev[key]
    if (!r) return h('div', { 'data-role': 'tgPrev' })
    if (r.error) return h('div', { class: 'err', 'data-role': 'tgPrev', text: r.error })
    var box = h('div', { class: 'tgprev', style: 'white-space:pre-wrap;word-break:break-word;background:var(--panel2);border:1px solid var(--line);border-radius:10px;padding:8px 10px;margin-top:6px;font:14px/1.45 "Segoe UI","Segoe UI Emoji",Roboto,"Noto Sans",Arial,sans-serif' },
      (r.runs || []).map(function (x) {
        var st = x.st || []
        var css = (st.indexOf('b') >= 0 ? 'font-weight:700;' : '') + (st.indexOf('i') >= 0 ? 'font-style:italic;' : '') + (st.indexOf('u') >= 0 ? 'text-decoration:underline;' : '') + (st.indexOf('s') >= 0 ? 'text-decoration:line-through;' : '') + (st.indexOf('code') >= 0 || st.indexOf('pre') >= 0 ? 'font-family:Consolas,ui-monospace,monospace;color:var(--accent);' : '')
        return h('span', { style: css || null, text: x.text })
      }))
    return h('div', { 'data-role': 'tgPrev' },
      h('div', { class: 'muted', text: (r.kind ? 'Nhận là: ' + tgKindLabel(d, r.kind) : 'Không khớp từ khóa nào') + ' · ' + (r.used === 'template' ? 'dùng mẫu này' : 'định dạng mặc định') + ' · ' + r.length + '/4096 ký tự' }),
      box, (r.warn || []).map(function (w) { return h('div', { class: 'warn', text: w }) }))
  }
  function tgTplEditor(d, c) {
    var meta = d.fmt_meta
    var OB = window.oceanBlocks
    S.tg.tab = S.tg.tab || {}
    var box = h('div', { 'data-role': 'tgTpl' },
      h('p', { class: 'muted', text: OB
        ? 'Mỗi loại thông báo một mẫu riêng cho nhóm này. Chưa sửa = định dạng mặc định. Soạn bằng khối (không cần gõ thẻ HTML), bấm B/I/U để in đậm, nghiêng, gạch chân, "Chép" để giá bấm là chép trên Telegram. Dòng mà mọi chỗ trống đều rỗng sẽ tự bỏ.'
        : 'Mỗi loại thông báo một mẫu riêng cho nhóm này. Chưa sửa = định dạng mặc định. Viết được tiếng Việt có dấu và biểu tượng; in đậm <b>…</b>, nghiêng <i>…</i>, gạch chân <u>…</u>, mã <code>…</code>. Dòng mà mọi chỗ trống đều rỗng sẽ tự bỏ.' }),
      OB ? tgGallery(d, c) : null,
      OB ? null : h('div', { class: 'toks' }, h('span', { class: 'muted', text: 'Bấm để chèn vào mẫu đang sửa:' }), meta.placeholders.map(function (p) { return h('button', { type: 'button', class: 'tok', 'data-act': 'tgTok', 'data-v': '{' + p.key + '}', title: p.text, text: '{' + p.key + '}' }) })),
      h('details', null, h('summary', { class: 'muted', text: 'Các chỗ trống dùng được' }), h('ul', null, meta.placeholders.map(function (p) { return h('li', { class: 'muted', text: '{' + p.key + '}: ' + p.text }) }))))
    meta.kinds.forEach(function (k) {
      var own = c.tpl && typeof c.tpl[k.key] === 'string'
      var dk = c.id + '|' + k.key
      var drafts = S.tg.drafts || {}
      var text = drafts[dk] !== undefined ? drafts[dk] : own ? c.tpl[k.key] : k.default_template
      var ta = h('textarea', { name: 'tpl', rows: 6, maxlength: meta.template_max, spellcheck: 'false', 'data-draft': dk, 'aria-label': 'Mẫu ' + k.label, style: 'width:100%;box-sizing:border-box;font:13px/1.45 Consolas,"Cascadia Mono",ui-monospace,monospace', text: text })
      var ed = OB ? OB.editor(ta, { meta: meta, kind: k.key, platform: 'tg', brand: d.fmt ? d.fmt.brand : undefined, max: 4096, preview: function (t) { return api('POST', tgPath('/preview'), { kind: k.key, template: tgNfc(t) }) } }) : ta
      add(box, h('form', { 'data-form': 'tgTpl', 'data-id': c.id, 'data-kind': k.key, style: 'border-top:1px dashed var(--line);padding-top:6px;margin-top:6px' },
        h('div', { class: 'row' },
          h('b', { text: k.label }),
          h('span', { class: own ? 'badge ok' : 'badge', text: own ? 'Mẫu riêng' : 'Mặc định' }),
          h('span', { class: 'grow' }),
          h('button', { type: 'button', 'data-act': 'tgPreview', 'data-id': c.id, 'data-kind': k.key, text: 'Xem trước' }),
          h('button', { class: 'pri', type: 'submit', text: 'Lưu' }),
          h('button', { type: 'button', 'data-act': 'tgTplReset', 'data-id': c.id, 'data-kind': k.key, disabled: own ? null : true, text: 'Về mặc định' })),
        ed,
        tgPrevView(d, dk)))
    })
    if (OB) OB.tabs(box, { kinds: meta.kinds.map(function (k) { return { key: k.key, label: k.label, own: !!(c.tpl && typeof c.tpl[k.key] === 'string') } }), active: S.tg.tab[c.id], onChange: function (k) { S.tg.tab[c.id] = k } })
    return box
  }
  // 10 mẫu tin có sẵn (src/shared/msg-presets.ts, Beta): nạp vào loại đang mở (chưa lưu) hoặc lưu cho cả 6 loại của nhóm.
  function tgGallery(d, c) {
    return window.oceanBlocks.gallery({
      meta: d.fmt_meta, platform: 'tg', brand: d.fmt ? d.fmt.brand : undefined, open: !c.tpl || Object.keys(c.tpl).length === 0,
      current: function () { return (S.tg.tab && S.tg.tab[c.id]) || 'entry' },
      onOne: function (k, t, name) {
        S.tg.drafts = S.tg.drafts || {}
        S.tg.drafts[c.id + '|' + k] = t
        S.tg.tab[c.id] = k
        render()
        toast('Đã nạp mẫu "' + name + '". Sửa tiếp nếu cần rồi bấm Lưu.')
      },
      onAll: function (map, name) {
        ask('Lưu mẫu "' + name + '" cho cả 6 loại thông báo của nhóm "' + c.name + '"? Mẫu riêng hiện có của nhóm sẽ được thay.', null, function () {
          call('PATCH', tgPath('/chats/' + c.id), { tpl: map }).then(function (r) {
            if (!r) return
            if (S.tg.drafts) d.fmt_meta.kinds.forEach(function (k) { delete S.tg.drafts[c.id + '|' + k.key] })
            toast('Đã lưu mẫu "' + name + '" cho cả 6 loại')
            return tgReload()
          })
        }, { ok: 'Áp cả 6 loại' })
      },
    })
  }
  function tgFmtView(d) {
    var meta = d.fmt_meta
    var f = d.fmt
    var form = h('form', { class: 'card', 'data-form': 'tgFmt' },
      h('p', { class: 'muted', text: 'Mỗi tin của indicator được nhận ra loại (Entry, 30%, TP1, TP2, TP3, Stop Loss) bằng từ khóa: không phân biệt hoa thường, gõ có dấu hay không dấu đều được, bỏ qua các trường giá (Entry: …, SL: …). Nhiều từ khóa cách nhau bằng dấu phẩy. Khớp nhiều loại thì ưu tiên: ' + meta.priority.map(function (k) { return tgKindLabel(d, k) }).join(' > ') + '. Không khớp loại nào thì tin vẫn gửi theo định dạng mặc định. Dùng chung cho mọi nhóm của VPS này.' }))
    meta.kinds.forEach(function (k) {
      add(form, h('label', { text: k.label }, h('input', { name: 'kw_' + k.key, maxlength: 800, spellcheck: 'false', value: (f.keywords[k.key] || []).join(', '), placeholder: k.default_keywords.join(', ') })))
    })
    var opts = []
    for (var hh = -12; hh <= 14; hh++) opts.push(h('option', { value: String(hh * 60), selected: hh * 60 === f.tz ? true : null, text: 'UTC' + (hh >= 0 ? '+' : '') + hh + (hh === 7 ? ' (Việt Nam)' : '') }))
    add(form, h('label', { text: 'Giờ của {time}' }, h('select', { name: 'tz' }, opts)))
    // Tên thương hiệu ở dòng cuối tin (thay cho tên indicator "OCEAN VIP by Duong"); trống = không ghi dòng này.
    add(form, h('label', { text: 'Tên cuối tin' }, h('input', { name: 'brand', maxlength: meta.brand_max || 40, spellcheck: 'false', value: f.brand == null ? (meta.brand_default || 'OCEAN VIP') : f.brand, placeholder: 'để trống = không ghi dòng tên' })))
    add(form, h('div', { class: 'row' },
      h('button', { class: 'pri', type: 'submit', text: 'Lưu từ khóa' }),
      h('button', { type: 'button', 'data-act': 'tgFmtReset', text: 'Về từ khóa mặc định' })))
    add(form, h('label', { text: 'Thử một alert' }, h('textarea', { name: 'sample', rows: 2, spellcheck: 'false', 'data-draft': 'try', placeholder: 'OCEAN VIP by Duong | SELL | TP 30% PROTECTED | XAUUSD | M3 | Entry: 3603.680 | SL: 3612.245', text: (S.tg.drafts || {}).try || '' })))
    add(form, h('div', { class: 'row' }, h('button', { type: 'button', 'data-act': 'tgTry', text: 'Thử nhận diện' })))
    add(form, tgPrevView(d, 'try'))
    return form
  }
  function tgFmtKeywords(f) {
    var kw = {}
    S.tg.d.fmt_meta.kinds.forEach(function (k) { kw[k.key] = tgNfc(val(f, 'kw_' + k.key)) })
    return kw
  }
  function tgRunPreview(key, body) {
    S.tg.prev = S.tg.prev || {}
    return api('POST', tgPath('/preview'), body).then(function (r) { S.tg.prev[key] = r }).catch(function (e) { S.tg.prev[key] = { error: e && e.message ? e.message : String(e) } }).then(render)
  }
  acts.tgPreview = function (t) {
    var f = t.closest('form')
    var key = t.getAttribute('data-id') + '|' + t.getAttribute('data-kind')
    tgRunPreview(key, { kind: t.getAttribute('data-kind'), template: tgNfc(val(f, 'tpl')) })
  }
  acts.tgTplReset = function (t) {
    ask('Bỏ mẫu riêng của loại này, dùng lại định dạng mặc định?', t, function () {
      var id = t.getAttribute('data-id')
      var b = {}
      b[t.getAttribute('data-kind')] = null
      call('PATCH', tgPath('/chats/' + id), { tpl: b }).then(function (r) { if (r) { if (S.tg.drafts) delete S.tg.drafts[id + '|' + t.getAttribute('data-kind')]; toast('Đã về định dạng mặc định'); return tgReload() } })
    }, { ok: 'Về mặc định' })
  }
  acts.tgFmtReset = function () {
    ask('Dùng lại từ khóa mặc định cho mọi loại?', null, function () {
      call('PATCH', tgPath('/format'), { reset: true }).then(tgDone('Đã về từ khóa mặc định'))
    }, { ok: 'Về mặc định' })
  }
  acts.tgTry = function (t) {
    var f = t.closest('form')
    tgRunPreview('try', { sample: tgNfc(val(f, 'sample')), keywords: tgFmtKeywords(f), brand: tgNfc(val(f, 'brand')) })
  }
  forms.tgTpl = function (f) {
    var id = f.getAttribute('data-id')
    var k = f.getAttribute('data-kind')
    var b = {}
    b[k] = tgNfc(val(f, 'tpl'))
    call('PATCH', tgPath('/chats/' + id), { tpl: b }).then(function (r) { if (r) { if (S.tg.drafts) delete S.tg.drafts[id + '|' + k]; toast('Đã lưu mẫu'); return tgReload() } })
  }
  forms.tgFmt = function (f) {
    call('PATCH', tgPath('/format'), { keywords: tgFmtKeywords(f), tz: Number(val(f, 'tz')), brand: tgNfc(val(f, 'brand')) }).then(tgDone('Đã lưu từ khóa'))
  }
  // Chèn chỗ trống {…} vào ô mẫu đang sửa (ô gần nhất được chọn trong cùng nhóm; chưa chọn ô nào thì ô đầu tiên).
  var tgLastTa = null
  root.addEventListener('focusin', function (ev) { var el = ev.target; if (el && el.tagName === 'TEXTAREA' && el.getAttribute('name') === 'tpl') tgLastTa = el })
  acts.tgTok = function (t) {
    var box = t.closest('[data-role="tgTpl"]')
    var ta = tgLastTa && box && box.contains(tgLastTa) ? tgLastTa : (box ? box.querySelector('textarea[name="tpl"]') : null)
    if (!ta) return
    var v = t.getAttribute('data-v')
    var a = ta.selectionStart === null || ta.selectionStart === undefined ? ta.value.length : ta.selectionStart
    var e = ta.selectionEnd === null || ta.selectionEnd === undefined ? a : ta.selectionEnd
    ta.value = ta.value.slice(0, a) + v + ta.value.slice(e)
    ta.focus()
    try { ta.setSelectionRange(a + v.length, a + v.length) } catch (x) { /* trình duyệt cũ */ }
    S.tg.drafts = S.tg.drafts || {}
    S.tg.drafts[ta.getAttribute('data-draft')] = ta.value
  }
  root.addEventListener('input', function (ev) {
    var el = ev.target
    var k = el && el.getAttribute ? el.getAttribute('data-draft') : null
    if (k && S.tg) { S.tg.drafts = S.tg.drafts || {}; S.tg.drafts[k] = el.value }
  })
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
    ask('Xóa bot “' + t.getAttribute('data-name') + '”? ' + (n > 0 ? n + ' nhóm đang dùng bot này sẽ về “chưa gán bot” và ngừng nhận tín hiệu.' : 'Token sẽ bị xóa.'), t, function () {
      call('DELETE', tgPath('/bots/' + t.getAttribute('data-id')), null).then(tgDone('Đã xóa bot'))
    }, { ok: 'Xóa', danger: true })
  }
  acts.tgDelChat = function (t) {
    ask('Xóa nhóm “' + t.getAttribute('data-name') + '” khỏi danh sách? Bot vẫn ở trong nhóm trên Telegram, chỉ là không đẩy tín hiệu vào đó nữa.', t, function () {
      call('DELETE', tgPath('/chats/' + t.getAttribute('data-id')), null).then(tgDone('Đã xóa nhóm khỏi danh sách'))
    }, { ok: 'Xóa', danger: true })
  }
  forms.tgAddBot = function (f) { call('POST', tgPath('/bots'), { name: val(f, 'name'), token: val(f, 'token') }).then(tgDone('Đã lưu bot. Bấm Kiểm tra để xem token đúng chưa')) }
  function tgSymsLabel(c) {
    var l = c.syms || ['XAUUSD']
    return (l.length ? l.join(', ') : 'mọi symbol') + (c.syms_default ? ' (mặc định)' : '')
  }
  // Symbol gửi Telegram của một nhóm (ô luôn hiện trên thẻ nhóm). Để trống = mọi symbol.
  // Link theo dõi ở dải cuối ảnh tổng kết lợi nhuận của nhóm (ảnh do VPS vẽ; Worker lưu và đồng bộ).
  forms.tgChatFollow = function (f) {
    var id = f.getAttribute('data-id')
    var v = val(f, 'follow')
    call('PATCH', tgPath('/chats/' + id), { follow: v }).then(tgDone(v.trim() ? 'Đã lưu link theo dõi của nhóm' : 'Đã lưu: ảnh gửi vào nhóm này không có dải link theo dõi'))
  }
  forms.tgChatSyms = function (f) {
    var id = f.getAttribute('data-id')
    var v = val(f, 'syms')
    call('PATCH', tgPath('/chats/' + id), { syms: v }).then(tgDone(v.trim() ? 'Đã lưu symbol gửi Telegram của nhóm' : 'Đã lưu: nhóm nhận mọi symbol'))
  }
  forms.tgEditBot = function (f) {
    var id = f.getAttribute('data-id')
    var body = { name: val(f, 'name') }
    if (val(f, 'token').trim()) body.token = val(f, 'token')
    call('PATCH', tgPath('/bots/' + id), body).then(function (r) { if (r) { delete S.tg.edit['b' + id]; toast('Đã lưu bot'); return tgReload() } })
  }
  forms.tgAddChat = function (f) {
    var rp = f.elements.namedItem('reply_prev')
    var ne = f.elements.namedItem('need_entry')
    var body = { name: tgNfc(val(f, 'name')), chat_id: val(f, 'chat_id'), bot: val(f, 'bot') || null, reply_prev: rp ? rp.checked : true, need_entry: ne ? ne.checked : true }
    if (f.elements.namedItem('syms')) body.syms = val(f, 'syms')
    call('POST', tgPath('/chats'), body).then(tgDone('Đã thêm nhóm. Bấm Kiểm tra để xem bot đã vào nhóm và đủ quyền chưa'))
  }
  forms.tgEditChat = function (f) {
    var id = f.getAttribute('data-id')
    call('PATCH', tgPath('/chats/' + id), { name: val(f, 'name'), chat_id: val(f, 'chat_id') }).then(function (r) { if (r) { delete S.tg.edit['c' + id]; toast('Đã lưu nhóm'); return tgReload() } })
  }
  root.addEventListener('change', function (ev) {
    var el = ev.target
    var k = el && el.getAttribute ? el.getAttribute('data-change') : null
    if (k === 'tgServer') { S.tg.server = el.value; S.tg.d = null; S.tg.edit = {}; S.tg.drafts = {}; S.tg.prev = {}; render(); tgReload() }
    else if (k === 'tgChatBot') call('PATCH', tgPath('/chats/' + el.getAttribute('data-id')), { bot: el.value || null }).then(tgDone(el.value ? 'Đã gán bot. Bấm Kiểm tra để xem bot đã vào nhóm và đủ quyền chưa' : 'Đã bỏ gán bot'))
    else if (k === 'tgChatFlag') {
      var body = {}
      body[el.getAttribute('data-k')] = el.checked
      call('PATCH', tgPath('/chats/' + el.getAttribute('data-id')), body).then(tgDone('Đã lưu'))
    }
  })
`

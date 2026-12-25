/**
 * Tab "Zalo" của trang quản lý Worker (round5 zalo-manage): đoạn JS chèn vào CLIENT_JS (ui.ts) ngay sau TG_JS, dùng chung h(), add(), api(),
 * call(), toast(), fail(), render(), val(), ago(), S, acts, forms, root của trang. Route: /api/zl (worker/src/zalo-routes.ts).
 * Hiệu ứng: thẻ bot/nhóm gắn data-fx-key để render() (chạy qua oceanFx.swap) cho thẻ mới trượt vào; xác nhận qua oceanFx.ask.
 * LƯU Ý: nằm trong String.raw nên KHÔNG dùng dấu huyền (`) và chuỗi "${" trong mã JS.
 */
export const ZL_JS = String.raw`
  // ---------- Zalo: bot + nhóm theo từng VPS ----------
  function zlAsk(text, yes, opt) {
    if (window.oceanFx && window.oceanFx.ask) return window.oceanFx.ask(text, yes, opt || {})
    if (window.confirm(text)) return yes()
  }
  function zlNfc(v) { return typeof v === 'string' && v.normalize ? v.normalize('NFC') : v }
  function zlLoad() {
    return api('GET', '/api/zl').then(function (l) {
      S.zl = S.zl || { edit: {}, found: {}, drafts: {}, prev: {} }
      S.zl.list = l
      var ids = l.servers.map(function (s) { return s.id })
      if (!S.zl.server || ids.indexOf(S.zl.server) < 0) S.zl.server = (S.tg && S.tg.server && ids.indexOf(S.tg.server) >= 0) ? S.tg.server : (ids[0] || null)
      if (!S.zl.server) { S.zl.d = null; return }
      return api('GET', '/api/zl/' + S.zl.server).then(function (d) { S.zl.d = d })
    })
  }
  function zlReload() { return zlLoad().then(render).catch(fail) }
  function zlPath(rest) { return '/api/zl/' + S.zl.server + rest }
  function zlDone(msg) { return function (r) { if (r) { if (msg) toast(msg); return zlReload() } } }
  function zlCheckView(c) {
    if (!c) return null
    var cls = c.level === 'ok' ? 'note' : c.level === 'bad' ? 'err' : 'warn'
    return h('div', { class: cls, 'data-role': 'zlCheck' },
      h('b', { text: (c.ok ? 'Đạt: ' : c.level === 'bad' ? 'Chưa đạt: ' : 'Chưa chắc: ') + c.summary }),
      h('ul', null, (c.items || []).map(function (it) { return h('li', { text: (it.ok === true ? '✓ ' : it.ok === false ? '✕ ' : '! ') + it.text }) })),
      c.at ? h('div', { class: 'muted', text: 'Kiểm tra ' + ago(Math.max(0, Math.floor(Date.now() / 1000) - c.at)) }) : null)
  }
  function zlBotSelect(d, cur, attrs) {
    return h('select', attrs, [h('option', { value: '', text: '— Chưa gán bot —', selected: cur ? null : true })].concat(d.bots.map(function (b) {
      return h('option', { value: b.id, text: b.name + (b.account_name && b.account_name !== b.name ? ' (' + b.account_name + ')' : ''), selected: b.id === cur ? true : null })
    })))
  }
  function zlIsGroup(c) { return String(c.chat_type || '').toUpperCase() === 'GROUP' }
  function zlFoundView(d, b) {
    var f = S.zl.found[b.id]
    if (!f) return null
    if (f.error) return h('div', { class: 'err', 'data-role': 'zlFound', text: f.error })
    var list = f.chats || []
    if (list.length === 0) return h('div', { class: 'warn', 'data-role': 'zlFound', text: 'Chưa thấy tin nào gửi cho bot. Vào nhóm Zalo, gõ @' + (b.account_name || b.name) + ' id rồi bấm Lấy ID nhóm lại (Zalo chỉ báo cho bot những tin có @nhắc tên bot).' })
    var groups = list.filter(zlIsGroup)
    return h('div', { 'data-role': 'zlFound' },
      h('p', { class: 'muted', text: groups.length ? 'Bot vừa nhận tin từ ' + groups.length + ' nhóm. Bấm “Dùng ID này”, đặt tên nhóm rồi bấm Thêm nhóm.' : 'Bot chỉ mới nhận tin chat riêng (không phải nhóm). Gõ @tên bot trong nhóm rồi bấm lại.' }),
      list.map(function (c) {
        var known = d.groups.filter(function (g) { return g.chat_id === c.chat_id })[0]
        var at = c.at ? Math.floor(c.at > 1e12 ? c.at / 1000 : c.at) : 0
        return h('div', { class: 'row zlfound', 'data-fx-key': 'zfound-' + c.chat_id },
          h('span', { class: zlIsGroup(c) ? 'badge ok' : 'badge', text: zlIsGroup(c) ? 'Nhóm' : 'Chat riêng' }),
          h('span', { class: 'mono', text: c.chat_id }),
          h('span', { class: 'muted grow', text: (c.from_name ? c.from_name + ': ' : '') + (c.text ? '“' + String(c.text).slice(0, 60) + '”' : '') + (at ? ' · ' + ago(Math.max(0, Math.floor(Date.now() / 1000) - at)) : '') }),
          known ? h('span', { class: 'badge ok', text: 'Đã có: ' + known.name }) : zlIsGroup(c) ? h('button', { class: 'pri', 'data-act': 'zlUseId', 'data-v': c.chat_id, 'data-bot': b.id, text: 'Dùng ID này' }) : null)
      }))
  }
  function zlGuideView(open) {
    var li = function (t, x) { return h('li', null, h('b', { text: t }), ' ' + x) }
    return h('details', { class: 'card zlguide', 'data-role': 'zlGuide', open: open ? true : null },
      h('summary', { text: 'Hướng dẫn cấu hình từng bước' }),
      h('ol', null,
        li('Tạo bot và lấy token.', 'Trong ứng dụng Zalo, tìm Official Account “Zalo Bot Manager”, mở menu chat và chọn “Tạo bot”. Tên bot phải bắt đầu bằng chữ “Bot” (ví dụ Bot Ocean VIP). Zalo gửi token cho bạn qua tin nhắn, dạng 1234567890:AbCdEf…. Token không hết hạn trừ khi bạn tự đặt lại, nên giữ kín như mật khẩu.'),
        li('Lưu bot ở đây.', 'Đặt tên, dán token vào ô bên dưới, bấm Lưu bot rồi Kiểm tra. Kiểm tra báo “chưa cho vào nhóm” thì vào trang quản lý bot (Zalo Bot Creator) bật quyền cho bot tham gia nhóm. Tính năng nhóm của Zalo Bot đang thử nghiệm (Beta) và Zalo có thể giới hạn số nhóm theo gói của bot.'),
        li('Không đặt webhook cho bot này.', 'Ocean Relay chỉ gửi tin, không cần webhook. Nếu bot đã đặt webhook cho việc khác thì nút “Lấy ID nhóm” không chạy được (Zalo không cho đọc tin khi có webhook): tự nhập ID nhóm hoặc dùng một bot riêng.'),
        li('Thêm bot vào nhóm.', 'Trong nhóm Zalo: Thêm thành viên → tìm tên bot → thêm. Sau đó gõ trong nhóm “@Tên bot id” (phải có @nhắc tên bot, vì Zalo chỉ báo cho bot những tin có nhắc tên nó).'),
        li('Lấy ID nhóm.', 'Bấm “Lấy ID nhóm” ở thẻ bot: các nhóm vừa nhắc bot hiện ra, bấm “Dùng ID này”. Zalo không cho bot biết tên nhóm, nên bạn tự đặt tên rồi bấm Thêm nhóm.'),
        li('Gửi thử.', 'Bấm “Gửi thử” ở thẻ nhóm, mở nhóm Zalo xem đã có tin chưa. Zalo không có cách kiểm tra bot còn ở trong nhóm mà không gửi tin, nên Gửi thử là cách chắc chắn nhất.')))
  }
  function zlView() {
    var out = h('div', null)
    if (!S.zl || !S.zl.list) { add(out, h('p', { class: 'muted fx-skel', text: 'Đang tải…' })); return out }
    var l = S.zl.list
    add(out, h('div', { class: 'note', text: 'Gửi tín hiệu vào nhóm Zalo song song với Telegram: cùng nội dung, cùng từ khóa và “Tên cuối tin” của tab Telegram. Cấu hình theo từng VPS và tự đồng bộ với bản cài trên VPS đó: VPS gửi chính, Worker gửi thay khi VPS mất kết nối.' }))
    add(out, h('ul', { class: 'muted zldiff' },
      h('li', { text: 'Chỉ nhóm Zalo: Zalo Bot không đăng được vào Cộng đồng hay kênh như Telegram.' }),
      h('li', { text: 'Không trả lời vào tin cũ: tin 30%, TP, SL mở đầu bằng một dòng nhắc lại lệnh Entry (công tắc “Trích tin Entry”).' }),
      h('li', { text: 'Tin tối đa 2000 ký tự, in đậm, nghiêng, gạch chân, gạch ngang (không có chữ dạng mã).' }),
      h('li', { text: 'Mỗi tin gửi đi trừ vào hạn mức tin hàng tháng của bot, kể cả tin thử. Kiểm tra và Lấy ID nhóm không gửi tin nào.' })))
    if (!l.crypto) add(out, h('div', { class: 'err', text: 'Worker chưa có secret SYNC_KEY nên chưa lưu được token (token được mã hóa bằng khóa suy ra từ SYNC_KEY).' }))
    if (l.servers.length === 0) { add(out, h('div', { class: 'card', text: 'Chưa có VPS nào bạn quản lý. Tạo VPS ở tab Kết nối trước.' })); return out }
    add(out, h('div', { class: 'card row' },
      h('label', { text: 'VPS' }, h('select', { 'data-change': 'zlServer' }, l.servers.map(function (s) {
        return h('option', { value: s.id, text: s.name + (s.owner_name ? ' · ' + s.owner_name : '') + ' (' + s.bots + ' bot, ' + s.groups + ' nhóm)', selected: s.id === S.zl.server ? true : null })
      })))))
    var d = S.zl.d
    if (!d) return out
    if (d.error) add(out, h('div', { class: 'err', 'data-role': 'zlErr', text: d.error }))
    add(out, zlGuideView(S.zl.guide !== undefined ? S.zl.guide : (d.bots.length === 0 || d.groups.length === 0)))
    add(out, d.sync && d.sync.vps_synced === false
      ? h('div', { class: 'warn', 'data-role': 'zlSync', text: 'VPS chưa nhận bản mới nhất (VPS đang tắt hoặc mất kết nối). VPS tự cập nhật khi liên lạc lại với Worker; trong lúc đó Worker vẫn dùng bản này.' })
      : h('p', { class: 'muted', 'data-role': 'zlSync', text: 'VPS đã nhận bản mới nhất.' }))

    add(out, h('h2', { text: 'Bot Zalo' }))
    if (d.bots.length === 0) add(out, h('p', { class: 'muted', text: 'Chưa có bot Zalo nào. Làm bước 1 ở hướng dẫn trên để nhận token, rồi dán vào ô bên dưới.' }))
    d.bots.forEach(function (b) {
      var card = h('div', { class: 'card', 'data-zl-bot': b.id, 'data-fx-key': 'zbot-' + b.id },
        h('div', { class: 'row' },
          h('h3', { text: b.name }),
          h('span', { class: 'mono', text: (b.account_name ? b.account_name + ' · ' : '') + b.token_hint }),
          b.can_join_groups === false ? h('span', { class: 'badge warn', text: 'Chưa cho vào nhóm' }) : b.can_join_groups === true ? h('span', { class: 'badge ok', text: 'Được vào nhóm' }) : null,
          h('span', { class: 'muted grow', text: b.groups + ' nhóm' }),
          h('button', { 'data-act': 'zlCheckBot', 'data-id': b.id, text: 'Kiểm tra' }),
          h('button', { class: 'pri', 'data-act': 'zlDiscover', 'data-id': b.id, text: 'Lấy ID nhóm' }),
          h('button', { 'data-act': 'zlEdit', 'data-k': 'b' + b.id, text: 'Sửa' }),
          h('button', { class: 'dng', 'data-act': 'zlDelBot', 'data-id': b.id, 'data-name': b.name, 'data-n': b.groups, text: 'Xóa' })),
        b.token_ok === false ? h('div', { class: 'err', text: 'Không đọc được token đã lưu (SYNC_KEY của Worker đã đổi?). Bấm Sửa và nhập lại token.' }) : null)
      if (S.zl.edit['b' + b.id]) {
        add(card, h('form', { class: 'row', 'data-form': 'zlEditBot', 'data-id': b.id },
          h('label', { text: 'Tên' }, h('input', { name: 'name', value: b.name, maxlength: 60, required: true })),
          h('label', { text: 'Token mới (để trống = giữ)' }, h('input', { name: 'token', type: 'password', autocomplete: 'new-password' })),
          h('button', { class: 'pri', type: 'submit', text: 'Lưu' }),
          h('button', { type: 'button', 'data-act': 'zlEdit', 'data-k': 'b' + b.id, text: 'Hủy' })))
      }
      add(card, zlCheckView(b.check))
      // Bot này đang gửi cho nhóm nào (ui-groups.ts).
      add(card, gsPairs('zl', b, d.groups))
      add(card, zlFoundView(d, b))
      add(out, card)
    })
    add(out, h('form', { class: 'card row', 'data-form': 'zlAddBot' },
      h('label', { text: 'Tên bot' }, h('input', { name: 'name', maxlength: 60, placeholder: 'Bot Ocean VIP', required: true })),
      h('label', { text: 'Token (Zalo Bot Manager gửi)' }, h('input', { name: 'token', type: 'password', autocomplete: 'new-password', placeholder: '1234567890:AbC…', required: true })),
      h('button', { class: 'pri', type: 'submit', text: 'Lưu bot' })))

    add(out, h('h2', { text: 'Nhóm Zalo', 'data-beta': true, title: 'Nhóm của Zalo Bot đang thử nghiệm (Beta) phía Zalo: Zalo có thể giới hạn số nhóm và số tin theo gói.' }))
    add(out, h('p', { class: 'muted', text: 'Symbol gửi Zalo: mỗi nhóm chỉ nhận tín hiệu của các symbol trong ô của nó. Mặc định XAUUSD; gõ thêm cách nhau bằng dấu phẩy; để trống = mọi symbol. Sửa ở đây hay ở bản cài trên VPS đều được.' }))
    if (d.groups.length === 0) add(out, h('p', { class: 'muted', text: 'Chưa có nhóm Zalo nào. Thêm bot vào nhóm, gõ @tên bot trong nhóm, rồi bấm “Lấy ID nhóm” ở thẻ bot.' }))
    var sw = function (g, k, label, title) {
      return h('label', { class: 'row', style: 'flex-direction:row', title: title || null }, h('input', { type: 'checkbox', class: 'sw', 'data-change': 'zlFlag', 'data-k': k, 'data-id': g.id, checked: g[k] ? true : null }), label)
    }
    add(out, gsTools('zl', d, d.groups))
    d.groups.forEach(function (g) {
      var nTpl = Object.keys(g.tpl || {}).length
      var syms = Array.isArray(g.syms) ? g.syms : ['XAUUSD']
      var card = h('div', { class: 'card gcard' + (g.bot && g.enabled ? '' : ' goff'), 'data-zl-group': g.id, 'data-fx-key': 'zchat-' + g.id },
        h('div', { class: 'row ghead' },
          h('h3', { text: g.name }),
          h('span', { class: 'mono grow', text: g.chat_id }),
          h('span', { class: 'badge ' + (!g.bot ? 'warn' : g.enabled ? 'ok' : ''), text: !g.bot ? 'Chưa gán bot' : g.enabled ? 'Đang nhận tín hiệu' : 'Tạm tắt' })),
        h('div', { class: 'row gctl' },
          zlBotSelect(d, g.bot, { 'data-change': 'zlGroupBot', 'data-id': g.id, 'aria-label': 'Bot của nhóm' }),
          sw(g, 'enabled', 'Nhận tín hiệu'),
          sw(g, 'quote_prev', 'Trích tin Entry', 'Zalo không trả lời vào tin cũ được: tin 30%, TP, SL mở đầu bằng một dòng nhắc lại lệnh Entry'),
          sw(g, 'need_entry', 'Cần tin Entry làm mốc', 'Tin 30%, TP, SL chỉ gửi khi nhóm đã nhận tin Entry của chính lệnh đó'),
          sw(g, 'card', 'Nhận ảnh tổng kết', 'Nhận ảnh tổng kết lợi nhuận do VPS vẽ (cài ở tab Ảnh tổng kết hoặc ở bản cài)')),
        h('div', { class: 'row gctl' },
          h('span', { class: 'grow' }),
          h('span', { class: 'gacts' },
          h('button', { 'data-act': 'zlCheckGroup', 'data-id': g.id, disabled: g.bot ? null : true, text: 'Kiểm tra' }),
          h('button', { class: 'pri', 'data-act': 'zlTestGroup', 'data-id': g.id, 'data-name': g.name, disabled: g.bot ? null : true, text: 'Gửi thử' }),
          h('button', { 'data-act': 'zlEdit', 'data-k': 't' + g.id, text: 'Mẫu tin' + (nTpl ? ' (' + nTpl + ')' : '') }),
          h('button', { 'data-act': 'zlEdit', 'data-k': 'c' + g.id, text: 'Sửa' }),
          h('button', { class: 'dng', 'data-act': 'zlDelGroup', 'data-id': g.id, 'data-name': g.name, text: 'Xóa' }))),
        h('form', { class: 'row gf', 'data-form': 'zlGroupSyms', 'data-id': g.id, 'data-zl-syms': g.id },
          h('label', { text: 'Symbol gửi Zalo', title: 'Cách nhau bằng dấu phẩy, ví dụ XAUUSD,USDJPY. Để trống = gửi mọi symbol.' }, h('input', { name: 'syms', value: syms.join(', '), maxlength: 400, placeholder: 'Để trống = mọi symbol' })),
          h('button', { class: 'pri', type: 'submit', text: 'Lưu symbol' }),
          h('span', { class: 'muted', text: 'Đang gửi: ' + (syms.length ? syms.join(', ') : 'mọi symbol') + (g.syms_default ? ' (mặc định)' : '') })),
        h('form', { class: 'row gf', 'data-form': 'zlGroupFollow', 'data-id': g.id, 'data-zl-follow': g.id },
          h('label', { text: 'Link theo dõi (dải cuối ảnh tổng kết)', title: 'Ví dụ https://t.me/oceansignalgood, @oceansignalgood hoặc trang web. Để trống = không vẽ dải cuối ảnh.' }, h('input', { name: 'follow', value: g.follow || '', maxlength: 120, placeholder: 'Để trống = không vẽ dải cuối ảnh' })),
          h('button', { class: 'pri', type: 'submit', text: 'Lưu link' }),
          g.follow_default ? h('span', { class: 'muted', text: '(mặc định)' }) : null),
        skipBlockW(g, 'zl'),
        g.bot ? null : h('div', { class: 'warn', text: 'Chưa gán bot: nhóm này chưa nhận tín hiệu.' }))
      if (S.zl.edit['c' + g.id]) {
        add(card, h('form', { class: 'row', 'data-form': 'zlEditGroup', 'data-id': g.id },
          h('label', { text: 'Tên' }, h('input', { name: 'name', value: g.name, maxlength: 60, required: true })),
          h('label', { text: 'ID nhóm' }, h('input', { name: 'chat_id', value: g.chat_id, maxlength: 64, required: true })),
          h('button', { class: 'pri', type: 'submit', text: 'Lưu' }),
          h('button', { type: 'button', 'data-act': 'zlEdit', 'data-k': 'c' + g.id, text: 'Hủy' })))
      }
      if (S.zl.edit['t' + g.id]) add(card, zlTplEditor(d, g))
      // Ảnh chart vị thế kèm tin Entry (chart-capture, ui-chart.ts).
      add(card, chartBlock('zl', S.zl.server, g))
      // Kiểu gửi ảnh chart (send-options 0.2.2 Beta, ui-send-opts.ts). Zalo không có thả emoji.
      add(card, sendOptsBlock('zl', g))
      add(card, zlCheckView(g.check))
      // Thẻ thu gọn, phần thu gọn, Sao chép cài đặt (ui-groups.ts).
      add(out, gsWrap('zl', d, g, card))
    })
    add(out, gsNone('zl', d, d.groups))
    var pre = S.zl.prefill || {}
    add(out, h('form', { class: 'card row', 'data-form': 'zlAddGroup', 'data-role': 'zlAddGroup' },
      h('label', { text: 'Tên nhóm' }, h('input', { name: 'name', maxlength: 60, placeholder: 'Nhóm VIP XAUUSD', required: true })),
      h('label', { text: 'ID nhóm' }, h('input', { name: 'chat_id', maxlength: 64, placeholder: 'bấm Lấy ID nhóm ở bot', required: true, value: pre.chat_id || null })),
      h('label', { text: 'Bot' }, zlBotSelect(d, pre.bot || (d.bots.length === 1 ? d.bots[0].id : null), { name: 'bot' })),
      h('label', { class: 'row', style: 'flex-direction:row' }, h('input', { type: 'checkbox', name: 'quote_prev', checked: true }), 'Trích tin Entry'),
      h('label', { class: 'row', style: 'flex-direction:row' }, h('input', { type: 'checkbox', name: 'need_entry', checked: true }), 'Cần tin Entry làm mốc'),
      h('label', { class: 'row', style: 'flex-direction:row' }, h('input', { type: 'checkbox', name: 'card', checked: true }), 'Nhận ảnh tổng kết'),
      h('label', { text: 'Symbol gửi Zalo', title: 'Cách nhau bằng dấu phẩy. Để trống = mọi symbol.' }, h('input', { name: 'syms', value: 'XAUUSD', maxlength: 400, placeholder: 'Để trống = mọi symbol' })),
      h('button', { class: 'pri', type: 'submit', text: 'Thêm nhóm' })))
    return out
  }
  // ---------- Mẫu tin nhóm Zalo (cùng chỗ trống/từ khóa với Telegram, xem trước dạng Zalo) ----------
  function zlPrevView(d, key) {
    var r = S.zl.prev && S.zl.prev[key]
    if (!r) return h('div', { 'data-role': 'zlPrev' })
    if (r.error) return h('div', { class: 'err', 'data-role': 'zlPrev', text: r.error })
    var box = h('div', { class: 'tgprev', style: 'white-space:pre-wrap;word-break:break-word;background:var(--panel2);border:1px solid var(--line);border-radius:10px;padding:8px 10px;margin-top:6px;font:14px/1.45 "Segoe UI","Segoe UI Emoji",Roboto,"Noto Sans",Arial,sans-serif' },
      (r.runs || []).map(function (x) {
        var st = x.st || []
        var css = (st.indexOf('b') >= 0 ? 'font-weight:700;' : '') + (st.indexOf('i') >= 0 ? 'font-style:italic;' : '') + (st.indexOf('u') >= 0 ? 'text-decoration:underline;' : '') + (st.indexOf('s') >= 0 ? 'text-decoration:line-through;' : '')
        return h('span', { style: css || null, text: x.text })
      }))
    var kl = d.fmt_meta.kinds.filter(function (y) { return y.key === r.kind })[0]
    return h('div', { 'data-role': 'zlPrev' },
      h('div', { class: 'muted', text: (r.kind ? 'Nhận là: ' + (kl ? kl.label : r.kind) : 'Không khớp từ khóa nào') + ' · ' + (r.used === 'template' ? 'dùng mẫu này' : 'định dạng mặc định') + ' · ' + r.length + '/' + (r.max || d.text_max || 2000) + ' ký tự' }),
      box, (r.warn || []).map(function (w) { return h('div', { class: 'warn', text: w }) }))
  }
  function zlTplEditor(d, g) {
    var meta = d.fmt_meta
    var OB = window.oceanBlocks
    S.zl.tab = S.zl.tab || {}
    var box = h('div', { 'data-role': 'zlTpl' },
      h('p', { class: 'muted', text: OB
        ? 'Mỗi loại thông báo một mẫu riêng cho nhóm Zalo này. Chưa sửa = định dạng mặc định (giống Telegram). Soạn bằng khối, không cần gõ thẻ HTML: Zalo hiện được in đậm (B), nghiêng (I), gạch chân (U), gạch ngang (S). Tối đa ' + (d.text_max || 2000) + ' ký tự một tin.'
        : 'Mỗi loại thông báo một mẫu riêng cho nhóm Zalo này. Chưa sửa = định dạng mặc định (giống Telegram). Zalo hiện được in đậm <b>…</b>, nghiêng <i>…</i>, gạch chân <u>…</u>, gạch ngang <s>…</s>; <code>…</code> hiện như chữ thường. Tối đa ' + (d.text_max || 2000) + ' ký tự một tin.' }),
      OB ? zlGallery(d, g) : h('div', { class: 'toks' }, h('span', { class: 'muted', text: 'Bấm để chèn vào mẫu đang sửa:' }), meta.placeholders.map(function (p) { return h('button', { type: 'button', class: 'tok', 'data-act': 'zlTok', 'data-v': '{' + p.key + '}', title: p.text, text: '{' + p.key + '}' }) })))
    meta.kinds.forEach(function (k) {
      var own = g.tpl && typeof g.tpl[k.key] === 'string'
      var dk = g.id + '|' + k.key
      var text = S.zl.drafts[dk] !== undefined ? S.zl.drafts[dk] : own ? g.tpl[k.key] : k.default_template
      var ta = h('textarea', { name: 'tpl', rows: 6, maxlength: meta.template_max, spellcheck: 'false', 'data-zl-draft': dk, 'aria-label': 'Mẫu ' + k.label, style: 'width:100%;box-sizing:border-box;font:13px/1.45 Consolas,"Cascadia Mono",ui-monospace,monospace', text: text })
      var ed = OB ? OB.editor(ta, { meta: meta, kind: k.key, platform: 'zl', max: d.text_max || 2000, preview: function (t) { return api('POST', zlPath('/preview'), { kind: k.key, template: zlNfc(t) }) } }) : ta
      add(box, h('form', { 'data-form': 'zlTpl', 'data-id': g.id, 'data-kind': k.key, style: 'border-top:1px dashed var(--line);padding-top:6px;margin-top:6px' },
        h('div', { class: 'row' },
          h('b', { text: k.label }),
          h('span', { class: own ? 'badge ok' : 'badge', text: own ? 'Mẫu riêng' : 'Mặc định' }),
          h('span', { class: 'grow' }),
          h('button', { type: 'button', 'data-act': 'zlPreview', 'data-id': g.id, 'data-kind': k.key, text: 'Xem trước' }),
          h('button', { class: 'pri', type: 'submit', text: 'Lưu' }),
          h('button', { type: 'button', 'data-act': 'zlTplReset', 'data-id': g.id, 'data-kind': k.key, disabled: own ? null : true, text: 'Về mặc định' })),
        ed,
        zlPrevView(d, dk)))
    })
    if (OB) OB.tabs(box, { kinds: meta.kinds.map(function (k) { return { key: k.key, label: k.label, own: !!(g.tpl && typeof g.tpl[k.key] === 'string') } }), active: S.zl.tab[g.id], onChange: function (k) { S.zl.tab[g.id] = k } })
    return box
  }
  // 10 mẫu tin có sẵn (src/shared/msg-presets.ts, Beta), cùng bộ với Telegram.
  function zlGallery(d, g) {
    return window.oceanBlocks.gallery({
      meta: d.fmt_meta, platform: 'zl', open: !g.tpl || Object.keys(g.tpl).length === 0,
      current: function () { return (S.zl.tab && S.zl.tab[g.id]) || 'entry' },
      onOne: function (k, t, name) {
        S.zl.drafts[g.id + '|' + k] = t
        S.zl.tab[g.id] = k
        render()
        toast('Đã nạp mẫu "' + name + '". Sửa tiếp nếu cần rồi bấm Lưu.')
      },
      onAll: function (map, name) {
        ask('Lưu mẫu "' + name + '" cho cả 6 loại thông báo của nhóm Zalo "' + g.name + '"? Mẫu riêng hiện có của nhóm sẽ được thay.', null, function () {
          return call('PATCH', zlPath('/groups/' + g.id), { tpl: map }).then(function (r) {
            if (!r) return
            d.fmt_meta.kinds.forEach(function (k) { delete S.zl.drafts[g.id + '|' + k.key] })
            toast('Đã lưu mẫu "' + name + '" cho cả 6 loại')
            return zlReload()
          })
        }, { ok: 'Áp cả 6 loại' })
      },
    })
  }
  acts.zlPreview = function (t) {
    var f = t.closest('form')
    var key = t.getAttribute('data-id') + '|' + t.getAttribute('data-kind')
    return api('POST', zlPath('/preview'), { kind: t.getAttribute('data-kind'), template: zlNfc(val(f, 'tpl')) })
      .then(function (r) { S.zl.prev[key] = r }).catch(function (e) { S.zl.prev[key] = { error: e && e.message ? e.message : String(e) } }).then(render)
  }
  acts.zlTplReset = function (t) {
    var id = t.getAttribute('data-id')
    var k = t.getAttribute('data-kind')
    zlAsk('Bỏ mẫu riêng của loại này, dùng lại định dạng mặc định?', function () {
      var b = {}
      b[k] = null
      return call('PATCH', zlPath('/groups/' + id), { tpl: b }).then(function (r) { if (r) { delete S.zl.drafts[id + '|' + k]; toast('Đã về định dạng mặc định'); return zlReload() } })
    }, { ok: 'Về mặc định' })
  }
  forms.zlTpl = function (f) {
    var id = f.getAttribute('data-id')
    var k = f.getAttribute('data-kind')
    var b = {}
    b[k] = zlNfc(val(f, 'tpl'))
    call('PATCH', zlPath('/groups/' + id), { tpl: b }).then(function (r) { if (r) { delete S.zl.drafts[id + '|' + k]; toast('Đã lưu mẫu'); return zlReload() } })
  }
  var zlLastTa = null
  root.addEventListener('focusin', function (ev) { var el = ev.target; if (el && el.tagName === 'TEXTAREA' && el.hasAttribute('data-zl-draft')) zlLastTa = el })
  root.addEventListener('input', function (ev) {
    var el = ev.target
    var k = el && el.getAttribute ? el.getAttribute('data-zl-draft') : null
    if (k && S.zl) S.zl.drafts[k] = el.value
  })
  root.addEventListener('toggle', function (ev) {
    var el = ev.target
    if (el && el.getAttribute && el.getAttribute('data-role') === 'zlGuide' && S.zl) S.zl.guide = el.open
  }, true)
  acts.zlTok = function (t) {
    var box = t.closest('[data-role="zlTpl"]')
    var ta = zlLastTa && box && box.contains(zlLastTa) ? zlLastTa : (box ? box.querySelector('textarea[name="tpl"]') : null)
    if (!ta) return
    var v = t.getAttribute('data-v')
    var a = ta.selectionStart === null || ta.selectionStart === undefined ? ta.value.length : ta.selectionStart
    var e = ta.selectionEnd === null || ta.selectionEnd === undefined ? a : ta.selectionEnd
    ta.value = ta.value.slice(0, a) + v + ta.value.slice(e)
    ta.focus()
    try { ta.setSelectionRange(a + v.length, a + v.length) } catch (x) { /* trình duyệt cũ */ }
    S.zl.drafts[ta.getAttribute('data-zl-draft')] = ta.value
  }
  acts.zlEdit = function (t) { var k = t.getAttribute('data-k'); if (S.zl.edit[k]) delete S.zl.edit[k]; else S.zl.edit[k] = true; render() }
  acts.zlCheckBot = function (t) {
    return call('POST', zlPath('/bots/' + t.getAttribute('data-id') + '/check')).then(function (r) { if (r && r.check) toast(r.check.ok ? 'Token đúng' : r.check.summary, !r.check.ok); return zlReload() })
  }
  acts.zlDiscover = function (t) {
    var id = t.getAttribute('data-id')
    return api('POST', zlPath('/bots/' + id + '/discover')).then(function (r) { S.zl.found[id] = { chats: r.chats || [] } })
      .catch(function (e) { S.zl.found[id] = { error: e && e.message ? e.message : String(e) } }).then(render)
  }
  acts.zlUseId = function (t) {
    S.zl.prefill = { chat_id: t.getAttribute('data-v'), bot: t.getAttribute('data-bot') }
    render()
    var f = root.querySelector('[data-role="zlAddGroup"]')
    var n = f ? f.elements.namedItem('name') : null
    if (n) { n.focus(); try { n.scrollIntoView({ block: 'center', behavior: 'smooth' }) } catch (x) { /* trình duyệt cũ */ } }
    toast('Đã điền ID nhóm. Đặt tên nhóm rồi bấm Thêm nhóm')
  }
  acts.zlCheckGroup = function (t) {
    return call('POST', zlPath('/groups/' + t.getAttribute('data-id') + '/check')).then(function (r) { if (r && r.check) toast(r.check.ok ? 'Đạt' : r.check.summary, !r.check.ok); return zlReload() })
  }
  acts.zlTestGroup = function (t) {
    var id = t.getAttribute('data-id')
    zlAsk('Gửi một tin thử vào nhóm “' + t.getAttribute('data-name') + '”? Tin này tính vào hạn mức tin hàng tháng của bot Zalo.', function () {
      return call('POST', zlPath('/groups/' + id + '/test')).then(zlDone('Đã gửi tin thử. Mở nhóm Zalo xem đã có tin chưa'))
    }, { ok: 'Gửi thử' })
  }
  acts.zlDelBot = function (t) {
    var n = Number(t.getAttribute('data-n'))
    var id = t.getAttribute('data-id')
    zlAsk('Xóa bot Zalo “' + t.getAttribute('data-name') + '”? ' + (n > 0 ? n + ' nhóm đang dùng bot này sẽ về “chưa gán bot” và ngừng nhận tín hiệu.' : 'Token sẽ bị xóa.'), function () {
      delete S.zl.found[id]
      return call('DELETE', zlPath('/bots/' + id), null).then(zlDone('Đã xóa bot Zalo'))
    }, { ok: 'Xóa', danger: true })
  }
  acts.zlDelGroup = function (t) {
    var id = t.getAttribute('data-id')
    zlAsk('Xóa nhóm Zalo “' + t.getAttribute('data-name') + '” khỏi danh sách? Bot vẫn ở trong nhóm trên Zalo, chỉ là không gửi tín hiệu vào đó nữa.', function () {
      return call('DELETE', zlPath('/groups/' + id), null).then(zlDone('Đã xóa nhóm khỏi danh sách'))
    }, { ok: 'Xóa', danger: true })
  }
  forms.zlAddBot = function (f) { call('POST', zlPath('/bots'), { name: zlNfc(val(f, 'name')), token: val(f, 'token') }).then(zlDone('Đã lưu bot Zalo. Bấm Kiểm tra để xem token đúng chưa')) }
  forms.zlEditBot = function (f) {
    var id = f.getAttribute('data-id')
    var body = { name: zlNfc(val(f, 'name')) }
    if (val(f, 'token').trim()) body.token = val(f, 'token')
    call('PATCH', zlPath('/bots/' + id), body).then(function (r) { if (r) { delete S.zl.edit['b' + id]; toast('Đã lưu bot'); return zlReload() } })
  }
  forms.zlAddGroup = function (f) {
    var ck = function (n) { var e = f.elements.namedItem(n); return e ? e.checked : true }
    var body = { name: zlNfc(val(f, 'name')), chat_id: val(f, 'chat_id').trim(), bot: val(f, 'bot') || null, quote_prev: ck('quote_prev'), need_entry: ck('need_entry'), card: ck('card'), syms: val(f, 'syms') }
    call('POST', zlPath('/groups'), body).then(function (r) { if (r) { S.zl.prefill = null; toast(body.bot ? 'Đã thêm nhóm. Bấm Gửi thử để chắc bot đã ở trong nhóm' : 'Đã thêm nhóm (chưa gán bot)'); return zlReload() } })
  }
  forms.zlEditGroup = function (f) {
    var id = f.getAttribute('data-id')
    call('PATCH', zlPath('/groups/' + id), { name: zlNfc(val(f, 'name')), chat_id: val(f, 'chat_id').trim() }).then(function (r) { if (r) { delete S.zl.edit['c' + id]; toast('Đã lưu nhóm'); return zlReload() } })
  }
  forms.zlGroupFollow = function (f) {
    var v = val(f, 'follow')
    call('PATCH', zlPath('/groups/' + f.getAttribute('data-id')), { follow: v }).then(zlDone(v.trim() ? 'Đã lưu link theo dõi của nhóm' : 'Đã lưu: ảnh gửi vào nhóm này không có dải link theo dõi'))
  }
  forms.zlGroupSyms = function (f) {
    var v = val(f, 'syms')
    call('PATCH', zlPath('/groups/' + f.getAttribute('data-id')), { syms: v }).then(zlDone(v.trim() ? 'Đã lưu symbol gửi Zalo của nhóm' : 'Đã lưu: nhóm nhận mọi symbol'))
  }
  root.addEventListener('change', function (ev) {
    var el = ev.target
    var k = el && el.getAttribute ? el.getAttribute('data-change') : null
    if (k === 'zlServer') { S.zl.server = el.value; S.zl.d = null; S.zl.edit = {}; S.zl.found = {}; S.zl.drafts = {}; S.zl.prev = {}; S.zl.prefill = null; S.zl.guide = undefined; render(); zlReload() }
    else if (k === 'zlGroupBot') call('PATCH', zlPath('/groups/' + el.getAttribute('data-id')), { bot: el.value || null }).then(zlDone(el.value ? 'Đã gán bot. Bấm Gửi thử để chắc bot đã ở trong nhóm' : 'Đã bỏ gán bot'))
    else if (k === 'zlFlag') {
      var body = {}
      body[el.getAttribute('data-k')] = el.checked
      call('PATCH', zlPath('/groups/' + el.getAttribute('data-id')), body).then(zlDone('Đã lưu'))
    }
  })
`

/** CSS riêng tab Zalo (chèn vào CSS trang sau CSS chung). */
export const ZL_CSS = `
.zldiff{margin:4px 0 12px;padding-left:18px;line-height:1.5}
.zlguide>summary{cursor:pointer;font-weight:700}
.zlguide ol{margin:8px 0 0;padding-left:22px;line-height:1.55}
.zlguide li{margin:4px 0}
.zlfound{border:1px dashed var(--line);border-radius:8px;padding:5px 8px;margin-top:6px}
@media (max-width:640px){.zlfound .grow{flex:1 1 100%}}
`

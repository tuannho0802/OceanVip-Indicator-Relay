/**
 * Phần "Cảnh báo hệ thống" trong tab Telegram của trang quản lý Worker (worker/src/health.ts): chọn nhóm nhận cảnh báo, bật/tắt từng loại,
 * ngưỡng phút, gửi thử, xem sự cố đang có. Chèn vào CLIENT_JS (ui.ts) ngay sau TG_JS, dùng chung h(), add(), call(), toast(), S, acts, forms,
 * tgPath(), tgDone() của tab Telegram. tgView() gọi hcView(d) ở cuối.
 * LƯU Ý: nằm trong String.raw nên KHÔNG dùng dấu huyền và chuỗi "dollar + ngoặc nhọn" trong mã JS.
 */
export const HC_JS = String.raw`
  // ---------- Cảnh báo hệ thống qua Telegram (worker/src/health.ts) ----------
  var HC_LABEL = {
    vps: 'VPS mất liên lạc với Worker (Worker phát hiện, vì VPS sập thì không tự báo được)',
    term: 'Terminal mất liên lạc hoặc mất kết nối sàn (VPS phát hiện)',
    algo: 'Algo Trading bị tắt trên terminal (VPS phát hiện, cần EA bản mới)',
    tg: 'Gửi tín hiệu sang Telegram bị lỗi hoặc ứ'
  }
  var HC_MIN = { vps: ['vps_min', 3, 120], term: ['term_min', 1, 120], tg: ['tg_min', 2, 120] }
  function hcPlain(t) { return String(t).replace(/<[^>]*>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&') }
  function hcView(d) {
    var hc = d.health
    if (!hc) return null
    var cfg = hc.cfg
    var out = h('div', { 'data-role': 'hc' })
    add(out, h('h2', { text: 'Cảnh báo hệ thống' }))
    add(out, h('div', { class: 'note', text: 'Bot báo vào nhóm bạn chọn khi VPS hoặc terminal mất liên lạc, Algo Trading bị tắt, hoặc gửi tín hiệu sang Telegram bị lỗi; báo thêm một tin khi đã hồi phục. Nên dùng một nhóm riêng cho quản trị. Sự cố chập chờn không báo lặp quá một lần mỗi 15 phút. Cấu hình tự đồng bộ với bản cài trên VPS.' }))
    var f = h('form', { class: 'card', 'data-form': 'hcSave' })
    add(f, h('h3', { text: 'Nhóm nhận cảnh báo' }))
    if (d.chats.length === 0) add(f, h('p', { class: 'muted', 'data-fx-key': 'empty-hc-chats', text: 'Chưa có nhóm nào. Thêm nhóm ở trên trước.' }))
    d.chats.forEach(function (c) {
      var on = cfg.chats.indexOf(c.id) >= 0
      add(f, h('label', { class: 'row', style: 'flex-direction:row' },
        h('input', { type: 'checkbox', name: 'hcChat', value: c.id, checked: on ? true : null, disabled: !c.bot && !on ? true : null }),
        c.name + (c.bot ? '' : ' (chưa gán bot)') + (c.enabled ? '' : ' · đang tắt nhận tín hiệu')))
    })
    add(f, h('h3', { text: 'Loại cảnh báo' }))
    ;['vps', 'term', 'algo', 'tg'].forEach(function (k) {
      var row = h('div', { class: 'row' },
        h('label', { class: 'row', style: 'flex-direction:row' }, h('input', { type: 'checkbox', name: 'hc_' + k, checked: cfg[k] ? true : null }), HC_LABEL[k]))
      var m = HC_MIN[k]
      if (m) add(row, h('label', { class: 'row hcmin', style: 'flex-direction:row' }, 'sau', h('input', { type: 'number', name: m[0], min: m[1], max: m[2], value: cfg[m[0]], style: 'width:5em' }), 'phút'))
      add(f, row)
    })
    add(f, h('div', { class: 'row' },
      h('button', { class: 'pri', type: 'submit', text: 'Lưu cảnh báo' }),
      h('button', { type: 'button', 'data-act': 'hcTest', text: 'Gửi thử' })))
    if (hc.missing && hc.missing.length) add(f, h('div', { class: 'warn', text: 'Có ' + hc.missing.length + ' nhóm đã chọn không còn hoặc chưa gán bot: các nhóm đó sẽ không nhận cảnh báo.' }))
    add(out, f)
    var now = Math.floor(Date.now() / 1000)
    var items = (hc.active || []).map(function (a) {
      return h('li', { text: hcPlain(a.text) + ' · từ ' + ago(Math.max(0, now - a.since)) + (a.sent ? '' : ' (chưa đủ ngưỡng để báo)') })
    })
    Object.keys(hc.errors || {}).forEach(function (id) {
      var c = d.chats.filter(function (x) { return x.id === id })[0]
      items.push(h('li', { text: 'Gửi cảnh báo tới “' + (c ? c.name : id) + '” lỗi: ' + hc.errors[id].error }))
    })
    if (items.length) add(out, h('div', { class: 'warn', 'data-role': 'hcActive' }, h('b', { text: 'Worker đang thấy:' }), h('ul', null, items)))
    else if (cfg.chats.length) add(out, h('p', { class: 'muted', 'data-role': 'hcActive', text: 'Worker không thấy sự cố nào ở VPS này.' + (hc.probe && hc.probe.at ? ' Lần dò VPS qua tunnel gần nhất: ' + (hc.probe.fails ? 'lỗi (' + hc.probe.error + ')' : 'được') + ', ' + ago(Math.max(0, now - hc.probe.at)) + '.' : '') }))
    add(out, h('p', { class: 'muted', text: 'Terminal và Algo Trading do bản cài trên VPS theo dõi (xem ở trang Cài đặt của VPS). Worker theo dõi VPS mất liên lạc và việc gửi tín hiệu sang Telegram.' }))
    return out
  }
  forms.hcSave = function (f) {
    var body = { chats: [] }
    f.querySelectorAll('input[name="hcChat"]').forEach(function (i) { if (i.checked) body.chats.push(i.value) })
    ;['vps', 'term', 'algo', 'tg'].forEach(function (k) {
      var i = f.elements.namedItem('hc_' + k)
      if (i) body[k] = i.checked
      var m = HC_MIN[k]
      if (m && f.elements.namedItem(m[0])) body[m[0]] = Number(val(f, m[0]))
    })
    call('PATCH', tgPath('/health'), body).then(tgDone(body.chats.length ? 'Đã lưu. Bấm Gửi thử để xem nhóm nhận được tin chưa' : 'Đã lưu: chưa chọn nhóm nào nên không gửi cảnh báo'))
  }
  acts.hcTest = function (t) {
    t.disabled = true
    call('POST', tgPath('/health/test')).then(function (r) {
      t.disabled = false
      if (!r) return
      var bad = r.results.filter(function (x) { return !x.ok })
      toast(bad.length ? 'Chưa gửi được tới: ' + bad.map(function (x) { return x.name + ' (' + x.error + ')' }).join(', ') : 'Đã gửi tin thử tới ' + r.results.length + ' nhóm', bad.length > 0)
    })
  }
`

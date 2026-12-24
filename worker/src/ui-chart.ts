/**
 * Trang Worker: ảnh chart vị thế kèm tin Entry (bản 0.1.7 chart-capture, 0.1.8 chart-style). Một khối trên mỗi thẻ nhóm Telegram/Zalo:
 *  - công tắc "Gửi ảnh chart kèm tin Entry" (đi chung handler tgChatFlag / zlFlag với các công tắc khác, PATCH {chart});
 *  - "Kiểu ảnh" riêng của nhóm (PATCH {chart_style: {...}}; null = về mặc định): chữ BUY/SELL hay LONG/SHORT, nền tối/sáng, khung nến
 *    (mặc định theo khung Entry), màu nến tăng/giảm/râu nến. Cùng trường với bản cài (src/shared/chart-style.ts), đồng bộ hai chiều;
 *  - nút "Xem trước ảnh" (POST /api/chart/:server/preview {group, style}: VPS dựng ảnh từ tín hiệu Entry gần nhất theo kiểu đang chọn).
 * Ảnh giữ trong S.chart để render() vẽ lại.
 * LƯU Ý: nằm trong String.raw nên KHÔNG dùng dấu huyền và chuỗi "${" trong mã JS.
 */
export const CHART_JS = String.raw`
  S.chart = S.chart || { prev: {}, open: {} }
  S.chart.open = S.chart.open || {}
  var CHART_DEF = { labels: 'buy_sell', theme: 'dark', up: '#089981', down: '#f23645', wick: '', tf: 'entry', bars: 60, src: '', check: '' }
  var CHART_BARS = [30, 45, 60, 90, 120, 150]
  var CHART_REASON = {no_bars: 'EA chưa gửi nến (cần EA MT5 0.12.0 / MT4 0.11.0)', not_synced: 'lịch sử nến trên terminal chưa cập nhật', no_ticks: 'symbol không có giá mới (sàn đóng?)', stale: 'nến của EA dừng trước giờ Entry', future: 'giờ nến lệch giờ sàn/đồng hồ VPS', old_snapshot: 'nến lấy trước giờ Entry', too_few: 'quá ít nến trước Entry', price_far: 'giá nến không khớp giá Entry', gap: 'lịch sử nến có lỗ (thiếu nến giữa chừng)', cross_missing: 'kiểm chéo: terminal kiểm chéo chưa có nến đúng giờ', cross_mismatch: 'kiểm chéo: nến các terminal không khớp', main_missing: 'terminal vẽ ảnh chưa trả nến', old_ea: 'EA cũ không được lấy nến (cần biên dịch EA mới)'}
  var CHART_TFS = ['entry', 'M1', 'M3', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1']
  function chartHex(v) { var s = String(v || '').trim().toLowerCase(); return /^#[0-9a-f]{6}$/.test(s) ? s : '' }
  function chartStyleOf(g) {
    var s = {}, k
    for (k in CHART_DEF) s[k] = CHART_DEF[k]
    var x = (g && g.chart_style) || {}
    for (k in x) if (k in CHART_DEF) s[k] = x[k]
    s.up = chartHex(s.up) || CHART_DEF.up
    s.down = chartHex(s.down) || CHART_DEF.down
    s.wick = chartHex(s.wick)
    if (CHART_TFS.indexOf(s.tf) < 0) s.tf = 'entry'
    s.bars = CHART_BARS.indexOf(Number(s.bars)) < 0 ? 60 : Number(s.bars)
    s.src = /^[0-9]{3,12}$/.test(String(s.src || '')) ? String(s.src) : ''
    s.check = s.check === 'off' ? 'off' : ''
    return s
  }
  function chartStyleText(s) {
    return (s.theme === 'light' ? 'Nền sáng' : 'Nền tối') + ' · ' + (s.labels === 'long_short' ? 'LONG/SHORT' : 'BUY/SELL') + ' · ' + (s.tf === 'entry' ? 'nến theo khung Entry' : 'nến ' + s.tf) + ' · ' + s.bars + ' nến · ' + (s.src ? 'nến từ ' + s.src : 'nến theo cài đặt chung') + (s.check === 'off' ? ' · không kiểm chéo' : '')
  }
  function chartDescribe(i) {
    if (!i) return ''
    if (i.sample) return 'Chưa có tín hiệu Entry nào: ảnh dùng tín hiệu mẫu (BUY XAUUSD M3), không có nến.'
    var tf = i.chart_tf && i.chart_tf !== String(i.tf || '').toUpperCase() ? (i.tf || '') + ' · nến ' + i.chart_tf : (i.tf || '')
    var src = i.source ? ' · cài đặt: ' + (i.source.main ? 'vẽ bằng tài khoản ' + i.source.main : 'tự chọn terminal') + (i.source.check && i.source.check.length ? ', kiểm chéo ' + i.source.check.join(', ') : ', không kiểm chéo') : ''
    var from = i.from ? ' · ảnh này vẽ bằng nến tài khoản ' + (i.from.login || i.from.tid) + (i.from.native ? ' (' + (i.chart_tf || i.tf) + ' của chính terminal)' : ' (gộp từ M' + i.from.src_tf + ')') : ''
    return 'Tín hiệu Entry gần nhất #' + i.signal + ': ' + String(i.side || '').toUpperCase() + ' ' + (i.symbol || '') + ' ' + tf + src + ' · ' + (i.candles ? 'có nến từ EA, đã kiểm đúng giờ Entry, liền mạch' + from : 'không có nến đúng giờ, ảnh thật sẽ KHÔNG gửi: ' + (CHART_REASON[i.reason] || CHART_REASON.no_bars) + (i.detail ? ' (' + i.detail + ')' : ''))
  }
  function chartSel(key, k, opts, cur, label) {
    return h('select', { 'data-change': 'chartStyle', 'data-key': key, 'data-sk': k, 'aria-label': label }, opts.map(function (o) { return h('option', { value: o[0], text: o[1], selected: o[0] === cur ? true : null }) }))
  }
  function chartField(label, ctrl, tip) { return h('label', { class: 'chart-f', title: tip || null }, h('span', { class: 'muted', text: label }), ctrl) }
  function chartColor(key, k, cur, label, off) {
    return h('input', { type: 'color', class: 'chart-color', 'data-change': 'chartStyle', 'data-key': key, 'data-sk': k, value: cur, 'aria-label': label, disabled: off ? true : null })
  }
  function chartStyleBox(key, s) {
    return h('details', { class: 'chart-style', 'data-chart-open': key, open: S.chart.open[key] ? true : null },
      h('summary', null, h('b', { text: 'Kiểu ảnh' }), ' ', h('span', { class: 'muted', text: chartStyleText(s) })),
      h('div', { class: 'chart-grid' },
        chartField('Số nến trước Entry', chartSel(key, 'bars', CHART_BARS.map(function (n) { return [String(n), n + ' nến'] }), String(s.bars), 'Số nến trước Entry'), 'Số nến vẽ bên trái Entry (mặc định 60). Ảnh chỉ gửi khi đủ chừng này nến liền mạch, không có lỗ lịch sử.'),
        chartField('Nến lấy từ (số tài khoản)', h('input', { 'data-change': 'chartStyle', 'data-key': key, 'data-sk': 'src', value: s.src, inputmode: 'numeric', maxlength: 12, placeholder: 'trống = theo cài đặt chung', 'aria-label': 'Nến lấy từ tài khoản' }), 'Terminal có nến được vẽ lên ảnh của nhóm này. Trống = theo bảng Terminal lấy nến ở tab Cài đặt VPS (Tự động: ưu tiên MT5 có nến M3).'),
        chartField('Kiểm chéo', chartSel(key, 'check', [['', 'Theo cài đặt chung'], ['off', 'Tắt cho nhóm này']], s.check, 'Kiểm chéo nến'), 'Theo cài đặt chung = dùng các terminal Kiểm chéo ở tab Cài đặt VPS (ảnh chỉ gửi khi nến khớp). Tắt = nhóm này không kiểm chéo.'),
        chartField('Chữ trên ảnh', chartSel(key, 'labels', [['buy_sell', 'BUY / SELL'], ['long_short', 'LONG / SHORT']], s.labels, 'Chữ hướng lệnh trên ảnh'), 'BUY/SELL (mặc định) hoặc LONG/SHORT: nhãn đầu ảnh, ô Entry, nhãn trên đường Entry và chú thích ảnh.'),
        chartField('Nền', chartSel(key, 'theme', [['dark', 'Tối'], ['light', 'Sáng']], s.theme, 'Nền ảnh'), 'Nền tối (mặc định, kiểu TradingView) hoặc nền sáng.'),
        chartField('Khung nến', chartSel(key, 'tf', CHART_TFS.map(function (t) { return [t, t === 'entry' ? 'Theo Entry' : t] }), s.tf, 'Khung nến'), 'Theo Entry (mặc định) = cùng khung của tín hiệu. Chọn khung khác để ảnh vẽ nến khung đó.'),
        chartField('Nến tăng', chartColor(key, 'up', s.up, 'Màu nến tăng')),
        chartField('Nến giảm', chartColor(key, 'down', s.down, 'Màu nến giảm')),
        chartField('Râu nến', h('span', { class: 'row', style: 'flex-direction:row;gap:8px' },
          chartColor(key, 'wick', s.wick || '#787b86', 'Màu râu nến', !s.wick),
          h('label', { class: 'row', style: 'flex-direction:row' }, h('input', { type: 'checkbox', 'data-change': 'chartStyle', 'data-key': key, 'data-sk': 'wick_same', checked: s.wick ? null : true }), 'Theo thân')), 'Bỏ chọn "Theo thân" để mọi râu nến dùng một màu.'),
        h('button', { 'data-act': 'chartStyleReset', 'data-key': key, title: 'Nền tối, BUY/SELL, màu nến TradingView, râu theo thân, nến theo khung Entry.', text: 'Về mặc định' })))
  }
  function chartBlock(kind, server, g) {
    var key = kind + ':' + g.id
    var p = S.chart.prev[key]
    var flag = kind === 'tg' ? 'tgChatFlag' : 'zlFlag'
    var s = chartStyleOf(g)
    var tip = 'Bật = mỗi tin Entry gửi vào nhóm này kèm một ảnh chart nến có hộp vị thế, đường Entry, SL, TP1, TP2, TP3 đúng giá tín hiệu. Tin chữ vẫn gửi ngay, ảnh do VPS dựng và gửi sau vài giây' + (kind === 'zl' ? ' (mỗi ảnh tính vào hạn mức tin của bot Zalo).' : '.')
    return h('div', { class: 'chart-blk', 'data-chart': key, 'data-server': server, 'data-style': JSON.stringify(s) },
      h('div', { class: 'row' },
        h('label', { class: 'row', style: 'flex-direction:row', title: tip }, h('input', { type: 'checkbox', class: 'sw', 'data-change': flag, 'data-k': 'chart', 'data-id': g.id, checked: g.chart ? true : null }), 'Gửi ảnh chart kèm tin Entry'),
        h('span', { class: 'grow' }),
        h('button', { 'data-act': 'chartPreview', 'data-key': key, 'data-server': server, title: 'Dựng ảnh từ tín hiệu Entry gần nhất theo kiểu ảnh đang chọn của nhóm này. Không gửi gì.', text: p && p.busy ? 'Đang dựng ảnh…' : 'Xem trước ảnh' })),
      chartStyleBox(key, s),
      p && p.err ? h('div', { class: 'warn', text: p.err }) : null,
      p && p.src ? h('div', { class: 'chart-prev' }, h('div', { class: 'muted', text: chartDescribe(p.info) }), h('img', { src: p.src, alt: 'Ảnh chart vị thế xem trước' })) : null)
  }
  /** Kiểu đang hiện trong khối (để xem trước cả khi chưa lưu xong). */
  function chartCur(key) {
    var blk = root.querySelector('[data-chart="' + key + '"]')
    var s = {}
    try { s = JSON.parse(blk.getAttribute('data-style') || '{}') } catch (e) { s = {} }
    if (!blk) return s
    blk.querySelectorAll('[data-change="chartStyle"]').forEach(function (c) {
      var k = c.getAttribute('data-sk')
      if (k === 'wick_same') { if (c.checked) s.wick = '' }
      else if (k === 'wick') { if (!c.disabled) s.wick = c.value }
      else if (k === 'bars') s.bars = Number(c.value)
      else s[k] = c.value
    })
    return s
  }
  function chartSave(key, part) {
    var i = key.indexOf(':')
    var kind = key.slice(0, i), id = key.slice(i + 1)
    var path = kind === 'tg' ? '/api/tg/' + S.tg.server + '/chats/' + id : '/api/zl/' + S.zl.server + '/groups/' + id
    return call('PATCH', path, { chart_style: part }).then(function (r) {
      if (!r) return
      toast(part === null ? 'Đã đưa kiểu ảnh chart của nhóm về mặc định' : 'Đã lưu kiểu ảnh chart của nhóm')
      return kind === 'tg' ? tgReload() : zlReload()
    })
  }
  acts.chartStyleReset = function (t) { return chartSave(t.getAttribute('data-key'), null) }
  acts.chartPreview = function (t) {
    var key = t.getAttribute('data-key')
    var server = t.getAttribute('data-server')
    var p = S.chart.prev[key] = S.chart.prev[key] || {}
    var style = chartCur(key)
    p.busy = true
    p.err = ''
    render()
    return api('POST', '/api/chart/' + server + '/preview', { group: key.slice(key.indexOf(':') + 1), style: style }).then(function (r) {
      p.busy = false
      if (r && r.ok && r.png) { p.src = 'data:image/png;base64,' + r.png; p.info = r.info; p.err = '' }
      else p.err = (r && (r.why || r.message)) || 'VPS không dựng được ảnh chart.'
      render()
    }, function (e) { p.busy = false; p.err = (e && e.message) || 'Lỗi mạng'; render() })
  }
  root.addEventListener('change', function (ev) {
    var el = ev.target
    if (!el || !el.getAttribute || el.getAttribute('data-change') !== 'chartStyle') return
    var key = el.getAttribute('data-key')
    var k = el.getAttribute('data-sk')
    var part = {}
    if (k === 'wick_same') {
      var blk = root.querySelector('[data-chart="' + key + '"]')
      var wc = blk ? blk.querySelector('[data-sk="wick"]') : null
      part.wick = el.checked ? '' : (wc ? wc.value : '#787b86')
    } else if (k === 'bars') part.bars = Number(el.value)
    else part[k] = el.value
    chartSave(key, part)
  })
  // Nhớ khối "Kiểu ảnh" nào đang mở khi trang dựng lại (toggle không nổi lên nên bắt ở pha capture).
  root.addEventListener('toggle', function (ev) {
    var el = ev.target
    if (el && el.getAttribute && el.getAttribute('data-chart-open')) S.chart.open[el.getAttribute('data-chart-open')] = el.open
  }, true)
`

export const CHART_CSS = `
.chart-blk{display:grid;gap:6px;margin-top:6px}
.chart-prev{display:grid;gap:6px}
.chart-prev img{display:block;width:100%;max-width:960px;height:auto;border-radius:8px;border:1px solid var(--line,#2a2e39);background:#131722}
.chart-style{border:1px solid var(--line,#2a2e39);border-radius:8px;padding:0 10px}
.chart-style[open]{padding-bottom:10px}
.chart-style summary{cursor:pointer;padding:8px 0}
.chart-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px 14px;align-items:end}
.chart-f{display:grid;gap:4px;min-width:0}
.chart-f select{width:100%;min-width:0}
.chart-color{width:46px;height:32px;padding:2px;border-radius:6px;border:1px solid var(--line,#2a2e39);background:transparent;cursor:pointer}
.chart-color:disabled{opacity:.35;cursor:not-allowed}
@media (max-width:560px){.chart-grid{grid-template-columns:repeat(2,minmax(0,1fr))}}
`

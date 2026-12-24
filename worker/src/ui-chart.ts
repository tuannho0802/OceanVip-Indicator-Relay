/**
 * Trang Worker: ảnh chart vị thế kèm tin Entry (bản 0.1.7, chart-capture). Một khối trên mỗi thẻ nhóm Telegram/Zalo:
 * công tắc "Gửi ảnh chart kèm tin Entry" (đi chung handler tgChatFlag / zlFlag với các công tắc khác, PATCH {chart}) và nút
 * "Xem trước ảnh" (POST /api/chart/:server/preview, VPS dựng ảnh từ tín hiệu Entry gần nhất). Ảnh giữ trong S.chart để render() vẽ lại.
 */
export const CHART_JS = String.raw`
  S.chart = S.chart || { prev: {} }
  function chartDescribe(i) {
    if (!i) return ''
    if (i.sample) return 'Chưa có tín hiệu Entry nào: ảnh dùng tín hiệu mẫu (BUY XAUUSD M3), không có nến.'
    return 'Tín hiệu Entry gần nhất #' + i.signal + ': ' + String(i.side || '').toUpperCase() + ' ' + (i.symbol || '') + ' ' + (i.tf || '') + ' · ' + (i.candles ? 'có nến từ EA' : 'chưa có nến (EA chưa gửi hoặc EA cũ: cần EA MT5 0.10.0 / MT4 0.9.0)')
  }
  function chartBlock(kind, server, g) {
    var key = kind + ':' + g.id
    var p = S.chart.prev[key]
    var flag = kind === 'tg' ? 'tgChatFlag' : 'zlFlag'
    var tip = 'Bật = mỗi tin Entry gửi vào nhóm này kèm một ảnh chart nến có hộp vị thế Long/Short, đường Entry, SL, TP1, TP2, TP3 đúng giá tín hiệu. Tin chữ vẫn gửi ngay, ảnh do VPS dựng và gửi sau vài giây' + (kind === 'zl' ? ' (mỗi ảnh tính vào hạn mức tin của bot Zalo).' : '.')
    return h('div', { class: 'chart-blk', 'data-chart': key },
      h('div', { class: 'row' },
        h('label', { class: 'row', style: 'flex-direction:row', title: tip }, h('input', { type: 'checkbox', class: 'sw', 'data-change': flag, 'data-k': 'chart', 'data-id': g.id, checked: g.chart ? true : null }), 'Gửi ảnh chart kèm tin Entry'),
        h('span', { class: 'grow' }),
        h('button', { 'data-act': 'chartPreview', 'data-key': key, 'data-server': server, text: p && p.busy ? 'Đang dựng ảnh…' : 'Xem trước ảnh' })),
      p && p.err ? h('div', { class: 'warn', text: p.err }) : null,
      p && p.src ? h('div', { class: 'chart-prev' }, h('div', { class: 'muted', text: chartDescribe(p.info) }), h('img', { src: p.src, alt: 'Ảnh chart vị thế xem trước' })) : null)
  }
  acts.chartPreview = function (t) {
    var key = t.getAttribute('data-key')
    var server = t.getAttribute('data-server')
    var p = S.chart.prev[key] = S.chart.prev[key] || {}
    p.busy = true
    p.err = ''
    render()
    return api('POST', '/api/chart/' + server + '/preview', {}).then(function (r) {
      p.busy = false
      if (r && r.ok && r.png) { p.src = 'data:image/png;base64,' + r.png; p.info = r.info; p.err = '' }
      else p.err = (r && (r.why || r.message)) || 'VPS không dựng được ảnh chart.'
      render()
    }, function (e) { p.busy = false; p.err = (e && e.message) || 'Lỗi mạng'; render() })
  }
`

export const CHART_CSS = `
.chart-blk{display:grid;gap:6px;margin-top:6px}
.chart-prev{display:grid;gap:6px}
.chart-prev img{display:block;width:100%;max-width:960px;height:auto;border-radius:8px;border:1px solid var(--line,#2a2e39);background:#131722}
`

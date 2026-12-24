import { SKIP_HINT, skipMeta } from '../../src/shared/msg-skip'

/**
 * Khối "Loại tin gửi vào nhóm" (bỏ qua từng loại tin theo nhóm, msg-skip) dùng chung cho tab Telegram và tab Zalo của trang quản lý Worker:
 * đoạn JS chèn vào CLIENT_JS (ui.ts) SAU TG_JS và ZL_JS (dùng h(), call(), tgPath, zlPath, tgDone, zlDone, tgReload, zlReload).
 * Công tắc bật = gửi loại tin đó vào nhóm, tắt = bỏ qua. Entry luôn bật và khóa. Danh sách loại lấy thẳng từ src/shared/msg-skip.ts lúc build.
 * LƯU Ý: nằm trong String.raw nên KHÔNG dùng dấu huyền và chuỗi đô-la-ngoặc-nhọn trong mã JS (chỉ dòng SKIP_META chèn từ TypeScript).
 */
const SHORT: Record<string, string> = { entry: 'Entry', protect: '30%', tp1: 'TP1', tp2: 'TP2', tp3: 'TP3', sl: 'SL', other: 'Tin khác', card_period: 'Ảnh định kỳ', card_goal: 'Ảnh chạm mốc' }
const META = skipMeta().kinds.map((k) => [k, SHORT[k] ?? k, SKIP_HINT[k]])

export const SKIP_JS =
  `  var SKIP_META = ${JSON.stringify(META)}\n` +
  String.raw`
  // ---------- Bỏ qua từng loại tin theo nhóm (src/shared/msg-skip.ts) ----------
  function skipBlockW(g, ch) {
    var skip = Array.isArray(g.skip) ? g.skip : []
    var list = h('div', { class: 'skiplist', role: 'group', 'aria-label': 'Loại tin gửi vào nhóm ' + g.name })
    SKIP_META.forEach(function (m) {
      var k = m[0]
      var on = k === 'entry' || skip.indexOf(k) < 0
      add(list, h('label', { class: 'skipchip' + (on ? '' : ' off') + (k === 'entry' ? ' lock' : ''), title: m[2] + (k === 'entry' ? ' Không tắt được.' : '') },
        h('input', { type: 'checkbox', 'data-change': 'msgSkip', 'data-ch': ch, 'data-id': g.id, 'data-skip-kind': k, checked: on ? true : null, disabled: k === 'entry' ? true : null }),
        ' ' + m[1] + (k === 'entry' ? ' (luôn gửi)' : '')))
    })
    var now = skip.length ? 'Đang bỏ: ' + SKIP_META.filter(function (m) { return skip.indexOf(m[0]) >= 0 }).map(function (m) { return m[1] }).join(', ') : 'Gửi mọi loại tin (mặc định)'
    return h('div', { class: 'row skiprow', 'data-fx-key': 'skip-' + ch + '-' + g.id, 'data-skip': g.id },
      h('span', { class: 'skiplbl', text: 'Loại tin gửi vào nhóm' }), list, h('span', { class: 'muted skipnow', text: now }))
  }
  root.addEventListener('change', function (ev) {
    var el = ev.target
    if (!el || !el.getAttribute || el.getAttribute('data-change') !== 'msgSkip') return
    var ch = el.getAttribute('data-ch')
    var id = el.getAttribute('data-id')
    var box = el.closest('[data-skip]')
    var boxes = box ? box.querySelectorAll('input[data-change="msgSkip"]') : []
    var skip = []
    for (var i = 0; i < boxes.length; i++) if (!boxes[i].disabled && !boxes[i].checked) skip.push(boxes[i].getAttribute('data-skip-kind'))
    if (el.parentNode && el.parentNode.classList) el.parentNode.classList.toggle('off', !el.checked)
    for (var j = 0; j < boxes.length; j++) if (boxes[j].getAttribute('data-skip-kind') !== 'entry') boxes[j].disabled = true
    var path = ch === 'zl' ? zlPath('/groups/' + id) : tgPath('/chats/' + id)
    var done = ch === 'zl' ? zlDone : tgDone
    var reload = ch === 'zl' ? zlReload : tgReload
    call('PATCH', path, { skip: skip }).then(function (r) {
      if (r) return done(skip.length ? 'Đã lưu: nhóm bỏ qua ' + skip.length + ' loại tin' : 'Đã lưu: nhóm nhận mọi loại tin')(r)
      return reload()
    })
  })
`

/** CSS của khối (chèn vào CSS trang). */
export const SKIP_CSS = `
.skiprow{align-items:center;flex-wrap:wrap}
.skiplbl{font-size:13px;color:var(--text2);min-width:150px}
.skiplist{display:flex;flex-wrap:wrap;gap:6px;flex:1 1 300px}
.skipchip{display:inline-flex!important;flex-direction:row!important;align-items:center;gap:4px;padding:3px 10px;border:1px solid var(--accent);border-radius:999px;font-size:12px;cursor:pointer;user-select:none;transition:opacity .15s,border-color .15s}
.skipchip input{margin:0;width:auto}
.skipchip.off{border-color:var(--line2);opacity:.65;text-decoration:line-through}
.skipchip.lock{cursor:not-allowed;font-weight:600}
.skipnow{flex-basis:100%;font-size:12px}
@media (max-width:640px){.skiplbl{min-width:0;flex-basis:100%}}
`

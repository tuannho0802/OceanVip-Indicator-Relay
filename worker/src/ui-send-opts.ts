import { CHART_WITH_ENTRY_WAIT_SEC, DEFAULT_REACT_EMOJIS, MAX_REACT_EMOJIS, TG_REACTION_EMOJIS } from '../../src/shared/send-options'

/**
 * Khối "Gửi ảnh & emoji (Beta)" (bản 0.2.2, send-options) trên mỗi thẻ nhóm Telegram/Zalo của trang quản lý Worker, cùng trường với bản cài
 * (src/shared/send-options.ts), đồng bộ hai chiều:
 *  - Ảnh chart: gửi riêng sau tin Entry (mặc định) / gửi chung với tin Entry (PATCH {chart_send_mode}). Ảnh do VPS dựng và gửi.
 *  - Tự thả emoji (chỉ Telegram): công tắc (PATCH {auto_react_enabled}) + bảng emoji Telegram cho bot dùng (PATCH {auto_react_emojis}).
 * Đoạn JS chèn vào CLIENT_JS (ui.ts) SAU TG_JS và ZL_JS (dùng h(), call(), tgPath, zlPath, tgDone, zlDone, render, S, acts).
 * LƯU Ý: nằm trong String.raw nên KHÔNG dùng dấu huyền và chuỗi đô-la-ngoặc-nhọn trong mã JS (chỉ dòng SO_META chèn từ TypeScript).
 */
const META = { emojis: TG_REACTION_EMOJIS, def: DEFAULT_REACT_EMOJIS, max: MAX_REACT_EMOJIS, wait: CHART_WITH_ENTRY_WAIT_SEC, quick: ['🔥', '👍', '💯', '🏆', '⚡', '👏', '🎉', '❤', '🤩', '😎', '🙏', '👌', '🫡', '🤝', '👀', '🆒'] }

export const SEND_OPTS_JS =
  `  var SO_META = ${JSON.stringify(META)}\n` +
  String.raw`
  // ---------- Gửi ảnh & emoji theo nhóm (src/shared/send-options.ts, Beta) ----------
  S.so = S.so || { open: {} }
  function soPath(ch, id) { return ch === 'zl' ? zlPath('/groups/' + id) : tgPath('/chats/' + id) }
  function sendOptsBlock(ch, g) {
    var key = ch + ':' + g.id
    var mode = g.chart_send_mode === 'with_entry' ? 'with_entry' : 'separate'
    var modes = [
      ['separate', 'Gửi riêng (sau tin Entry)', 'Tin chữ Entry đi ngay, ảnh chart đến sau vài giây' + (ch === 'zl' ? ', ngay sau tin Entry.' : ', trả lời đúng tin Entry.')],
      ['with_entry', 'Gửi chung với tin Entry', 'Một tin ảnh, chữ Entry làm chú thích. Chờ ảnh tối đa ' + SO_META.wait + ' giây; nến chưa đúng giờ thì tin Entry vẫn đi ngay bằng chữ. ' + (ch === 'zl' ? 'Zalo: chú thích là chữ thường, tiết kiệm 1 tin hạn mức mỗi lệnh.' : 'Telegram: chú thích tối đa 1024 ký tự, dài hơn thì gửi riêng.')]
    ]
    var modeRow = h('div', { class: 'row so-mode', role: 'radiogroup', 'aria-label': 'Kiểu gửi ảnh chart của nhóm ' + g.name },
      h('b', { text: 'Ảnh chart' }),
      modes.map(function (m) {
        return h('label', { class: 'row so-chip' + (m[0] === mode ? ' on' : ''), style: 'flex-direction:row', title: m[2] },
          h('input', { type: 'radio', name: 'so-' + key, 'data-change': 'soMode', 'data-ch': ch, 'data-id': g.id, value: m[0], checked: m[0] === mode ? true : null }), m[1])
      }),
      h('span', { class: 'muted', text: g.chart ? (mode === 'with_entry' ? 'Ảnh đi chung tin Entry' : 'Ảnh đi riêng (mặc định)') : 'Bật "Gửi ảnh chart kèm tin Entry" để dùng' }))
    var react
    if (ch === 'zl' || g.auto_react_supported === false) {
      react = h('div', { class: 'row' }, h('b', { text: 'Tự thả emoji' }), h('span', { class: 'muted', text: 'Zalo chưa cho bot thả emoji (Zalo Bot API không có reaction), nên nhóm Zalo chưa bật được.' }))
    } else {
      var cur = Array.isArray(g.auto_react_emojis) && g.auto_react_emojis.length ? g.auto_react_emojis.slice() : SO_META.def.slice()
      var all = S.so.open[key] ? SO_META.emojis : SO_META.quick.concat(cur.filter(function (e) { return SO_META.quick.indexOf(e) < 0 }))
      react = h('div', { class: 'so-react' },
        h('div', { class: 'row' },
          h('b', { text: 'Tự thả emoji' }),
          h('label', { class: 'row', style: 'flex-direction:row', title: 'Bật = sau khi gửi tin tín hiệu vào nhóm, bot tự thả 1 emoji ngẫu nhiên trong các emoji đã chọn (bot chỉ thả được 1 emoji mỗi tin). Không thả vào tin chạm SL.' },
            h('input', { type: 'checkbox', class: 'sw', 'data-change': 'soReact', 'data-ch': ch, 'data-id': g.id, checked: g.auto_react_enabled ? true : null }), 'Bật'),
          h('span', { class: 'muted', 'data-so-now': key, text: (g.auto_react_enabled ? 'Đang thả ngẫu nhiên: ' : 'Tắt (mặc định). Emoji sẽ dùng: ') + cur.join(' ') })),
        h('div', { class: 'so-emoji', role: 'group', 'aria-label': 'Emoji tự thả của nhóm ' + g.name },
          all.map(function (e) {
            var on = cur.indexOf(e) >= 0
            return h('button', { type: 'button', class: 'so-emo' + (on ? ' on' : ''), 'data-act': 'soEmoji', 'data-ch': ch, 'data-id': g.id, 'data-emoji': e, 'aria-pressed': on ? 'true' : 'false', title: (on ? 'Bỏ ' : 'Thêm ') + e, text: e })
          }),
          h('button', { type: 'button', 'data-act': 'soMore', 'data-key': key, title: 'Telegram chỉ cho bot thả các emoji trong bảng này (' + SO_META.emojis.length + ' emoji).', text: S.so.open[key] ? 'Thu gọn' : 'Thêm emoji' }),
          h('button', { type: 'button', 'data-act': 'soReset', 'data-ch': ch, 'data-id': g.id, title: 'Về bộ emoji mặc định: ' + SO_META.def.join(' '), text: 'Mặc định' })))
    }
    return h('div', { class: 'so-blk', 'data-send-opts': key, 'data-emojis': JSON.stringify(ch === 'zl' ? [] : (Array.isArray(g.auto_react_emojis) ? g.auto_react_emojis : SO_META.def)) },
      h('div', { class: 'row' }, h('b', { text: 'Gửi ảnh & emoji' }), h('span', { class: 'beta', title: 'Chức năng mới, đang thử nghiệm', text: 'Beta' })),
      modeRow, react)
  }
  function soSave(ch, id, body, msg) {
    return call('PATCH', soPath(ch, id), body).then(ch === 'zl' ? zlDone(msg) : tgDone(msg))
  }
  acts.soMore = function (t) { var k = t.getAttribute('data-key'); S.so.open[k] = !S.so.open[k]; render() }
  acts.soReset = function (t) { return soSave(t.getAttribute('data-ch'), t.getAttribute('data-id'), { auto_react_emojis: null }, 'Đã đưa bộ emoji về mặc định') }
  acts.soEmoji = function (t) {
    var ch = t.getAttribute('data-ch'), id = t.getAttribute('data-id'), e = t.getAttribute('data-emoji')
    var blk = root.querySelector('[data-send-opts="' + ch + ':' + id + '"]')
    var cur = []
    try { cur = JSON.parse(blk.getAttribute('data-emojis') || '[]') } catch (x) { cur = [] }
    if (!cur.length) cur = SO_META.def.slice()
    var next = cur.indexOf(e) >= 0 ? cur.filter(function (x) { return x !== e }) : cur.concat([e])
    if (!next.length) return toast('Cần giữ ít nhất 1 emoji')
    if (next.length > SO_META.max) return toast('Tối đa ' + SO_META.max + ' emoji')
    return soSave(ch, id, { auto_react_emojis: next }, 'Đã lưu bộ emoji tự thả')
  }
  root.addEventListener('change', function (ev) {
    var el = ev.target
    var k = el && el.getAttribute ? el.getAttribute('data-change') : null
    if (k === 'soMode' && el.checked) soSave(el.getAttribute('data-ch'), el.getAttribute('data-id'), { chart_send_mode: el.value }, el.value === 'with_entry' ? 'Đã lưu: ảnh chart gửi chung với tin Entry' : 'Đã lưu: ảnh chart gửi riêng sau tin Entry')
    else if (k === 'soReact') soSave(el.getAttribute('data-ch'), el.getAttribute('data-id'), { auto_react_enabled: el.checked }, el.checked ? 'Đã bật tự thả emoji cho nhóm' : 'Đã tắt tự thả emoji cho nhóm')
  })
`

export const SEND_OPTS_CSS = `
.so-blk{display:grid;gap:6px;margin-top:6px;padding:8px 10px;border:1px dashed var(--line,#2a2e39);border-radius:8px}
.so-blk .beta{display:inline-block;padding:1px 7px;border-radius:999px;font-size:11px;font-weight:700;background:var(--accent,#19c3b1);color:var(--on-accent,#04222a)}
.so-chip{padding:3px 9px;border:1px solid var(--line,#2a2e39);border-radius:999px;cursor:pointer;opacity:.7}
.so-chip.on{opacity:1;border-color:var(--accent,#19c3b1)}
.so-emoji{display:flex;flex-wrap:wrap;gap:5px;align-items:center}
.so-emo{font-size:17px;line-height:1.2;padding:2px 8px;border-radius:999px;opacity:.45;filter:grayscale(.6)}
.so-emo.on{opacity:1;filter:none;border-color:var(--accent,#19c3b1)}
`

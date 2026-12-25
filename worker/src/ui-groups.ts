/**
 * Khung thẻ nhóm nhiều nhóm cho tab Telegram và tab Zalo của trang quản lý Worker (bản 0.2.2, round 9 "group-ui"), giống ui/groups.js
 * của bản cài: thanh tìm nhóm (không dấu cũng được) + lọc trạng thái + lọc theo bot, mỗi nhóm thu gọn thành một dòng tóm tắt (bot, trạng thái,
 * symbol, loại tin bỏ qua, mẫu tin, ảnh chart), mở một nhóm một lúc, bên trong chia phần thu gọn (Symbol và link, Loại tin, Ảnh chart Beta),
 * nút "Sao chép cài đặt" sang nhóm khác (gọi PATCH sẵn có từng nhóm), chip "Đang gửi cho" ở thẻ bot, nhãn Beta.
 *
 * gsWrap(kind, d, g, card) dựng lại thẻ .gcard do ui-telegram.ts / ui-zalo.ts tạo (không đổi các ô, data-act, data-form bên trong).
 * Mục khác thêm phần vào thẻ nhóm: GS.sections.push({ key, label, order, beta, kinds: ['tg','zl'], view(kind, g, d) → phần tử,
 *   summary(kind, g) → chữ cạnh tên phần, chip(kind, g) → chữ ở dòng tóm tắt }); thêm phần vào hộp sao chép: GS.copy.push({ key, label,
 *   kinds, has(g), get(g, d) → thân PATCH }). Thứ tự có sẵn: filter 20, types 30, messages 40 (để trống), chart 50, send 60 (để trống).
 * Đoạn JS chèn vào CLIENT_JS (ui.ts) sau CHART_JS, trước TG_JS. LƯU Ý: nằm trong String.raw nên KHÔNG dùng dấu huyền và chuỗi "${" trong mã JS.
 */
export const GS_CSS = String.raw`
.gs-card[hidden],.gs-body[hidden],.gs-tools[hidden],.gs-none[hidden]{display:none!important}
.beta-badge,[data-beta]::after{display:inline-block;font-size:10px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;line-height:1;padding:3px 6px;border-radius:6px;color:#3a2600;background:#e8b64a;vertical-align:middle;white-space:nowrap}
[data-beta]::after{content:"Beta";margin-left:6px}
.beta-badge{margin-left:4px;cursor:help}
.tab[data-beta]::after{font-size:9px;padding:2px 5px}
.gs-tools{display:flex;flex-direction:column;gap:8px;margin:0 0 10px}
.gs-row{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.gs-q{flex:1 1 220px;min-width:0}
.gs-botsel{flex:0 1 220px;min-width:0}
.gs-filter{display:flex;flex-wrap:wrap;gap:6px}
.gs-f{font:inherit;font-size:12px;padding:4px 10px;border-radius:99px;border:1px solid var(--line);background:transparent;color:var(--text2);cursor:pointer}
.gs-f.on{background:var(--accent);border-color:var(--accent);color:var(--on-accent);font-weight:600}
.gs-count:empty{display:none}
.gcard.gs-card{gap:0}
.gs-card>.ghead{flex-wrap:wrap;row-gap:6px}
.gs-tog{display:flex;align-items:center;gap:8px;min-width:0;font:inherit;color:inherit;background:transparent;border:0;padding:2px;cursor:pointer;text-align:left;border-radius:8px}
.gs-tog h3{margin:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:260px}
.gs-tog .mono{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:200px}
.gs-tog:hover h3{color:var(--accent)}
.gs-chev{width:8px;height:8px;border-right:2px solid var(--accent);border-bottom:2px solid var(--accent);transform:rotate(-45deg);transition:transform .2s;flex:none;margin:0 2px}
.gs-open .gs-chev{transform:rotate(45deg)}
.gs-bot{font-size:11.5px;padding:2px 8px;border-radius:99px;background:var(--panel2);white-space:nowrap;max-width:220px;overflow:hidden;text-overflow:ellipsis}
.gs-bot.warn{color:var(--warn,#f5b84b)}
.gs-sum{display:flex;flex-wrap:wrap;gap:4px;min-width:0}
.gs-chip{font:inherit;font-size:11px;padding:1px 7px;border-radius:7px;border:1px solid var(--line);color:var(--text2);white-space:nowrap;background:transparent}
.gs-chip-beta{border-color:#e8b64a;color:#e8b64a}
.gs-link{cursor:pointer}
.gs-link.off{opacity:.65;text-decoration:line-through}
.gs-body{display:grid;gap:8px;padding-top:8px;margin-top:8px;border-top:1px solid var(--line3,var(--line))}
.gs-sec{border:1px solid var(--line);border-radius:10px;background:var(--bg)}
.gs-sec>summary{cursor:pointer;list-style:none;display:flex;align-items:center;flex-wrap:wrap;gap:6px 8px;padding:8px 10px;font-weight:600;user-select:none}
.gs-sec>summary::-webkit-details-marker{display:none}
.gs-sec>summary::before{content:"";width:6px;height:6px;border-right:2px solid var(--text2);border-bottom:2px solid var(--text2);transform:rotate(-45deg);transition:transform .2s;flex:none}
.gs-sec[open]>summary::before{transform:rotate(45deg)}
.gs-sec-t{font-weight:400}
.gs-sec-body{display:grid;gap:8px;padding:0 10px 10px}
.gs-sec-body>.gf,.gs-sec-body>.skiprow,.gs-sec-body>.chart-blk{border-top:0;padding-top:0}
.gs-copy{display:grid;gap:6px;padding:10px;border:1px dashed var(--accent);border-radius:10px}
.gs-copy-list{display:flex;flex-wrap:wrap;gap:6px}
.gs-copy-list label{flex-direction:row;align-items:center;gap:4px;font-size:12.5px;border:1px solid var(--line);border-radius:8px;padding:3px 8px}
.gs-pairs{display:flex;flex-wrap:wrap;align-items:center;gap:4px 6px}
@media (max-width:640px){.gs-tog{flex:1 1 100%}.gs-tog h3{max-width:60vw}.gs-q,.gs-botsel{flex:1 1 100%}}
@media (prefers-reduced-motion:reduce){.gs-chev,.gs-sec>summary::before{transition:none}}
`

export const GS_JS = String.raw`
  // ---------- Khung thẻ nhóm nhiều nhóm (worker/src/ui-groups.ts) ----------
  var GS = { sections: [], copy: [] }
  var GS_KEY = 'ocean.wgroups.v1'
  var GS_BETA_TIP = 'Tính năng thử nghiệm (Beta): có thể còn thay đổi hoặc chưa ổn định. Nên thử trên nhóm test trước khi bật cho nhóm thật.'
  var GS_PL = { tg: 'Telegram', zl: 'Zalo' }
  S.gs = (function () {
    var x = {}
    try { x = JSON.parse(localStorage.getItem(GS_KEY) || '{}') || {} } catch (e) { x = {} }
    return { open: x.open || {}, sec: x.sec || {}, one: x.one !== false, q: { tg: '', zl: '' }, f: { tg: 'all', zl: 'all' }, bot: { tg: '', zl: '' }, copy: {} }
  })()
  function gsSave() { try { localStorage.setItem(GS_KEY, JSON.stringify({ open: S.gs.open, sec: S.gs.sec, one: S.gs.one })) } catch (e) { /* trình duyệt chặn lưu */ } }
  function gsFold(s) {
    s = String(s === null || s === undefined ? '' : s)
    return (s.normalize ? s.normalize('NFD').replace(/[\u0300-\u036f]/g, '') : s).replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase()
  }
  function gsBeta() { return h('span', { class: 'beta-badge', title: GS_BETA_TIP, 'aria-label': 'Beta: tính năng thử nghiệm', text: 'Beta' }) }
  function gsState(g) { return !g.bot ? 'nobot' : g.enabled ? 'on' : 'off' }
  function gsBotName(d, id) { var b = id ? d.bots.filter(function (x) { return x.id === id })[0] : null; return b ? b.name + (b.username ? ' (@' + b.username + ')' : '') : '' }
  function gsSearchText(d, g) { return gsFold([g.name, g.chat_id, g.title || '', gsBotName(d, g.bot) || 'chua gan bot'].join(' ')) }
  function gsMatch(kind, d, g) {
    var q = gsFold(S.gs.q[kind].trim())
    var f = S.gs.f[kind]
    var b = S.gs.bot[kind]
    return (!q || gsSearchText(d, g).indexOf(q) >= 0) && (f === 'all' || gsState(g) === f) && (!b || (b === '-' ? !g.bot : g.bot === b))
  }
  function gsSyms(g) { var l = Array.isArray(g.syms) ? g.syms : ['XAUUSD']; return l.length ? l.join(', ') : 'Mọi symbol' }
  // Phần có sẵn của thẻ nhóm: lấy các khối ui-telegram.ts / ui-zalo.ts đã dựng theo lớp CSS.
  var GS_BUILTIN = [
    { key: 'filter', label: 'Symbol và link theo dõi', order: 20, pick: 'form.gf', summary: function (k, g) { return 'Đang gửi: ' + gsSyms(g) }, chip: function (k, g) { return gsSyms(g) } },
    { key: 'types', label: 'Loại tin gửi vào nhóm', order: 30, pick: '.skiprow', summary: function (k, g) { var n = (g.skip || []).length; return n ? 'Bỏ ' + n + ' loại tin' : 'Gửi mọi loại tin' }, chip: function (k, g) { var n = (g.skip || []).length; return n ? 'Bỏ ' + n + ' loại tin' : '' } },
    { key: 'chart', label: 'Ảnh chart vị thế', order: 50, beta: true, pick: '.chart-blk', summary: function (k, g) { return g.chart ? 'Đang bật' : 'Đang tắt' }, chip: function (k, g) { return g.chart ? 'Ảnh chart' : '' } },
    // Khối send-options (0.2.2, ui-send-opts.ts: sendOptsBlock có lớp .so-blk), tự vào phần này khi có.
    { key: 'send', label: 'Cách gửi ảnh chart và emoji', order: 60, beta: true, pick: '.so-blk', summary: gsSendSum, chip: function (k, g) { return k === 'tg' && g.auto_react_enabled ? 'Tự thả emoji' : '' } }
  ]
  function gsSendSum(k, g) {
    if (!('chart_send_mode' in g) && !('auto_react_enabled' in g)) return ''
    return (g.chart_send_mode === 'with_entry' ? 'Ảnh gửi chung tin Entry' : 'Ảnh gửi riêng') + (k === 'tg' ? ' · ' + (g.auto_react_enabled ? 'tự thả emoji' : 'không thả emoji') : '')
  }
  function gsCall(f, kind, g) { if (typeof f !== 'function') return ''; try { return f(kind, g) || '' } catch (e) { return '' } }
  function gsSec(kind, g, s, nodes) {
    var sk = kind + ':' + g.id + ':' + s.key
    var on = sk in S.gs.sec ? !!S.gs.sec[sk] : !!s.open
    var t = gsCall(s.summary, kind, g)
    return h('details', { class: 'gs-sec', 'data-gs-sec': s.key, 'data-gs-sk': sk, open: on ? true : null },
      h('summary', null, h('span', { text: s.label }), s.beta ? gsBeta() : null, t ? h('span', { class: 'muted gs-sec-t', text: t }) : null),
      h('div', { class: 'gs-sec-body' }, nodes))
  }
  function gsWrap(kind, d, g, card) {
    var key = kind + ':' + g.id
    var open = !!S.gs.open[key]
    var head = card.querySelector('.ghead')
    if (!head) return card
    card.classList.add('gs-card')
    if (open) card.classList.add('gs-open')
    card.setAttribute('data-gs-id', g.id)
    card.setAttribute('data-gs-kind', kind)
    card.setAttribute('data-gs-state', gsState(g))
    card.setAttribute('data-gs-bot', g.bot || '')
    card.setAttribute('data-gs-search', gsSearchText(d, g))
    if (!gsMatch(kind, d, g)) card.hidden = true
    // Đầu thẻ: nút mở/thu (tên + ID nhóm), bot, chip tóm tắt, trạng thái.
    var h3 = head.querySelector('h3')
    var mono = head.querySelector('.mono')
    var badge = head.querySelector('.badge')
    var tog = h('button', { type: 'button', class: 'gs-tog', 'data-act': 'gsToggle', 'data-kind': kind, 'data-id': g.id, 'aria-expanded': open ? 'true' : 'false', title: open ? 'Thu gọn nhóm' : 'Mở cài đặt của nhóm' }, h('span', { class: 'gs-chev' }))
    head.insertBefore(tog, head.firstChild)
    if (h3) tog.appendChild(h3)
    if (mono) { mono.classList.remove('grow'); tog.appendChild(mono) }
    var bn = gsBotName(d, g.bot)
    var secs = GS_BUILTIN.slice()
    GS.sections.forEach(function (s) {
      if (s.kinds && s.kinds.indexOf(kind) < 0) return
      secs = secs.filter(function (x) { return x.key !== s.key })
      secs.push(s)
    })
    secs.sort(function (a, b) { return (a.order || 70) - (b.order || 70) })
    var chips = h('span', { class: 'gs-sum' })
    secs.forEach(function (s) { var t = gsCall(s.chip, kind, g); if (t) add(chips, h('span', { class: 'gs-chip' + (s.beta ? ' gs-chip-beta' : ''), text: t })) })
    var nTpl = Object.keys(g.tpl || {}).length
    if (nTpl) add(chips, h('span', { class: 'gs-chip', text: nTpl + ' mẫu riêng' }))
    var before = badge || null
    head.insertBefore(h('span', { class: 'gs-bot' + (bn ? '' : ' warn'), text: bn ? 'Bot: ' + bn : 'Chưa gán bot' }), before)
    head.insertBefore(chips, before)
    head.insertBefore(h('span', { class: 'grow' }), before)
    // Thân thẻ: hàng điều khiển, hộp sao chép, ô sửa/mẫu tin, các phần thu gọn, kết quả kiểm tra.
    var top = [], footer = [], picked = {}
    var kids = []
    for (var n = head.nextElementSibling; n; n = n.nextElementSibling) kids.push(n)
    kids.forEach(function (n) {
      var s = GS_BUILTIN.filter(function (x) { return n.matches && n.matches(x.pick) })[0]
      if (s) { (picked[s.key] = picked[s.key] || []).push(n); return }
      if (n.classList.contains('gctl') || n.tagName === 'FORM' || (n.getAttribute('data-role') || '').slice(-3) === 'Tpl') top.push(n)
      else footer.push(n)
    })
    var body = h('div', { class: 'gs-body', hidden: open ? null : true })
    add(body, top)
    // Nút Sao chép cài đặt: đặt cạnh nút Sửa của nhóm.
    var acts0 = body.querySelector('.gacts')
    var cb = h('button', { type: 'button', 'data-act': 'gsCopy', 'data-kind': kind, 'data-id': g.id, title: 'Chép symbol, loại tin, ảnh chart, mẫu tin... của nhóm này sang nhóm khác', text: 'Sao chép cài đặt' })
    if (acts0) { var ed = acts0.querySelector('[data-k="c' + g.id + '"]'); acts0.insertBefore(cb, ed || null) } else add(body, cb)
    if (S.gs.copy[key]) {
      var lastCtl = top.filter(function (x) { return x.classList.contains('gctl') }).pop()
      body.insertBefore(gsCopyBox(kind, d, g), lastCtl ? lastCtl.nextSibling : body.firstChild)
    }
    secs.forEach(function (s) {
      var nodes = s.pick ? picked[s.key] : (function () { try { return s.view(kind, g, d) } catch (e) { return h('div', { class: 'err', text: 'Không vẽ được phần này: ' + e.message }) } })()
      if (!nodes || (Array.isArray(nodes) && !nodes.length)) return
      add(body, gsSec(kind, g, s, nodes))
    })
    add(body, footer)
    add(card, body)
    return card
  }
  // Phần chép được giữa hai nhóm cùng loại (không chép tên, ID nhóm, bot, công tắc Nhận tín hiệu).
  function gsHas(k) { return function (g) { return g && k in g } }
  var GS_COPY = [
    { key: 'reply_prev', label: 'Trả lời tin cũ', kinds: ['tg'], has: gsHas('reply_prev'), get: function (g) { return { reply_prev: !!g.reply_prev } } },
    { key: 'quote_prev', label: 'Trích tin Entry', kinds: ['zl'], has: gsHas('quote_prev'), get: function (g) { return { quote_prev: !!g.quote_prev } } },
    { key: 'need_entry', label: 'Cần tin Entry làm mốc', has: gsHas('need_entry'), get: function (g) { return { need_entry: g.need_entry !== false } } },
    { key: 'card', label: 'Nhận ảnh tổng kết', kinds: ['zl'], has: gsHas('card'), get: function (g) { return { card: !!g.card } } },
    { key: 'syms', label: 'Symbol gửi', get: function (g) { return { syms: g.syms_default || !Array.isArray(g.syms) ? null : g.syms } } },
    { key: 'follow', label: 'Link theo dõi', get: function (g) { return { follow: g.follow_default ? null : (g.follow || '') } } },
    { key: 'skip', label: 'Loại tin gửi vào nhóm', get: function (g) { return { skip: Array.isArray(g.skip) ? g.skip : [] } } },
    { key: 'chart', label: 'Ảnh chart và kiểu ảnh', beta: true, has: gsHas('chart'), get: function (g) { return { chart: !!g.chart, chart_style: g.chart_style && typeof g.chart_style === 'object' ? g.chart_style : null } } },
    { key: 'chart_send_mode', label: 'Cách gửi ảnh chart', beta: true, has: gsHas('chart_send_mode'), get: function (g) { return { chart_send_mode: g.chart_send_mode } } },
    { key: 'auto_react', label: 'Tự thả emoji', beta: true, kinds: ['tg'], has: gsHas('auto_react_enabled'), get: function (g) { var b = { auto_react_enabled: !!g.auto_react_enabled }; if ('auto_react_emojis' in g) b.auto_react_emojis = g.auto_react_emojis; return b } },
    { key: 'tpl', label: 'Mẫu tin', get: function (g, d) { var t = {}; ((d.fmt_meta && d.fmt_meta.kinds) || []).forEach(function (k) { t[k.key] = g.tpl && typeof g.tpl[k.key] === 'string' ? g.tpl[k.key] : null }); Object.keys(g.tpl || {}).forEach(function (k) { t[k] = g.tpl[k] }); return { tpl: t } } }
  ]
  function gsCopyFields(kind, g) { return GS_COPY.concat(GS.copy).filter(function (f) { return (!f.kinds || f.kinds.indexOf(kind) >= 0) && (!f.has || f.has(g)) }) }
  function gsList(kind) { var d = kind === 'tg' ? S.tg.d : S.zl.d; return { d: d, list: d ? (kind === 'tg' ? d.chats : d.groups) : [] } }
  function gsCopyBox(kind, d, g) {
    var others = gsList(kind).list.filter(function (x) { return x.id !== g.id })
    var box = h('div', { class: 'gs-copy', 'data-gs-copy': g.id, 'data-kind': kind },
      h('b', { text: 'Sao chép cài đặt của “' + g.name + '” sang nhóm ' + GS_PL[kind] + ' khác' }))
    if (!others.length) { add(box, [h('p', { class: 'muted', text: 'Chưa có nhóm ' + GS_PL[kind] + ' nào khác để chép sang.' }), h('div', { class: 'row' }, h('button', { type: 'button', 'data-act': 'gsCopy', 'data-kind': kind, 'data-id': g.id, text: 'Đóng' }))]); return box }
    add(box, [h('span', { class: 'muted', text: 'Chép sang:' }),
      h('div', { class: 'gs-copy-list', role: 'group', 'aria-label': 'Nhóm nhận cài đặt' }, others.map(function (x) { return h('label', null, h('input', { type: 'checkbox', 'data-gs-to': x.id }), x.name) })),
      h('span', { class: 'muted', text: 'Phần cần chép (tên, ID nhóm, bot và công tắc Nhận tín hiệu giữ nguyên):' }),
      h('div', { class: 'gs-copy-list', role: 'group', 'aria-label': 'Phần cài đặt cần chép' }, gsCopyFields(kind, g).map(function (f) { return h('label', null, h('input', { type: 'checkbox', 'data-gs-field': f.key, checked: true }), f.label, f.beta ? gsBeta() : null) })),
      h('div', { class: 'row' },
        h('button', { type: 'button', class: 'pri', 'data-act': 'gsCopyGo', 'data-kind': kind, 'data-id': g.id, text: 'Sao chép' }),
        h('button', { type: 'button', 'data-act': 'gsCopy', 'data-kind': kind, 'data-id': g.id, text: 'Hủy' })),
      h('div', { class: 'gs-copy-res', role: 'status' })])
    return box
  }
  // Thanh tìm và lọc nhóm (ẩn khi chỉ có 0 hoặc 1 nhóm).
  function gsTools(kind, d, groups) {
    var n = { all: groups.length, on: 0, off: 0, nobot: 0 }
    var shown = 0
    groups.forEach(function (g) { n[gsState(g)]++; if (gsMatch(kind, d, g)) shown++ })
    var f = S.gs.f[kind]
    var botOpts = [h('option', { value: '', text: 'Mọi bot' })].concat(d.bots.map(function (b) {
      return h('option', { value: b.id, selected: S.gs.bot[kind] === b.id ? true : null, text: b.name + ' (' + groups.filter(function (g) { return g.bot === b.id }).length + ' nhóm)' })
    }))
    if (groups.some(function (g) { return !g.bot })) botOpts.push(h('option', { value: '-', selected: S.gs.bot[kind] === '-' ? true : null, text: 'Chưa gán bot' }))
    return h('div', { class: 'card gs-tools', 'data-gs-tools': kind, hidden: groups.length < 2 ? true : null },
      h('div', { class: 'gs-row' },
        h('input', { type: 'search', class: 'gs-q', 'data-gs-q': kind, value: S.gs.q[kind], placeholder: 'Tìm nhóm theo tên, ID hoặc bot', 'aria-label': 'Tìm nhóm ' + GS_PL[kind], spellcheck: 'false', autocomplete: 'off' }),
        h('select', { class: 'gs-botsel', 'data-gs-bot': kind, 'aria-label': 'Lọc nhóm theo bot' }, botOpts)),
      h('div', { class: 'gs-row' },
        h('span', { class: 'gs-filter', role: 'group', 'aria-label': 'Lọc nhóm theo trạng thái' }, [['all', 'Tất cả'], ['on', 'Đang nhận'], ['off', 'Tạm tắt'], ['nobot', 'Chưa gán bot']].map(function (x) {
          return h('button', { type: 'button', class: 'gs-f' + (f === x[0] ? ' on' : ''), 'data-act': 'gsFilter', 'data-kind': kind, 'data-v': x[0], text: x[1] + ' ' + n[x[0]] })
        })),
        h('span', { class: 'grow' }),
        h('label', { class: 'row', style: 'flex-direction:row', title: 'Bật: mở một nhóm thì các nhóm khác tự thu gọn' }, h('input', { type: 'checkbox', 'data-gs-one': '1', checked: S.gs.one ? true : null }), 'Mở một nhóm một lúc'),
        h('button', { type: 'button', 'data-act': 'gsAll', 'data-kind': kind, 'data-v': 'open', text: 'Mở hết' }),
        h('button', { type: 'button', 'data-act': 'gsAll', 'data-kind': kind, 'data-v': 'close', text: 'Thu gọn hết' })),
      h('span', { class: 'muted gs-count', 'data-gs-count': kind, role: 'status', text: groups.length && shown < groups.length ? 'Đang hiện ' + shown + '/' + groups.length + ' nhóm' : '' }))
  }
  function gsNone(kind, d, groups) {
    var any = groups.some(function (g) { return gsMatch(kind, d, g) })
    return h('p', { class: 'muted gs-none', 'data-gs-none': kind, hidden: !groups.length || any ? true : null, text: 'Không có nhóm nào khớp. Xóa chữ tìm hoặc chọn “Tất cả”.' })
  }
  // Áp bộ lọc ngay trên trang (không vẽ lại cả trang, ô tìm giữ chữ đang gõ).
  function gsApply(kind) {
    var x = gsList(kind)
    if (!x.d) return
    var shown = 0
    x.list.forEach(function (g) {
      var c = root.querySelector('.gs-card[data-gs-kind="' + kind + '"][data-gs-id="' + g.id + '"]')
      var ok = gsMatch(kind, x.d, g)
      if (c) c.hidden = !ok
      if (ok) shown++
    })
    var cnt = root.querySelector('[data-gs-count="' + kind + '"]')
    if (cnt) cnt.textContent = x.list.length && shown < x.list.length ? 'Đang hiện ' + shown + '/' + x.list.length + ' nhóm' : ''
    var none = root.querySelector('[data-gs-none="' + kind + '"]')
    if (none) none.hidden = !x.list.length || shown > 0
    root.querySelectorAll('[data-gs-tools="' + kind + '"] .gs-f').forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-v') === S.gs.f[kind]) })
  }
  function gsShow(kind, id, on) {
    var c = root.querySelector('.gs-card[data-gs-kind="' + kind + '"][data-gs-id="' + id + '"]')
    if (on) S.gs.open[kind + ':' + id] = 1
    else delete S.gs.open[kind + ':' + id]
    if (!c) return
    c.classList.toggle('gs-open', on)
    var b = c.querySelector('.gs-body')
    if (b) b.hidden = !on
    var t = c.querySelector('.gs-tog')
    if (t) { t.setAttribute('aria-expanded', on ? 'true' : 'false'); t.setAttribute('title', on ? 'Thu gọn nhóm' : 'Mở cài đặt của nhóm') }
  }
  function gsOpen(kind, id, on) {
    if (on && S.gs.one) Object.keys(S.gs.open).forEach(function (k) { if (k.indexOf(kind + ':') === 0 && k !== kind + ':' + id) gsShow(kind, k.slice(kind.length + 1), false) })
    gsShow(kind, id, on)
    gsSave()
  }
  // Thẻ bot: các nhóm bot này đang gửi (bấm để mở đúng nhóm).
  function gsPairs(kind, b, groups) {
    var mine = groups.filter(function (g) { return g.bot === b.id })
    return h('div', { class: 'gs-pairs', 'data-gs-pairs': b.id },
      h('span', { class: 'muted', text: mine.length ? 'Đang gửi cho:' : 'Chưa gán cho nhóm nào.' }),
      mine.map(function (g) { return h('button', { type: 'button', class: 'gs-chip gs-link' + (g.enabled ? '' : ' off'), 'data-act': 'gsPair', 'data-kind': kind, 'data-id': g.id, title: 'Mở cài đặt nhóm ' + g.name, text: g.name }) }))
  }
  acts.gsToggle = function (t) {
    var kind = t.getAttribute('data-kind')
    var id = t.getAttribute('data-id')
    gsOpen(kind, id, !S.gs.open[kind + ':' + id])
  }
  acts.gsAll = function (t) {
    var kind = t.getAttribute('data-kind')
    var x = gsList(kind)
    x.list.forEach(function (g) { if (t.getAttribute('data-v') !== 'open' || gsMatch(kind, x.d, g)) gsShow(kind, g.id, t.getAttribute('data-v') === 'open') })
    gsSave()
  }
  acts.gsFilter = function (t) { var kind = t.getAttribute('data-kind'); S.gs.f[kind] = t.getAttribute('data-v'); gsApply(kind) }
  acts.gsPair = function (t) {
    var kind = t.getAttribute('data-kind')
    var id = t.getAttribute('data-id')
    S.gs.q[kind] = ''; S.gs.f[kind] = 'all'; S.gs.bot[kind] = ''
    var q = root.querySelector('[data-gs-q="' + kind + '"]'); if (q) q.value = ''
    var bs = root.querySelector('[data-gs-bot="' + kind + '"]'); if (bs) bs.value = ''
    gsApply(kind)
    gsOpen(kind, id, true)
    var c = root.querySelector('.gs-card[data-gs-kind="' + kind + '"][data-gs-id="' + id + '"]')
    if (c && c.scrollIntoView) try { c.scrollIntoView({ block: 'start', behavior: 'smooth' }) } catch (e) { /* trình duyệt cũ */ }
  }
  acts.gsCopy = function (t) {
    var k = t.getAttribute('data-kind') + ':' + t.getAttribute('data-id')
    if (S.gs.copy[k]) delete S.gs.copy[k]
    else S.gs.copy[k] = true
    render()
  }
  acts.gsCopyGo = function (t) {
    var kind = t.getAttribute('data-kind')
    var id = t.getAttribute('data-id')
    var box = t.closest('.gs-copy')
    var res = box.querySelector('.gs-copy-res')
    var x = gsList(kind)
    var g = x.list.filter(function (y) { return y.id === id })[0]
    if (!g) return
    var to = x.list.filter(function (y) { var i = box.querySelector('[data-gs-to="' + y.id + '"]'); return i && i.checked })
    var fs = gsCopyFields(kind, g).filter(function (f) { var i = box.querySelector('[data-gs-field="' + f.key + '"]'); return i && i.checked })
    if (!to.length) { res.className = 'gs-copy-res warn'; res.textContent = 'Chọn ít nhất một nhóm để chép sang.'; return }
    if (!fs.length) { res.className = 'gs-copy-res warn'; res.textContent = 'Chọn ít nhất một phần cài đặt.'; return }
    var body = {}
    fs.forEach(function (f) { var b = f.get(g, x.d); Object.keys(b).forEach(function (k) { body[k] = b[k] }) })
    ask('Ghi đè ' + fs.map(function (f) { return f.label }).join(', ') + ' của ' + to.length + ' nhóm (' + to.map(function (y) { return y.name }).join(', ') + ') bằng cài đặt của “' + g.name + '”?', t, function () {
      var bad = []
      var path = function (gid) { return kind === 'tg' ? tgPath('/chats/' + gid) : zlPath('/groups/' + gid) }
      var chain = Promise.resolve()
      to.forEach(function (y) { chain = chain.then(function () { return apiRaw('PATCH', path(y.id), body).catch(function (e) { bad.push(y.name + ' (' + (e && e.message ? e.message : e) + ')') }) }) })
      return chain.then(function () {
        if (bad.length) { toast('Chưa chép được: ' + bad.join(', ') + '. Các nhóm khác đã chép xong.', true); return (kind === 'tg' ? tgReload : zlReload)() }
        delete S.gs.copy[kind + ':' + id]
        toast('Đã chép ' + fs.length + ' phần cài đặt sang ' + to.length + ' nhóm')
        return (kind === 'tg' ? tgReload : zlReload)()
      })
    }, { ok: 'Sao chép' })
  }
  root.addEventListener('input', function (ev) {
    var el = ev.target
    var kind = el && el.getAttribute ? el.getAttribute('data-gs-q') : null
    if (kind) { S.gs.q[kind] = el.value; gsApply(kind) }
  })
  root.addEventListener('change', function (ev) {
    var el = ev.target
    if (!el || !el.getAttribute) return
    var kind = el.getAttribute('data-gs-bot')
    if (kind) { S.gs.bot[kind] = el.value; gsApply(kind) }
    if (el.getAttribute('data-gs-one')) { S.gs.one = el.checked; gsSave() }
  })
  // Nhớ phần nào trong nhóm đang mở (sự kiện toggle không nổi lên nên bắt ở pha capture).
  root.addEventListener('toggle', function (ev) {
    var el = ev.target
    var sk = el && el.getAttribute ? el.getAttribute('data-gs-sk') : null
    if (sk) { S.gs.sec[sk] = el.open ? 1 : 0; gsSave() }
  }, true)
`

/**
 * Trình soạn tin dạng khối (Beta, 0.2.2, msg-editor): bản chép y nguyên của ui/blocks.js và ui/blocks.css (giao diện bản cài).
 * test/msg-editor.test.ts kiểm hai bản giống nhau. Sửa ở ui/ rồi chép lại vào đây.
 */
export const BLOCKS_JS = String.raw`/* Trình soạn tin dạng khối (Beta, bản 0.2.2, msg-editor). Dùng chung cho bản cài (ui/blocks.js) và trang Worker
 * (worker/src/ui-blocks.ts chép y nguyên tệp này, test/msg-editor.test.ts kiểm hai bản giống nhau). Mã kiểu ES5, không thư viện,
 * không dấu huyền và không chuỗi đô-la-ngoặc-nhọn (nhúng được vào String.raw của Worker).
 *
 * Mẫu tin vẫn lưu đúng dạng cũ (một chuỗi HTML đơn giản của Telegram + chỗ trống {…} cho mỗi loại thông báo), nên đường gửi, đồng bộ
 * VPS ⇄ Worker và bản cũ không đổi. Các khối được DỰNG RA từ chuỗi đó (parse) và GHÉP LẠI thành chuỗi đó (compile):
 *   - mỗi dòng của mẫu là một khối: Dòng chữ (nhiều đoạn, mỗi đoạn một kiểu), Dòng giá (biểu tượng + nhãn + giá), Đường kẻ, Dòng trống;
 *   - <blockquote> nhiều dòng là khối Trích dẫn;
 *   - phần không dựng lại được y nguyên (thẻ mở ở dòng này đóng ở dòng khác, <pre>…) thành khối "HTML nâng cao", giữ nguyên chữ.
 * Người dùng không phải gõ thẻ: chữ gõ vào khối luôn được thoát &, <, > (gõ "<b>" thì tin hiện đúng chữ "<b>").
 */
(function () {
  'use strict'
  var doc = document
  // Kiểu chữ trong một dòng, thứ tự lồng từ ngoài vào trong (code luôn trong cùng: Telegram không cho thẻ nằm trong <code>).
  var INLINE = ['b', 'i', 'u', 's', 'spoiler', 'code']
  var TAG = { b: 'b', i: 'i', u: 'u', s: 's', spoiler: 'tg-spoiler', code: 'code' }
  var FROM = { b: 'b', strong: 'b', i: 'i', em: 'i', u: 'u', ins: 'u', s: 's', strike: 's', del: 's', code: 'code', 'tg-spoiler': 'spoiler' }
  // Dấu nối nhãn và giá của khối Dòng giá ("Entry: 3603.68", "Entry @ 3603.68", "Entry 3603.68"…).
  var SEPS = [': ', ' : ', ' @ ', ' → ', ' ➜ ', ' - ', ' = ', ' | ', ' ']
  var SEP_NAMES = { ': ': 'Nhãn: giá', ' : ': 'Nhãn : giá', ' @ ': 'Nhãn @ giá', ' → ': 'Nhãn → giá', ' ➜ ': 'Nhãn ➜ giá', ' - ': 'Nhãn - giá', ' = ': 'Nhãn = giá', ' | ': 'Nhãn | giá', ' ': 'Nhãn giá' }
  var LETTER = /[A-Za-z0-9\u00C0-\u024F\u1E00-\u1EFF]/
  var DIVIDERS = ['━━━━━━━━━━━━━━', '──────────────', '══════════════', '▬▬▬▬▬▬▬▬▬▬', '• • • • • • • •', '~~~~~~~~~~~~~~', '┏━━━━━━━━━━━━━━┓', '┗━━━━━━━━━━━━━━┛']
  var EMOJI = ['🟢', '🔴', '📈', '📉', '🎯', '🛑', '🛡️', '✅', '❌', '⚠️', '🔥', '💰', '💎', '🚀', '📊', '📍', '⏰', '🕒', '➜', '👉', '⭐', '🏆', '💵', '⚖️', '🔔', '📌', '✨', '🥇', '⚡', '🔒']
  // Tên ngắn của chỗ trống trên nút chèn (chú thích đầy đủ lấy từ meta.placeholders của máy chủ).
  var PH_SHORT = { icon: 'Biểu tượng', side: 'BUY/SELL', side_vn: 'MUA/BÁN', symbol: 'Mã', tf: 'Khung', entry: 'Entry', sl: 'SL', tp1: 'TP1', tp2: 'TP2', tp3: 'TP3', tp: 'TP (cập nhật)', rr: 'R:R', status: 'Trạng thái', kind: 'Loại tin', indicator: 'Tên cuối tin', indicator_raw: 'Tên indicator', time: 'Giờ', date: 'Ngày' }
  var STYLE_BTN = [
    { k: 'b', t: 'B', title: 'In đậm' },
    { k: 'i', t: 'I', title: 'In nghiêng' },
    { k: 'u', t: 'U', title: 'Gạch chân' },
    { k: 's', t: 'S', title: 'Gạch ngang' },
    { k: 'code', t: 'Chép', title: 'Kiểu mã: trên Telegram bấm vào là chép (hợp cho giá). Zalo hiện như chữ thường.', tg: true },
    { k: 'spoiler', t: 'Ẩn', title: 'Che chữ, bấm mới hiện (chỉ Telegram)', tg: true },
  ]

  // ------------------------------------------------------------------------------------------------------------------------------
  // Chuỗi ⇄ khối

  function esc(t) { return String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') }
  function dec(s) {
    return String(s)
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
      .replace(/&#x([0-9a-fA-F]+);/g, function (_, h) { return cp(parseInt(h, 16)) })
      .replace(/&#(\d+);/g, function (_, d) { return cp(Number(d)) })
      .replace(/&amp;/g, '&')
  }
  function cp(n) { try { return String.fromCodePoint(Math.min(n, 0x10ffff)) } catch (e) { return '' } }
  function normSt(list) {
    var out = []
    for (var i = 0; i < INLINE.length; i++) if (list.indexOf(INLINE[i]) >= 0) out.push(INLINE[i])
    return out
  }
  function wrap(text, st) {
    if (text === '') return ''
    var h = esc(text)
    for (var i = INLINE.length - 1; i >= 0; i--) if (st && st.indexOf(INLINE[i]) >= 0) h = '<' + TAG[INLINE[i]] + '>' + h + '</' + TAG[INLINE[i]] + '>'
    return h
  }
  function segsHtml(segs) { var s = ''; for (var i = 0; i < segs.length; i++) s += wrap(segs[i].x, segs[i].st); return s }

  /** Tách một dòng HTML thành các đoạn {x: chữ, st: [kiểu]}. null = có thẻ lạ, thẻ khối hoặc đóng mở lệch trong dòng. */
  function lineSegs(line) {
    var re = /<(\/?)([a-zA-Z][a-zA-Z-]*)\s*>/g
    var stack = []
    var segs = []
    var last = 0
    function push(raw) {
      if (raw === '') return
      var x = dec(raw)
      var st = normSt(stack.map(function (t) { return FROM[t] }))
      var p = segs[segs.length - 1]
      if (p && p.st.join() === st.join()) p.x += x
      else segs.push({ x: x, st: st })
    }
    for (var m = re.exec(line); m; m = re.exec(line)) {
      var name = m[2].toLowerCase()
      if (!FROM[name]) return null
      push(line.slice(last, m.index))
      last = m.index + m[0].length
      if (m[1] === '/') { if (stack.pop() !== name) return null } else stack.push(name)
    }
    if (stack.length) return null
    push(line.slice(last))
    return segs
  }

  /** Chuỗi đặc trưng cho cái người đọc thấy (chữ + kiểu), để biết hai mẫu có hiện giống nhau không. */
  function runsKey(html) {
    var re = /<(\/?)([a-zA-Z][a-zA-Z-]*)\s*>/g
    var stack = []
    var out = []
    var last = 0
    function push(raw) {
      if (raw === '') return
      var st = stack.slice().sort().join()
      var p = out[out.length - 1]
      if (p && p[1] === st) p[0] += dec(raw)
      else out.push([dec(raw), st])
    }
    for (var m = re.exec(html); m; m = re.exec(html)) {
      push(html.slice(last, m.index))
      last = m.index + m[0].length
      var n = FROM[m[2].toLowerCase()] || m[2].toLowerCase()
      if (m[1] === '/') { var j = stack.lastIndexOf(n); if (j >= 0) stack.splice(j, 1) } else stack.push(n)
    }
    push(html.slice(last))
    return JSON.stringify(out)
  }
  function same(a, b) { return a === b || runsKey(a) === runsKey(b) }

  function isDivider(x) { return x.length >= 3 && x.length <= 60 && !LETTER.test(x) && x.indexOf('{') < 0 && x.indexOf('}') < 0 }

  function splitIcon(label) {
    var m = /^(\S{1,8}) (.+)$/.exec(label)
    if (m && !LETTER.test(m[1]) && m[1].indexOf('{') < 0) return { icon: m[1], label: m[2] }
    return { icon: '', label: label }
  }
  function mkField(labelText, lst, sep, value, vst) {
    if (value.indexOf('{') < 0 || labelText.indexOf('{') >= 0) return null
    var s = splitIcon(labelText)
    if (!LETTER.test(s.label)) return null
    return { t: 'field', icon: s.icon, label: s.label, lst: lst, sep: sep, value: value, vst: vst }
  }
  /** Thử đọc một dòng (đã tách đoạn) thành khối Dòng giá. */
  function fieldOf(segs) {
    var i, sep
    if (segs.length === 1 && segs[0].st.length === 0) {
      var x = segs[0].x
      var at = x.indexOf('{')
      if (at <= 0) return null
      var pre = x.slice(0, at)
      var best = null
      for (i = 0; i < SEPS.length; i++) {
        var k = pre.lastIndexOf(SEPS[i])
        if (k < 0) continue
        var end = k + SEPS[i].length
        if (!best || end > best.end || (end === best.end && SEPS[i].length > best.sep.length)) best = { k: k, end: end, sep: SEPS[i] }
      }
      if (!best || best.k === 0) return null
      return mkField(x.slice(0, best.k), [], best.sep, x.slice(best.end), [])
    }
    if (segs.length === 2 && segs[0].st.length === 0) {
      for (i = 0; i < SEPS.length; i++) {
        sep = SEPS[i]
        if (segs[0].x.length > sep.length && segs[0].x.slice(-sep.length) === sep) return mkField(segs[0].x.slice(0, -sep.length), [], sep, segs[1].x, segs[1].st)
      }
      return null
    }
    if (segs.length === 3 && segs[1].st.length === 0 && SEPS.indexOf(segs[1].x) >= 0 && segs[0].st.length > 0) return mkField(segs[0].x, segs[0].st, segs[1].x, segs[2].x, segs[2].st)
    return null
  }

  function compileBlock(b) {
    if (b.t === 'text') return segsHtml(b.segs)
    if (b.t === 'field') return (b.icon ? b.icon + ' ' : '') + wrap(b.label, b.lst) + b.sep + wrap(b.value, b.vst)
    if (b.t === 'divider') return esc(b.x)
    if (b.t === 'quote') return b.x === '' ? '' : '<blockquote>' + esc(b.x) + '</blockquote>'
    if (b.t === 'raw') return b.x
    return ''
  }
  function compile(blocks) { return blocks.map(compileBlock).join('\n') }

  function lineBlock(line, segs) {
    if (segs.length === 1 && segs[0].st.length === 0 && isDivider(segs[0].x)) return { t: 'divider', x: segs[0].x }
    var f = fieldOf(segs)
    if (f && same(compileBlock(f), line)) return f
    var tb = { t: 'text', segs: segs }
    if (same(compileBlock(tb), line)) return tb
    return { t: 'raw', x: line }
  }
  function balanced(html) {
    var depth = {}
    var re = /<(\/?)([a-zA-Z][a-zA-Z-]*)\s*>/g
    var n = 0
    for (var m = re.exec(html); m; m = re.exec(html)) {
      var k = m[2].toLowerCase()
      depth[k] = (depth[k] || 0) + (m[1] === '/' ? -1 : 1)
    }
    for (var key in depth) if (depth[key] !== 0) n++
    return n === 0
  }
  /** Mẫu (chuỗi) → danh sách khối. compile(parse(t)) luôn hiện giống t (kiểm bằng runsKey). */
  function parse(tpl) {
    var lines = String(tpl || '').replace(/\r\n?/g, '\n').split('\n')
    var out = []
    var i = 0
    while (i < lines.length) {
      var line = lines[i]
      if (line === '') { out.push({ t: 'space' }); i++; continue }
      if (/^<blockquote>/i.test(line)) {
        var j = i
        while (j < lines.length && !/<\/blockquote>/i.test(lines[j])) j++
        if (j < lines.length) {
          var grp = lines.slice(i, j + 1).join('\n')
          var m = /^<blockquote>([\s\S]*)<\/blockquote>$/i.exec(grp)
          if (m && !/[<>]/.test(m[1])) {
            var q = { t: 'quote', x: dec(m[1]) }
            if (same(compileBlock(q), grp)) { out.push(q); i = j + 1; continue }
          }
        }
      }
      var segs = lineSegs(line)
      if (segs) { out.push(lineBlock(line, segs)); i++; continue }
      var acc = line
      var k = i
      while (!balanced(acc) && k + 1 < lines.length) { k++; acc += '\n' + lines[k] }
      out.push({ t: 'raw', x: acc })
      i = k + 1
    }
    return out
  }

  // ------------------------------------------------------------------------------------------------------------------------------
  // Xem trước ngay trên trình duyệt (giống renderTemplate của src/shared/tg-format.ts), trong lúc chờ máy chủ

  function renderLocal(tpl, vars, known) {
    function fill(line, count) {
      var used = 0
      var filled = 0
      var out = line.replace(/\{([a-z_0-9]+)\}/g, function (all, key) {
        if (!known[key]) return all
        used++
        var v = vars[key] === undefined || vars[key] === null ? '' : String(vars[key])
        if (v !== '') filled++
        return esc(v)
      })
      return count ? (used > 0 && filled === 0 ? null : out) : out
    }
    var kept = []
    var lines = tpl.split('\n')
    for (var i = 0; i < lines.length; i++) { var r = fill(lines[i], true); if (r !== null) kept.push(r) }
    var html = kept.join('\n')
    return balanced(html) ? html : fill(tpl, false)
  }
  /** HTML (đã làm sạch) → các đoạn {text, st}, giống htmlRuns của máy chủ. */
  function runsOf(html) {
    var out = []
    var stack = []
    var re = /<(\/?)([a-zA-Z][a-zA-Z-]*)\s*>/g
    var last = 0
    var NAME = { b: 'b', strong: 'b', i: 'i', em: 'i', u: 'u', ins: 'u', s: 's', strike: 's', del: 's', code: 'code', pre: 'pre', 'tg-spoiler': 'spoiler', blockquote: 'quote' }
    function push(raw) { if (raw !== '') out.push({ text: dec(raw), st: stack.map(function (t) { return NAME[t] || t }) }) }
    for (var m = re.exec(html); m; m = re.exec(html)) {
      push(html.slice(last, m.index))
      last = m.index + m[0].length
      if (m[1] === '/') stack.pop()
      else stack.push(m[2].toLowerCase())
    }
    push(html.slice(last))
    return out
  }
  function visibleLen(runs) { var n = 0; for (var i = 0; i < runs.length; i++) n += runs[i].text.length; return n }

  // ------------------------------------------------------------------------------------------------------------------------------
  // DOM nhỏ

  function el(tag, cls, text) {
    var e = doc.createElement(tag)
    if (cls) e.className = cls
    if (text !== undefined && text !== null) e.textContent = String(text)
    return e
  }
  function button(text, cls, title, fn) {
    var b = el('button', 'ob-btn' + (cls ? ' ' + cls : ''), text)
    b.type = 'button'
    if (title) { b.title = title; b.setAttribute('aria-label', title) }
    if (fn) b.addEventListener('click', function (ev) { ev.preventDefault(); ev.stopPropagation(); fn(ev) })
    return b
  }
  function fire(target, type) {
    var ev
    try { ev = new Event(type, { bubbles: true }) } catch (e) { ev = doc.createEvent('Event'); ev.initEvent(type, true, true) }
    target.dispatchEvent(ev)
  }
  function input(value, cls, ph, label) {
    var i = el('input', 'ob-in' + (cls ? ' ' + cls : ''))
    i.type = 'text'
    i.value = value
    i.spellcheck = false
    if (ph) i.placeholder = ph
    if (label) i.setAttribute('aria-label', label)
    return i
  }
  function runsInto(box, runs, platform) {
    while (box.firstChild) box.removeChild(box.firstChild)
    for (var i = 0; i < runs.length; i++) {
      var st = runs[i].st || []
      if (platform === 'zl') st = st.filter(function (c) { return c === 'b' || c === 'i' || c === 'u' || c === 's' })
      box.appendChild(el('span', st.map(function (c) { return 'ob-st-' + c }).join(' '), runs[i].text))
    }
  }
  function knownOf(meta) {
    var k = { timeframe: true }
    var ph = (meta && meta.placeholders) || []
    for (var i = 0; i < ph.length; i++) k[ph[i].key] = true
    return k
  }
  function varsOf(meta, kind, brand) {
    var sv = (meta && meta.sample_vars && meta.sample_vars[kind]) || {}
    var v = {}
    for (var key in sv) v[key] = sv[key]
    if (typeof brand === 'string') v.indicator = brand
    return v
  }

  var TYPE_NAME = { text: 'Dòng chữ', field: 'Dòng giá', divider: 'Đường kẻ', space: 'Dòng trống', quote: 'Trích dẫn', raw: 'HTML nâng cao' }
  /** Các khối thêm được (giống "pattern" của WordPress): mỗi mục tạo sẵn một khối điền sẵn chữ. */
  function inserters(kind) {
    var upd = kind && kind !== 'entry'
    return [
      { n: 'Tiêu đề lệnh', b: function () { return { t: 'text', segs: [{ x: '{icon} ', st: [] }, { x: upd ? '{status} · {side} {symbol}' : '{side} {symbol}', st: ['b'] }, { x: ' · {tf}', st: [] }] } } },
      { n: 'Dòng chữ', b: function () { return { t: 'text', segs: [{ x: '', st: [] }] } } },
      { n: 'Dòng giá Entry', b: function () { return { t: 'field', icon: '📍', label: 'Entry', lst: [], sep: ': ', value: '{entry}', vst: ['code'] } } },
      { n: 'Dòng giá SL', b: function () { return { t: 'field', icon: '🛑', label: 'SL', lst: [], sep: ': ', value: '{sl}', vst: ['code'] } } },
      { n: upd ? 'Dòng giá TP' : 'Dòng giá TP1', b: function () { return { t: 'field', icon: '🎯', label: upd ? 'TP' : 'TP1', lst: [], sep: ': ', value: upd ? '{tp}' : '{tp1}', vst: ['code'] } } },
      { n: 'Dòng R:R', b: function () { return { t: 'field', icon: '⚖️', label: 'R:R', lst: [], sep: ' ', value: '1:{rr}', vst: [] } } },
      { n: 'Đường kẻ', b: function () { return { t: 'divider', x: DIVIDERS[0] } } },
      { n: 'Dòng trống', b: function () { return { t: 'space' } } },
      { n: 'Trích dẫn', b: function () { return { t: 'quote', x: 'Entry: {entry}\nSL: {sl}' } } },
      { n: 'Hashtag', b: function () { return { t: 'text', segs: [{ x: '#{symbol} #{side}', st: [] }] } } },
      { n: 'Giờ và ngày', b: function () { return { t: 'text', segs: [{ x: '⏰ {time} · {date}', st: [] }] } } },
      { n: 'Link theo dõi', b: function () { return { t: 'text', segs: [{ x: '👉 Theo dõi: https://t.me/', st: [] }] } } },
      { n: 'Chữ ký cuối tin', b: function () { return { t: 'text', segs: [{ x: '{indicator}', st: ['i'] }] } } },
    ]
  }

  // ------------------------------------------------------------------------------------------------------------------------------
  // Trình soạn khối cho một loại thông báo

  /**
   * Bọc ô mẫu (textarea) bằng trình soạn khối. Ô mẫu vẫn là nơi giữ giá trị (form, nút Lưu, Xem trước của trang đọc từ đó); mỗi lần
   * khối đổi, ô mẫu nhận chuỗi mới và phát sự kiện "input" (bản nháp của trang tự lưu). Sửa thẳng ô mẫu (Chữ thô) thì khối dựng lại.
   * opts: { meta, kind, platform: 'tg' | 'zl', brand, max, preview: function (template) → Promise<{runs, length, warn, error}> }
   * Trả về phần tử bọc ngoài (đặt vào chỗ của ô mẫu).
   */
  function editor(ta, opts) {
    opts = opts || {}
    var meta = opts.meta || {}
    var platform = opts.platform === 'zl' ? 'zl' : 'tg'
    var max = opts.max || (platform === 'zl' ? 2000 : 4096)
    var known = knownOf(meta)
    var blocks = parse(ta.value)
    var lastField = null
    var selfFire = false
    var seq = 0
    var timer = null

    var root = el('div', 'ob')
    root.setAttribute('data-ob', opts.kind || '')
    // Enter trong ô của trình soạn không được gửi form của trang (form Lưu mẫu); ô chữ tự xử lý Enter = thêm dòng.
    root.addEventListener('keydown', function (ev) { if (ev.key === 'Enter' && ev.target && ev.target.tagName === 'INPUT') ev.preventDefault() })
    var head = el('div', 'ob-head')
    head.appendChild(el('span', 'ob-title', 'Soạn bằng khối'))
    head.appendChild(el('span', 'ob-beta', 'Beta'))
    head.appendChild(el('span', 'ob-sp'))
    var advBtn = button('Chữ thô (nâng cao)', 'ob-ghost', 'Hiện mẫu dạng chữ có thẻ HTML, cho người quen viết thẻ', function () {
      adv.hidden = !adv.hidden
      advBtn.classList.toggle('on', !adv.hidden)
    })
    head.appendChild(advBtn)
    root.appendChild(head)

    // Thanh chèn: chỗ trống (giá trị của tín hiệu) và biểu tượng, chèn vào ô đang gõ gần nhất.
    var bar = el('div', 'ob-chips')
    bar.appendChild(el('span', 'ob-hint', 'Chèn vào ô đang gõ:'))
    var ph = meta.placeholders || []
    for (var p = 0; p < ph.length; p++) {
      (function (it) {
        var b = button(PH_SHORT[it.key] || it.key, 'ob-chip', '{' + it.key + '}: ' + it.text, function () { insertAt('{' + it.key + '}') })
        bar.appendChild(b)
      })(ph[p])
    }
    var emoBtn = button('😀 Biểu tượng', 'ob-chip ob-emo-btn', 'Chèn biểu tượng cảm xúc', function () { emo.hidden = !emo.hidden })
    bar.appendChild(emoBtn)
    root.appendChild(bar)
    var emo = el('div', 'ob-emo')
    emo.hidden = true
    for (var e = 0; e < EMOJI.length; e++) {
      (function (x) { emo.appendChild(button(x, 'ob-chip', 'Chèn ' + x, function () { insertAt(x) })) })(EMOJI[e])
    }
    root.appendChild(emo)

    var grid = el('div', 'ob-grid')
    var list = el('div', 'ob-list')
    var side = el('div', 'ob-side')
    var bubbleHead = el('div', 'ob-hint', platform === 'zl' ? 'Xem trước (tin Zalo, giá mẫu)' : 'Xem trước (tin Telegram, giá mẫu)')
    var bubble = el('div', 'ob-bubble' + (platform === 'zl' ? ' zl' : ''))
    var info = el('div', 'ob-info')
    side.appendChild(bubbleHead)
    side.appendChild(bubble)
    side.appendChild(info)
    grid.appendChild(list)
    grid.appendChild(side)
    root.appendChild(grid)

    var addRow = el('div', 'ob-add')
    var addSel = el('select', 'ob-in ob-add-sel')
    addSel.setAttribute('aria-label', 'Chọn khối để thêm')
    var ins = inserters(opts.kind)
    addSel.appendChild(el('option', '', '+ Thêm khối…'))
    for (var a = 0; a < ins.length; a++) { var o = el('option', '', ins[a].n); o.value = String(a); addSel.appendChild(o) }
    addSel.addEventListener('change', function () {
      var n = addSel.value
      addSel.selectedIndex = 0
      if (n === '' || !ins[Number(n)]) return
      blocks.push(ins[Number(n)].b())
      changed(true)
      focusBlock(blocks.length - 1)
    })
    addRow.appendChild(addSel)
    addRow.appendChild(el('span', 'ob-hint', 'Kéo ⋮⋮ để đổi chỗ. Enter ở cuối một dòng chữ = thêm dòng mới. Dòng có giá trống (ví dụ TP1 trong tin cập nhật) tự ẩn khi gửi.'))
    root.appendChild(addRow)

    var adv = el('div', 'ob-adv')
    adv.hidden = true
    adv.appendChild(el('div', 'ob-hint', 'Mẫu dạng chữ (thứ được lưu). Sửa ở đây thì các khối tự dựng lại. Thẻ dùng được: <b>, <i>, <u>, <s>, <code>, <tg-spoiler>, <blockquote>, <pre>.'))
    if (ta.parentNode) ta.parentNode.replaceChild(root, ta)
    adv.appendChild(ta)
    root.appendChild(adv)
    ta.addEventListener('input', function () {
      if (selfFire) return
      blocks = parse(ta.value)
      renderList()
      schedule()
    })

    function insertAt(text) {
      var f = lastField && root.contains(lastField) ? lastField : null
      if (!f) {
        blocks.push({ t: 'text', segs: [{ x: text, st: [] }] })
        changed(true)
        return
      }
      var s = f.selectionStart === null || f.selectionStart === undefined ? f.value.length : f.selectionStart
      var en = f.selectionEnd === null || f.selectionEnd === undefined ? s : f.selectionEnd
      f.value = f.value.slice(0, s) + text + f.value.slice(en)
      try { f.focus(); f.setSelectionRange(s + text.length, s + text.length) } catch (x) { /* trình duyệt cũ */ }
      fire(f, 'input')
    }
    function track(i) { i.addEventListener('focus', function () { lastField = i }) }

    function sync() {
      var v = compile(blocks)
      if (v !== ta.value) {
        ta.value = v
        selfFire = true
        try { fire(ta, 'input') } finally { selfFire = false }
      }
    }
    function changed(structure) {
      sync()
      if (structure) renderList()
      schedule()
    }
    function focusBlock(i) {
      var row = list.children[i]
      var f = row ? row.querySelector('input,textarea') : null
      if (f) { try { f.focus() } catch (x) { /* bỏ qua */ } }
    }

    function styleBar(st, onChange) {
      var w = el('span', 'ob-sty')
      for (var i = 0; i < STYLE_BTN.length; i++) {
        (function (d) {
          var on = st.indexOf(d.k) >= 0
          if (d.tg && platform === 'zl' && !on) return
          var b = button(d.t, 'ob-s ob-s-' + d.k + (on ? ' on' : ''), d.title, function () {
            var j = st.indexOf(d.k)
            if (j >= 0) st.splice(j, 1)
            else st.push(d.k)
            var n = normSt(st)
            st.length = 0
            for (var q = 0; q < n.length; q++) st.push(n[q])
            b.classList.toggle('on', j < 0)
            b.setAttribute('aria-pressed', j < 0 ? 'true' : 'false')
            onChange()
          })
          b.setAttribute('aria-pressed', on ? 'true' : 'false')
          w.appendChild(b)
        })(STYLE_BTN[i])
      }
      return w
    }

    function body(b, idx) {
      var w = el('div', 'ob-body')
      if (b.t === 'text') {
        for (var s = 0; s < b.segs.length; s++) {
          (function (sg, si) {
            var r = el('div', 'ob-seg')
            var i = input(sg.x, 'ob-grow', si === 0 ? 'Gõ chữ, chèn giá bằng nút ở trên' : 'Đoạn chữ', 'Đoạn ' + (si + 1) + ' của dòng ' + (idx + 1))
            track(i)
            i.addEventListener('input', function () { sg.x = i.value; changed(false) })
            i.addEventListener('keydown', function (ev) {
              if (ev.key === 'Enter') {
                ev.preventDefault()
                blocks.splice(idx + 1, 0, { t: 'text', segs: [{ x: '', st: [] }] })
                changed(true)
                focusBlock(idx + 1)
              } else if (ev.key === 'Backspace' && i.value === '' && b.segs.length === 1 && blocks.length > 1) {
                ev.preventDefault()
                blocks.splice(idx, 1)
                changed(true)
                focusBlock(Math.max(0, idx - 1))
              }
            })
            r.appendChild(i)
            r.appendChild(styleBar(sg.st, function () { changed(false); paintSeg(i, sg.st) }))
            paintSeg(i, sg.st)
            if (b.segs.length > 1) r.appendChild(button('✕', 'ob-ghost ob-x', 'Bỏ đoạn này', function () { b.segs.splice(si, 1); changed(true) }))
            w.appendChild(r)
          })(b.segs[s], s)
        }
        w.appendChild(button('+ Đoạn khác kiểu', 'ob-ghost ob-small', 'Thêm một đoạn chữ có kiểu riêng trên cùng dòng (ví dụ nhãn thường, giá in đậm)', function () {
          b.segs.push({ x: '', st: [] })
          changed(true)
        }))
      } else if (b.t === 'field') {
        var r1 = el('div', 'ob-seg')
        var ic = input(b.icon, 'ob-icon', '–', 'Biểu tượng đầu dòng (để trống = không có)')
        track(ic)
        ic.addEventListener('input', function () { b.icon = ic.value.replace(/\s+/g, ''); changed(false) })
        var lb = input(b.label, 'ob-grow', 'Nhãn, ví dụ Entry', 'Nhãn')
        track(lb)
        lb.addEventListener('input', function () { b.label = lb.value; changed(false) })
        r1.appendChild(ic)
        r1.appendChild(lb)
        r1.appendChild(styleBar(b.lst, function () { changed(false); paintSeg(lb, b.lst) }))
        paintSeg(lb, b.lst)
        w.appendChild(r1)
        var r2 = el('div', 'ob-seg')
        var sp = el('select', 'ob-in ob-sep')
        sp.setAttribute('aria-label', 'Cách nối nhãn và giá')
        for (var k = 0; k < SEPS.length; k++) { var op = el('option', '', SEP_NAMES[SEPS[k]]); op.value = SEPS[k]; if (SEPS[k] === b.sep) op.selected = true; sp.appendChild(op) }
        sp.addEventListener('change', function () { b.sep = sp.value; changed(false) })
        var qv = el('select', 'ob-in ob-qv')
        qv.setAttribute('aria-label', 'Chọn nhanh giá')
        var QV = [['', 'Giá…'], ['{entry}', 'Entry'], ['{sl}', 'SL'], ['{tp1}', 'TP1'], ['{tp2}', 'TP2'], ['{tp3}', 'TP3'], ['{tp}', 'TP (tin cập nhật)'], ['1:{rr}', 'R:R'], ['{symbol}', 'Mã'], ['{side}', 'BUY/SELL'], ['{side_vn}', 'MUA/BÁN'], ['{tf}', 'Khung'], ['{time}', 'Giờ'], ['{date}', 'Ngày']]
        for (var q = 0; q < QV.length; q++) { var o2 = el('option', '', QV[q][1]); o2.value = QV[q][0]; qv.appendChild(o2) }
        var va = input(b.value, 'ob-grow', 'Giá, ví dụ {entry}', 'Giá')
        track(va)
        va.addEventListener('input', function () { b.value = va.value; changed(false) })
        qv.addEventListener('change', function () { if (qv.value) { va.value = qv.value; b.value = qv.value; qv.selectedIndex = 0; changed(false) } })
        r2.appendChild(sp)
        r2.appendChild(qv)
        r2.appendChild(va)
        r2.appendChild(styleBar(b.vst, function () { changed(false); paintSeg(va, b.vst) }))
        paintSeg(va, b.vst)
        w.appendChild(r2)
      } else if (b.t === 'divider') {
        var r3 = el('div', 'ob-seg')
        var ds = el('select', 'ob-in')
        ds.setAttribute('aria-label', 'Kiểu đường kẻ')
        var found = false
        for (var d = 0; d < DIVIDERS.length; d++) { var o3 = el('option', '', DIVIDERS[d]); o3.value = DIVIDERS[d]; if (DIVIDERS[d] === b.x) { o3.selected = true; found = true } ds.appendChild(o3) }
        var oc = el('option', '', 'Tự gõ…')
        oc.value = ''
        if (!found) oc.selected = true
        ds.appendChild(oc)
        var dx = input(b.x, 'ob-grow', 'Ký tự của đường kẻ', 'Đường kẻ')
        track(dx)
        ds.addEventListener('change', function () { if (ds.value) { b.x = ds.value; dx.value = ds.value; changed(false) } else { try { dx.focus() } catch (x) { /* bỏ qua */ } } })
        dx.addEventListener('input', function () { b.x = dx.value; changed(false) })
        r3.appendChild(ds)
        r3.appendChild(dx)
        w.appendChild(r3)
      } else if (b.t === 'space') {
        w.appendChild(el('div', 'ob-hint', 'Một dòng trống để tách đoạn.'))
      } else if (b.t === 'quote' || b.t === 'raw') {
        var t = el('textarea', 'ob-in ob-ta' + (b.t === 'raw' ? ' ob-mono' : ''))
        t.rows = Math.min(8, Math.max(2, b.x.split('\n').length))
        t.spellcheck = false
        t.value = b.x
        t.setAttribute('aria-label', b.t === 'raw' ? 'HTML nâng cao' : 'Chữ trong khung trích dẫn, mỗi dòng một dòng')
        track(t)
        t.addEventListener('input', function () { b.x = t.value; changed(false) })
        w.appendChild(t)
        w.appendChild(el('div', 'ob-hint', b.t === 'raw'
          ? 'Phần này viết bằng thẻ HTML nên giữ nguyên như đã viết. Có thể xóa khối và soạn lại bằng các khối khác.'
          : (platform === 'zl' ? 'Zalo không có khung trích dẫn: chữ hiện như dòng thường.' : 'Telegram hiện các dòng này trong khung trích dẫn có vạch bên trái.')))
      }
      return w
    }
    function paintSeg(i, st) {
      i.style.fontWeight = st.indexOf('b') >= 0 ? '700' : ''
      i.style.fontStyle = st.indexOf('i') >= 0 ? 'italic' : ''
      var deco = []
      if (st.indexOf('u') >= 0) deco.push('underline')
      if (st.indexOf('s') >= 0) deco.push('line-through')
      i.style.textDecoration = deco.join(' ')
      i.classList.toggle('ob-codein', st.indexOf('code') >= 0)
    }

    var dragFrom = -1
    function renderList() {
      while (list.firstChild) list.removeChild(list.firstChild)
      if (blocks.length === 0) list.appendChild(el('div', 'ob-empty', 'Chưa có khối nào. Chọn "+ Thêm khối" bên dưới hoặc nạp một mẫu có sẵn.'))
      for (var i = 0; i < blocks.length; i++) {
        (function (b, idx) {
          var row = el('div', 'ob-blk ob-t-' + b.t)
          row.setAttribute('data-i', String(idx))
          var top = el('div', 'ob-row')
          var hd = el('span', 'ob-drag', '⋮⋮')
          hd.title = 'Kéo để đổi chỗ'
          hd.draggable = true
          hd.addEventListener('dragstart', function (ev) {
            dragFrom = idx
            row.classList.add('ob-dragging')
            try { ev.dataTransfer.setData('text/plain', String(idx)); ev.dataTransfer.effectAllowed = 'move' } catch (x) { /* bỏ qua */ }
          })
          hd.addEventListener('dragend', function () { row.classList.remove('ob-dragging'); dragFrom = -1 })
          row.addEventListener('dragover', function (ev) { if (dragFrom >= 0) { ev.preventDefault(); row.classList.add('ob-over') } })
          row.addEventListener('dragleave', function () { row.classList.remove('ob-over') })
          row.addEventListener('drop', function (ev) {
            ev.preventDefault()
            row.classList.remove('ob-over')
            if (dragFrom < 0 || dragFrom === idx) return
            var mv = blocks.splice(dragFrom, 1)[0]
            blocks.splice(idx, 0, mv)
            dragFrom = -1
            changed(true)
          })
          top.appendChild(hd)
          top.appendChild(el('span', 'ob-type', TYPE_NAME[b.t] || b.t))
          top.appendChild(el('span', 'ob-sp'))
          var up = button('↑', 'ob-ghost', 'Đưa lên', function () { if (idx > 0) { blocks.splice(idx - 1, 0, blocks.splice(idx, 1)[0]); changed(true) } })
          var dn = button('↓', 'ob-ghost', 'Đưa xuống', function () { if (idx < blocks.length - 1) { blocks.splice(idx + 1, 0, blocks.splice(idx, 1)[0]); changed(true) } })
          if (idx === 0) up.disabled = true
          if (idx === blocks.length - 1) dn.disabled = true
          top.appendChild(up)
          top.appendChild(dn)
          top.appendChild(button('⧉', 'ob-ghost', 'Nhân đôi khối', function () { blocks.splice(idx + 1, 0, JSON.parse(JSON.stringify(b))); changed(true) }))
          top.appendChild(button('✕', 'ob-ghost ob-x', 'Xóa khối', function () { blocks.splice(idx, 1); changed(true) }))
          row.appendChild(top)
          row.appendChild(body(b, idx))
          list.appendChild(row)
        })(blocks[i], i)
      }
    }

    function showLocal() {
      var html = renderLocal(compile(blocks), varsOf(meta, opts.kind, opts.brand), known)
      var runs = runsOf(html)
      runsInto(bubble, runs, platform)
      var n = visibleLen(runs)
      info.className = 'ob-info' + (n > max ? ' bad' : '')
      info.textContent = n + '/' + max + ' ký tự' + (n > max ? ': dài quá, tin sẽ đi theo định dạng mặc định' : '')
    }
    function schedule() {
      showLocal()
      if (typeof opts.preview !== 'function') return
      if (timer) clearTimeout(timer)
      timer = setTimeout(checkServer, 600)
    }
    function checkServer() {
      var my = ++seq
      var tpl = compile(blocks)
      if (tpl.replace(/\s+/g, '') === '') return
      var pr
      try { pr = opts.preview(tpl) } catch (x) { return }
      if (!pr || typeof pr.then !== 'function') return
      pr.then(function (r) {
        if (my !== seq || !root.isConnected) return
        if (!r) return
        if (r.error) { info.className = 'ob-info bad'; info.textContent = r.error; return }
        if (r.runs) runsInto(bubble, r.runs, platform)
        var mx = r.max || max
        var warn = (r.warn || []).filter(function (w) { return !/không khớp từ khóa|được nhận là/.test(w) })
        info.className = 'ob-info' + (warn.length ? ' warn' : '')
        info.textContent = (typeof r.length === 'number' ? r.length + '/' + mx + ' ký tự · ' : '') + (r.used === 'default' ? 'máy chủ sẽ dùng định dạng mặc định' : 'máy chủ đã kiểm: đúng') + (warn.length ? ' · ' + warn.join(' ') : '')
      }, function (e) {
        if (my !== seq || !root.isConnected) return
        info.className = 'ob-info bad'
        info.textContent = e && e.message ? e.message : String(e)
      })
    }

    renderList()
    schedule()
    root.oceanBlocks = {
      get: function () { return compile(blocks) },
      set: function (tpl) { blocks = parse(tpl); sync(); renderList(); schedule() },
      blocks: function () { return blocks },
    }
    return root
  }

  // ------------------------------------------------------------------------------------------------------------------------------
  // Mẫu có sẵn (10 mẫu, tiếng Việt / tiếng Anh) và thẻ chọn loại thông báo

  var LANG_KEY = 'ocean.blocks.lang'
  function getLang() { try { return localStorage.getItem(LANG_KEY) === 'en' ? 'en' : 'vi' } catch (e) { return 'vi' } }
  function setLang(l) { try { localStorage.setItem(LANG_KEY, l) } catch (e) { /* trình duyệt chặn bộ nhớ */ } }

  /**
   * Thư viện mẫu có sẵn. opts: { meta, platform, brand, current: function () → loại đang mở, onOne(kind, template, name),
   * onAll(map 6 loại → mẫu, name), open }. Trả về phần tử.
   */
  function gallery(opts) {
    var meta = opts.meta || {}
    var presets = meta.presets || []
    var known = knownOf(meta)
    var platform = opts.platform === 'zl' ? 'zl' : 'tg'
    var lang = getLang()
    var box = el('details', 'ob-gal')
    if (opts.open) box.open = true
    var sum = el('summary', 'ob-gal-sum')
    sum.appendChild(el('b', '', 'Mẫu tin có sẵn (' + presets.length + ')'))
    sum.appendChild(el('span', 'ob-beta', 'Beta'))
    sum.appendChild(el('span', 'ob-hint', ' Bấm một lần để nạp, sửa tiếp bằng khối rồi Lưu.'))
    box.appendChild(sum)
    var langRow = el('div', 'ob-lang')
    var vi = button('Tiếng Việt', 'ob-ghost', 'Mẫu tiếng Việt', function () { lang = 'vi'; setLang(lang); paint() })
    var en = button('English', 'ob-ghost', 'Mẫu tiếng Anh', function () { lang = 'en'; setLang(lang); paint() })
    langRow.appendChild(vi)
    langRow.appendChild(en)
    box.appendChild(langRow)
    var grid = el('div', 'ob-gal-grid')
    box.appendChild(grid)
    function paint() {
      vi.classList.toggle('on', lang === 'vi')
      en.classList.toggle('on', lang === 'en')
      while (grid.firstChild) grid.removeChild(grid.firstChild)
      for (var i = 0; i < presets.length; i++) {
        (function (pr) {
          var card = el('div', 'ob-card')
          card.setAttribute('data-preset', pr.id)
          card.appendChild(el('b', 'ob-card-name', pr.name[lang] || pr.name.vi))
          card.appendChild(el('div', 'ob-hint', pr.desc[lang] || pr.desc.vi))
          var bub = el('div', 'ob-bubble ob-mini' + (platform === 'zl' ? ' zl' : ''))
          runsInto(bub, runsOf(renderLocal(pr.tpl[lang].entry, varsOf(meta, 'entry', opts.brand), known)), platform)
          card.appendChild(bub)
          var row = el('div', 'ob-row')
          row.appendChild(button('Dùng cho loại đang mở', 'ob-ghost', 'Nạp mẫu "' + pr.name[lang] + '" vào loại thông báo đang mở (chưa lưu)', function () {
            var k = typeof opts.current === 'function' ? opts.current() : 'entry'
            if (typeof opts.onOne === 'function') opts.onOne(k, pr.tpl[lang][k], pr.name[lang])
          }))
          row.appendChild(button('Áp cả 6 loại', 'ob-pri', 'Lưu mẫu "' + pr.name[lang] + '" cho cả 6 loại thông báo của nhóm này', function () {
            if (typeof opts.onAll === 'function') opts.onAll(pr.tpl[lang], pr.name[lang])
          }))
          card.appendChild(row)
          grid.appendChild(card)
        })(presets[i])
      }
    }
    paint()
    return box
  }

  /**
   * Thẻ chọn loại thông báo: chỉ hiện một loại mỗi lúc (bớt rối khi một nhóm có 6 mẫu). Các khối con của box có data-kind.
   * opts: { kinds: [{key, label, own}], active, onChange(key) }. Trả về thanh thẻ (đã chèn vào đầu box nếu chưa có chỗ).
   */
  function tabs(box, opts) {
    var kinds = opts.kinds || []
    var active = opts.active
    var ok = false
    for (var i = 0; i < kinds.length; i++) if (kinds[i].key === active) ok = true
    if (!ok) active = kinds.length ? kinds[0].key : ''
    var bar = el('div', 'ob-tabs')
    bar.setAttribute('role', 'tablist')
    var btns = {}
    function show(k) {
      active = k
      for (var c = 0; c < box.children.length; c++) {
        var ch = box.children[c]
        var dk = ch.getAttribute && ch.getAttribute('data-kind')
        if (dk) ch.hidden = dk !== k
      }
      for (var key in btns) { btns[key].classList.toggle('on', key === k); btns[key].setAttribute('aria-selected', key === k ? 'true' : 'false') }
    }
    for (var j = 0; j < kinds.length; j++) {
      (function (kd) {
        var b = button(kd.label + (kd.own ? ' ●' : ''), 'ob-tab', kd.own ? kd.label + ': mẫu riêng' : kd.label + ': định dạng mặc định', function () {
          show(kd.key)
          if (typeof opts.onChange === 'function') opts.onChange(kd.key)
        })
        b.setAttribute('role', 'tab')
        b.setAttribute('data-tab', kd.key)
        btns[kd.key] = b
        bar.appendChild(b)
      })(kinds[j])
    }
    bar.oceanActive = function () { return active }
    bar.oceanShow = show
    var first = null
    for (var f = 0; f < box.children.length; f++) if (box.children[f].getAttribute && box.children[f].getAttribute('data-kind')) { first = box.children[f]; break }
    box.insertBefore(bar, first)
    show(active)
    return bar
  }

  window.oceanBlocks = {
    parse: parse,
    compile: compile,
    compileBlock: compileBlock,
    runsKey: runsKey,
    runsOf: runsOf,
    renderLocal: renderLocal,
    editor: editor,
    gallery: gallery,
    tabs: tabs,
    EMOJI: EMOJI,
  }
})()
`

export const BLOCKS_CSS = String.raw`/* Trình soạn tin dạng khối (Beta, 0.2.2, đi cùng ui/blocks.js). Worker chép y nguyên tệp này (BLOCKS_CSS trong worker/src/ui-blocks.ts).
   Chỉ dùng biến màu có ở cả hai trang (--line, --panel, --panel2, --text, --muted, --accent, --bg) và CSS chạy trên Chrome 109 / Firefox 115. */
.ob{border:1px solid var(--line);border-radius:12px;padding:10px;margin:6px 0;background:var(--panel2,var(--panel))}
.ob [hidden]{display:none!important}
.ob-head,.ob-row,.ob-seg,.ob-add,.ob-lang{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.ob-head{margin-bottom:6px}
.ob-title{font-weight:700}
.ob-sp{flex:1}
.ob-beta{display:inline-block;font-size:10px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;padding:1px 7px;border-radius:99px;border:1px solid var(--accent2,#e8b64a);color:var(--accent2,#e8b64a);margin-left:6px;vertical-align:1px}
.ob-hint{font-size:12px;color:var(--muted)}
.ob-btn{font:inherit;font-size:12px;line-height:1.2;padding:5px 9px;border-radius:8px;border:1px solid var(--line);background:var(--panel);color:var(--text);cursor:pointer;transition:background-color .15s,border-color .15s,color .15s}
.ob-btn:hover:not(:disabled){border-color:var(--accent)}
.ob-btn:disabled{opacity:.4;cursor:default}
.ob-btn.on{background:var(--accent);border-color:var(--accent);color:var(--on-accent,#fff)}
.ob-pri{background:var(--accent);border-color:var(--accent);color:var(--on-accent,#fff);font-weight:600}
.ob-ghost{background:transparent}
.ob-x:hover:not(:disabled){border-color:#e05a6a;color:#e05a6a}
.ob-small{font-size:11px;padding:3px 8px;margin-top:2px}
.ob-chips,.ob-emo{display:flex;flex-wrap:wrap;gap:4px;align-items:center;margin:4px 0 8px}
.ob-chip{border-radius:99px;padding:3px 9px}
.ob-emo{padding:6px;border:1px dashed var(--line);border-radius:10px}
.ob-emo .ob-chip{font-size:16px;padding:2px 6px;min-width:32px}
.ob-grid{display:grid;grid-template-columns:minmax(0,1.35fr) minmax(0,1fr);gap:10px;align-items:start}
.ob-side{position:sticky;top:120px}
.ob-list{display:flex;flex-direction:column;gap:6px;min-width:0}
.ob-blk{border:1px solid var(--line);border-radius:10px;padding:6px 8px;background:var(--panel);transition:box-shadow .15s,border-color .15s,opacity .15s}
.ob-blk:focus-within{border-color:var(--accent);box-shadow:0 0 0 2px rgba(25,195,177,.15)}
.ob-blk.ob-over{border-color:var(--accent);border-style:dashed}
.ob-blk.ob-dragging{opacity:.45}
.ob-blk .ob-row .ob-btn{padding:2px 7px}
.ob-drag{cursor:grab;color:var(--muted);user-select:none;padding:0 2px;letter-spacing:-2px}
.ob-type{font-size:11px;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:.04em}
.ob-t-field .ob-type{color:var(--accent)}
.ob-t-raw{border-style:dashed}
.ob-body{display:flex;flex-direction:column;gap:4px;margin-top:4px}
/* Trang bản cài đặt ô nhập rộng 100% và phông mã cho .setup input: ghi đè trong trình soạn (độ ưu tiên cao hơn). */
.ob input.ob-in[type=text],.ob select.ob-in,.ob textarea.ob-in{width:auto;min-height:0;margin:0;font:13px/1.35 "Segoe UI","Segoe UI Emoji",system-ui,sans-serif;padding:6px 8px;border-radius:8px;border:1px solid var(--line);background:var(--bg);color:var(--text);min-width:0;box-shadow:none}
.ob textarea.ob-in{width:100%}
.ob textarea.ob-mono,.ob input.ob-in.ob-codein[type=text]{font-family:Consolas,"Cascadia Mono",ui-monospace,monospace}
.ob-in{font:13px/1.35 "Segoe UI","Segoe UI Emoji",system-ui,sans-serif;padding:6px 8px;border-radius:8px;border:1px solid var(--line);background:var(--bg);color:var(--text);min-width:0}
.ob .ob-in:focus{outline:none;border-color:var(--accent);box-shadow:0 0 0 2px rgba(25,195,177,.15)}
.ob .ob-grow{flex:1 1 140px}
.ob input.ob-icon[type=text]{width:52px;flex:0 0 52px;text-align:center}
.ob select.ob-sep,.ob select.ob-qv{flex:0 1 auto;max-width:112px}
.ob-ta{width:100%;resize:vertical}
.ob-mono,.ob-codein{font-family:Consolas,"Cascadia Mono",ui-monospace,monospace}
.ob-codein{color:var(--accent)}
.ob-sty{display:inline-flex;gap:2px;flex-wrap:wrap}
.ob-s{min-width:24px;padding:3px 5px}
.ob-s-b{font-weight:800}.ob-s-i{font-style:italic}.ob-s-u{text-decoration:underline}.ob-s-s{text-decoration:line-through}
.ob-add{margin-top:8px}
.ob-add-sel{flex:0 0 auto;font-weight:600}
.ob-adv{margin-top:8px}
.ob-adv textarea{width:100%;box-sizing:border-box;font:13px/1.45 Consolas,"Cascadia Mono",ui-monospace,monospace}
.ob-empty{padding:14px;text-align:center;color:var(--muted);border:1px dashed var(--line);border-radius:10px}
.ob-bubble{white-space:pre-wrap;word-break:break-word;border-radius:12px 12px 12px 4px;padding:9px 11px;background:rgba(42,125,225,.12);border:1px solid rgba(42,125,225,.25);font:14px/1.45 "Segoe UI","Segoe UI Emoji",Roboto,"Noto Sans","Helvetica Neue",Arial,sans-serif;min-height:40px}
.ob-bubble.zl{background:rgba(0,104,255,.08);border-color:rgba(0,104,255,.22);border-radius:12px}
.ob-st-b{font-weight:700}.ob-st-i{font-style:italic}.ob-st-u{text-decoration:underline}.ob-st-s{text-decoration:line-through}
.ob-st-code,.ob-st-pre{font-family:Consolas,"Cascadia Mono",ui-monospace,monospace;color:var(--accent)}
.ob-st-spoiler{background:var(--line);border-radius:3px}
.ob-st-quote{display:inline-block;border-left:3px solid var(--accent);padding-left:7px;width:100%;box-sizing:border-box}
.ob-info{font-size:12px;color:var(--muted);margin-top:4px}
.ob-info.warn{color:var(--warn,#c98a12)}
.ob-info.bad{color:#e05a6a}
.ob-tabs{display:flex;gap:4px;flex-wrap:wrap;margin:6px 0 8px;padding-bottom:6px;border-bottom:1px solid var(--line)}
.ob-tab{border-radius:99px;padding:5px 12px;font-weight:600}
.ob-gal{border:1px solid var(--line);border-radius:12px;padding:8px 10px;margin:6px 0 10px;background:var(--panel2,var(--panel))}
.ob-gal-sum{cursor:pointer;display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.ob-gal .ob-lang{margin:8px 0}
.ob-gal-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:8px}
.ob-card{border:1px solid var(--line);border-radius:10px;padding:8px;display:flex;flex-direction:column;gap:6px;background:var(--panel)}
.ob-card .ob-row{margin-top:auto}
.ob-mini{font-size:12px;max-height:190px;overflow:hidden}
@media(max-width:760px){
  .ob-grid{grid-template-columns:minmax(0,1fr)}
  .ob-side{position:static}
  .ob select.ob-sep,.ob select.ob-qv{max-width:none;flex:1 1 120px}
}
`

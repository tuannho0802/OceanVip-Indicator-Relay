/**
 * Bộ chọn bấm-chọn cho ô lọc (khung giờ, symbol, tài khoản, đổi tên symbol, lọc theo từng tài khoản), bản 0.2.4.
 * Bản chép y nguyên của ui/pick.js và ui/pick.css (giao diện bản cài); test/filter-ui.test.ts kiểm hai bản giống nhau.
 * Sửa ở ui/ rồi chép lại vào đây (node scripts/sync-pick.mjs).
 * LƯU Ý: nằm trong String.raw nên KHÔNG dùng dấu huyền và chuỗi "${" trong mã JS/CSS.
 */
export const PICK_JS = String.raw`// Bộ chọn bấm-chọn cho các ô lọc (bản 0.2.4): khung giờ, symbol, tài khoản, đổi tên symbol, lọc theo từng tài khoản.
// Dùng chung cho giao diện bản cài và trang quản lý Worker: worker/src/ui-pick.ts chép y nguyên tệp này (PICK_JS),
// test/filter-ui.test.ts kiểm hai bản giống nhau. CSS đi kèm: ui/pick.css (= PICK_CSS). JS kiểu ES5, không thư viện,
// không dấu huyền và không chuỗi "dollar + ngoặc nhọn" (tệp được nhúng trong String.raw ở Worker).
//
// Cách dùng: ô nhập gốc (input/textarea) có thuộc tính data-pick="KIỂU" vẫn là nơi giữ giá trị (định dạng chữ như cũ,
// gửi lên máy chủ y như trước). Bộ chọn chèn ngay trước ô, ẩn ô đi, và mỗi lần bấm chọn thì ghi lại giá trị chữ vào ô
// (kèm sự kiện input/change). Ô gốc đổi từ bên ngoài (nạp cài đặt, người dùng gõ ở chế độ "Gõ dạng chữ") thì bộ chọn
// tự đọc lại. Vì vậy dữ liệu cũ hiện ngay trong bộ chọn và lưu ra đúng định dạng cũ.
//
// KIỂU:
//   tfs       danh sách khung "M3,M15" | "ALL" | ""           (chip bấm chọn + ô gõ có gợi ý cho khung lạ)
//   syms      danh sách symbol "XAUUSD,USDJPY" | "ALL" | ""   (thẻ + ô gõ có gợi ý + gợi ý bấm nhanh)
//   accounts  danh sách tài khoản "900001, 900002" | ""       (thẻ + gợi ý từ terminal đã thấy)
//   acc-tfs   nhiều dòng "900001: M3\n*: M3,M15"             (mỗi tài khoản một thẻ, trong thẻ là chip khung)
//   acc-syms  nhiều dòng "900001: XAUUSD, USDJPY\n*: XAUUSD" (mỗi tài khoản một thẻ, trong thẻ là thẻ symbol)
//   symmap    "XAUUSD=GOLD, EURUSD=EURUSDm"                  (mỗi cặp một dòng: TradingView -> tên ở sàn)
//   presets   ô số: thêm chip giá trị hay dùng (data-pick-opts="5,15,30", data-pick-unit="phút", data-pick-default="15",
//             data-pick-zero="chữ cho giá trị 0")
// Thuộc tính thêm:
//   data-pick-empty="all" (mặc định: ô trống = tất cả; bấm "Tất cả" ghi "") | "unset" (ô trống = chưa đặt ở đây; bấm "Tất cả" ghi ALL)
//   data-pick-unset="chữ của chip Chưa đặt" (chỉ với empty=unset)   data-pick-sep=", " (dấu nối khi ghi danh sách)
//   data-pick-label="nhãn đọc bằng máy đọc màn hình"
// Gợi ý: trang gọi oceanPick.source('accounts' | 'symbols' | 'brokerSymbols', fn) với fn() trả [{v:'900001', note:'online'}].
// API: oceanPick.scan(gốc) dựng bộ chọn cho ô mới (tự chạy khi DOM đổi), oceanPick.refresh() đọc lại mọi ô.
(function () {
  'use strict'
  if (window.oceanPick) return
  var doc = document
  var uid = 0
  var TFS = ['M1', 'M3', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1', 'W1', 'MN1']
  var TF_MORE = ['M2', 'M4', 'M6', 'M10', 'M12', 'M20', 'M45', 'H2', 'H3', 'H6', 'H8', 'H12', 'D2', 'W2']
  var TF_NAME = { M1: '1 phút', M3: '3 phút', M5: '5 phút', M15: '15 phút', M30: '30 phút', H1: '1 giờ', H4: '4 giờ', D1: '1 ngày', W1: '1 tuần', MN1: '1 tháng' }
  var TF_RE = /^(M[1-9]\d{0,2}|H[1-9]\d?|D[1-9]|W[1-9]|MN1)$/
  var SYM_RE = /^[A-Z0-9._#@+-]{1,32}$/
  var ACC_RE = /^\d{3,12}$/
  var ALLW = ['ALL', '*', 'TẤT CẢ', 'TAT CA', 'FULL']
  var COMMON_SYMS = ['XAUUSD', 'XAGUSD', 'BTCUSD', 'ETHUSD', 'EURUSD', 'GBPUSD', 'USDJPY', 'AUDUSD', 'USDCAD', 'USDCHF', 'NZDUSD', 'GBPJPY', 'EURJPY', 'US30', 'NAS100', 'US500', 'USOIL']
  var sources = {}
  var widgets = []

  function E(tag, cls, text) {
    var e = doc.createElement(tag)
    if (cls) e.className = cls
    if (text !== undefined && text !== null) e.textContent = String(text)
    return e
  }
  function btn(cls, text, title) {
    var b = E('button', cls, text)
    b.type = 'button'
    if (title) b.title = title
    return b
  }
  function up(s) { return String(s === null || s === undefined ? '' : s).trim().toUpperCase() }
  function isAll(s) { return ALLW.indexOf(up(s)) >= 0 }
  function toks(v) { return String(v || '').split(/[,;\s]+/).filter(function (x) { return x !== '' }) }
  function normSym(s) {
    var t = up(s)
    var i = t.lastIndexOf(':')
    return (i >= 0 ? t.slice(i + 1) : t).trim()
  }
  // Giống normTf ở src/shared/tfs.ts: m3 -> M3, 3 -> M3, 60 -> H1, 240 -> H4, D -> D1, 1M -> MN1, 4H -> H4.
  function normTf(s) {
    var t = up(s).replace(/\s+/g, '')
    if (t === '') return ''
    if (/^\d{1,5}$/.test(t)) {
      var n = Number(t)
      if (n <= 0) return t
      if (n % 1440 === 0 && n / 1440 <= 9) return 'D' + n / 1440
      if (n % 60 === 0 && n / 60 < 100) return 'H' + n / 60
      return 'M' + n
    }
    if (t === 'D') return 'D1'
    if (t === 'W') return 'W1'
    if (t === 'M' || t === 'MN' || t === '1M' || t === 'MN1' || t === '1MN') return 'MN1'
    var m = /^(\d{1,3})([MHDW])$/.exec(t)
    if (m) return normTf(m[2] + Number(m[1]))
    m = /^([MHDW])0*(\d{1,3})$/.exec(t)
    if (m) {
      var k = Number(m[2])
      if (m[1] === 'M' && k > 0) return normTf(String(k))
      if (m[1] === 'H' && k > 0 && k % 24 === 0 && k / 24 <= 9) return 'D' + k / 24
      return m[1] + k
    }
    return t
  }
  function norm(kind, x) {
    if (kind === 'tfs') return normTf(x)
    if (kind === 'syms') return normSym(x)
    return String(x || '').trim()
  }
  function bad(kind, x) {
    if (kind === 'tfs') return TF_RE.test(x) ? '' : 'Khung "' + x + '" không hợp lệ (ví dụ M1, M3, M15, H1, H4, D1).'
    if (kind === 'syms') return SYM_RE.test(x) ? '' : 'Symbol "' + x + '" không hợp lệ (chỉ chữ, số và . _ # @ + -).'
    if (kind === 'accounts') return ACC_RE.test(x) ? '' : '"' + x + '" không phải số tài khoản MT (3-12 chữ số).'
    return ''
  }
  function tfSort(a, b) {
    var o = function (t) { var i = TFS.indexOf(t); if (i >= 0) return i * 1000; var m = /^([MHDW])(\d+)$/.exec(t); var base = { M: 0, H: 60, D: 1440, W: 10080 }; return m ? (base[m[1]] || 0) * Number(m[2]) / 10 + 0.5 : 99999 }
    return o(a) - o(b)
  }

  // Danh sách: { mode: 'empty' | 'all' | 'list', items: [] }.
  function parseList(kind, v) {
    var t = String(v || '').trim()
    if (t === '') return { mode: 'empty', items: [] }
    if (isAll(t)) return { mode: 'all', items: [] }
    var out = []
    toks(t).forEach(function (x) {
      if (isAll(x)) return
      var n = norm(kind, x)
      if (n && out.indexOf(n) < 0) out.push(n)
    })
    return { mode: out.length ? 'list' : 'empty', items: out }
  }
  function listText(st, allVal, sep) {
    if (st.mode === 'all') return allVal
    if (st.mode === 'list' && st.items.length) return st.items.join(sep)
    return ''
  }
  // Nhiều dòng theo tài khoản: { rows: [{ acc, st }], bad: ['dòng không đọc được'] }.
  function parseRows(kind, v) {
    var rows = []
    var badLines = []
    String(v || '').split(/[\n\r|]+/).forEach(function (line) {
      var t = line.trim()
      if (t === '') return
      var m = /^([^:=]+)[:=](.*)$/.exec(t)
      var k = m ? m[1].trim() : ''
      if (!m || (k !== '*' && !ACC_RE.test(k)) || rows.some(function (r) { return r.acc === k })) { badLines.push(t); return }
      var st = parseList(kind, m[2])
      if (st.mode === 'empty') st = { mode: 'all', items: [] }
      rows.push({ acc: k, st: st })
    })
    return { rows: rows, bad: badLines }
  }
  function rowsText(w) {
    var a = []
    var star = null
    w.st.rows.forEach(function (r) {
      if (!r.acc) return
      var s = r.st.mode === 'list' && r.st.items.length ? r.st.items.join(', ') : 'ALL'
      if (r.acc === '*') star = '*: ' + s
      else a.push(r.acc + ': ' + s)
    })
    if (star) a.push(star)
    return a.concat(w.st.bad).join('\n')
  }
  function parseMap(v) {
    var rows = []
    var badLines = []
    String(v || '').split(/[,;\n\r]+/).forEach(function (p) {
      var t = p.trim()
      if (t === '') return
      var i = t.indexOf('=')
      if (i <= 0 || i === t.length - 1) { badLines.push(t); return }
      rows.push({ from: normSym(t.slice(0, i)), to: t.slice(i + 1).trim() })
    })
    return { rows: rows, bad: badLines }
  }
  function mapText(w) {
    var a = []
    w.st.rows.forEach(function (r) { if (r.from && r.to) a.push(r.from + '=' + r.to) })
    return a.concat(w.st.bad).join(', ')
  }

  function suggest(name) {
    var f = sources[name]
    var out = []
    var seen = {}
    var push = function (x) {
      if (!x) return
      var o = typeof x === 'string' ? { v: x } : x
      var k = up(o.v)
      if (!k || seen[k]) return
      seen[k] = 1
      out.push({ v: String(o.v), note: o.note || '' })
    }
    try { if (f) (f() || []).forEach(push) } catch (e) { /* nguồn gợi ý lỗi: bỏ qua */ }
    if (name === 'symbols') COMMON_SYMS.forEach(function (s) { push({ v: s, note: 'hay dùng' }) })
    return out
  }

  // Ô gõ có gợi ý (mẫu combobox của WAI-ARIA: mũi tên lên/xuống chọn, Enter thêm, Esc đóng).
  function combo(o) {
    var id = 'pk' + (++uid)
    var wrap = E('div', 'pk-combo')
    var inp = E('input', 'pk-in')
    inp.type = 'text'
    inp.setAttribute('role', 'combobox')
    inp.setAttribute('aria-autocomplete', 'list')
    inp.setAttribute('aria-expanded', 'false')
    inp.setAttribute('aria-controls', id)
    inp.setAttribute('autocomplete', 'off')
    inp.setAttribute('spellcheck', 'false')
    if (o.key) inp.setAttribute('data-pk-f', o.key)
    if (o.value) inp.value = o.value
    inp.placeholder = o.placeholder || ''
    if (o.label) inp.setAttribute('aria-label', o.label)
    var lb = E('ul', 'pk-list')
    lb.id = id
    lb.setAttribute('role', 'listbox')
    lb.hidden = true
    var err = E('div', 'pk-err')
    err.setAttribute('role', 'status')
    var opts = []
    var act = -1
    function close() {
      lb.hidden = true
      inp.setAttribute('aria-expanded', 'false')
      inp.removeAttribute('aria-activedescendant')
      act = -1
    }
    function mark() {
      Array.prototype.forEach.call(lb.children, function (li, i) { li.setAttribute('aria-selected', i === act ? 'true' : 'false'); li.classList.toggle('on', i === act) })
      if (act >= 0) inp.setAttribute('aria-activedescendant', id + '-' + act)
      else inp.removeAttribute('aria-activedescendant')
    }
    function open() {
      var q = up(inp.value)
      var a = []
      var b = []
      o.list().forEach(function (x) {
        var V = up(x.v)
        if (!q || V.indexOf(q) === 0) a.push(x)
        else if (V.indexOf(q) > 0 || up(x.note).indexOf(q) >= 0) b.push(x)
      })
      opts = a.concat(b).slice(0, 8)
      if (q && o.free !== false && !opts.some(function (x) { return up(x.v) === q })) opts.push({ v: inp.value.trim(), note: 'thêm mới' })
      lb.textContent = ''
      opts.forEach(function (x, i) {
        var li = E('li', 'pk-opt')
        li.id = id + '-' + i
        li.setAttribute('role', 'option')
        li.appendChild(E('b', null, x.label || x.v))
        if (x.note) li.appendChild(E('span', null, x.note))
        li.addEventListener('mousedown', function (ev) { ev.preventDefault() })
        li.addEventListener('click', function () { pick(x.v) })
        lb.appendChild(li)
      })
      act = -1
      lb.hidden = opts.length === 0
      inp.setAttribute('aria-expanded', opts.length ? 'true' : 'false')
      mark()
    }
    function pick(v) {
      v = String(v || '').trim()
      if (!v) return
      var e = o.onPick(v)
      err.textContent = e || ''
      if (e) return
      if (o.keep) inp.value = v
      else inp.value = ''
      close()
    }
    inp.addEventListener('input', function () { err.textContent = ''; open() })
    inp.addEventListener('focus', open)
    inp.addEventListener('blur', function () {
      setTimeout(close, 150)
      if (o.keep && o.onBlur) o.onBlur(inp.value.trim())
    })
    inp.addEventListener('keydown', function (ev) {
      var k = ev.key
      if (k === 'ArrowDown' || k === 'ArrowUp') {
        ev.preventDefault()
        if (lb.hidden) open()
        if (!opts.length) return
        act = k === 'ArrowDown' ? (act + 1) % opts.length : (act <= 0 ? opts.length - 1 : act - 1)
        mark()
      } else if (k === 'Enter' || (!o.keep && (k === ',' || k === ';'))) {
        // Enter trong form KHÔNG gửi form (Worker bắt submit ở cả trang): chỉ thêm mục đang chọn.
        ev.preventDefault()
        pick(act >= 0 && opts[act] ? opts[act].v : inp.value)
      } else if (k === 'Escape') {
        if (!lb.hidden) { ev.preventDefault(); close() }
      } else if (k === 'Backspace' && inp.value === '' && o.onBack) o.onBack()
    })
    wrap.appendChild(inp)
    wrap.appendChild(lb)
    wrap.appendChild(err)
    return { wrap: wrap, input: inp }
  }

  // Một nhóm chip bật/tắt (khung giờ). st là { mode, items }; set(st) ghi giá trị mới.
  function tfChips(w, st, set, o) {
    var box = E('div', 'pk-chips')
    box.setAttribute('role', 'group')
    if (o.label) box.setAttribute('aria-label', o.label)
    var chip = function (v, text, on, title) {
      var b = btn('pk-chip' + (on ? ' on' : '') + (v === 'ALL' ? ' pk-all' : v === '' ? ' pk-unset' : ''), text, title)
      b.setAttribute('data-v', v)
      b.setAttribute('aria-pressed', on ? 'true' : 'false')
      b.addEventListener('click', function () {
        if (v === '') set({ mode: 'empty', items: [] })
        else if (v === 'ALL') set({ mode: 'all', items: [] })
        else {
          var it = st.mode === 'list' ? st.items.slice() : []
          var i = it.indexOf(v)
          if (i >= 0) it.splice(i, 1)
          else { it.push(v); it.sort(tfSort) }
          set(it.length ? { mode: 'list', items: it } : { mode: o.rowMode ? 'all' : 'empty', items: [] })
        }
      })
      return b
    }
    if (o.unset) box.appendChild(chip('', o.unset, st.mode === 'empty', 'Không đặt ở đây'))
    var allOn = st.mode === 'all' || (st.mode === 'empty' && !o.unset)
    box.appendChild(chip('ALL', 'Tất cả khung', allOn, 'Nhận mọi khung có trong tín hiệu'))
    var list = TFS.slice()
    if (st.mode === 'list') st.items.forEach(function (t) { if (list.indexOf(t) < 0) list.push(t) })
    list.sort(tfSort)
    list.forEach(function (t) { box.appendChild(chip(t, t, st.mode === 'list' && st.items.indexOf(t) >= 0, TF_NAME[t] || t)) })
    var c = combo({
      key: o.key,
      placeholder: '+ khung khác',
      label: 'Thêm khung khác (ví dụ M2, H2)',
      list: function () { return TF_MORE.concat(TFS).filter(function (t) { return !(st.mode === 'list' && st.items.indexOf(t) >= 0) }).map(function (t) { return { v: t, note: TF_NAME[t] || '' } }) },
      onPick: function (v) {
        var n = normTf(v)
        var e = bad('tfs', n)
        if (e) return e
        var it = st.mode === 'list' ? st.items.slice() : []
        if (it.indexOf(n) < 0) it.push(n)
        it.sort(tfSort)
        w.focusKey = o.key
        set({ mode: 'list', items: it })
        return ''
      }
    })
    c.wrap.classList.add('pk-more')
    box.appendChild(c.wrap)
    return box
  }

  // Thẻ đã chọn + ô gõ có gợi ý + gợi ý bấm nhanh (symbol, tài khoản).
  function tagBox(w, kind, st, set, o) {
    var box = E('div', 'pk-tagbox')
    var line = E('div', 'pk-chips')
    line.setAttribute('role', 'group')
    if (o.label) line.setAttribute('aria-label', o.label)
    var src = kind === 'accounts' ? 'accounts' : 'symbols'
    var allText = kind === 'accounts' ? 'Mọi tài khoản' : 'Tất cả symbol'
    var add = function (v) {
      var n = norm(kind, v)
      var e = bad(kind, n)
      if (e) return e
      var it = st.mode === 'list' ? st.items.slice() : []
      if (it.indexOf(n) < 0) it.push(n)
      w.focusKey = o.key
      set({ mode: 'list', items: it })
      return ''
    }
    if (o.unset) {
      var u = btn('pk-chip pk-unset' + (st.mode === 'empty' ? ' on' : ''), o.unset, 'Không đặt ở đây')
      u.setAttribute('data-v', '')
      u.setAttribute('aria-pressed', st.mode === 'empty' ? 'true' : 'false')
      u.addEventListener('click', function () { set({ mode: 'empty', items: [] }) })
      line.appendChild(u)
    }
    var allOn = st.mode === 'all' || (st.mode === 'empty' && !o.unset)
    var a = btn('pk-chip pk-all' + (allOn ? ' on' : ''), allText)
    a.setAttribute('data-v', 'ALL')
    a.setAttribute('aria-pressed', allOn ? 'true' : 'false')
    a.addEventListener('click', function () { set({ mode: 'all', items: [] }) })
    line.appendChild(a)
    if (st.mode === 'list') st.items.forEach(function (v, i) {
      var t = E('span', 'pk-tag')
      t.setAttribute('data-v', v)
      t.appendChild(E('span', null, v))
      var x = btn('pk-x', '×', 'Bỏ ' + v)
      x.setAttribute('aria-label', 'Bỏ ' + v)
      x.addEventListener('click', function () {
        var it = st.items.slice()
        it.splice(i, 1)
        w.focusKey = o.key
        set(it.length ? { mode: 'list', items: it } : { mode: o.rowMode ? 'all' : 'empty', items: [] })
      })
      t.appendChild(x)
      line.appendChild(t)
    })
    var c = combo({
      key: o.key,
      placeholder: kind === 'accounts' ? 'Gõ số tài khoản…' : 'Gõ để tìm symbol…',
      label: kind === 'accounts' ? 'Thêm tài khoản' : 'Thêm symbol',
      list: function () { return suggest(src).filter(function (x) { return !(st.mode === 'list' && st.items.indexOf(norm(kind, x.v)) >= 0) }) },
      onPick: add,
      onBack: function () {
        if (st.mode !== 'list' || !st.items.length) return
        var it = st.items.slice(0, -1)
        w.focusKey = o.key
        set(it.length ? { mode: 'list', items: it } : { mode: o.rowMode ? 'all' : 'empty', items: [] })
      }
    })
    line.appendChild(c.wrap)
    box.appendChild(line)
    var sug = suggest(src).filter(function (x) { return !(st.mode === 'list' && st.items.indexOf(norm(kind, x.v)) >= 0) }).slice(0, kind === 'accounts' ? 10 : 8)
    if (sug.length) {
      var s = E('div', 'pk-sugs')
      s.appendChild(E('span', 'pk-sl', 'Bấm để thêm:'))
      sug.forEach(function (x) {
        var b = btn('pk-sug', '+ ' + x.v, x.note || null)
        b.setAttribute('data-v', x.v)
        b.addEventListener('click', function () { var e = add(x.v); if (e) c.wrap.querySelector('.pk-err').textContent = e })
        s.appendChild(b)
      })
      box.appendChild(s)
    }
    return box
  }

  function accLabel(acc) {
    if (acc === '*') return 'Mọi tài khoản còn lại'
    return '#' + acc
  }
  function accNote(acc) {
    if (acc === '*') return 'áp cho tài khoản không có dòng riêng'
    var n = ''
    suggest('accounts').forEach(function (x) { if (x.v === acc) n = x.note })
    return n
  }
  function describe(kind, st) {
    if (st.mode === 'all') return kind === 'tfs' ? 'mọi khung' : kind === 'accounts' ? 'mọi tài khoản' : 'mọi symbol'
    if (st.mode === 'empty') return ''
    return st.items.join(', ')
  }

  function Widget(src) {
    this.src = src
    this.kind = src.getAttribute('data-pick')
    this.empty = src.getAttribute('data-pick-empty') === 'unset' ? 'unset' : 'all'
    this.unsetText = src.getAttribute('data-pick-unset') || 'Chưa đặt'
    this.sep = src.getAttribute('data-pick-sep') || (this.kind === 'accounts' ? ', ' : ',')
    this.label = src.getAttribute('data-pick-label') || ''
    this.id = ++uid
    this.focusKey = ''
    this.box = E('div', 'pk pk-' + this.kind)
    this.box.setAttribute('data-pk-for', src.id || src.getAttribute('name') || '')
    src.parentNode.insertBefore(this.box, this.kind === 'presets' ? src.nextSibling : src)
    src.setAttribute('data-pk-on', '1')
    if (this.kind !== 'presets') src.classList.add('pk-src')
    var self = this
    src.addEventListener('input', function () { if (src.value !== self.last) { self.load(); self.render() } })
    this.load()
    this.render()
  }
  Widget.prototype.load = function () {
    var v = this.src.value
    this.last = v
    var k = this.kind
    if (k === 'acc-tfs' || k === 'acc-syms') this.st = parseRows(k === 'acc-tfs' ? 'tfs' : 'syms', v)
    else if (k === 'symmap') this.st = parseMap(v)
    else if (k === 'presets') this.st = null
    else {
      this.st = parseList(k, v)
      // Ô đang ghi ALL (không phải trống) thì bấm "Tất cả" vẫn ghi ALL, để không thành một thay đổi giả.
      if (this.st.mode === 'all') this.allWord = true
    }
    if (this.st && this.st.bad && this.st.bad.length) this.src.classList.add('pk-src-show')
  }
  Widget.prototype.text = function () {
    var k = this.kind
    if (k === 'acc-tfs' || k === 'acc-syms') return rowsText(this)
    if (k === 'symmap') return mapText(this)
    return listText(this.st, this.empty === 'unset' || this.allWord ? 'ALL' : '', this.sep)
  }
  Widget.prototype.write = function (rerender) {
    var v = this.text()
    this.last = v
    if (this.src.value !== v) {
      this.src.value = v
      var mk = function (n) { var e; try { e = new Event(n, { bubbles: true }) } catch (x) { e = doc.createEvent('Event'); e.initEvent(n, true, false) } return e }
      this.src.dispatchEvent(mk('input'))
      this.src.dispatchEvent(mk('change'))
    }
    if (rerender !== false) this.render()
    else this.summary()
  }
  Widget.prototype.summary = function () {
    var s = this.box.querySelector('.pk-sum')
    if (!s) return
    var k = this.kind
    var t = ''
    if (k === 'tfs' || k === 'syms' || k === 'accounts') {
      var d = describe(k, this.st)
      if (this.st.mode === 'empty') t = this.empty === 'unset' ? this.unsetText : (k === 'tfs' ? 'Đang nhận: mọi khung' : k === 'accounts' ? 'Đang nhận: mọi tài khoản trên máy' : 'Đang nhận: mọi symbol')
      else t = 'Đang chọn: ' + d
    } else if (k === 'acc-tfs' || k === 'acc-syms') {
      var parts = []
      var star = null
      this.st.rows.forEach(function (r) {
        if (!r.acc) return
        var x = describe(k === 'acc-tfs' ? 'tfs' : 'syms', r.st)
        if (r.acc === '*') star = 'các tài khoản khác: ' + x
        else parts.push(accLabel(r.acc) + ' nhận ' + x)
      })
      if (star) parts.push(star)
      t = parts.length ? parts.join(' · ') : 'Chưa đặt: mọi tài khoản nhận ' + (k === 'acc-tfs' ? 'mọi khung' : 'mọi symbol')
    } else if (k === 'symmap') {
      var m = this.st.rows.filter(function (r) { return r.from && r.to }).map(function (r) { return r.from + ' → ' + r.to })
      t = m.length ? 'Đang đổi: ' + m.join(' · ') : 'Giữ nguyên tên symbol của TradingView'
    }
    s.textContent = t
  }
  Widget.prototype.render = function () {
    var self = this
    var k = this.kind
    var box = this.box
    var ae = doc.activeElement
    var had = box.contains(ae)
    var fv = had && ae.getAttribute ? ae.getAttribute('data-v') : null
    var fr = had && ae.closest ? ae.closest('.pk-row') : null
    var fra = fr ? fr.getAttribute('data-acc') : null
    box.textContent = ''
    if (k === 'presets') { this.renderPresets(); return }
    var body = E('div', 'pk-body')
    if (k === 'tfs') body.appendChild(tfChips(this, this.st, function (st) { self.st = st; self.write() }, { key: 'm', unset: this.empty === 'unset' ? this.unsetText : '', label: this.label }))
    else if (k === 'syms' || k === 'accounts') body.appendChild(tagBox(this, k, this.st, function (st) { self.st = st; self.write() }, { key: 'm', unset: this.empty === 'unset' ? this.unsetText : '', label: this.label }))
    else if (k === 'acc-tfs' || k === 'acc-syms') this.renderRows(body)
    else if (k === 'symmap') this.renderMap(body)
    box.appendChild(body)
    if (this.st.bad && this.st.bad.length) {
      box.appendChild(E('div', 'pk-warn', this.st.bad.length + ' dòng chưa đọc được nên giữ nguyên ở ô chữ bên dưới: ' + this.st.bad.join(' | ') + '. Sửa trong ô chữ hoặc xóa đi.'))
    }
    var foot = E('div', 'pk-foot')
    foot.appendChild(E('span', 'pk-sum'))
    var raw = btn('pk-rawbtn', this.src.classList.contains('pk-src-show') ? 'Ẩn ô chữ' : 'Gõ dạng chữ', 'Hiện ô chữ để dán hoặc gõ trực tiếp (định dạng như bản cũ)')
    raw.addEventListener('click', function () {
      var on = !self.src.classList.contains('pk-src-show')
      self.src.classList.toggle('pk-src-show', on)
      raw.textContent = on ? 'Ẩn ô chữ' : 'Gõ dạng chữ'
      if (on && self.src.focus) self.src.focus()
    })
    foot.appendChild(raw)
    box.appendChild(foot)
    this.summary()
    if (this.focusKey || had) {
      var f = this.focusKey ? box.querySelector('[data-pk-f="' + this.focusKey + '"]') : null
      if (!f && fv !== null) {
        var scope = fra !== null ? box.querySelector('.pk-row[data-acc="' + fra + '"]') : box
        if (scope) f = scope.querySelector('button[data-v="' + fv + '"]')
      }
      this.focusKey = ''
      if (f && f.focus) f.focus()
    }
  }
  Widget.prototype.renderRows = function (body) {
    var self = this
    var kind = this.kind === 'acc-tfs' ? 'tfs' : 'syms'
    var rows = this.st.rows
    var list = E('div', 'pk-rows')
    var order = rows.filter(function (r) { return r.acc !== '*' }).concat(rows.filter(function (r) { return r.acc === '*' }))
    if (!order.length) list.appendChild(E('div', 'pk-empty', 'Chưa đặt riêng tài khoản nào: mọi tài khoản nhận ' + (kind === 'tfs' ? 'mọi khung' : 'mọi symbol') + '. Bấm một tài khoản bên dưới để đặt.'))
    order.forEach(function (r) {
      var i = rows.indexOf(r)
      var card = E('div', 'pk-row')
      card.setAttribute('data-acc', r.acc)
      var head = E('div', 'pk-rh')
      if (r.acc) {
        head.appendChild(E('b', 'pk-acc', accLabel(r.acc)))
        var n = accNote(r.acc)
        if (n) head.appendChild(E('span', 'pk-note', n))
      } else {
        var c = combo({
          key: 'a' + i,
          placeholder: 'Chọn hoặc gõ số tài khoản…',
          label: 'Tài khoản cho dòng này',
          list: function () { return self.freeAccounts() },
          onPick: function (v) {
            var t = /^mọi|^\*/i.test(v) ? '*' : v.replace(/^#/, '').trim()
            if (t !== '*' && !ACC_RE.test(t)) return '"' + t + '" không phải số tài khoản MT (3-12 chữ số).'
            if (rows.some(function (x) { return x !== r && x.acc === t })) return 'Tài khoản này đã có dòng riêng.'
            r.acc = t
            self.focusKey = 'v' + i
            self.write()
            return ''
          }
        })
        head.appendChild(c.wrap)
      }
      var del = btn('pk-del', 'Xóa', 'Xóa dòng này (tài khoản quay về dòng "Mọi tài khoản còn lại" hoặc nhận tất cả)')
      del.setAttribute('aria-label', 'Xóa dòng ' + (r.acc ? accLabel(r.acc) : 'mới'))
      del.addEventListener('click', function () { rows.splice(rows.indexOf(r), 1); self.write() })
      head.appendChild(del)
      card.appendChild(head)
      var set = function (st) { r.st = st; self.write() }
      if (kind === 'tfs') card.appendChild(tfChips(self, r.st, set, { key: 'v' + i, rowMode: true, label: 'Khung cho ' + accLabel(r.acc) }))
      else card.appendChild(tagBox(self, 'syms', r.st, set, { key: 'v' + i, rowMode: true, label: 'Symbol cho ' + accLabel(r.acc) }))
      list.appendChild(card)
    })
    body.appendChild(list)
    var add = E('div', 'pk-adds')
    var free = this.freeAccounts().slice(0, 8)
    free.forEach(function (x) {
      var b = btn('pk-sug', '+ ' + (x.v === '*' ? 'Mọi tài khoản còn lại' : '#' + x.v), x.note || null)
      b.setAttribute('data-acc', x.v)
      b.addEventListener('click', function () {
        rows.push({ acc: x.v, st: { mode: 'all', items: [] } })
        self.focusKey = 'v' + (rows.length - 1)
        self.write()
      })
      add.appendChild(b)
    })
    var nb = btn('pk-sug pk-new', '+ Tài khoản khác…', 'Gõ số tài khoản chưa thấy kết nối')
    nb.addEventListener('click', function () {
      if (!rows.some(function (x) { return !x.acc })) rows.push({ acc: '', st: { mode: 'all', items: [] } })
      var j = -1
      rows.forEach(function (x, ix) { if (!x.acc) j = ix })
      self.focusKey = 'a' + j
      self.render()
    })
    add.appendChild(nb)
    body.appendChild(add)
  }
  Widget.prototype.freeAccounts = function () {
    var used = {}
    this.st.rows.forEach(function (r) { used[r.acc] = 1 })
    var out = suggest('accounts').filter(function (x) { return !used[x.v] && ACC_RE.test(x.v) })
    if (!used['*']) out.push({ v: '*', label: 'Mọi tài khoản còn lại', note: 'tài khoản không có dòng riêng' })
    return out
  }
  Widget.prototype.renderMap = function (body) {
    var self = this
    var rows = this.st.rows
    var list = E('div', 'pk-rows')
    if (!rows.length) list.appendChild(E('div', 'pk-empty', 'Chưa đổi tên symbol nào: EA nhận đúng tên TradingView gửi (ví dụ XAUUSD).'))
    rows.forEach(function (r, i) {
      var line = E('div', 'pk-map')
      var a = combo({
        key: 'f' + i, keep: true, value: r.from, placeholder: 'Tên TradingView', label: 'Symbol TradingView',
        list: function () { return suggest('symbols') },
        onPick: function (v) { r.from = normSym(v); self.write(false); return '' },
        onBlur: function (v) { if (normSym(v) !== r.from) { r.from = normSym(v); self.write(false) } }
      })
      var b = combo({
        key: 't' + i, keep: true, value: r.to, placeholder: 'Tên ở sàn', label: 'Symbol ở sàn của bạn',
        list: function () { var base = r.from || ''; var s = suggest('brokerSymbols'); if (base) ['m', '.', 'pro', '.r', '#', '+'].forEach(function (x) { s.push({ v: base + x, note: 'đuôi hay gặp' }) }); return s },
        onPick: function (v) { r.to = v.trim(); self.write(false); return '' },
        onBlur: function (v) { if (v !== r.to) { r.to = v; self.write(false) } }
      })
      line.appendChild(a.wrap)
      line.appendChild(E('span', 'pk-arrow', '→'))
      line.appendChild(b.wrap)
      var del = btn('pk-del', 'Xóa', 'Xóa cặp này')
      del.setAttribute('aria-label', 'Xóa cặp ' + (r.from || 'mới'))
      del.addEventListener('click', function () { rows.splice(i, 1); self.write() })
      line.appendChild(del)
      list.appendChild(line)
    })
    body.appendChild(list)
    var add = btn('pk-sug pk-new', '+ Thêm cặp đổi tên')
    add.addEventListener('click', function () { rows.push({ from: '', to: '' }); self.focusKey = 'f' + (rows.length - 1); self.render() })
    body.appendChild(add)
  }
  Widget.prototype.renderPresets = function () {
    var self = this
    var src = this.src
    var unit = src.getAttribute('data-pick-unit') || ''
    var def = src.getAttribute('data-pick-default')
    var line = E('div', 'pk-chips pk-pre')
    toks(src.getAttribute('data-pick-opts') || '').forEach(function (v) {
      var cur = src.value.trim() === '' ? def : src.value.trim()
      var on = cur !== null && Number(cur) === Number(v)
      var zero = src.getAttribute('data-pick-zero')
      var txt = Number(v) === 0 && zero ? zero : v + (unit ? ' ' + unit : '')
      var b = btn('pk-chip' + (on ? ' on' : ''), txt + (def !== null && Number(def) === Number(v) ? ' (mặc định)' : ''))
      b.setAttribute('data-v', v)
      b.setAttribute('aria-pressed', on ? 'true' : 'false')
      b.addEventListener('click', function () {
        src.value = def !== null && Number(def) === Number(v) ? '' : v
        self.last = null
        var e; try { e = new Event('input', { bubbles: true }) } catch (x) { e = doc.createEvent('Event'); e.initEvent('input', true, false) }
        src.dispatchEvent(e)
        self.render()
      })
      line.appendChild(b)
    })
    this.box.appendChild(line)
    this.last = src.value
  }

  function scan(root) {
    var r = root || doc
    if (!r.querySelectorAll) return
    Array.prototype.forEach.call(r.querySelectorAll('[data-pick]:not([data-pk-on])'), function (src) {
      if (!src.parentNode) return
      try { widgets.push(new Widget(src)) } catch (e) { /* để nguyên ô chữ nếu bộ chọn lỗi */ }
    })
    widgets = widgets.filter(function (w) { return doc.contains(w.src) })
  }
  function refresh(force) {
    widgets = widgets.filter(function (w) { return doc.contains(w.src) })
    widgets.forEach(function (w) {
      if (w.src.value !== w.last) { w.load(); w.render(); return }
      // Gợi ý mới (terminal mới kết nối, symbol mới): vẽ lại khi người dùng không đang gõ trong bộ chọn.
      if (force && !w.box.contains(doc.activeElement)) w.render()
    })
  }
  window.oceanPick = {
    scan: scan,
    refresh: refresh,
    source: function (name, fn) { sources[name] = fn },
    normTf: normTf,
    normSym: normSym
  }
  if (window.MutationObserver && doc.body) {
    var queued = false
    new MutationObserver(function () {
      if (queued) return
      queued = true
      setTimeout(function () { queued = false; scan(doc) }, 0)
    }).observe(doc.body, { childList: true, subtree: true })
  }
  scan(doc)
})()
`

export const PICK_CSS = String.raw`/* Bộ chọn bấm-chọn cho ô lọc (ui/pick.js). Dùng chung với trang Worker: worker/src/ui-pick.ts chép y nguyên tệp này (PICK_CSS).
   Chỉ dùng biến màu có ở cả hai trang: --accent --on-accent --line --line2 --muted --text --panel --panel2 --warn. Không dùng :has, không lồng CSS. */
.pk{margin:6px 0 2px;display:block}
.pk-src{display:none!important}
.pk-src.pk-src-show{display:block!important;width:100%;margin-top:6px}
.pk-body{display:block}
.pk-chips{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.pk button.pk-chip,.pk button.pk-sug,.pk button.pk-del,.pk button.pk-rawbtn,.pk button.pk-x{font:inherit;cursor:pointer;margin:0;line-height:1.2;-webkit-appearance:none;appearance:none}
.pk button.pk-chip{min-height:34px;padding:6px 13px;border-radius:999px;border:1px solid var(--line2);background:var(--panel2);color:var(--text);font-size:13px;font-weight:600;letter-spacing:.02em;transition:background-color .15s,border-color .15s,color .15s,transform .1s}
.pk button.pk-chip:hover{border-color:var(--accent)}
.pk button.pk-chip:active{transform:scale(.96)}
.pk button.pk-chip.on{background:var(--accent);border-color:var(--accent);color:var(--on-accent)}
.pk button.pk-chip.on::before{content:"✓";margin-right:5px;font-weight:800}
.pk button.pk-chip.pk-all{font-weight:700}
.pk button.pk-chip.pk-unset{border-style:dashed}
.pk button.pk-chip.pk-unset.on{background:transparent;color:var(--accent);border-color:var(--accent);border-style:solid}
.pk button:focus-visible,.pk input:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.pk-tag{display:inline-flex;align-items:center;gap:4px;min-height:34px;padding:4px 6px 4px 12px;border-radius:999px;background:var(--accent);color:var(--on-accent);font-size:13px;font-weight:700;letter-spacing:.02em}
.pk button.pk-x{border:0;background:transparent;color:inherit;width:24px;height:24px;border-radius:50%;padding:0;font-size:16px;font-weight:700;opacity:.8}
.pk button.pk-x:hover{opacity:1;background:rgba(0,0,0,.15)}
.pk-combo{position:relative;flex:1 1 160px;min-width:140px;max-width:280px}
.pk-more{flex:0 1 150px;min-width:120px}
.pk input.pk-in{width:100%;min-height:34px;margin:0;padding:6px 12px;border-radius:999px;border:1px dashed var(--line2);background:transparent;color:var(--text);font:inherit;font-size:13px}
.pk input.pk-in:focus{border-style:solid;border-color:var(--accent)}
.pk-list{position:absolute;z-index:40;left:0;right:0;top:calc(100% + 4px);min-width:200px;margin:0;padding:4px;list-style:none;background:var(--panel);border:1px solid var(--line2);border-radius:10px;box-shadow:0 10px 28px rgba(0,0,0,.28);max-height:260px;overflow:auto}
.pk-opt{display:flex;justify-content:space-between;gap:10px;padding:8px 10px;border-radius:7px;cursor:pointer;font-size:13px}
.pk-opt span{color:var(--muted);font-size:12px;text-align:right}
.pk-opt:hover,.pk-opt.on{background:var(--panel2);outline:1px solid var(--accent)}
.pk-err{color:var(--warn);font-size:12px;margin-top:2px;min-height:0}
.pk-err:empty{display:none}
.pk-sugs,.pk-adds{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-top:8px}
.pk-sl{color:var(--muted);font-size:12px;margin-right:2px}
.pk button.pk-sug{min-height:30px;padding:4px 11px;border-radius:999px;border:1px solid var(--line);background:transparent;color:var(--accent);font-size:12px;font-weight:600}
.pk button.pk-sug:hover{border-color:var(--accent);background:var(--panel2)}
.pk button.pk-sug.pk-new{color:var(--muted);border-style:dashed}
.pk-rows{display:flex;flex-direction:column;gap:8px}
.pk-row{border:1px solid var(--line);border-left:3px solid var(--accent);border-radius:10px;padding:10px 12px;background:var(--panel2)}
.pk-row[data-acc="*"]{border-left-color:var(--muted)}
.pk-row[data-acc=""]{border-left-color:var(--warn)}
.pk-rh{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px}
.pk-rh .pk-combo{max-width:320px}
.pk-acc{font-size:14px;letter-spacing:.02em}
.pk-note{color:var(--muted);font-size:12px;flex:1}
.pk button.pk-del{margin-left:auto;min-height:28px;padding:3px 10px;border-radius:8px;border:1px solid var(--line);background:transparent;color:var(--muted);font-size:12px}
.pk button.pk-del:hover{color:var(--warn);border-color:var(--warn)}
.pk-map{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.pk-map .pk-combo{flex:1 1 140px;max-width:220px}
.pk-map input.pk-in{border-style:solid;border-radius:10px}
.pk-arrow{color:var(--accent);font-weight:800}
.pk-empty{color:var(--muted);font-size:13px;padding:8px 10px;border:1px dashed var(--line);border-radius:10px}
.pk-warn{color:var(--warn);font-size:12px;margin-top:6px}
.pk-foot{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-top:8px}
.pk-sum{flex:1 1 200px;font-size:12px;color:var(--muted)}
.pk-sum::before{content:"● ";color:var(--accent)}
.pk button.pk-rawbtn{border:0;background:transparent;color:var(--muted);font-size:12px;text-decoration:underline;padding:2px 0;min-height:0}
.pk button.pk-rawbtn:hover{color:var(--accent)}
.pk-pre{margin-top:6px}
.pk-pre button.pk-chip{min-height:30px;padding:4px 11px;font-size:12px}
@media(max-width:640px){
  .pk button.pk-chip{min-height:38px;padding:7px 11px}
  .pk-row{padding:10px}
  .pk-combo,.pk-rh .pk-combo{max-width:none;flex:1 1 100%}
  .pk-more{flex:1 1 100%}
  .pk-map .pk-combo{max-width:none;flex:1 1 40%}
  .pk-list{max-height:220px}
}
@media (prefers-reduced-motion: reduce){.pk button.pk-chip{transition:none}}
/* Mục Nâng cao của bản cài (chỉ trang bản cài có #adv). */
#adv .adv-t{flex:1 1 auto}
#adv .adv-sum{font-size:12px;font-weight:600;color:var(--accent);border:1px solid var(--accent);border-radius:999px;padding:2px 10px;white-space:nowrap;max-width:55%;overflow:hidden;text-overflow:ellipsis}
#adv .adv-sum.off{color:var(--muted);border-color:var(--line2)}
#adv .adv-lead{margin-top:10px}
#adv .adv-blk{border:1px solid var(--line);border-radius:12px;padding:12px 14px 10px;margin-top:14px;background:var(--panel)}
#adv .adv-blk h3{margin:0 0 4px;font-size:14px;color:var(--text)}
#adv .adv-blk>label:first-of-type{margin-top:8px}
#adv .sr{position:absolute!important;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
@media(max-width:640px){#adv .adv-sum{max-width:100%;white-space:normal}#adv>summary{flex-wrap:wrap}#adv .adv-blk{padding:10px}}
`

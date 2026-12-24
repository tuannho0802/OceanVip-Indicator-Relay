/**
 * Hiệu ứng chung (khối gập/mở trượt mượt, ẩn/hiện có trượt + mờ, swap danh sách, hộp xác nhận, nút đang chờ có vòng quay, data-goto cuộn tới mục).
 * Bản chép y nguyên của ui/fx.js và ui/fx.css (giao diện bản cài); test/ui-fx.test.ts kiểm hai bản giống nhau. Sửa ở ui/ rồi chép lại vào đây.
 * LƯU Ý: nằm trong String.raw nên KHÔNG dùng dấu huyền và chuỗi "${" trong mã JS/CSS.
 */
export const FX_JS = String.raw`// Hiệu ứng chung cho giao diện bản cài và trang quản lý Worker (cùng một mã: worker/src/ui-fx.ts chép y nguyên tệp này,
// test/ui-fx.test.ts kiểm hai bản giống nhau). CSS đi kèm: ui/fx.css (= FX_CSS). JS kiểu ES5, không thư viện, không dấu huyền.
// - Khối gập/mở (<details>) trượt mượt thay vì bật tắt đột ngột.
// - Đổi thuộc tính hidden: phần tử hiện ra thì trượt/mờ vào, ẩn đi thì trượt/mờ ra (một bản sao chỉ để nhìn thế chỗ trong lúc thu lại),
//   chỗ trống co giãn dần nên các phần tử bên dưới không bị giật. Phần tử quá lớn (cả một trang) thì chỉ mờ vào, không trượt.
// - Dòng trạng thái (.msg, [role=status]) đổi chữ thì mờ nhẹ vào.
// - oceanFx.swap(box, fn): fn() thay nội dung box; phần tử có khóa (data-fx-key, data-server...) mới thì trượt vào, mất thì trượt ra;
//   khung chờ .fx-skel biến mất thì nội dung thế chỗ mờ dần vào.
// - oceanFx.ask(msg, onYes, opt): hộp xác nhận có hiệu ứng thay window.confirm (opt: ok, cancel, danger, onNo).
// - oceanFx.img(img, src): đổi ảnh, giữ ảnh cũ tới khi ảnh mới tải xong rồi mờ vào.
// - Nút đang chờ máy chủ: hiện vòng quay và không bấm lặp được (oceanFx.busy).
// - Nút/liên kết có data-goto="id": cuộn mượt tới mục đó (mở luôn nếu là <details>).
// Không muốn hiệu ứng cho một phần tử (và mọi thứ bên trong): data-fx="off".
// Trình duyệt không có Web Animations (trình duyệt quá cũ, môi trường test) hoặc người dùng bật "giảm chuyển động" thì giữ nguyên
// cách cũ: mọi thứ vẫn chạy, chỉ không có hiệu ứng (ask dùng window.confirm khi không có Web Animations).
(function () {
  'use strict'
  if (window.oceanFx) return
  var doc = document
  var reduce = function () {
    try { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) } catch (e) { return false }
  }
  var can = function (el) { return !!(el && el.animate) && !reduce() }
  var EASE = 'cubic-bezier(.2,.7,.2,1)'
  // Lúc trang mới mở, các phần tử tự ẩn/hiện theo dữ liệu đầu tiên: không làm hiệu ứng (nhìn như trang "nháy").
  var ready = false
  var markReady = function () { setTimeout(function () { ready = true }, 300) }
  if (doc.readyState === 'complete') markReady()
  else window.addEventListener('load', markReady)

  // Thuộc tính làm khóa cho swap (giữ nguyên tên các thuộc tính trang Worker vốn có) và lớp của các khối thông báo.
  var KEYS = ['data-fx-key', 'data-view', 'data-server', 'data-hook', 'data-user', 'data-tg-bot', 'data-tg-chat', 'data-g']
  var MSG = /(^|\s)(fx-skel|empty|tg-empty|msg|warn|note|err|secret|pp-warn|tg-sum|fx-msg)(\s|$)/
  var BIG = 360

  function off(el) { return !!(el && el.closest && el.closest('[data-fx="off"]')) }
  function cls(el) { return typeof el.className === 'string' ? el.className : '' }

  function busy(btn, p) {
    if (!btn || !p || typeof p.then !== 'function') return p
    btn.classList.add('is-busy')
    btn.setAttribute('aria-busy', 'true')
    var done = function () { btn.classList.remove('is-busy'); btn.removeAttribute('aria-busy') }
    p.then(done, done)
    return p
  }

  function fadeIn(el) {
    if (!can(el) || !el.isConnected || off(el)) return
    el.animate([{ opacity: 0, transform: 'translateY(-4px)' }, { opacity: 1, transform: 'none' }], { duration: 200, easing: EASE })
  }

  function pulse(el) {
    var t = el.textContent
    var old = el._fxText
    var oldCls = el._fxCls
    if (old === t) return
    el._fxText = t
    el._fxCls = cls(el)
    if (!can(el) || off(el)) return
    // Dòng thông báo trống (thường bị ẩn bằng :empty) vừa có chữ: mở dần ra; vừa bị xóa chữ: bản sao chữ cũ thu lại.
    if (!old && t) { if (ready) reveal(el); else fadeIn(el); return }
    if (old && !t) {
      if (ready && el.parentNode && !el.getClientRects().length) {
        var g = el.cloneNode(false)
        g.className = oldCls || cls(el)
        g.textContent = old
        ghostOut(g, el.parentNode, el)
      }
      return
    }
    el.animate([{ opacity: 0, transform: 'translateY(3px)' }, { opacity: 1, transform: 'none' }], { duration: 220, easing: EASE })
  }

  // ---- trượt vào / trượt ra không làm nhảy layout ----
  var Y = ['height', 'paddingTop', 'paddingBottom', 'marginTop', 'marginBottom', 'borderTopWidth', 'borderBottomWidth']
  var X = ['width', 'paddingLeft', 'paddingRight', 'marginLeft', 'marginRight', 'borderLeftWidth', 'borderRightWidth']
  /** Hướng co giãn: 'y' (khối xếp dọc), 'x' (phần tử nằm trong hàng ngang), '' (chỉ mờ: hàng bảng, phần tử nổi, quá lớn). */
  function axis(el, cs, r) {
    var d = cs.display
    if (d === 'none' || d === 'contents' || d.indexOf('table') === 0 || el.tagName === 'TR' || el.tagName === 'TD') return ''
    if (cs.position === 'absolute' || cs.position === 'fixed' || cs.position === 'sticky') return ''
    var p = el.parentElement
    var pcs = p ? window.getComputedStyle(p) : null
    if (pcs && (pcs.display === 'grid' || pcs.display === 'inline-grid')) return ''
    var flex = pcs && (pcs.display === 'flex' || pcs.display === 'inline-flex')
    // Hàng ngang tự xuống dòng (flex-wrap): co chiều rộng làm các ô nhảy dòng, nên chỉ mờ (bản sao nằm đè đúng chỗ cũ).
    if (flex && pcs.flexDirection.indexOf('row') === 0 && pcs.flexWrap !== 'nowrap' && r.width > 120) return ''
    var row = d.indexOf('inline') === 0 || (flex && pcs.flexDirection.indexOf('row') === 0)
    if (row) return r.width > BIG ? '' : 'x'
    return r.height > BIG ? '' : 'y'
  }
  function frames(cs, ax) {
    var full = { opacity: 1 }
    var zero = { opacity: 0 }
    var A = ax === 'x' ? X : Y
    for (var i = 0; i < A.length; i++) { full[A[i]] = cs[A[i]]; zero[A[i]] = '0px' }
    return [zero, full]
  }
  function stop(el) {
    if (el._fxA) { var a = el._fxA; el._fxA = null; try { a.cancel() } catch (e) { /* đã xong */ } }
    el.classList.remove('fx-clip', 'fx-clip-x')
  }
  function run(el, kf, ms, ax, done) {
    stop(el)
    if (ax) { el.classList.add('fx-clip'); if (ax === 'x') el.classList.add('fx-clip-x') }
    var a = el.animate(kf, { duration: ms, easing: EASE })
    el._fxA = a
    var end = function () {
      if (el._fxA !== a) return
      el._fxA = null
      el.classList.remove('fx-clip', 'fx-clip-x')
      if (done) done()
    }
    a.onfinish = end
    a.oncancel = function () { if (el._fxA === a) { el._fxA = null; el.classList.remove('fx-clip', 'fx-clip-x') } }
    return a
  }
  /** Phần tử vừa hiện ra (bỏ hidden hoặc vừa chèn vào): mở dần từ 0 tới đúng kích thước. */
  function reveal(el) {
    if (!can(el) || !el.isConnected || off(el) || el.hidden) return
    if (el.tagName === 'IMG' && !el.complete) {
      el.addEventListener('load', function () { fadeIn(el) }, { once: true })
      return
    }
    var r = el.getBoundingClientRect()
    if (!r.width && !r.height) return
    var cs = window.getComputedStyle(el)
    var ax = axis(el, cs, r)
    if (ax) run(el, frames(cs, ax), 240, ax)
    else run(el, [{ opacity: 0, transform: 'translateY(-4px)' }, { opacity: 1, transform: 'none' }], 220, '')
  }
  /** Bản sao chỉ để nhìn: không id/name/data-*, không bấm/gõ/đọc được, không ảnh hưởng form. */
  function strip(n) {
    if (n.nodeType !== 1) return
    var at = []
    for (var i = 0; i < n.attributes.length; i++) at.push(n.attributes[i].name)
    for (var j = 0; j < at.length; j++) {
      var a = at[j]
      if (a === 'id' || a === 'name' || a === 'for' || a === 'required' || a === 'autofocus' || a === 'href' || a.indexOf('data-') === 0 || a.indexOf('aria-') === 0) n.removeAttribute(a)
    }
    for (var c = n.firstElementChild; c; c = c.nextElementSibling) strip(c)
  }
  /** Đặt bản sao nổi (position:absolute) đúng chỗ r đang đứng. */
  function pin(g, r) {
    var op = g.offsetParent
    var ox = -window.pageXOffset
    var oy = -window.pageYOffset
    if (op && op !== doc.body && op !== doc.documentElement && window.getComputedStyle(op).position !== 'static') {
      var pr = op.getBoundingClientRect()
      ox = pr.left + op.clientLeft - op.scrollLeft
      oy = pr.top + op.clientTop - op.scrollTop
    }
    // !important: CSS của trang có thể đặt margin/display bằng !important (ví dụ .pf-f).
    var set = function (k, v) { g.style.setProperty(k, v, 'important') }
    set('position', 'absolute')
    set('left', (r.left - ox) + 'px')
    set('top', (r.top - oy) + 'px')
    set('width', r.width + 'px')
    set('height', r.height + 'px')
    set('margin', '0')
    set('box-sizing', 'border-box')
    set('z-index', '1')
  }
  /** Chèn bản sao của el vào trước ref (ref=null: cuối parent) rồi thu nó lại và gỡ đi. */
  function ghostOut(el, parent, ref) {
    if (!parent || !parent.isConnected) return null
    var g = el.cloneNode(true)
    strip(g)
    g.removeAttribute('hidden')
    g.classList.add('fx-ghost')
    g.setAttribute('aria-hidden', 'true')
    g.setAttribute('inert', '')
    parent.insertBefore(g, ref || null)
    var r = g.getBoundingClientRect()
    var cs = window.getComputedStyle(g)
    var ax = (r.width || r.height) ? axis(g, cs, r) : ''
    if (!r.width && !r.height) { g.remove(); return null }
    // Chỉ mờ: bản sao nằm đè đúng chỗ cũ (ra khỏi dòng chảy) để phần tử thế chỗ hiện ngay bên dưới, thành hiệu ứng chuyển mờ.
    if (!ax && !/^table/.test(cs.display) && g.tagName !== 'TR' && g.tagName !== 'TD') pin(g, r)
    var kf = ax ? frames(cs, ax).reverse() : [{ opacity: 1 }, { opacity: 0 }]
    run(g, kf, ax ? 200 : 170, ax, function () { g.remove() })
    return g
  }
  function conceal(el) {
    // CSS của trang vẫn cho hiện dù có hidden (display:...!important): không có gì biến mất, không làm bản sao.
    if (!can(el) || off(el) || !el.parentNode || el.getClientRects().length) return
    unghost(el)
    stop(el)
    el._fxGhost = ghostOut(el, el.parentNode, el)
  }
  function unghost(el) { if (el._fxGhost) { if (el._fxGhost.parentNode) el._fxGhost.remove(); el._fxGhost = null } }

  function show(el) { if (el) el.hidden = false }
  function hide(el) { if (el) el.hidden = true }
  function toggle(el, on) { if (el) el.hidden = !on }
  /** Phần tử vừa được chèn vào trang. */
  function enter(el) { if (ready && el) reveal(el) }
  /** Gỡ phần tử khỏi trang, có hiệu ứng thu lại. */
  function remove(el) {
    if (!el || !el.parentNode) return
    if (ready && can(el) && !off(el) && !el.hidden) ghostOut(el, el.parentNode, el)
    el.remove()
  }

  /** Thay phần tử cũ bằng bản dựng mới (cùng vị trí): chiều cao đổi dần thay vì giật. */
  function replace(old, nu) {
    if (!old || !old.parentNode) return
    if (!ready || !can(old) || off(old)) { old.parentNode.replaceChild(nu, old); return }
    var h0 = old.getBoundingClientRect().height
    old.parentNode.replaceChild(nu, old)
    var h1 = nu.getBoundingClientRect().height
    if (h0 && h1 && Math.abs(h1 - h0) > 2 && Math.max(h0, h1) < 1600) run(nu, [{ boxSizing: 'border-box', height: h0 + 'px' }, { boxSizing: 'border-box', height: h1 + 'px' }], 220, 'y')
  }

  // ---- swap: dựng lại nội dung, chỉ phần đổi mới có hiệu ứng ----
  function keyOf(n) {
    for (var i = 0; i < KEYS.length; i++) {
      var v = n.getAttribute(KEYS[i])
      if (v !== null) return KEYS[i] + '=' + v
    }
    return null
  }
  function scan(box) {
    var map = {}
    // path: chỉ số con (bỏ qua bản sao) tính từ phần tử có khóa gần nhất (scope) hoặc từ box; dùng để đặt bản sao đúng chỗ.
    var walk = function (p, pre, cnt, path) {
      var i = 0
      for (var c = p.firstElementChild; c; c = c.nextElementSibling) {
        if (c.classList.contains('fx-ghost')) continue
        var cp = path.concat(i++)
        var k = keyOf(c)
        var m = null
        if (k) k = pre + '/' + k
        else {
          var mm = cls(c).match(MSG)
          if (mm) { m = mm[2]; cnt[m] = (cnt[m] || 0) + 1; k = pre + '/.' + m + cnt[m] }
        }
        if (k) {
          c._fxk = k
          map[k] = { el: c, msg: !!m, text: m ? c.textContent : '', scope: pre, path: cp }
          if (m) walk(c, pre, cnt, cp)
          else walk(c, k, {}, [])
        } else walk(c, pre, cnt, cp)
      }
    }
    walk(box, '', {}, [])
    return map
  }
  function under(k, list) {
    for (var i = 0; i < list.length; i++) if (k !== list[i] && k.indexOf(list[i] + '/') === 0) return true
    return false
  }
  function swap(box, fn) {
    if (!box || !ready || !can(box) || off(box)) return fn()
    var b = scan(box)
    var out = fn()
    var a = scan(box)
    var k
    var news = []
    var gone = []
    for (k in a) {
      if (!b[k]) news.push(k)
      else if (a[k].msg && a[k].text !== b[k].text) { a[k].el._fxText = b[k].text; pulse(a[k].el) }
    }
    for (k in b) if (!a[k]) gone.push(k)
    var where = function (old) {
      // Chỗ đặt bản sao: sau phần tử đứng trước nó (còn trong bản mới), hoặc trước phần tử đứng sau nó, hoặc đúng vị trí cũ trong phần tử cha.
      var s
      for (s = old.previousElementSibling; s; s = s.previousElementSibling) if (s._fxk && a[s._fxk]) { var n = a[s._fxk].el; return [n.parentNode, n.nextSibling] }
      for (s = old.nextElementSibling; s; s = s.nextElementSibling) if (s._fxk && a[s._fxk]) { var m = a[s._fxk].el; return [m.parentNode, m] }
      // Không còn hàng xóm nào: đi từ phần tử có khóa gần nhất (hoặc box) còn trong bản mới theo đúng các chỉ số con như bản cũ
      // (các khung bọc không khóa, ví dụ .tg-list, được dựng lại cùng chỗ).
      var info = b[old._fxk]
      var np = info.scope === '' ? box : (a[info.scope] ? a[info.scope].el : null)
      if (!np) return null
      var kids = function (n) { var r = []; for (var x = n.firstElementChild; x; x = x.nextElementSibling) if (!x.classList.contains('fx-ghost')) r.push(x); return r }
      for (var d = 0; d < info.path.length - 1; d++) {
        np = kids(np)[info.path[d]]
        if (!np) return null
      }
      return [np, kids(np)[info.path[info.path.length - 1]] || null]
    }
    var skelGone = []
    for (var i = 0; i < gone.length; i++) {
      if (under(gone[i], gone)) continue
      var o = b[gone[i]]
      var w = where(o.el)
      if (!w) continue
      if (/(^|\s)fx-skel(\s|$)/.test(cls(o.el))) { skelGone.push(w); continue }
      ghostOut(o.el, w[0], w[1])
    }
    // Cả danh sách mới hiện ra cùng lúc (lần tải đầu): mờ cả khung một lần thay vì từng dòng.
    var top = []
    for (var t = 0; t < news.length; t++) if (!under(news[t], news)) top.push(news[t])
    if (top.length > 6) { fadeIn(box); top = [] }
    for (var j = 0; j < top.length; j++) {
      var e = a[top[j]].el
      if (!e.classList.contains('fx-view') && !/(^|\s)fx-skel(\s|$)/.test(cls(e))) reveal(e)
    }
    // Khung chờ biến mất: nội dung đứng ở chỗ của nó trở đi mờ dần vào.
    for (var q = 0; q < skelGone.length; q++) {
      for (var c = skelGone[q][1] || null; c; c = c.nextElementSibling) if (!c.classList.contains('fx-ghost')) fadeIn(c)
    }
    return out
  }

  /** Chạy fn() (đổi nội dung/lớp của el) rồi cho chiều cao của el đổi dần từ cũ sang mới. */
  function resize(el, fn) {
    if (!el || !ready || !can(el) || off(el) || !el.isConnected) return fn()
    var h0 = el.getBoundingClientRect().height
    var out = fn()
    var h1 = el.getBoundingClientRect().height
    if (h0 && h1 && Math.abs(h1 - h0) > 2 && Math.max(h0, h1) < 1600) run(el, [{ boxSizing: 'border-box', height: h0 + 'px' }, { boxSizing: 'border-box', height: h1 + 'px' }], 260, 'y')
    return out
  }

  // ---- ảnh: đổi nguồn không nháy trắng ----
  // opt.apply(): việc làm đúng lúc ảnh mới hiện (bỏ hidden, thêm lớp...); opt.box: khung chứa, chiều cao đổi dần.
  function img(im, src, opt) {
    if (!im) return
    opt = opt || {}
    var apply = function () { im.src = src; if (opt.apply) opt.apply() }
    if (!can(im) || !window.Image) { apply(); return }
    var first = !im.getAttribute('src') || im.hidden
    var pre = new window.Image()
    pre.onload = function () {
      // Đặt sẵn tỉ lệ khung ảnh để khung có đúng chiều cao ngay (ảnh data: giải mã không đồng bộ).
      if (pre.naturalWidth && pre.naturalHeight) { try { im.style.aspectRatio = pre.naturalWidth + ' / ' + pre.naturalHeight } catch (e) { /* trình duyệt cũ */ } }
      if (opt.box) resize(opt.box, apply)
      else apply()
      if (im.isConnected && !im.hidden) im.animate(first ? [{ opacity: 0, transform: 'scale(.985)' }, { opacity: 1, transform: 'none' }] : [{ opacity: 0.3 }, { opacity: 1 }], { duration: first ? 300 : 260, easing: EASE })
    }
    pre.onerror = apply
    pre.src = src
  }

  // ---- hộp xác nhận ----
  var modal = null
  function ask(msg, onYes, opt) {
    opt = opt || {}
    if (!doc.body || !doc.body.animate) {
      if (window.confirm(msg)) return onYes ? onYes() : true
      if (opt.onNo) opt.onNo()
      return false
    }
    if (modal) modal.close(false)
    var prev = doc.activeElement
    var wrap = doc.createElement('div')
    wrap.className = 'fx-modal'
    var box = doc.createElement('div')
    box.className = 'fx-modal-box'
    box.setAttribute('role', 'alertdialog')
    box.setAttribute('aria-modal', 'true')
    var p = doc.createElement('p')
    p.className = 'fx-modal-msg'
    p.id = 'fxModalMsg'
    p.textContent = msg
    box.setAttribute('aria-describedby', p.id)
    var act = doc.createElement('div')
    act.className = 'fx-modal-act'
    var no = doc.createElement('button')
    no.type = 'button'
    no.className = 'btn ghost fx-no'
    no.textContent = opt.cancel || 'Hủy'
    var yes = doc.createElement('button')
    yes.type = 'button'
    yes.className = opt.danger ? 'btn fx-yes fx-danger' : 'btn primary pri fx-yes'
    yes.textContent = opt.ok || 'Đồng ý'
    act.appendChild(no)
    act.appendChild(yes)
    box.appendChild(p)
    box.appendChild(act)
    wrap.appendChild(box)
    doc.body.appendChild(wrap)
    var closed = false
    var key
    var m = {
      close: function (ok) {
        if (closed) return
        closed = true
        if (modal === m) modal = null
        doc.removeEventListener('keydown', key, true)
        var gone = function () { wrap.remove() }
        wrap.classList.add('fx-out')
        if (can(wrap)) {
          box.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(6px) scale(.98)' }], { duration: 140, easing: EASE })
          wrap.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160, easing: EASE }).onfinish = gone
        } else gone()
        if (prev && prev.focus && prev.isConnected) { try { prev.focus({ preventScroll: true }) } catch (e) { /* trình duyệt cũ */ } }
        if (ok && onYes) {
          // Nút đã mở hộp xác nhận hiện vòng quay trong lúc việc chạy (onYes trả về Promise).
          var r = onYes()
          if (prev && prev.tagName === 'BUTTON' && prev.isConnected) busy(prev, r)
        } else if (!ok && opt.onNo) opt.onNo()
      }
    }
    modal = m
    key = function (ev) {
      if (closed) return
      if (ev.key === 'Escape' || ev.key === 'Esc') { ev.preventDefault(); m.close(false) }
      else if (ev.key === 'Tab') {
        ev.preventDefault()
        ;(doc.activeElement === yes ? no : yes).focus()
      }
    }
    doc.addEventListener('keydown', key, true)
    no.addEventListener('click', function () { m.close(false) })
    yes.addEventListener('click', function () { m.close(true) })
    wrap.addEventListener('mousedown', function (ev) { if (ev.target === wrap) m.close(false) })
    if (can(wrap)) {
      wrap.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 180, easing: EASE })
      box.animate([{ opacity: 0, transform: 'translateY(10px) scale(.97)' }, { opacity: 1, transform: 'none' }], { duration: 220, easing: EASE })
    }
    ;(opt.danger ? no : yes).focus()
    return undefined
  }

  /** Như ask nhưng trả Promise<boolean> (dùng với await). */
  function confirmP(msg, opt) {
    return new Promise(function (res) {
      var o = {}
      for (var k in opt || {}) o[k] = opt[k]
      o.onNo = function () { res(false) }
      ask(msg, function () { res(true) }, o)
    })
  }

  // ---- <details> mượt ----
  function summaryOf(d) {
    for (var i = 0; i < d.children.length; i++) if (d.children[i].tagName === 'SUMMARY') return d.children[i]
    return null
  }
  function slide(d, opening) {
    var s = summaryOf(d)
    var from = d.getBoundingClientRect().height
    if (d._fx) { d._fx.cancel(); d._fx = null }
    var to
    if (opening) {
      d.open = true
      to = d.getBoundingClientRect().height
    } else {
      var cs = window.getComputedStyle(d)
      to = s.getBoundingClientRect().height + parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom) + parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth)
    }
    d.classList.add('fx-sliding')
    var a = d.animate([{ height: from + 'px' }, { height: to + 'px' }], { duration: opening ? 240 : 190, easing: EASE })
    d._fx = a
    var end = function () {
      if (d._fx !== a) return
      d._fx = null
      d.classList.remove('fx-sliding')
      if (!opening) { d.open = false; d._closing = false }
    }
    a.onfinish = end
    a.oncancel = function () { if (d._fx === a) { d._fx = null; d.classList.remove('fx-sliding') } }
    if (opening) d._closing = false
    if (opening) {
      for (var i = 0; i < d.children.length; i++) {
        var c = d.children[i]
        if (c !== s) c.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 260, easing: EASE })
      }
    }
  }
  doc.addEventListener('click', function (ev) {
    if (ev.defaultPrevented || ev.button) return
    var s = ev.target && ev.target.closest ? ev.target.closest('summary') : null
    if (!s) return
    var d = s.parentElement
    if (!d || d.tagName !== 'DETAILS' || summaryOf(d) !== s || !can(d) || off(d)) return
    // Bấm vào ô nhập/nút nằm trong summary thì để trình duyệt xử lý như thường.
    var t = ev.target.closest('input,select,textarea,button,a')
    if (t && t !== s && s.contains(t)) return
    ev.preventDefault()
    // Đang trượt đóng mà bấm lại thì mở ra (tính theo cái người dùng đang thấy, không theo d.open).
    var opening = !d.open || d._closing === true
    d._closing = !opening
    slide(d, opening)
  })

  // ---- hidden đổi, dòng trạng thái đổi chữ ----
  function watch() {
    if (!window.MutationObserver || !doc.body) return
    var mo = new MutationObserver(function (list) {
      var first = []
      var was = []
      var seen = []
      for (var i = 0; i < list.length; i++) {
        var m = list[i]
        if (m.type === 'attributes') {
          var el = m.target
          if (el.classList && el.classList.contains('fx-ghost')) continue
          if (first.indexOf(el) < 0) { first.push(el); was.push(m.oldValue !== null) }
          continue
        }
        var n = m.target.nodeType === 1 ? m.target : m.target.parentElement
        var st = n && n.closest ? n.closest('.msg,[role=status]') : null
        if (st && st.id !== 'toast' && seen.indexOf(st) < 0) { seen.push(st); pulse(st) }
      }
      if (!ready) return
      // Chỉ làm hiệu ứng cho phần tử ngoài cùng (cả khối hiện ra thì không làm thêm cho phần bên trong).
      var todo = []
      for (var j = 0; j < first.length; j++) if (was[j] !== !!first[j].hidden && first[j].isConnected) todo.push(first[j])
      for (var q = 0; q < todo.length; q++) {
        var e = todo[q]
        var inner = false
        for (var r = 0; r < todo.length; r++) if (todo[r] !== e && todo[r].contains(e)) inner = true
        if (inner) continue
        if (e.hidden) conceal(e)
        else { unghost(e); reveal(e) }
      }
    })
    mo.observe(doc.body, { attributes: true, attributeFilter: ['hidden'], attributeOldValue: true, childList: true, characterData: true, subtree: true })
  }

  // ---- data-goto: cuộn tới mục ----
  doc.addEventListener('click', function (ev) {
    var g = ev.target && ev.target.closest ? ev.target.closest('[data-goto]') : null
    if (!g) return
    var t = doc.getElementById(g.getAttribute('data-goto'))
    if (!t) return
    ev.preventDefault()
    if (t.tagName === 'DETAILS' && !t.open) t.open = true
    try { t.scrollIntoView({ behavior: reduce() ? 'auto' : 'smooth', block: 'start' }) } catch (e) { t.scrollIntoView() }
    var f = t.querySelector ? t.querySelector('input,select,textarea,button,summary') : null
    if (f && f.focus) { try { f.focus({ preventScroll: true }) } catch (e) { /* trình duyệt cũ */ } }
  })

  window.oceanFx = { busy: busy, fadeIn: fadeIn, pulse: pulse, show: show, hide: hide, toggle: toggle, enter: enter, remove: remove, replace: replace, resize: resize, swap: swap, img: img, ask: ask, confirm: confirmP }
  if (doc.body) watch()
  else doc.addEventListener('DOMContentLoaded', watch)
})()
`

export const FX_CSS = String.raw`/* Hiệu ứng chung (đi cùng ui/fx.js). Worker chép y nguyên tệp này (FX_CSS trong worker/src/ui-fx.ts), test/ui-fx.test.ts kiểm hai bản giống nhau. */
.fx-clip{overflow:hidden!important}
.fx-clip-x{white-space:nowrap!important}
.fx-ghost{pointer-events:none!important;user-select:none}
.fx-skel{position:relative;overflow:hidden;color:var(--muted)}
.fx-skel::after{content:"";position:absolute;inset:0;transform:translateX(-100%);background:linear-gradient(90deg,transparent,rgba(127,163,179,.16),transparent);animation:fxShimmer 1.2s ease-in-out infinite}
@keyframes fxShimmer{to{transform:translateX(100%)}}
.fx-modal{position:fixed;inset:0;z-index:1000;display:flex;align-items:center;justify-content:center;padding:16px;background:rgba(4,14,20,.55)}
.fx-modal.fx-out{pointer-events:none}
.fx-modal-box{background:var(--panel);color:var(--text);border:1px solid var(--line2);border-radius:14px;box-shadow:0 18px 48px rgba(0,0,0,.35);padding:18px 18px 14px;width:100%;max-width:420px}
.fx-modal-msg{margin:0 0 16px;line-height:1.5;white-space:pre-line}
.fx-modal-act{display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap}
.fx-modal-act button{min-width:84px}
.fx-modal .fx-danger{background:var(--sell,var(--bad));border-color:var(--sell,var(--bad));color:#fff}
@media (prefers-reduced-motion: reduce){.fx-skel::after{animation:none}}
`

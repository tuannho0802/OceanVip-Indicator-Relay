/**
 * Hiệu ứng chung (khối gập/mở trượt mượt, phần tử hiện ra mờ dần vào, nút đang chờ có vòng quay, data-goto cuộn tới mục).
 * Bản chép y nguyên của ui/fx.js (giao diện bản cài); test/ui-fx.test.ts kiểm hai bản giống nhau. Sửa ui/fx.js rồi chép lại vào đây.
 * LƯU Ý: nằm trong String.raw nên KHÔNG dùng dấu huyền và chuỗi "${" trong mã JS.
 */
export const FX_JS = String.raw`// Hiệu ứng chung cho giao diện bản cài và trang quản lý Worker (cùng một mã: worker/src/ui-fx.ts chép y nguyên tệp này,
// test/ui-fx.test.ts kiểm hai bản giống nhau). JS kiểu ES5, không thư viện, không dấu huyền.
// - Khối gập/mở (<details>) trượt mượt thay vì bật tắt đột ngột.
// - Phần tử vừa hiện ra (bỏ thuộc tính hidden) mờ dần vào; dòng trạng thái (.msg, [role=status]) nháy nhẹ khi đổi chữ.
// - Nút đang chờ máy chủ: hiện vòng quay và không bấm lặp được (window.oceanFx.busy).
// - Nút/liên kết có data-goto="id": cuộn mượt tới mục đó (mở luôn nếu là <details>).
// Trình duyệt không có Web Animations (trình duyệt quá cũ, môi trường test) hoặc người dùng bật "giảm chuyển động" thì giữ nguyên
// cách cũ: mọi thứ vẫn chạy, chỉ không có hiệu ứng.
(function () {
  'use strict'
  if (window.oceanFx) return
  var doc = document
  var reduce = function () {
    try { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) } catch (e) { return false }
  }
  var can = function (el) { return !!(el && el.animate) && !reduce() }
  var EASE = 'cubic-bezier(.2,.7,.2,1)'

  function busy(btn, p) {
    if (!btn || !p || typeof p.then !== 'function') return p
    btn.classList.add('is-busy')
    btn.setAttribute('aria-busy', 'true')
    var done = function () { btn.classList.remove('is-busy'); btn.removeAttribute('aria-busy') }
    p.then(done, done)
    return p
  }

  function fadeIn(el) {
    if (!can(el) || !el.isConnected) return
    el.animate([{ opacity: 0, transform: 'translateY(-4px)' }, { opacity: 1, transform: 'none' }], { duration: 200, easing: EASE })
  }

  function pulse(el) {
    var t = el.textContent
    if (el._fxText === t) return
    el._fxText = t
    if (!can(el) || !t) return
    el.animate([{ opacity: 0, transform: 'translateY(3px)' }, { opacity: 1, transform: 'none' }], { duration: 220, easing: EASE })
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
    if (!d || d.tagName !== 'DETAILS' || summaryOf(d) !== s || !can(d)) return
    // Bấm vào ô nhập/nút nằm trong summary thì để trình duyệt xử lý như thường.
    var t = ev.target.closest('input,select,textarea,button,a')
    if (t && t !== s && s.contains(t)) return
    ev.preventDefault()
    // Đang trượt đóng mà bấm lại thì mở ra (tính theo cái người dùng đang thấy, không theo d.open).
    var opening = !d.open || d._closing === true
    d._closing = !opening
    slide(d, opening)
  })

  // ---- hidden → hiện ra, dòng trạng thái đổi chữ ----
  function watch() {
    if (!window.MutationObserver || !doc.body) return
    var mo = new MutationObserver(function (list) {
      var seen = []
      for (var i = 0; i < list.length; i++) {
        var m = list[i]
        if (m.type === 'attributes') {
          var el = m.target
          if (m.oldValue !== null && !el.hidden && seen.indexOf(el) < 0) { seen.push(el); fadeIn(el) }
          continue
        }
        var n = m.target.nodeType === 1 ? m.target : m.target.parentElement
        var st = n && n.closest ? n.closest('.msg,[role=status]') : null
        if (st && st.id !== 'toast' && seen.indexOf(st) < 0) { seen.push(st); pulse(st) }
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

  window.oceanFx = { busy: busy, fadeIn: fadeIn, pulse: pulse }
  if (doc.body) watch()
  else doc.addEventListener('DOMContentLoaded', watch)
})()
`

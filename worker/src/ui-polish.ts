/**
 * Trang quản lý Worker, bản 0.1.8 (ui-parity): làm mới giao diện, không đổi dữ liệu hay route.
 * - Thẻ nhóm Telegram/Zalo (.gcard): đầu thẻ có huy hiệu trạng thái như bản cài, hàng công tắc, nút hành động gom một cụm
 *   (.gacts, điện thoại xếp đều), ô Symbol / Link theo dõi giãn hết bề ngang (.gf), các khối tách bằng đường kẻ mảnh.
 * - Thanh tab: giữ vị trí cuộn ngang sau mỗi lần vẽ lại và tự đưa tab đang mở vào màn hình (điện thoại), mép mờ báo còn tab.
 * - Ô "sau N phút" của cảnh báo hệ thống không bị bẻ dòng (.hcmin). Nút lên đầu trang khi trang dài.
 * Chèn vào CLIENT_JS (ui.ts) sau các khối khác; render() gọi polishAfter() sau mỗi lần vẽ.
 * LƯU Ý: nằm trong String.raw nên KHÔNG dùng dấu huyền và chuỗi đô-la-ngoặc-nhọn trong mã JS.
 */
export const POLISH_JS = String.raw`
  // ---------- Giao diện 0.1.8 (ui-polish.ts) ----------
  S.ui = S.ui || { tabX: 0 }
  function polishTabs() {
    var bar = root.querySelector('.tabs')
    if (!bar) return
    if (!S.ui) S.ui = { tabX: 0 }
    if (!bar.getAttribute('data-polish')) {
      bar.setAttribute('data-polish', '1')
      bar.addEventListener('scroll', function () { S.ui.tabX = bar.scrollLeft }, { passive: true })
    }
    if (bar.scrollWidth <= bar.clientWidth + 4) return
    bar.scrollLeft = S.ui.tabX || 0
    var on = bar.querySelector('.tab.on')
    if (!on) return
    var l = on.offsetLeft - bar.offsetLeft
    var r = l + on.offsetWidth
    if (l < bar.scrollLeft + 12 || r > bar.scrollLeft + bar.clientWidth - 12) {
      bar.scrollLeft = Math.max(0, l - (bar.clientWidth - on.offsetWidth) / 2)
      S.ui.tabX = bar.scrollLeft
    }
  }
  var toTop = null
  function polishTop() {
    if (toTop) return
    toTop = document.createElement('button')
    toTop.type = 'button'
    toTop.className = 'to-top'
    toTop.setAttribute('aria-label', 'Lên đầu trang')
    toTop.title = 'Lên đầu trang'
    toTop.textContent = '↑'
    toTop.addEventListener('click', function () {
      var rm = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches
      window.scrollTo({ top: 0, behavior: rm ? 'auto' : 'smooth' })
    })
    document.body.appendChild(toTop)
    var tick = false
    window.addEventListener('scroll', function () {
      if (tick) return
      tick = true
      requestAnimationFrame(function () { tick = false; toTop.classList.toggle('show', window.scrollY > 900) })
    }, { passive: true })
  }
  function polishAfter() {
    try { polishTabs(); polishTop() } catch (e) { /* chỉ là phần nhìn, không chặn trang */ }
  }
`

export const POLISH_CSS = `
h2{display:flex;align-items:center;gap:8px}
h2::before{content:"";width:4px;height:15px;border-radius:2px;background:linear-gradient(180deg,var(--accent),#1f7fd6);flex:none}
.card{transition:border-color .2s,box-shadow .2s}
.card:focus-within{border-color:var(--line2)}
.gcard{display:grid;gap:8px}
.gcard>.row,.gcard>form.row{margin:0}
.gcard.goff{border-style:dashed}
.ghead h3{font-size:15px}
.gctl{row-gap:8px}
.gacts{display:inline-flex;gap:6px;flex-wrap:wrap;justify-content:flex-end}
.gcard>.gf,.gcard>.skiprow,.gcard>.chart-blk,.gcard>[data-role=tgTpl]{border-top:1px solid var(--line3);padding-top:8px}
.gf>label{flex:1 1 340px}
.gf>label input{width:100%}
.gf>.muted{flex:0 1 auto}
.hcmin{flex-wrap:nowrap!important;white-space:nowrap;align-items:center!important;gap:6px!important}
.tabs{-webkit-mask-image:linear-gradient(90deg,#000 calc(100% - 24px),transparent);mask-image:linear-gradient(90deg,#000 calc(100% - 24px),transparent);padding-right:24px}
.tab.on{box-shadow:0 2px 10px rgba(25,195,177,.25)}
.to-top{position:fixed;right:18px;bottom:18px;z-index:9;width:42px;height:42px;min-height:0;padding:0;border-radius:50%;border:1px solid var(--line2);background:var(--panel);color:var(--accent);font:700 18px/1 system-ui,sans-serif;box-shadow:var(--shadow);opacity:0;visibility:hidden;transform:translateY(10px);transition:opacity .2s,transform .25s var(--ease),visibility 0s linear .25s}
.to-top.show{opacity:1;visibility:visible;transform:none;transition:opacity .2s,transform .25s var(--ease)}
@media (max-width:640px){
  .tabs{-webkit-mask-image:linear-gradient(90deg,transparent 0,#000 12px,#000 calc(100% - 24px),transparent);mask-image:linear-gradient(90deg,transparent 0,#000 12px,#000 calc(100% - 24px),transparent)}
  .gctl>select{flex:1 1 100%}
  .gctl>.grow{display:none}
  .gacts{flex:1 1 100%;justify-content:stretch}
  .gacts>button{flex:1 1 auto}
  .gf>label{flex:1 1 100%}
  .gf>button{flex:1 1 100%}
  .gf>.muted{flex:1 1 100%}
  .ghead .mono{flex-basis:100%;order:3}
  .to-top{right:12px;bottom:12px}
  .vs-only td:first-child{white-space:normal;width:36%}
}
`

/** Khối Cập nhật phần mềm ở tab Cài đặt VPS (ui-parity.ts). */
export const UPD_CSS = `
.vs-upd-st{list-style:none;margin:0 0 6px;padding:0;display:grid;gap:2px}
.vs-upd-st li{padding-left:18px;position:relative}
.vs-upd-st li::before{content:"";position:absolute;left:4px;top:.6em;width:6px;height:6px;border-radius:50%;background:var(--accent)}
.vs-upd select{max-width:340px}
.vs-f input.sw{width:42px!important;flex:none}
.vs-upd label.row{align-items:center;gap:10px;font-size:13px;color:var(--text)}
`

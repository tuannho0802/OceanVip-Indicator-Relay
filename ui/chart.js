// Ảnh chart vị thế Long/Short kèm tin Entry (bản 0.1.7, chart-capture): một dòng trên mỗi nhóm Telegram/Zalo của trang Cài đặt.
// Công tắc "Gửi ảnh chart" (mặc định tắt) + nút "Xem trước ảnh" (dựng từ tín hiệu Entry gần nhất, không gửi gì).
// Dùng chung cho ui/telegram.js và ui/zalo.js: window.oceanChart.row(group, save) trả về phần tử dòng.
(function(){
  const el=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e};
  const fx=()=>window.oceanFx;
  function info(h){try{return JSON.parse(h||'{}')}catch(e){return {}}}
  // Ảnh xem trước: GET /api/chart/preview (chỉ từ chính VPS). Trả {url, info}.
  async function preview(){
    const r=await fetch('/api/chart/preview',{cache:'no-store'});
    if(!r.ok){let m='Không dựng được ảnh chart.';try{const j=await r.json();if(j.error)m=j.error}catch(e){}throw new Error(m)}
    const blob=await r.blob();
    // data: URL (CSP của trang chỉ cho ảnh 'self' và data:, không cho blob:).
    const url=await new Promise((ok,bad)=>{const f=new FileReader();f.onload=()=>ok(String(f.result));f.onerror=()=>bad(new Error('Không đọc được ảnh.'));f.readAsDataURL(blob)});
    return {url,info:info(r.headers.get('x-ocean-chart'))};
  }
  function describe(i){
    if(i.sample)return 'Chưa có tín hiệu Entry nào: ảnh dùng tín hiệu mẫu (BUY XAUUSD M3), không có nến.';
    const side=String(i.side||'').toUpperCase();
    return 'Tín hiệu Entry gần nhất #'+i.signal+': '+side+' '+(i.symbol||'')+' '+(i.tf||'')+' · '+(i.candles?'có nến từ EA':'chưa có nến (EA chưa gửi hoặc EA cũ chưa hỗ trợ: cần EA MT5 0.10.0 / MT4 0.9.0)');
  }
  function row(g,save){
    const wrap=el('div','tg-top tg-syms oc-chart');wrap.dataset.chart=g.id;
    const lab=el('label','tg-inl');const sw=el('input');sw.type='checkbox';sw.checked=!!g.chart;sw.dataset.k='chart';
    sw.title='Bật = mỗi tin Entry gửi vào nhóm này kèm một ảnh chart nến có hộp vị thế Long/Short, đường Entry, SL, TP1, TP2, TP3 đúng giá tín hiệu. Tin chữ vẫn gửi ngay, ảnh đến sau vài giây.';
    sw.addEventListener('change',()=>save({chart:sw.checked}));
    lab.append(sw,document.createTextNode(' Gửi ảnh chart kèm tin Entry'));lab.title=sw.title;
    const slot=el('div','oc-chart-prev');slot.hidden=true;
    const b=el('button','btn sm ghost','Xem trước ảnh');b.type='button';
    b.addEventListener('click',()=>{
      const p=(async()=>{
        slot.hidden=false;
        if(!slot.firstChild)slot.replaceChildren(el('div','hint fx-skel','Đang dựng ảnh từ tín hiệu Entry gần nhất (chờ nến của EA tối đa vài giây)…'));
        try{
          const r=await preview();
          let img=slot.querySelector('img');
          const note=el('div','hint',describe(r.info));
          if(!img){img=el('img');img.alt='Ảnh chart vị thế xem trước';slot.replaceChildren(note,img)}else slot.replaceChildren(note,img);
          if(fx()&&fx().img)fx().img(img,r.url);else img.src=r.url;
        }catch(e){slot.replaceChildren(el('div','tg-sum bad',e.message))}
      })();
      if(fx())fx().busy(b,p);
    });
    wrap.append(el('span','tg-name tg-fl','Ảnh chart'),lab,b,el('span','tg-sub',g.chart?'Đang gửi ảnh kèm tin Entry':'Tắt (mặc định)'));
    const box=el('div');box.append(wrap,slot);
    return box;
  }
  window.oceanChart={row,preview,describe};
})();

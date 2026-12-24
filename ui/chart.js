// Ảnh chart vị thế kèm tin Entry (bản 0.1.7 chart-capture, 0.1.8 chart-style): khối trên mỗi nhóm Telegram/Zalo của trang Cài đặt.
// Công tắc "Gửi ảnh chart" (mặc định tắt) + kiểu ảnh riêng của nhóm (chữ BUY/SELL hay LONG/SHORT, nền tối/sáng, màu nến, khung nến)
// + nút "Xem trước ảnh" (dựng từ tín hiệu Entry gần nhất theo kiểu đang chọn, không gửi gì).
// Dùng chung cho ui/telegram.js và ui/zalo.js: window.oceanChart.row(group, save) trả về phần tử khối. save({chart}) / save({chart_style}).
(function(){
  const el=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e};
  const fx=()=>window.oceanFx;
  const DEF={labels:'buy_sell',theme:'dark',up:'#089981',down:'#f23645',wick:'',tf:'entry'};
  const TFS=['entry','M1','M3','M5','M15','M30','H1','H4','D1'];
  const hex=v=>{const s=String(v||'').trim().toLowerCase();return /^#[0-9a-f]{6}$/.test(s)?s:''};
  function styleOf(g){const s=Object.assign({},DEF,(g&&g.chart_style)||{});s.up=hex(s.up)||DEF.up;s.down=hex(s.down)||DEF.down;s.wick=hex(s.wick);if(TFS.indexOf(s.tf)<0)s.tf='entry';return s}
  function info(h){try{return JSON.parse(h||'{}')}catch(e){return {}}}
  // Ảnh xem trước: GET /api/chart/preview?group=&style= (chỉ từ chính VPS). Trả {url, info}.
  async function preview(group,style){
    const q=new URLSearchParams();if(group)q.set('group',group);if(style)q.set('style',JSON.stringify(style));
    const r=await fetch('/api/chart/preview'+(q.toString()?'?'+q:''),{cache:'no-store'});
    if(!r.ok){let m='Không dựng được ảnh chart.';try{const j=await r.json();m=j.message||j.error||m}catch(e){}throw new Error(m)}
    const blob=await r.blob();
    // data: URL (CSP của trang chỉ cho ảnh 'self' và data:, không cho blob:).
    const url=await new Promise((ok,bad)=>{const f=new FileReader();f.onload=()=>ok(String(f.result));f.onerror=()=>bad(new Error('Không đọc được ảnh.'));f.readAsDataURL(blob)});
    return {url,info:info(r.headers.get('x-ocean-chart'))};
  }
  function describe(i){
    if(i.sample)return 'Chưa có tín hiệu Entry nào: ảnh dùng tín hiệu mẫu (BUY XAUUSD M3), không có nến.';
    const side=String(i.side||'').toUpperCase();
    const tf=i.chart_tf&&i.chart_tf!==String(i.tf||'').toUpperCase()?(i.tf||'')+' · nến '+i.chart_tf:(i.tf||'');
    return 'Tín hiệu Entry gần nhất #'+i.signal+': '+side+' '+(i.symbol||'')+' '+tf+' · '+(i.candles?'có nến từ EA, đã kiểm đúng giờ Entry':'không có nến đúng giờ, ảnh thật sẽ KHÔNG gửi: '+({no_bars:'EA chưa gửi nến (cần EA MT5 0.11.0 / MT4 0.10.0)',not_synced:'lịch sử nến trên terminal chưa cập nhật',no_ticks:'symbol không có giá mới (sàn đóng?)',stale:'nến của EA dừng trước giờ Entry',future:'giờ nến lệch giờ sàn/đồng hồ VPS',old_snapshot:'nến lấy trước giờ Entry',too_few:'quá ít nến trước Entry',price_far:'giá nến không khớp giá Entry'}[i.reason]||'EA chưa gửi nến (cần EA MT5 0.11.0 / MT4 0.10.0)'));
  }
  function styleText(s){return [s.theme==='light'?'Nền sáng':'Nền tối',s.labels==='long_short'?'LONG/SHORT':'BUY/SELL',s.tf==='entry'?'nến theo khung Entry':'nến '+s.tf].join(' · ')}
  function select(opts,val,label){const s=el('select','oc-sel');s.setAttribute('aria-label',label);for(const [v,t] of opts){const o=el('option','',t);o.value=v;if(v===val)o.selected=true;s.append(o)}return s}
  function field(label,ctrl,tip){const w=el('label','oc-f');if(tip)w.title=tip;w.append(el('span','oc-fl',label),ctrl);return w}
  function color(val,label){const c=el('input','oc-color');c.type='color';c.value=val;c.setAttribute('aria-label',label);return c}

  // Các ô kiểu ảnh. onChange(phần đổi) lưu ngay; cur() trả kiểu đang hiện (để xem trước).
  function styleBox(g,onChange){
    const s=styleOf(g);
    const box=el('details','oc-style');
    const sum=el('summary','oc-style-sum');sum.append(el('b','','Kiểu ảnh'),el('span','tg-sub oc-style-txt',styleText(s)));
    box.append(sum);
    const grid=el('div','oc-style-grid');
    const lab=select([['buy_sell','BUY / SELL'],['long_short','LONG / SHORT']],s.labels,'Chữ hướng lệnh trên ảnh');
    const th=select([['dark','Tối'],['light','Sáng']],s.theme,'Nền ảnh');
    const tf=select(TFS.map(t=>[t,t==='entry'?'Theo Entry':t]),s.tf,'Khung nến');
    const up=color(s.up,'Màu nến tăng'),dn=color(s.down,'Màu nến giảm');
    const wk=color(s.wick||'#787b86','Màu râu nến');
    const wkSame=el('input');wkSame.type='checkbox';wkSame.checked=!s.wick;wkSame.setAttribute('aria-label','Râu nến theo màu thân');
    wk.disabled=wkSame.checked;
    const wkWrap=el('span','oc-wick');const wl=el('label','tg-inl');wl.append(wkSame,document.createTextNode(' Theo thân'));wkWrap.append(wk,wl);
    lab.addEventListener('change',()=>onChange({labels:lab.value}));
    th.addEventListener('change',()=>onChange({theme:th.value}));
    tf.addEventListener('change',()=>onChange({tf:tf.value}));
    up.addEventListener('change',()=>onChange({up:up.value}));
    dn.addEventListener('change',()=>onChange({down:dn.value}));
    wk.addEventListener('change',()=>onChange({wick:wk.value}));
    wkSame.addEventListener('change',()=>{wk.disabled=wkSame.checked;onChange({wick:wkSame.checked?'':wk.value})});
    grid.append(
      field('Chữ trên ảnh',lab,'BUY/SELL (mặc định) hoặc LONG/SHORT: nhãn đầu ảnh, ô Entry, nhãn trên đường Entry và chú thích ảnh.'),
      field('Nền',th,'Nền tối (mặc định, kiểu TradingView) hoặc nền sáng.'),
      field('Khung nến',tf,'Theo Entry (mặc định) = cùng khung của tín hiệu (vd. M3). Chọn khung khác để ảnh vẽ nến khung đó (EA gửi nến đúng khung).'),
      field('Nến tăng',up),field('Nến giảm',dn),field('Râu nến',wkWrap,'Bỏ chọn "Theo thân" để mọi râu nến dùng một màu.'));
    const reset=el('button','btn sm ghost','Về mặc định');reset.type='button';
    reset.title='Nền tối, BUY/SELL, màu nến TradingView (xanh #089981, đỏ #f23645), râu theo thân, nến theo khung Entry.';
    reset.addEventListener('click',()=>onChange(null));
    grid.append(el('span','grow'),reset);
    box.append(grid);
    const cur=()=>({labels:lab.value,theme:th.value,tf:tf.value,up:up.value,down:dn.value,wick:wkSame.checked?'':wk.value});
    return {box,cur};
  }

  function row(g,save){
    const wrap=el('div','tg-top tg-syms oc-chart');wrap.dataset.chart=g.id;
    const lab=el('label','tg-inl');const sw=el('input');sw.type='checkbox';sw.checked=!!g.chart;sw.dataset.k='chart';
    sw.title='Bật = mỗi tin Entry gửi vào nhóm này kèm một ảnh chart nến có hộp vị thế, đường Entry, SL, TP1, TP2, TP3 đúng giá tín hiệu. Tin chữ vẫn gửi ngay, ảnh đến sau vài giây.';
    sw.addEventListener('change',()=>save({chart:sw.checked}));
    lab.append(sw,document.createTextNode(' Gửi ảnh chart kèm tin Entry'));lab.title=sw.title;
    const st=styleBox(g,part=>save({chart_style:part}));
    const slot=el('div','oc-chart-prev');slot.hidden=true;
    const b=el('button','btn sm ghost','Xem trước ảnh');b.type='button';
    b.title='Dựng ảnh từ tín hiệu Entry gần nhất theo kiểu ảnh đang chọn của nhóm này. Không gửi gì.';
    b.addEventListener('click',()=>{
      const p=(async()=>{
        slot.hidden=false;
        if(!slot.firstChild)slot.replaceChildren(el('div','hint fx-skel','Đang dựng ảnh từ tín hiệu Entry gần nhất (chờ nến của EA tối đa vài giây)…'));
        try{
          const r=await preview(g.id,st.cur());
          let img=slot.querySelector('img');
          const note=el('div','hint',describe(r.info));
          if(!img){img=el('img');img.alt='Ảnh chart vị thế xem trước';slot.replaceChildren(note,img)}else slot.replaceChildren(note,img);
          if(fx()&&fx().img)fx().img(img,r.url);else img.src=r.url;
        }catch(e){slot.replaceChildren(el('div','tg-sum bad',e.message))}
      })();
      if(fx())fx().busy(b,p);
    });
    wrap.append(el('span','tg-name tg-fl','Ảnh chart'),lab,b,el('span','tg-sub',g.chart?'Đang gửi ảnh kèm tin Entry':'Tắt (mặc định)'));
    const box=el('div','oc-chart-blk');box.append(wrap,st.box,slot);
    return box;
  }
  window.oceanChart={row,preview,describe,styleOf,styleText};
})();

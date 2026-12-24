// Ảnh chart vị thế kèm tin Entry (bản 0.1.7 chart-capture, 0.1.8 chart-style): khối trên mỗi nhóm Telegram/Zalo của trang Cài đặt.
// Công tắc "Gửi ảnh chart" (mặc định tắt) + kiểu ảnh riêng của nhóm (chữ BUY/SELL hay LONG/SHORT, nền tối/sáng, màu nến, khung nến)
// + nút "Xem trước ảnh" (dựng từ tín hiệu Entry gần nhất theo kiểu đang chọn, không gửi gì).
// Dùng chung cho ui/telegram.js và ui/zalo.js: window.oceanChart.row(group, save) trả về phần tử khối. save({chart}) / save({chart_style}).
(function(){
  const el=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e};
  const fx=()=>window.oceanFx;
  const DEF={labels:'buy_sell',theme:'dark',up:'#089981',down:'#f23645',wick:'',tf:'entry',bars:60,src:'',check:''};
  const BARS=[30,45,60,90,120,150];
  const REASON={no_bars:'EA chưa gửi nến (cần EA MT5 0.12.0 / MT4 0.11.0)',not_synced:'lịch sử nến trên terminal chưa cập nhật',no_ticks:'symbol không có giá mới (sàn đóng?)',stale:'nến của EA dừng trước giờ Entry',future:'giờ nến lệch giờ sàn/đồng hồ VPS',old_snapshot:'nến lấy trước giờ Entry',too_few:'quá ít nến trước Entry',price_far:'giá nến không khớp giá Entry',gap:'lịch sử nến có lỗ (thiếu nến giữa chừng)',cross_missing:'kiểm chéo: terminal kiểm chéo chưa có nến đúng giờ',cross_mismatch:'kiểm chéo: nến các terminal không khớp',main_missing:'terminal vẽ ảnh chưa trả nến',old_ea:'EA cũ không được lấy nến (cần biên dịch EA mới)'};
  // Danh sách terminal (cho ô "Nến lấy từ"): GET /api/chart/terminals, nạp một lần.
  let termsP=null;
  const terms=()=>termsP||(termsP=fetch('/api/chart/terminals',{cache:'no-store'}).then(r=>r.ok?r.json():{terminals:[]}).catch(()=>({terminals:[]})));
  const TFS=['entry','M1','M3','M5','M15','M30','H1','H4','D1'];
  const hex=v=>{const s=String(v||'').trim().toLowerCase();return /^#[0-9a-f]{6}$/.test(s)?s:''};
  function styleOf(g){const s=Object.assign({},DEF,(g&&g.chart_style)||{});s.up=hex(s.up)||DEF.up;s.down=hex(s.down)||DEF.down;s.wick=hex(s.wick);if(TFS.indexOf(s.tf)<0)s.tf='entry';if(BARS.indexOf(Number(s.bars))<0)s.bars=60;s.bars=Number(s.bars);s.src=/^\d{3,12}$/.test(String(s.src||''))?String(s.src):'';s.check=s.check==='off'?'off':'';return s}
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
    const chk=i.source&&i.source.check&&i.source.check.length;
    const src=i.source?(' · cài đặt: '+(i.source.main?'vẽ bằng tài khoản '+i.source.main:'tự chọn terminal')+(chk?', kiểm chéo '+i.source.check.join(', '):', không kiểm chéo')):'';
    const from=i.from?(' · ảnh này vẽ bằng nến tài khoản '+(i.from.login||i.from.tid)+(i.from.native?' ('+(i.chart_tf||i.tf)+' của chính terminal)':' (gộp từ M'+i.from.src_tf+')')):'';
    return 'Tín hiệu Entry gần nhất #'+i.signal+': '+side+' '+(i.symbol||'')+' '+tf+src+' · '+(i.candles?'có nến từ EA, đã kiểm đúng giờ Entry, liền mạch'+(chk?' và khớp kiểm chéo':'')+from:'không có nến đúng giờ, ảnh thật sẽ KHÔNG gửi: '+(REASON[i.reason]||REASON.no_bars)+(i.detail?' ('+i.detail+')':''));
  }
  function styleText(s){return [s.theme==='light'?'Nền sáng':'Nền tối',s.labels==='long_short'?'LONG/SHORT':'BUY/SELL',s.tf==='entry'?'nến theo khung Entry':'nến '+s.tf,s.bars+' nến',s.src?'nến từ '+s.src:'nến theo cài đặt chung'].concat(s.check==='off'?['không kiểm chéo']:[]).join(' · ')}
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
    const nb=select(BARS.map(n=>[String(n),n+' nến']),String(s.bars),'Số nến trước Entry');
    const src=select([['','Theo cài đặt chung']].concat(s.src?[[s.src,'Tài khoản '+s.src]]:[]),s.src,'Nến lấy từ terminal');
    terms().then(v=>{for(const t of (v.terminals||[])){if(!t.login||t.login===s.src||!t.bars_cap||t.role==='off')continue;const o=el('option','',t.login+' · '+(t.platform||'MT')+' · '+(t.server||''));o.value=t.login;src.append(o)}});
    const ck=select([['','Theo cài đặt chung'],['off','Tắt cho nhóm này']],s.check,'Kiểm chéo nến');
    nb.addEventListener('change',()=>onChange({bars:Number(nb.value)}));
    src.addEventListener('change',()=>onChange({src:src.value}));
    ck.addEventListener('change',()=>onChange({check:ck.value}));
    grid.append(
      field('Số nến trước Entry',nb,'Số nến vẽ bên trái Entry (mặc định 60). Ảnh chỉ gửi khi đủ chừng này nến liền mạch, không có lỗ lịch sử.'),
      field('Nến lấy từ',src,'Terminal có nến được vẽ lên ảnh của nhóm này. Theo cài đặt chung = vai trò đặt ở mục "Nến ảnh chart" (Tự động: ưu tiên MT5 có nến M3).'),
      field('Kiểm chéo',ck,'Theo cài đặt chung = dùng các terminal Kiểm chéo ở mục "Nến ảnh chart" (ảnh chỉ gửi khi nến khớp). Tắt = nhóm này không kiểm chéo.'),
      field('Chữ trên ảnh',lab,'BUY/SELL (mặc định) hoặc LONG/SHORT: nhãn đầu ảnh, ô Entry, nhãn trên đường Entry và chú thích ảnh.'),
      field('Nền',th,'Nền tối (mặc định, kiểu TradingView) hoặc nền sáng.'),
      field('Khung nến',tf,'Theo Entry (mặc định) = cùng khung của tín hiệu (vd. M3). Chọn khung khác để ảnh vẽ nến khung đó (EA gửi nến đúng khung).'),
      field('Nến tăng',up),field('Nến giảm',dn),field('Râu nến',wkWrap,'Bỏ chọn "Theo thân" để mọi râu nến dùng một màu.'));
    const reset=el('button','btn sm ghost','Về mặc định');reset.type='button';
    reset.title='Nền tối, BUY/SELL, màu nến TradingView (xanh #089981, đỏ #f23645), râu theo thân, nến theo khung Entry, 60 nến, nguồn nến và kiểm chéo theo cài đặt chung.';
    reset.addEventListener('click',()=>onChange(null));
    // Lối tắt tới bảng terminal (bật/tắt Lấy nến, vai trò, Kiểm tra nến).
    const go=el('a','btn sm ghost oc-go','Chọn terminal lấy nến ↗');go.href='#setup';
    go.addEventListener('click',ev=>{ev.preventDefault();const c=document.getElementById('ctCard');if(c)c.scrollIntoView({behavior:'smooth',block:'start'})});
    grid.append(el('span','grow'),go,reset);
    box.append(grid);
    const cur=()=>({labels:lab.value,theme:th.value,tf:tf.value,up:up.value,down:dn.value,wick:wkSame.checked?'':wk.value,bars:Number(nb.value),src:src.value,check:ck.value});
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
    b.title='Dựng ảnh từ tín hiệu Entry gần nhất theo kiểu ảnh đang chọn của nhóm này và cho biết kết quả kiểm nến (đúng giờ, liền mạch, kiểm chéo). Không gửi gì.';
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

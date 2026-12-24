// Mục "Ảnh tổng kết lợi nhuận" trong trang Cài đặt (chỉ từ chính VPS): chọn tài khoản làm mốc, nhóm nhận ảnh, chu kỳ tổng kết,
// ngưỡng chạm mốc (% tài khoản hoặc số tiền trong X giờ), giao diện ảnh (ngôn ngữ, màu, phần hiện), chữ trên ảnh, challenge;
// Xem trước (không gửi) và Gửi ngay. Bố cục: cột trái là các nhóm cài đặt gập/mở được, cột phải (máy tính) là ảnh xem trước dính theo
// khi cuộn; điện thoại thì xếp dọc. Ô nào chỉ hiện khi Server có khóa đó trong cfg (lang, theme, show_pips, show_pct, max_rows).
// Mọi chữ hiện ra đều đi qua textContent (không innerHTML).
(function(){
  const HDR={'content-type':'application/json','x-ocean-setup':'1'};
  const $=id=>document.getElementById(id);
  // Hộp xác nhận có hiệu ứng (ui/fx.js); thiếu fx.js thì dùng window.confirm.
  const askFx=(m,o)=>window.oceanFx&&window.oceanFx.confirm?window.oceanFx.confirm(m,o):Promise.resolve(window.confirm(m));
  if(!$('pfBody'))return;
  const el=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e};
  const fx=(b,p)=>window.oceanFx&&window.oceanFx.busy?window.oceanFx.busy(b,p):p;
  const btn=(text,cls,fn)=>{const b=el('button','btn sm '+(cls||'ghost'),text);b.type='button';b.addEventListener('click',e=>fx(b,fn(e)));return b};
  const nfc=s=>typeof s==='string'&&s.normalize?s.normalize('NFC'):s;
  const EVERY=[[0,'Tắt'],[1,'Mỗi 1 giờ'],[2,'Mỗi 2 giờ'],[3,'Mỗi 3 giờ'],[4,'Mỗi 4 giờ'],[5,'Mỗi 5 giờ'],[6,'Mỗi 6 giờ (mặc định)'],[8,'Mỗi 8 giờ'],[12,'Mỗi 12 giờ'],[24,'Mỗi ngày']];
  const LANGS=[['en','English (mặc định)'],['vi','Tiếng Việt']];
  const THEME_NAME={ocean:'Ocean (xanh biển)',gold:'Gold (vàng kim)',dark:'Tối'};
  // Chữ trên ảnh có mặc định theo ngôn ngữ (Server trả defaults.en / defaults.vi): đổi ngôn ngữ thì ô nào còn đúng chữ mặc định cũ tự đổi theo.
  const TEXT_KEYS=[['title','pfTitle'],['badge','pfBadge'],['footer_lead','pfLead'],['footer_btn','pfBtn'],['disclaimer','pfDisc'],['caption','pfCaption']];
  const CAP_PH=['title','headline','symbol','side','count','trades_word','wins','pips','pips_word','total','pct','pct_line','date','time','challenge','site'];
  let data=null,loading=false,lastLoad=0,dirty=false,previewUrl=null;
  const open={acc:true,when:true,look:true,text:false,ch:false};

  function msg(kind,text){const m=$('pfMsg');m.textContent=text;m.className='msg sm'+(text?' '+kind:'')}
  const visible=()=>!$('setupView').hidden;
  function markDirty(){if(dirty)return;dirty=true;const d=$('pfDirty');if(d)d.hidden=false}

  async function api(method,path,body){
    const r=await fetch(path,method==='GET'?{cache:'no-store'}:{method,headers:HDR,body:JSON.stringify(body||{},(k,v)=>nfc(v))});
    const d=await r.json().catch(()=>({ok:false,error:'Máy chủ trả dữ liệu không đọc được.'}));
    if(!r.ok||d.ok===false)throw new Error(d.error||('Lỗi '+r.status));
    return d;
  }

  async function load(){
    if(loading)return;
    loading=true;
    if(!data)$('pfBody').replaceChildren(el('div','pf-skel fx-skel','Đang tải cài đặt ảnh tổng kết…'));
    // Khung chờ biến mất thì cài đặt mờ dần vào (ui/fx.js swap).
    try{data=await api('GET','/api/profit');lastLoad=Date.now();dirty=false;if(window.oceanFx)window.oceanFx.swap($('pfBody'),render);else render()}
    catch(e){msg('bad',e.message)}
    finally{loading=false}
  }

  const has=k=>!!(data&&data.cfg&&Object.prototype.hasOwnProperty.call(data.cfg,k));
  const field=(label,input,hint)=>{const w=el('label','pf-f');w.append(el('span','pf-l',label),input);if(hint)w.append(el('span','pf-h',hint));return w};
  const inp=(id,val,attrs)=>{const i=el('input');i.id=id;i.type='text';i.value=val==null?'':String(val);Object.assign(i,attrs||{});i.addEventListener('input',markDirty);return i};
  const chk=(id,val,label,sw)=>{const l=el('label','tg-inl'+(sw?' pf-sw':''));const i=el('input');i.id=id;i.type='checkbox';i.checked=!!val;i.addEventListener('change',()=>{markDirty();sync()});l.append(i,document.createTextNode(' '+label));return l};
  const sel=(id,opts,val)=>{const s=el('select');s.id=id;for(const [v,t] of opts){const o=el('option',null,t);o.value=String(v);if(String(v)===String(val))o.selected=true;s.append(o)}s.addEventListener('change',()=>{markDirty();sync()});return s};
  const fmtMoney=(v,cur)=>(v==null?'—':(Math.round(v*100)/100).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})+' '+(cur&&cur.toUpperCase()!=='USD'?cur:'$'));
  const when=t=>{if(!t)return 'chưa có';const d=new Date(t*1000);return d.toLocaleString('vi-VN')};

  // Một nhóm cài đặt gập/mở được; nhớ trạng thái mở khi vẽ lại.
  function sec(key,title,sub){
    const d=el('details','pf-sec');d.open=!!open[key];d.dataset.sec=key;
    const s=el('summary');s.append(el('span','pf-sec-t',title));if(sub)s.append(el('span','pf-sec-s',sub));
    d.append(s);d.addEventListener('toggle',()=>{open[key]=d.open});
    const body=el('div','pf-sec-b');d.append(body);return [d,body];
  }

  function sync(){
    const mode=$('pfGoalMode');if(!mode)return;
    $('pfGoalPctW').hidden=mode.value!=='pct';$('pfGoalAmtW').hidden=mode.value!=='amount';
    $('pfChW').hidden=!$('pfChOn').checked;
    const g=$('pfGoalRow');if(g)g.classList.toggle('pf-off',!$('pfGoalOn').checked);
  }

  // Chèn chỗ trống {…} vào vị trí con trỏ của ô chữ kèm ảnh.
  function insertAt(ta,text){
    const a=ta.selectionStart==null?ta.value.length:ta.selectionStart,b=ta.selectionEnd==null?a:ta.selectionEnd;
    ta.value=ta.value.slice(0,a)+text+ta.value.slice(b);ta.focus();try{ta.setSelectionRange(a+text.length,a+text.length)}catch{}
    markDirty();
  }

  function changeLang(){
    const L=$('pfLang');if(!L||!data.defaults)return;
    const from=data.defaults[L.dataset.prev||data.cfg.lang],to=data.defaults[L.value];L.dataset.prev=L.value;
    if(!from||!to)return;
    let n=0;for(const [k,id] of TEXT_KEYS){const i=$(id);if(i&&from[k]!==undefined&&to[k]!==undefined&&i.value===String(from[k])){i.value=String(to[k]);n++}}
    if(n)msg('ok','Đã đổi '+n+' ô chữ mặc định sang '+(L.value==='en'?'tiếng Anh':'tiếng Việt')+'. Bấm Lưu để dùng.');
  }

  function render(){
    const box=$('pfBody');box.textContent='';
    if(!data)return;
    const c=data.cfg;
    const lay=el('div','pf-layout'),form=el('div','pf-form'),side=el('aside','pf-side');
    lay.append(form,side);box.append(lay);

    // 1. Tài khoản mốc + nhóm nhận
    const acc=el('select');acc.id='pfLogin';acc.setAttribute('aria-label','Tài khoản làm mốc');
    const o0=el('option',null,data.accounts.length?'Chọn tài khoản…':'Chưa có tài khoản nào (EA chưa kết nối)');o0.value='';acc.append(o0);
    for(const a of data.accounts){
      const o=el('option',null,a.login+(a.server?' · '+a.server:'')+' · '+fmtMoney(a.balance,a.currency)+(a.deals?'':' · EA chưa báo lịch sử lệnh'));
      o.value=a.login;if(a.login===c.login)o.selected=true;acc.append(o);
    }
    acc.addEventListener('change',markDirty);
    const nOn=c.chats.length;
    let [s1,b1]=sec('acc','Tài khoản làm mốc và nhóm nhận ảnh',c.login?('#'+c.login+' · '+nOn+' nhóm'):'chưa chọn');form.append(s1);
    b1.append(field('Tài khoản làm mốc',acc,'Ảnh chỉ thống kê lệnh của tài khoản này.'));
    const cur=data.accounts.find(a=>a.login===c.login);
    if(cur&&!cur.deals)b1.append(el('div','tg-sum warn','Tài khoản '+cur.login+' chưa báo lệnh đã đóng nào. EA phải là MT5 0.9.0 / MT4 0.8.0 trở lên (biên dịch lại OceanRelay rồi gắn lại lên biểu đồ).'));
    // Mỗi nhóm/kênh một dòng: chọn nhận ảnh + cài riêng (thống kê mọi symbol hay theo symbol của nhóm; chỉ lệnh Indicator hay cả lệnh tay).
    const chats=el('div','pf-groups');chats.id='pfChats';
    if(!data.chats.length)chats.append(el('span','tg-sub','Chưa có nhóm Telegram nào. Thêm nhóm ở mục Telegram phía trên.'));
    for(const ch of data.chats){
      const r=el('div','pf-g');r.dataset.group=ch.id;
      const l=el('label','tg-inl pf-gname');const i=el('input');i.type='checkbox';i.value=ch.id;i.dataset.k='on';i.checked=c.chats.includes(ch.id);
      i.addEventListener('change',()=>{markDirty();r.classList.toggle('on',i.checked)});r.classList.toggle('on',i.checked);
      l.append(i,document.createTextNode(' '+ch.name+(ch.bot?'':' (chưa gán bot)')));
      const symText=(ch.syms&&ch.syms.length)?ch.syms.join(', '):'mọi symbol';
      const md=el('select');md.dataset.k='mode';md.setAttribute('aria-label','Thống kê của nhóm '+ch.name);
      for(const [v,t] of [['group','Theo symbol của nhóm ('+symText+')'],['all','Mọi symbol']]){const o=el('option',null,t);o.value=v;if(ch.opt.mode===v)o.selected=true;md.append(o)}
      md.addEventListener('change',markDirty);
      const el2=el('label','tg-inl');const e=el('input');e.type='checkbox';e.dataset.k='ea';e.checked=ch.opt.ea_only;e.title='Bật = chỉ tính lệnh EA vào theo tín hiệu Indicator. Tắt = tính cả lệnh vào tay.';e.addEventListener('change',markDirty);
      el2.append(e,document.createTextNode(' Chỉ lệnh Indicator'));
      const ctl=el('div','pf-gctl');ctl.append(md,el2);
      r.append(l,ctl,el('span','tg-sub pf-gfollow','Link theo dõi: '+(ch.follow||'không vẽ dải cuối')));chats.append(r);
    }
    b1.append(field('Nhóm nhận ảnh (cài riêng từng nhóm)',chats,'Mỗi nhóm nhận ảnh của riêng mình. "Chỉ lệnh Indicator" bật = chỉ tính lệnh EA vào theo tín hiệu; tắt = tính cả lệnh vào tay. Link theo dõi sửa ở mục Telegram phía trên.'));
    if(data.missing&&data.missing.length)b1.append(el('div','tg-sum warn','Có nhóm đã chọn nhưng chưa gán bot hoặc đã bị xóa: nhóm đó sẽ không nhận ảnh.'));

    // 2. Khi nào gửi
    let [s2,b2]=sec('when','Khi nào gửi',c.enabled?(c.every_h?'mỗi '+c.every_h+' giờ':'không định kỳ')+(c.goal_on?' · chạm mốc':''):'đang tắt');form.append(s2);
    b2.append(chk('pfEnabled',c.enabled,'Bật gửi ảnh tổng kết',true));
    const r2=el('div','pf-row');
    r2.append(field('Tổng kết định kỳ',sel('pfEvery',EVERY,c.every_h),data.next_period?'Kỳ tới: '+data.next_period.text+'. Kỳ không có lệnh nào đóng thì không gửi.':'Đang tắt gửi định kỳ.'));
    b2.append(r2,chk('pfSkipLoss',c.skip_loss,'Bỏ qua kỳ có tổng lỗ'),chk('pfGoalOn',c.goal_on,'Gửi ngay khi lãi đạt mốc'));
    const goal=el('div','pf-row');goal.id='pfGoalRow';
    goal.append(field('Trong X giờ gần nhất',inp('pfWindow',c.window_h,{inputMode:'numeric',maxLength:3}),'Mặc định 12 giờ.'),
      field('Ngưỡng theo',sel('pfGoalMode',[['pct','% tài khoản'],['amount','Số tiền (USD/USC)']],c.goal_mode)));
    const wp=field('Ngưỡng %',inp('pfGoalPct',String(c.goal_pct).replace('.',','),{inputMode:'decimal',maxLength:8}),'Mặc định 1% số dư.');wp.id='pfGoalPctW';
    const wa=field('Ngưỡng số tiền',inp('pfGoalAmt',c.goal_amount||'',{inputMode:'decimal',maxLength:12,placeholder:'ví dụ 500'}),'Theo tiền tệ của tài khoản: USD, hoặc USC với tài khoản cent.');wa.id='pfGoalAmtW';
    goal.append(wp,wa);b2.append(goal);
    for(const g of data.goals||[]){
      const pr=Math.max(0,Math.min(100,Math.round(g.progress||0)));
      const gb=el('div','pf-goal');gb.append(el('div','tg-sub',g.name+': lãi đã đóng tính tới giờ '+g.total_text+(g.threshold_text?' / mốc '+g.threshold_text+' ('+pr+'%)':' (chưa tính được ngưỡng: chưa biết số dư)')+' · '+g.count+' lệnh.'));
      if(g.threshold_text){const bar=el('div','pf-bar');const i=el('i');i.style.width=pr+'%';bar.append(i);gb.append(bar)}
      b2.append(gb);
    }

    // 3. Giao diện ảnh (khóa mới của Server: chỉ hiện ô nào Server có)
    const look=[];
    if(has('lang')){const s=sel('pfLang',LANGS,c.lang);s.dataset.prev=c.lang;s.addEventListener('change',changeLang);look.push(field('Ngôn ngữ chữ trên ảnh',s,'Chữ trên ảnh và chữ kèm ảnh. Ô chữ còn để mặc định sẽ tự đổi theo.'))}
    if(has('theme')){const T=(data.themes||['ocean','gold']).map(t=>Array.isArray(t)?t:[t,THEME_NAME[t]||t]);look.push(field('Màu ảnh',sel('pfTheme',T,c.theme)))}
    if(has('max_rows'))look.push(field('Số dòng lệnh trên ảnh',sel('pfRows',[1,2,3,4,5,6,7,8].map(n=>[n,n===8?'8 (mặc định)':String(n)]),c.max_rows||8),'Lệnh còn lại gộp thành một dòng.'));
    const shows=[];
    if(has('show_pips'))shows.push(chk('pfShowPips',c.show_pips,'Hiện số pip',true));
    if(has('show_pct'))shows.push(chk('pfShowPct',c.show_pct,'Hiện % tài khoản',true));
    if(look.length||shows.length){
      let [s3,b3]=sec('look','Giao diện ảnh',[has('lang')?(c.lang==='vi'?'Tiếng Việt':'English'):'',has('theme')?(THEME_NAME[c.theme]||c.theme):''].filter(Boolean).join(' · '));form.append(s3);
      if(look.length){const r=el('div','pf-row');r.append(...look);b3.append(r)}
      if(shows.length){const r=el('div','pf-chips');r.append(...shows);b3.append(r)}
    }

    // 4. Chữ trên ảnh
    let [s4,b4]=sec('text','Chữ trên ảnh và chữ kèm ảnh',c.title);form.append(s4);
    const t1=el('div','pf-row');
    t1.append(field('Dòng tiêu đề',inp('pfTitle',c.title,{maxLength:48})),field('Chữ trên huy hiệu',inp('pfBadge',c.badge,{maxLength:24}),'Hiện khi không có logo.'));
    b4.append(t1);
    const logo=el('input');logo.type='file';logo.accept='image/png,image/jpeg';logo.id='pfLogo';logo.setAttribute('aria-label','Logo');
    const logoRow=el('div','pf-logo');logoRow.append(logo);
    let logoData;
    logo.addEventListener('change',()=>{const f=logo.files&&logo.files[0];if(!f)return;if(f.size>300*1024){msg('bad','Logo tối đa 300 KB.');logo.value='';return}
      const r=new FileReader();r.onload=()=>{logoData=String(r.result);markDirty();msg('ok','Đã chọn logo, bấm Lưu để dùng.')};r.readAsDataURL(f)});
    if(c.logo){const im=el('img','pf-logo-img');im.src=c.logo;im.alt='Logo đang dùng';logoRow.prepend(im);logoRow.append(btn('Bỏ logo','ghost',()=>{logoData=null;markDirty();return save({logo:null})}))}
    b4.append(field('Logo (PNG/JPEG vuông, tối đa 300 KB)',logoRow));
    const t2=el('div','pf-row');
    t2.append(field('Dòng mời ở cuối ảnh',inp('pfLead',c.footer_lead,{maxLength:48})),field('Chữ trên nút',inp('pfBtn',c.footer_btn,{maxLength:20})));
    b4.append(t2,field('Dòng lưu ý',inp('pfDisc',c.disclaimer,{maxLength:90})),
      el('div','pf-h','Link theo dõi ở dải cuối ảnh sửa riêng từng nhóm/kênh: ô "Link theo dõi" trong mục Telegram phía trên (mặc định https://t.me/oceansignalgood).'));
    const cap=el('textarea');cap.id='pfCaption';cap.rows=4;cap.maxLength=1024;cap.value=c.caption;cap.addEventListener('input',markDirty);
    const phs=el('div','pf-ph');phs.append(el('span','pf-h','Bấm để chèn:'));
    for(const k of CAP_PH){const b=el('button','pf-tok','{'+k+'}');b.type='button';b.addEventListener('click',()=>insertAt(cap,'{'+k+'}'));phs.append(b)}
    b4.append(field('Chữ kèm ảnh',cap,'Có thể dùng <b>đậm</b>, <i>nghiêng</i>.'),phs);
    b4.append(field('Kích thước pip riêng',inp('pfPips',Object.entries(c.pips||{}).map(([k,v])=>k+'='+v).join(', '),{maxLength:300,placeholder:'ví dụ XAUUSD=0.1'}),'Để trống = tự đoán (vàng 0.1, JPY 0.01, forex 0.0001).'));

    // 5. Challenge
    let [s5,b5]=sec('ch','Dòng challenge',c.challenge.on?(c.challenge.name||'đang bật'):'đang tắt');form.append(s5);
    b5.append(chk('pfChOn',c.challenge.on,'Hiện dòng challenge (ví dụ "Challenge #02 · Day 3/5 · Challenge to date +35.8%")',true));
    const chw=el('div','pf-row');chw.id='pfChW';
    const st=inp('pfChStart',c.challenge.start,{type:'date'});st.type='date';
    chw.append(field('Tên',inp('pfChName',c.challenge.name,{maxLength:28})),field('Bắt đầu',st),field('Số ngày',inp('pfChDays',c.challenge.days,{inputMode:'numeric',maxLength:3})),
      field('Số dư lúc bắt đầu',inp('pfChBase',c.challenge.base==null?'':c.challenge.base,{inputMode:'decimal',maxLength:14}),'Để trống = lấy số dư hiện tại khi lưu.'));
    b5.append(chw);
    if(data.challenge_text)b5.append(el('div','tg-sub','Hiện tại: '+data.challenge_text));

    // 6. Thanh nút (dính đáy khi cuộn trong cột cài đặt)
    const acts=el('div','actions pf-bar-acts');
    const dirtyTag=el('span','pf-dirty','Có thay đổi chưa lưu');dirtyTag.id='pfDirty';dirtyTag.hidden=!dirty;
    acts.append(btn('Lưu','primary',()=>save(collect(logoData))),
      btn('Gửi ngay vào nhóm','ghost',async()=>{
        if(dirty&&!await askFx('Có thay đổi chưa lưu. Gửi theo cài đặt ĐÃ LƯU?',{ok:'Gửi bản đã lưu'}))return;
        if(!await askFx('Gửi ảnh tổng kết '+(c.every_h||24)+' giờ qua vào các nhóm đã chọn ngay bây giờ?',{ok:'Gửi ngay'}))return;
        msg('warn','Đang dựng ảnh và gửi…');
        try{const r=await api('POST','/api/profit/send',{kind:'period'});
          const lines=r.sent.map(it=>{const x=it.results[0]||{};return x.chat+': '+(x.ok?'đã gửi ('+it.count+' lệnh, '+it.total+')':'lỗi '+x.error)});
          if(r.skipped&&r.skipped.length)lines.push(r.skipped.join(', ')+': không có lệnh khớp cài đặt, không gửi');if(r.off&&r.off.length)lines.push(r.off.join(', ')+': nhóm tắt loại ảnh này, không gửi');
          msg(r.sent.every(it=>it.results.every(x=>x.ok))?'ok':'bad',lines.join(' · ')||'Không có nhóm nào để gửi.');load()}
        catch(e){msg('bad',e.message)}
      }),dirtyTag);
    form.append(acts);

    // Cột phải: ảnh xem trước
    side.append(el('div','pf-side-h','Xem trước'));
    const pv=el('div','pf-pv'+(previewUrl?' has':''));pv.id='pfPv';
    const ph=el('div','pf-pv-empty','Bấm "Xem trước ảnh" để xem ảnh sẽ gửi. Không gửi gì vào nhóm.');
    const img=el('img','pf-img');img.id='pfPreview';img.alt='Xem trước ảnh tổng kết';img.hidden=!previewUrl;if(previewUrl)img.src=previewUrl;
    img.addEventListener('error',()=>{if(!img.getAttribute('src'))return;img.hidden=true;pv.classList.remove('has','busy');msg('bad','Trình duyệt không hiển thị được ảnh xem trước. Thử tải lại trang (Ctrl+F5); nếu vẫn lỗi, xem nhật ký Server.')});
    img.addEventListener('load',()=>{pv.classList.remove('busy');pv.classList.add('has')});
    pv.append(ph,img,el('div','pf-pv-spin'));
    const pa=el('div','actions');pa.append(btn('Xem trước ảnh','ghost',()=>preview('period')),btn('Xem ảnh chạm mốc','ghost',()=>preview('goal')));
    side.append(pv,pa,el('div','pf-h','Ảnh xem trước dựng theo cài đặt đã lưu; có thay đổi chưa lưu thì Lưu trước rồi mới dựng ảnh.'));

    // 7. Nhật ký
    if(data.log&&data.log.length){
      side.append(el('div','pf-side-h','Đã gửi gần đây'));
      const ul=el('ul','checks pf-log');
      for(const it of data.log.slice(0,8)){const ok=it.results.filter(r=>r.ok).length;ul.append(el('li',ok===it.results.length?'ok':'bad',when(it.at)+' · '+(it.kind==='goal'?'chạm mốc':it.kind==='period'?'định kỳ':'gửi tay')+' · '+it.results.map(r=>r.chat+(r.ok?'':' (lỗi '+r.error+')')).join(', ')+' · '+it.count+' lệnh · '+it.total))}
      side.append(ul);
    }
    sync();
  }

  function collect(logoData){
    const v=id=>$(id)?$(id).value:'';
    const b={
      login:v('pfLogin')||null,
      chats:[...document.querySelectorAll('#pfChats input[data-k="on"]:checked')].map(i=>i.value),
      groups:Object.fromEntries([...document.querySelectorAll('#pfChats [data-group]')].map(r=>[r.dataset.group,{mode:r.querySelector('[data-k="mode"]').value,ea_only:r.querySelector('[data-k="ea"]').checked}])),
      enabled:$('pfEnabled').checked,every_h:Number(v('pfEvery')),skip_loss:$('pfSkipLoss').checked,
      goal_on:$('pfGoalOn').checked,window_h:v('pfWindow'),goal_mode:v('pfGoalMode'),goal_pct:v('pfGoalPct'),
      title:v('pfTitle'),badge:v('pfBadge'),footer_lead:v('pfLead'),footer_btn:v('pfBtn'),disclaimer:v('pfDisc'),
      caption:v('pfCaption'),pips:v('pfPips'),
      challenge:{on:$('pfChOn').checked,name:v('pfChName'),start:v('pfChStart'),days:v('pfChDays'),base:v('pfChBase')||null},
    };
    if(v('pfGoalMode')==='amount'||v('pfGoalAmt'))b.goal_amount=v('pfGoalAmt')||0;
    if($('pfLang'))b.lang=v('pfLang');
    if($('pfTheme'))b.theme=v('pfTheme');
    if($('pfRows'))b.max_rows=Number(v('pfRows'))||1;
    if($('pfShowPips'))b.show_pips=$('pfShowPips').checked;
    if($('pfShowPct'))b.show_pct=$('pfShowPct').checked;
    if(logoData!==undefined)b.logo=logoData;
    return b;
  }

  async function save(body,quiet){
    try{data=await api('PATCH','/api/profit',body);dirty=false;if(!quiet)msg('ok','Đã lưu.');render();return true}
    catch(e){msg('bad',e.message);return false}
  }

  // Ảnh trả về được đổi sang data: URL (CSP của trang chỉ cho ảnh 'self' và data:, không cho blob:).
  const toDataUrl=(buf,type)=>{const u=new Uint8Array(buf);let bin='';for(let i=0;i<u.length;i+=0x8000)bin+=String.fromCharCode.apply(null,u.subarray(i,i+0x8000));return 'data:'+(type||'image/png')+';base64,'+btoa(bin)};

  async function preview(kind){
    const saved=dirty?await save(collect(undefined),true):false;
    if(dirty)return;
    msg('warn','Đang dựng ảnh xem trước…');
    const pv=$('pfPv');if(pv)pv.classList.add('busy');
    try{
      // Xem trước cho nhóm đầu tiên đang chọn (mỗi nhóm có thể khác symbol / chỉ lệnh Indicator).
      const first=document.querySelector('#pfChats input[data-k="on"]:checked');
      const r=await fetch('/api/profit/preview?kind='+kind+(first?'&chat='+encodeURIComponent(first.value):''),{cache:'no-store'});
      if(!r.ok){const d=await r.json().catch(()=>({}));throw new Error(d.error||('Lỗi '+r.status))}
      if(!/^image\/png/i.test(r.headers.get('content-type')||''))throw new Error('Máy chủ không trả ảnh PNG.');
      const buf=await r.arrayBuffer();
      if(!buf.byteLength)throw new Error('Server trả ảnh rỗng. Xem nhật ký Server (C:\\ProgramData\\OceanRelay\\logs).');
      previewUrl=toDataUrl(buf,(r.headers.get('content-type')||'').split(';')[0]);
      // Ảnh mới: giữ ảnh cũ tới khi ảnh mới sẵn sàng rồi mờ vào; khung xem trước đổi chiều cao dần (ui/fx.js img).
      const img=$('pfPreview'),show=()=>{if(img)img.hidden=false;if(pv)pv.classList.add('has')};
      if(img&&previewUrl&&window.oceanFx&&window.oceanFx.img)window.oceanFx.img(img,previewUrl,{box:pv,apply:show});
      else{if(img&&previewUrl)img.src=previewUrl;if(img&&previewUrl)img.hidden=false;if(pv)pv.classList.add('has')}
      msg('ok',(saved?'Đã lưu. ':'')+(r.headers.get('x-ocean-demo')==='1'?'Chưa có lệnh nào đóng nên ảnh dùng số liệu mẫu. ':'')+'Ảnh xem trước theo cài đặt đã lưu (chưa gửi gì).');
    }catch(e){msg('bad',e.message);if(pv)pv.classList.remove('busy')}
  }

  const prev=window.onData;
  let shown=false;
  window.onData=(i,d)=>{
    if(typeof prev==='function')prev(i,d);
    const v=visible();
    if(v&&!shown)load();
    else if(v&&!dirty&&Date.now()-lastLoad>30000&&!$('pfCard').contains(document.activeElement))load();
    shown=v;
  };
  window.addEventListener('hashchange',()=>{setTimeout(()=>{const v=visible();if(v&&!shown)load();shown=v},0)});
  window.pfReload=load;
})();

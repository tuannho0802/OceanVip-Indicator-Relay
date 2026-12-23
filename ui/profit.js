// Mục "Ảnh tổng kết lợi nhuận" trong trang Cài đặt (chỉ từ chính VPS): chọn tài khoản làm mốc, nhóm nhận ảnh, chu kỳ tổng kết,
// ngưỡng chạm mốc (% tài khoản hoặc số tiền trong X giờ), symbol thống kê, chữ trên ảnh, challenge; Xem trước (không gửi) và Gửi ngay.
// Mọi chữ hiện ra đều đi qua textContent (không innerHTML).
(function(){
  const HDR={'content-type':'application/json','x-ocean-setup':'1'};
  const $=id=>document.getElementById(id);
  if(!$('pfBody'))return;
  const el=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e};
  const btn=(text,cls,fn)=>{const b=el('button','btn sm '+(cls||'ghost'),text);b.type='button';b.addEventListener('click',fn);return b};
  const nfc=s=>typeof s==='string'&&s.normalize?s.normalize('NFC'):s;
  const EVERY=[[0,'Tắt'],[1,'Mỗi 1 giờ'],[2,'Mỗi 2 giờ'],[3,'Mỗi 3 giờ'],[4,'Mỗi 4 giờ'],[5,'Mỗi 5 giờ'],[6,'Mỗi 6 giờ (mặc định)'],[8,'Mỗi 8 giờ'],[12,'Mỗi 12 giờ'],[24,'Mỗi ngày']];
  let data=null,loading=false,lastLoad=0,dirty=false,previewUrl=null;

  function msg(kind,text){const m=$('pfMsg');m.textContent=text;m.className='msg sm'+(text?' '+kind:'')}
  const visible=()=>!$('setupView').hidden;

  async function api(method,path,body){
    const r=await fetch(path,method==='GET'?{cache:'no-store'}:{method,headers:HDR,body:JSON.stringify(body||{},(k,v)=>nfc(v))});
    const d=await r.json().catch(()=>({ok:false,error:'Máy chủ trả dữ liệu không đọc được.'}));
    if(!r.ok||d.ok===false)throw new Error(d.error||('Lỗi '+r.status));
    return d;
  }

  async function load(){
    if(loading)return;
    loading=true;
    try{data=await api('GET','/api/profit');lastLoad=Date.now();dirty=false;render()}
    catch(e){msg('bad',e.message)}
    finally{loading=false}
  }

  const field=(label,input,hint)=>{const w=el('label','pf-f');w.append(el('span','pf-l',label),input);if(hint)w.append(el('span','pf-h',hint));return w};
  const inp=(id,val,attrs)=>{const i=el('input');i.id=id;i.type='text';i.value=val==null?'':String(val);Object.assign(i,attrs||{});i.addEventListener('input',()=>{dirty=true});return i};
  const chk=(id,val,label)=>{const l=el('label','tg-inl');const i=el('input');i.id=id;i.type='checkbox';i.checked=!!val;i.addEventListener('change',()=>{dirty=true;sync()});l.append(i,document.createTextNode(' '+label));return l};
  const sel=(id,opts,val)=>{const s=el('select');s.id=id;for(const [v,t] of opts){const o=el('option',null,t);o.value=String(v);if(String(v)===String(val))o.selected=true;s.append(o)}s.addEventListener('change',()=>{dirty=true;sync()});return s};
  const fmtMoney=(v,cur)=>(v==null?'—':(Math.round(v*100)/100).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})+' '+(cur&&cur.toUpperCase()!=='USD'?cur:'$'));
  const when=t=>{if(!t)return 'chưa có';const d=new Date(t*1000);return d.toLocaleString('vi-VN')};

  function sync(){
    const mode=$('pfGoalMode');if(!mode)return;
    $('pfGoalPctW').hidden=mode.value!=='pct';$('pfGoalAmtW').hidden=mode.value!=='amount';
    $('pfChW').hidden=!$('pfChOn').checked;
  }

  function render(){
    const box=$('pfBody');box.textContent='';
    if(!data)return;
    const c=data.cfg;
    // 1. Tài khoản mốc + nhóm nhận
    const acc=el('select');acc.id='pfLogin';acc.setAttribute('aria-label','Tài khoản làm mốc');
    const o0=el('option',null,data.accounts.length?'Chọn tài khoản…':'Chưa có tài khoản nào (EA chưa kết nối)');o0.value='';acc.append(o0);
    for(const a of data.accounts){
      const o=el('option',null,a.login+(a.server?' · '+a.server:'')+' · '+fmtMoney(a.balance,a.currency)+(a.deals?'':' · EA chưa báo lịch sử lệnh'));
      o.value=a.login;if(a.login===c.login)o.selected=true;acc.append(o);
    }
    acc.addEventListener('change',()=>{dirty=true});
    box.append(el('h3','tg-h','Tài khoản làm mốc và nhóm nhận ảnh'),field('Tài khoản làm mốc',acc,'Ảnh chỉ thống kê lệnh của tài khoản này.'));
    const cur=data.accounts.find(a=>a.login===c.login);
    if(cur&&!cur.deals)box.append(el('div','tg-sum warn','Tài khoản '+cur.login+' chưa báo lệnh đã đóng nào. EA phải là MT5 0.9.0 / MT4 0.8.0 trở lên (biên dịch lại OceanRelay rồi gắn lại lên biểu đồ).'));
    // Mỗi nhóm/kênh một dòng: chọn nhận ảnh + cài riêng (thống kê mọi symbol hay theo symbol của nhóm; chỉ lệnh Indicator hay cả lệnh tay).
    const chats=el('div','pf-groups');chats.id='pfChats';
    if(!data.chats.length)chats.append(el('span','tg-sub','Chưa có nhóm Telegram nào. Thêm nhóm ở mục Telegram phía trên.'));
    for(const ch of data.chats){
      const r=el('div','pf-g');r.dataset.group=ch.id;
      const l=el('label','tg-inl pf-gname');const i=el('input');i.type='checkbox';i.value=ch.id;i.dataset.k='on';i.checked=c.chats.includes(ch.id);i.addEventListener('change',()=>{dirty=true});
      l.append(i,document.createTextNode(' '+ch.name+(ch.bot?'':' (chưa gán bot)')));
      const symText=(ch.syms&&ch.syms.length)?ch.syms.join(', '):'mọi symbol';
      const md=el('select');md.dataset.k='mode';md.setAttribute('aria-label','Thống kê của nhóm '+ch.name);
      for(const [v,t] of [['group','Theo symbol của nhóm ('+symText+')'],['all','Mọi symbol']]){const o=el('option',null,t);o.value=v;if(ch.opt.mode===v)o.selected=true;md.append(o)}
      md.addEventListener('change',()=>{dirty=true});
      const el2=el('label','tg-inl');const e=el('input');e.type='checkbox';e.dataset.k='ea';e.checked=ch.opt.ea_only;e.title='Bật = chỉ tính lệnh EA vào theo tín hiệu Indicator. Tắt = tính cả lệnh vào tay.';e.addEventListener('change',()=>{dirty=true});
      el2.append(e,document.createTextNode(' Chỉ lệnh Indicator'));
      r.append(l,md,el2,el('span','tg-sub','Link theo dõi: '+(ch.follow||'không vẽ dải cuối')));chats.append(r);
    }
    box.append(field('Nhóm nhận ảnh (cài riêng từng nhóm)',chats,'Mỗi nhóm nhận ảnh của riêng mình. "Chỉ lệnh Indicator" bật = chỉ tính lệnh EA vào theo tín hiệu; tắt = tính cả lệnh vào tay.'));
    if(data.missing&&data.missing.length)box.append(el('div','tg-sum warn','Có nhóm đã chọn nhưng chưa gán bot hoặc đã bị xóa: nhóm đó sẽ không nhận ảnh.'));

    // 2. Khi nào gửi
    box.append(el('h3','tg-h','Khi nào gửi'));
    box.append(chk('pfEnabled',c.enabled,'Bật gửi ảnh tổng kết'));
    box.append(field('Tổng kết định kỳ',sel('pfEvery',EVERY,c.every_h),data.next_period?'Kỳ tới: '+data.next_period.text+'. Kỳ không có lệnh nào đóng thì không gửi.':'Đang tắt gửi định kỳ.'));
    box.append(chk('pfSkipLoss',c.skip_loss,'Bỏ qua kỳ có tổng lỗ'));
    box.append(chk('pfGoalOn',c.goal_on,'Gửi ngay khi lãi đạt mốc'));
    const goal=el('div','pf-row');
    goal.append(field('Trong X giờ gần nhất',inp('pfWindow',c.window_h,{inputMode:'numeric',maxLength:3}),'Mặc định 12 giờ.'),
      field('Ngưỡng theo',sel('pfGoalMode',[['pct','% tài khoản'],['amount','Số tiền (USD/USC)']],c.goal_mode)));
    const wp=field('Ngưỡng %',inp('pfGoalPct',String(c.goal_pct).replace('.',','),{inputMode:'decimal',maxLength:8}),'Mặc định 1% số dư.');wp.id='pfGoalPctW';
    const wa=field('Ngưỡng số tiền',inp('pfGoalAmt',c.goal_amount||'',{inputMode:'decimal',maxLength:12,placeholder:'ví dụ 500'}),'Theo tiền tệ của tài khoản: USD, hoặc USC với tài khoản cent.');wa.id='pfGoalAmtW';
    goal.append(wp,wa);box.append(goal);
    for(const g of data.goals||[]){
      box.append(el('div','tg-sub',g.name+': lãi đã đóng tính tới giờ '+g.total_text+(g.threshold_text?' / mốc '+g.threshold_text+' ('+Math.round(g.progress||0)+'%)':' (chưa tính được ngưỡng: chưa biết số dư)')+' · '+g.count+' lệnh.'));
    }

    // 3. Nội dung ảnh
    box.append(el('h3','tg-h','Nội dung ảnh'));
    box.append(field('Dòng tiêu đề',inp('pfTitle',c.title,{maxLength:48})));
    box.append(field('Chữ trên huy hiệu',inp('pfBadge',c.badge,{maxLength:24}),'Hiện khi không có logo.'));
    const logo=el('input');logo.type='file';logo.accept='image/png,image/jpeg';logo.id='pfLogo';logo.setAttribute('aria-label','Logo');
    const logoRow=el('div','pf-row');logoRow.append(logo);
    let logoData;
    logo.addEventListener('change',()=>{const f=logo.files&&logo.files[0];if(!f)return;if(f.size>300*1024){msg('bad','Logo tối đa 300 KB.');logo.value='';return}
      const r=new FileReader();r.onload=()=>{logoData=String(r.result);dirty=true;msg('ok','Đã chọn logo, bấm Lưu để dùng.')};r.readAsDataURL(f)});
    if(c.logo)logoRow.append(btn('Bỏ logo','ghost',()=>{logoData=null;dirty=true;save({logo:null})}));
    box.append(field('Logo (PNG/JPEG vuông, tối đa 300 KB)',logoRow));
    box.append(field('Dòng mời ở cuối ảnh',inp('pfLead',c.footer_lead,{maxLength:48})),
      el('div','pf-h','Link theo dõi ở dải cuối ảnh sửa riêng từng nhóm/kênh: ô "Link theo dõi" trong mục Telegram phía trên (mặc định https://t.me/oceansignalgood).'),
      field('Chữ trên nút',inp('pfBtn',c.footer_btn,{maxLength:20})),
      field('Dòng lưu ý',inp('pfDisc',c.disclaimer,{maxLength:90})));
    const cap=el('textarea');cap.id='pfCaption';cap.rows=4;cap.maxLength=1024;cap.value=c.caption;cap.addEventListener('input',()=>{dirty=true});
    box.append(field('Chữ kèm ảnh',cap,'Chỗ trống: {title} {headline} {symbol} {side} {count} {wins} {pips} {total} {pct} {pct_line} {date} {time} {challenge} {site}. Có thể dùng <b>đậm</b>, <i>nghiêng</i>.'));
    box.append(field('Kích thước pip riêng',inp('pfPips',Object.entries(c.pips||{}).map(([k,v])=>k+'='+v).join(', '),{maxLength:300,placeholder:'ví dụ XAUUSD=0.1'}),'Để trống = tự đoán (vàng 0.1, JPY 0.01, forex 0.0001).'));

    // 4. Challenge
    box.append(chk('pfChOn',c.challenge.on,'Hiện dòng challenge (ví dụ "Challenge #02 · Ngày 3/5 · Challenge tới giờ +35,8%")'));
    const chw=el('div','pf-row');chw.id='pfChW';
    const st=inp('pfChStart',c.challenge.start,{type:'date'});st.type='date';
    chw.append(field('Tên',inp('pfChName',c.challenge.name,{maxLength:28})),field('Bắt đầu',st),field('Số ngày',inp('pfChDays',c.challenge.days,{inputMode:'numeric',maxLength:3})),
      field('Số dư lúc bắt đầu',inp('pfChBase',c.challenge.base==null?'':c.challenge.base,{inputMode:'decimal',maxLength:14}),'Để trống = lấy số dư hiện tại khi lưu.'));
    box.append(chw);
    if(data.challenge_text)box.append(el('div','tg-sub','Hiện tại: '+data.challenge_text));

    // 5. Nút
    const acts=el('div','actions');
    acts.append(btn('Lưu','primary',()=>save(collect(logoData))),btn('Xem trước ảnh','ghost',()=>preview('period')),btn('Xem ảnh chạm mốc','ghost',()=>preview('goal')),
      btn('Gửi ngay vào nhóm','ghost',async()=>{
        if(dirty&&!window.confirm('Có thay đổi chưa lưu. Gửi theo cài đặt ĐÃ LƯU?'))return;
        if(!window.confirm('Gửi ảnh tổng kết '+(c.every_h||24)+' giờ qua vào các nhóm đã chọn ngay bây giờ?'))return;
        try{const r=await api('POST','/api/profit/send',{kind:'period'});
          const lines=r.sent.map(it=>{const x=it.results[0]||{};return x.chat+': '+(x.ok?'đã gửi ('+it.count+' lệnh, '+it.total+')':'lỗi '+x.error)});
          if(r.skipped&&r.skipped.length)lines.push(r.skipped.join(', ')+': không có lệnh khớp cài đặt, không gửi');
          msg(r.sent.every(it=>it.results.every(x=>x.ok))?'ok':'bad',lines.join(' · '));load()}
        catch(e){msg('bad',e.message)}
      }));
    box.append(acts);
    const img=el('img','pf-img');img.id='pfPreview';img.alt='Xem trước ảnh tổng kết';img.hidden=!previewUrl;if(previewUrl)img.src=previewUrl;box.append(img);

    // 6. Nhật ký
    if(data.log&&data.log.length){
      box.append(el('h3','tg-h','Đã gửi gần đây'));
      const ul=el('ul','checks');
      for(const it of data.log.slice(0,8)){const ok=it.results.filter(r=>r.ok).length;ul.append(el('li',ok===it.results.length?'ok':'bad',when(it.at)+' · '+(it.kind==='goal'?'chạm mốc':it.kind==='period'?'định kỳ':'gửi tay')+' · '+it.results.map(r=>r.chat+(r.ok?'':' (lỗi '+r.error+')')).join(', ')+' · '+it.count+' lệnh · '+it.total))}
      box.append(ul);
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
    if(logoData!==undefined)b.logo=logoData;
    return b;
  }

  async function save(body){
    try{data=await api('PATCH','/api/profit',body);dirty=false;msg('ok','Đã lưu.');render()}
    catch(e){msg('bad',e.message)}
  }

  async function preview(kind){
    msg('', '');
    try{
      // Xem trước cho nhóm đầu tiên đang chọn (mỗi nhóm có thể khác symbol / chỉ lệnh Indicator).
      const first=document.querySelector('#pfChats input[data-k="on"]:checked');
      const r=await fetch('/api/profit/preview?kind='+kind+(first?'&chat='+encodeURIComponent(first.value):''),{cache:'no-store'});
      if(!r.ok){const d=await r.json().catch(()=>({}));throw new Error(d.error||('Lỗi '+r.status))}
      const blob=await r.blob();
      if(previewUrl&&window.URL&&URL.revokeObjectURL)URL.revokeObjectURL(previewUrl);
      previewUrl=window.URL&&URL.createObjectURL?URL.createObjectURL(blob):null;
      const img=$('pfPreview');if(img&&previewUrl){img.src=previewUrl;img.hidden=false}
      msg('ok',(r.headers.get('x-ocean-demo')==='1'?'Chưa có lệnh nào đóng nên ảnh dùng số liệu mẫu. ':'')+'Ảnh xem trước theo cài đặt đã lưu (chưa gửi gì).');
    }catch(e){msg('bad',e.message)}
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

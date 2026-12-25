// Khung thẻ nhóm dùng chung cho mục Telegram (ui/telegram.js) và Zalo (ui/zalo.js) của trang Cài đặt (bản 0.2.2, round 9 "group-ui").
// Nhiều nhóm vẫn dễ nhìn: thanh tìm nhóm + lọc theo trạng thái và theo bot, mỗi nhóm thu gọn thành một dòng tóm tắt (bot, trạng thái,
// symbol, loại tin, ảnh chart...), mở một nhóm một lúc, bên trong chia thành các phần thu gọn được, nút "Sao chép cài đặt" sang nhóm khác.
// Phần mới của các mục khác thêm bằng window.oceanGroups.addSection({...}) (không phải sửa tệp này), xem chú thích ở addSection.
// Thiếu tệp này (trang cũ, test cũ) thì telegram.js/zalo.js tự vẽ kiểu phẳng như bản 0.2.1.
// Mọi chữ hiện ra đều đi qua textContent (không innerHTML). Chạy trên Chrome/Edge 109, Firefox 115.
(function(){
  const el=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e};
  const askFx=(m,o)=>window.oceanFx&&window.oceanFx.confirm?window.oceanFx.confirm(m,o):Promise.resolve(window.confirm(m));
  const PL={tg:'Telegram',zl:'Zalo'};
  const fold=s=>String(s==null?'':s).normalize?String(s==null?'':s).normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/đ/g,'d').replace(/Đ/g,'D').toLowerCase():String(s).toLowerCase();

  // ---------- Nhãn Beta ----------
  const BETA_TIP='Tính năng thử nghiệm (Beta): có thể còn thay đổi hoặc chưa ổn định. Nên thử trên nhóm test trước khi bật cho nhóm thật.';
  function beta(tip){const b=el('span','beta-badge','Beta');b.title=tip||BETA_TIP;b.setAttribute('aria-label','Beta: tính năng thử nghiệm');return b}
  // Tiêu đề mục, link điều hướng (index.html) gắn nhãn bằng thuộc tính data-beta: groups.css vẽ chữ Beta sau chữ (::after), chữ của phần tử không đổi.

  // ---------- Trạng thái mở/đóng (giữ khi danh sách vẽ lại và khi tải lại trang) ----------
  const KEY='ocean.groups.v1';
  let st;
  try{st=JSON.parse(localStorage.getItem(KEY)||'{}')}catch(e){st={}}
  if(!st||typeof st!=='object')st={};
  st.open=st.open||{};st.sec=st.sec||{};st.one=st.one!==false;
  const view={tg:{q:'',f:'all',bot:''},zl:{q:'',f:'all',bot:''}};
  const save=()=>{try{localStorage.setItem(KEY,JSON.stringify({open:st.open,sec:st.sec,one:st.one}))}catch(e){}};
  const isOpen=(p,id)=>!!st.open[p+':'+id];
  function setOpen(p,id,on){if(on)st.open[p+':'+id]=1;else delete st.open[p+':'+id];save()}

  // ---------- Phần thêm từ mục khác ----------
  // addSection({key, label, order, beta, platforms:['tg','zl'], render(group, ctx) → phần tử | null, summary(group) → chữ ngắn cạnh tên phần | '',
  //   chip(group) → chữ ngắn hiện trên dòng tóm tắt của nhóm khi thu gọn (để trống = không hiện),
  //   open: mở sẵn lần đầu, lazy: chỉ dựng nội dung khi người dùng mở phần}).
  // ctx = {platform, data (dữ liệu GET /api/tg hoặc /api/zl), name, patch(body, chữ báo xong) → Promise}.
  // Trùng key với phần có sẵn thì thay phần có sẵn (ví dụ msg-editor đăng key 'messages' để thay ô mẫu tin HTML).
  // Thứ tự có sẵn: basic 10 (luôn mở), filter 20, types 30, messages 40, chart 50, send 60 (để trống cho send-options), check 90.
  const extra=[];
  function addSection(s){
    if(!s||!s.key||typeof s.render!=='function')return;
    for(let i=extra.length-1;i>=0;i--)if(extra[i].key===s.key)extra.splice(i,1);
    extra.push(s);refresh();
  }
  // addCopyField({key, label, platforms, has(group) → bool, get(group) → body}): thêm một phần vào hộp "Sao chép cài đặt".
  const copyExtra=[];
  function addCopyField(f){if(f&&f.key&&typeof f.get==='function'){for(let i=copyExtra.length-1;i>=0;i--)if(copyExtra[i].key===f.key)copyExtra.splice(i,1);copyExtra.push(f)}}
  // Vẽ lại hai danh sách (không tải lại từ Server) khi có phần mới đăng ký sau lần vẽ đầu.
  function refresh(){for(const f of [window.tgRender,window.zlRender])if(typeof f==='function')try{f()}catch(e){}}

  // ---------- Sao chép cài đặt ----------
  // Phần có sẵn: chỉ những cài đặt dùng chung được (không chép tên, chat ID, bot, công tắc Nhận tín hiệu).
  const has=k=>g=>g&&k in g;
  const COPY=[
    {key:'reply_prev',label:'Trả lời tin cũ',platforms:['tg'],has:has('reply_prev'),get:g=>({reply_prev:!!g.reply_prev})},
    {key:'quote_prev',label:'Trích tin Entry',platforms:['zl'],has:has('quote_prev'),get:g=>({quote_prev:!!g.quote_prev})},
    {key:'need_entry',label:'Cần tin Entry làm mốc',has:has('need_entry'),get:g=>({need_entry:g.need_entry!==false})},
    {key:'card',label:'Nhận ảnh tổng kết',platforms:['zl'],has:has('card'),get:g=>({card:!!g.card})},
    {key:'syms',label:'Symbol gửi',has:()=>true,get:g=>({syms:g.syms_default||!Array.isArray(g.syms)?null:g.syms})},
    {key:'follow',label:'Link theo dõi',has:()=>true,get:g=>({follow:g.follow_default?null:(g.follow||'')})},
    {key:'skip',label:'Loại tin gửi vào nhóm',has:()=>true,get:g=>({skip:Array.isArray(g.skip)?g.skip:[]})},
    {key:'chart',label:'Ảnh chart và kiểu ảnh',beta:true,has:has('chart'),get:g=>({chart:!!g.chart,chart_style:g.chart_style&&typeof g.chart_style==='object'?g.chart_style:null})},
    // Trường của send-options (v0.2.2): chỉ hiện khi Server đã trả về các trường này.
    {key:'chart_send_mode',label:'Cách gửi ảnh chart',beta:true,has:has('chart_send_mode'),get:g=>({chart_send_mode:g.chart_send_mode})},
    {key:'auto_react',label:'Tự thả emoji',beta:true,platforms:['tg'],has:has('auto_react_enabled'),get:g=>{const b={auto_react_enabled:!!g.auto_react_enabled};if('auto_react_emojis' in g)b.auto_react_emojis=g.auto_react_emojis;return b}},
    {key:'tpl',label:'Mẫu tin',has:()=>true,get:(g,data)=>{const t={};const kinds=data&&data.fmt_meta&&data.fmt_meta.kinds||[];for(const k of kinds)t[k.key]=g.tpl&&typeof g.tpl[k.key]==='string'?g.tpl[k.key]:null;for(const k in g.tpl||{})t[k]=g.tpl[k];return {tpl:t}}}
  ];
  const copyFields=(p,g)=>COPY.concat(copyExtra).filter(f=>(!f.platforms||f.platforms.indexOf(p)>=0)&&(!f.has||f.has(g)));
  // Hộp chọn nhóm đích + phần cần chép. opts: {platform, group, groups, data, patch(id, body) → Promise<ok>, done()}.
  function copyBox(o){
    const p=o.platform,g=o.group;
    const box=el('div','gs-copy');box.dataset.gsCopy=g.id;
    box.append(el('div','tg-name','Sao chép cài đặt của "'+g.name+'" sang nhóm '+PL[p]+' khác'));
    const others=o.groups.filter(x=>x.id!==g.id);
    if(others.length===0){box.append(el('div','hint','Chưa có nhóm '+PL[p]+' nào khác để chép sang.'));return box}
    const tg=el('div','gs-copy-list');tg.setAttribute('role','group');tg.setAttribute('aria-label','Nhóm nhận cài đặt');
    const tBoxes=[];
    for(const x of others){const l=el('label','tg-inl tg-chip');const i=el('input');i.type='checkbox';i.value=x.id;i.dataset.copyTo=x.id;l.append(i,document.createTextNode(' '+x.name));tg.append(l);tBoxes.push(i)}
    const all=el('button','btn sm ghost','Chọn hết');all.type='button';all.addEventListener('click',()=>{const on=tBoxes.some(i=>!i.checked);for(const i of tBoxes)i.checked=on});
    box.append(el('div','hint','Chép sang:'),tg,all);
    const fl=el('div','gs-copy-list');fl.setAttribute('role','group');fl.setAttribute('aria-label','Phần cài đặt cần chép');
    const fBoxes=[];
    for(const f of copyFields(p,g)){const l=el('label','tg-inl tg-chip');const i=el('input');i.type='checkbox';i.checked=true;i.dataset.copyField=f.key;l.append(i,document.createTextNode(' '+f.label));if(f.beta)l.append(document.createTextNode(' '),beta());fl.append(l);fBoxes.push([i,f])}
    box.append(el('div','hint','Phần cần chép (tên, ID nhóm, bot và công tắc Nhận tín hiệu giữ nguyên):'),fl);
    const res=el('div','gs-copy-res');res.setAttribute('role','status');
    const go=el('button','btn sm primary','Sao chép');go.type='button';go.dataset.copyGo=g.id;
    const cancel=el('button','btn sm ghost','Hủy');cancel.type='button';cancel.addEventListener('click',()=>o.done(false));
    go.addEventListener('click',async()=>{
      const to=others.filter(x=>tBoxes.some(i=>i.checked&&i.value===x.id));
      const fs=fBoxes.filter(([i])=>i.checked).map(([,f])=>f);
      if(!to.length){res.className='gs-copy-res tg-sum warn';res.textContent='Chọn ít nhất một nhóm để chép sang.';return}
      if(!fs.length){res.className='gs-copy-res tg-sum warn';res.textContent='Chọn ít nhất một phần cài đặt.';return}
      if(!await askFx('Ghi đè '+fs.map(f=>f.label).join(', ')+' của '+to.length+' nhóm ('+to.map(x=>x.name).join(', ')+') bằng cài đặt của "'+g.name+'"?',{ok:'Sao chép'}))return;
      const body={};for(const f of fs)Object.assign(body,f.get(g,o.data));
      go.disabled=true;res.className='gs-copy-res hint';res.textContent='Đang chép…';
      const bad=[];
      for(const x of to){try{const ok=await o.patch(x.id,body);if(!ok)bad.push(x.name)}catch(e){bad.push(x.name+' ('+e.message+')')}}
      go.disabled=false;
      if(bad.length){res.className='gs-copy-res tg-sum bad';res.textContent='Chưa chép được: '+bad.join(', ')+'. Các nhóm khác đã chép xong.';return}
      o.done(true,'Đã chép '+fs.length+' phần cài đặt sang '+to.length+' nhóm.');
    });
    const bar=el('div','tg-top');bar.append(go,cancel);
    box.append(bar,res);
    return box;
  }

  // ---------- Thẻ một nhóm ----------
  // spec: {platform, group, dataKey ('chat' | 'zlGroup'), fxKey, name, sub, bot ({name} | null), state ({cls, text}), quick: [phần tử],
  //   bar: [phần tử], extra: [phần tử], sections: [{key, label, order, beta, render(), summary, lazy, open}], footer: [phần tử],
  //   ctx: {data, patch(body, chữ)}, copy: {groups, patch(id, body) → Promise<ok>, done(ok, chữ)} }
  const copyOpen={};
  function card(spec){
    const p=spec.platform,g=spec.group;
    const row=el('div','tg-row gs-card');row.dataset[spec.dataKey]=g.id;row.dataset.gsId=g.id;row.dataset.gsPlatform=p;if(spec.fxKey)row.dataset.fxKey=spec.fxKey;
    row.dataset.gsSearch=fold([spec.name,spec.sub,spec.bot?spec.bot.name:'chua gan bot'].join(' '));
    row.dataset.gsState=!g.bot?'nobot':g.enabled?'on':'off';row.dataset.gsBot=g.bot||'';
    const bodyId='gs-'+p+'-'+g.id;
    const open=isOpen(p,g.id);
    row.classList.toggle('gs-open',open);
    const head=el('div','gs-head');
    const tog=el('button','gs-tog');tog.type='button';tog.setAttribute('aria-expanded',open?'true':'false');tog.setAttribute('aria-controls',bodyId);tog.dataset.gsToggle=g.id;
    tog.title=open?'Thu gọn nhóm':'Mở cài đặt của nhóm';
    tog.append(el('span','gs-chev'),el('span','tg-name',spec.name),el('span','tg-sub',spec.sub));
    head.append(tog);
    head.append(el('span','gs-bot'+(spec.bot?'':' warn'),spec.bot?'Bot: '+spec.bot.name:'Chưa gán bot'));
    // Dòng tóm tắt: các phần có chữ tóm tắt (symbol, loại tin bỏ qua, ảnh chart...), để nhìn nhanh khi nhóm đang thu gọn.
    const secs=mergeSections(p,spec);
    const chips=el('span','gs-sum');
    for(const s of secs){const t=s.chip;if(t){const c=el('span','gs-chip',t);if(s.beta)c.classList.add('gs-chip-beta');chips.append(c)}}
    head.append(chips,el('span','tg-sp'));
    for(const q of spec.quick||[])if(q)head.append(q);
    head.append(el('span','tg-state '+spec.state.cls,spec.state.text));
    row.append(head);
    const body=el('div','gs-body');body.id=bodyId;body.hidden=!open;
    const bar=el('div','tg-top gs-bar');for(const b of spec.bar||[])if(b)bar.append(b);
    if(spec.copy){
      const cb=el('button','btn sm ghost','Sao chép cài đặt');cb.type='button';cb.dataset.gsCopyOpen=g.id;cb.title='Chép symbol, loại tin, ảnh chart, mẫu tin... của nhóm này sang nhóm khác';
      cb.addEventListener('click',()=>{copyOpen[p+':'+g.id]=!copyOpen[p+':'+g.id];if(!copyOpen[p+':'+g.id])delete copyOpen[p+':'+g.id];spec.copy.done(null)});
      bar.append(cb);
    }
    for(const b of spec.tail||[])if(b)bar.append(b);
    body.append(bar);
    if(spec.copy&&copyOpen[p+':'+g.id])body.append(copyBox({platform:p,group:g,groups:spec.copy.groups,data:spec.ctx&&spec.ctx.data,patch:spec.copy.patch,done:(ok,text)=>{delete copyOpen[p+':'+g.id];spec.copy.done(ok,text)}}));
    for(const x of spec.extra||[])if(x)body.append(x);
    for(const s of secs)body.append(sectionEl(p,g,s,spec));
    for(const x of spec.footer||[])if(x)body.append(x);
    row.append(body);
    tog.addEventListener('click',()=>toggle(p,g.id,row));
    return row;
  }
  const call=(f,g,ctx)=>{if(typeof f!=='function')return '';try{return f(g,ctx)||''}catch(e){return ''}};
  function mergeSections(p,spec){
    const map={};
    for(const s of spec.sections||[])if(s)map[s.key]=s;
    for(const s of extra){
      if(s.platforms&&s.platforms.indexOf(p)<0)continue;
      const ctx={platform:p,data:spec.ctx&&spec.ctx.data,name:spec.name,group:spec.group,patch:spec.ctx&&spec.ctx.patch};
      map[s.key]={key:s.key,label:s.label||s.key,order:s.order==null?(map[s.key]?map[s.key].order:70):s.order,beta:!!s.beta,lazy:!!s.lazy,open:!!s.open,
        summary:call(s.summary,spec.group,ctx),chip:call(s.chip,spec.group,ctx),render:()=>s.render(spec.group,ctx)};
    }
    return Object.keys(map).map(k=>map[k]).sort((a,b)=>(a.order||0)-(b.order||0));
  }
  function sectionEl(p,g,s,spec){
    const sk=p+':'+g.id+':'+s.key;
    const d=el('details','gs-sec');d.dataset.gsSec=s.key;
    const on=sk in st.sec?!!st.sec[sk]:!!s.open;
    d.open=on;
    const sum=el('summary','gs-sec-sum');sum.append(el('span','gs-sec-l',s.label));if(s.beta)sum.append(beta());
    const t=s.summary;if(t)sum.append(el('span','tg-sub gs-sec-t',t));
    d.append(sum);
    const inner=el('div','gs-sec-body');d.append(inner);
    let built=false;
    const build=()=>{if(built)return;built=true;let c=null;try{c=s.render()}catch(e){c=el('div','tg-sum bad','Không vẽ được phần này: '+e.message)}if(c)inner.append(c)};
    if(!s.lazy||on)build();
    d.addEventListener('toggle',()=>{st.sec[sk]=d.open?1:0;save();if(d.open)build()});
    return d;
  }
  function toggle(p,id,row){
    const on=!row.classList.contains('gs-open');
    const list=row.parentNode;
    // Mở một nhóm một lúc (mặc định): mở nhóm này thì thu các nhóm khác cùng mục lại.
    if(on&&st.one&&list)for(const r of list.querySelectorAll('.gs-card.gs-open'))if(r!==row)show(p,r,false);
    show(p,row,on);
    if(on)try{row.scrollIntoView({block:'nearest',behavior:'smooth'})}catch(e){}
  }
  function show(p,row,on){
    const id=row.dataset.gsId;
    row.classList.toggle('gs-open',on);
    const b=row.querySelector(':scope > .gs-body');if(b)b.hidden=!on;
    const t=row.querySelector(':scope > .gs-head > .gs-tog');if(t){t.setAttribute('aria-expanded',on?'true':'false');t.title=on?'Thu gọn nhóm':'Mở cài đặt của nhóm'}
    setOpen(p,id,on);
  }

  // ---------- Thanh tìm và lọc ----------
  // toolbar(platform, mount): dựng một lần, giữ nguyên khi danh sách vẽ lại (ô tìm không mất chữ đang gõ). update(list, groups, bots).
  const bars={};
  function toolbar(p,mount){
    if(bars[p]&&bars[p].root.isConnected)return bars[p];
    const v=view[p];
    const root=el('div','gs-tools');root.dataset.gsTools=p;
    const q=el('input','gs-q');q.type='search';q.placeholder='Tìm nhóm theo tên, ID hoặc bot';q.setAttribute('aria-label','Tìm nhóm '+PL[p]);q.spellcheck=false;q.autocomplete='off';q.value=v.q;
    const f=el('div','gs-filter');f.setAttribute('role','group');f.setAttribute('aria-label','Lọc nhóm theo trạng thái');
    const fb={};
    for(const [k,t] of [['all','Tất cả'],['on','Đang nhận'],['off','Tạm tắt'],['nobot','Chưa gán bot']]){const b=el('button','gs-f');b.type='button';b.dataset.gsFilter=k;b.append(el('span','',t),el('span','gs-n',''));b.addEventListener('click',()=>{v.f=k;apply(p)});f.append(b);fb[k]=b}
    const bs=el('select','gs-botsel');bs.setAttribute('aria-label','Lọc nhóm theo bot');bs.addEventListener('change',()=>{v.bot=bs.value;apply(p)});
    const one=el('label','tg-inl gs-one');const oi=el('input');oi.type='checkbox';oi.checked=st.one;oi.addEventListener('change',()=>{st.one=oi.checked;save()});one.title='Bật: mở một nhóm thì các nhóm khác tự thu gọn';one.append(oi,document.createTextNode(' Mở một nhóm một lúc'));
    const ex=el('button','btn sm ghost','Mở hết');ex.type='button';ex.dataset.gsAll='open';
    const co=el('button','btn sm ghost','Thu gọn hết');co.type='button';co.dataset.gsAll='close';
    const cards=()=>mount.querySelectorAll('.gs-card:not(.fx-ghost)');
    ex.addEventListener('click',()=>{for(const r of cards())if(!r.hidden)show(p,r,true)});
    co.addEventListener('click',()=>{for(const r of cards())show(p,r,false)});
    const cnt=el('span','hint gs-count');cnt.setAttribute('role','status');
    q.addEventListener('input',()=>{v.q=q.value;apply(p)});
    const r1=el('div','gs-row');r1.append(q,bs);
    const r2=el('div','gs-row');r2.append(f,el('span','tg-sp'),one,ex,co);
    root.append(r1,r2,cnt);
    mount.before(root);
    bars[p]={root,q,fb,bs,cnt,mount,update(groups,bots){
      const n={all:groups.length,on:0,off:0,nobot:0};
      for(const g of groups)n[!g.bot?'nobot':g.enabled?'on':'off']++;
      for(const k in fb)fb[k].querySelector('.gs-n').textContent=' '+n[k];
      const keep=v.bot;bs.replaceChildren();const a=el('option','','Mọi bot');a.value='';bs.append(a);
      for(const b of bots){const o=el('option','',b.name+' ('+groups.filter(g=>g.bot===b.id).length+' nhóm)');o.value=b.id;bs.append(o)}
      if(groups.some(g=>!g.bot)){const o=el('option','','Chưa gán bot');o.value='-';bs.append(o)}
      bs.value=keep;if(bs.value!==keep){v.bot='';bs.value=''}
      // Ít nhóm thì không cần thanh tìm: ẩn khi chỉ có 0 hoặc 1 nhóm.
      root.hidden=groups.length<2;
      apply(p);
    }};
    return bars[p];
  }
  function apply(p){
    const b=bars[p];if(!b)return;
    const v=view[p],q=fold(v.q.trim());
    let shown=0,total=0;
    for(const r of b.mount.querySelectorAll('.gs-card:not(.fx-ghost)')){
      total++;
      const ok=(!q||r.dataset.gsSearch.indexOf(q)>=0)&&(v.f==='all'||r.dataset.gsState===v.f)&&(!v.bot||(v.bot==='-'?r.dataset.gsBot==='':r.dataset.gsBot===v.bot));
      r.hidden=!ok;if(ok)shown++;
    }
    for(const k in b.fb)b.fb[k].classList.toggle('on',v.f===k);
    b.cnt.textContent=total&&shown<total?'Đang hiện '+shown+'/'+total+' nhóm':'';
    let e=b.mount.querySelector('.gs-none');
    if(total&&!shown){if(!e){e=el('div','tg-empty gs-none','Không có nhóm nào khớp. Xóa chữ tìm hoặc chọn "Tất cả".');b.mount.append(e)}}
    else if(e)e.remove();
  }

  // ---------- Danh sách "bot này đang dùng cho nhóm nào" ----------
  // pairs(platform, bot, groups): các chip tên nhóm của bot; bấm chip thì mở đúng nhóm đó.
  function pairs(p,bot,groups,mount){
    const mine=groups.filter(g=>g.bot===bot.id);
    const box=el('div','gs-pairs');box.dataset.gsPairs=bot.id;
    box.append(el('span','hint',mine.length?'Đang gửi cho:':'Chưa gán cho nhóm nào.'));
    for(const g of mine){const c=el('button','gs-chip gs-link'+(g.enabled?'':' off'),g.name);c.type='button';c.title='Mở cài đặt nhóm '+g.name;
      c.addEventListener('click',()=>{const v=view[p];v.q='';v.f='all';v.bot='';const b=bars[p];if(b){b.q.value='';b.bs.value=''}apply(p);
        const r=mount&&mount.querySelector('.gs-card[data-gs-id="'+g.id+'"]');if(r){if(!r.classList.contains('gs-open'))toggle(p,g.id,r);try{r.scrollIntoView({block:'start',behavior:'smooth'})}catch(e){}}});
      box.append(c)}
    return box;
  }

  window.oceanGroups={beta,BETA_TIP,addSection,addCopyField,card,toolbar,apply,pairs,copyFields,
    // Cho test và các mục khác: đọc/đặt trạng thái mở.
    isOpen,setOpen,state:()=>({open:Object.assign({},st.open),one:st.one})};
})();

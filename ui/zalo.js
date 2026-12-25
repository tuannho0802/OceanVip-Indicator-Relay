// Mục "5 · Zalo" trong trang Cài đặt: bot Zalo (token + tên), nhóm Zalo (ID nhóm + tên), gán bot, công tắc, Kiểm tra, Lấy ID nhóm, Gửi thử.
// Lưu trữ và mọi lời gọi Zalo nằm ở Server (/api/zl, zalo-routes.ts → ZaloStore). Token không bao giờ quay lại trình duyệt.
// Khác Telegram: Zalo chỉ có nhóm (không kênh/cộng đồng), không trả lời theo tin cũ (dùng dòng trích tin Entry), không kiểm tra được
// thành viên nhóm khi không gửi tin, tin tối đa 2000 ký tự và mỗi tin trừ vào hạn mức tin hàng tháng của bot.
// Hiệu ứng: danh sách đi qua oceanFx.swap (thẻ có data-fx-key), hộp xác nhận oceanFx.ask, nút chờ oceanFx.busy (ui/fx.js).
// Mọi chữ hiện ra đều đi qua textContent (không innerHTML).
(function(){
  const HDR={'content-type':'application/json','x-ocean-setup':'1'};
  const $=id=>document.getElementById(id);
  const el=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e};
  const fx=()=>window.oceanFx||null;
  const btn=(text,cls,fn)=>{const b=el('button','btn sm '+(cls||'ghost'),text);b.type='button';b.addEventListener('click',e=>{const r=fn(e);const f=fx();if(f&&f.busy)f.busy(b,r)});return b};
  const ago=s=>s<60?s+' giây':s<3600?Math.floor(s/60)+' phút':s<86400?Math.floor(s/3600)+' giờ':Math.floor(s/86400)+' ngày';
  const nfc=s=>typeof s==='string'&&s.normalize?s.normalize('NFC'):s;
  // Hộp xác nhận có hiệu ứng (oceanFx.ask); trình duyệt/test không có thì dùng window.confirm.
  const ask=(text,yes,opt)=>{const f=fx();if(f&&f.ask)return f.ask(text,yes,opt||{});if(window.confirm(text))return yes()};
  // Thay nội dung một khung: thẻ mới (data-fx-key) trượt vào, thẻ mất trượt ra (oceanFx.swap); không có thì thay thẳng.
  const swap=(box,nodes)=>{const f=fx();const put=()=>box.replaceChildren.apply(box,nodes);if(f&&f.swap)f.swap(box,put);else put()};
  let data=null,loading=false,busy=false,lastLoad=0;
  const editing={};
  const drafts={};
  // Trình soạn khối (ui/blocks.js, Beta): loại thông báo đang mở của từng nhóm.
  const obTab={};
  // Kết quả "Lấy ID nhóm" theo bot (không lưu Server; vẽ lại giữ nguyên tới khi bấm lại).
  const found={};

  function msg(kind,text){const m=$('zlMsg');m.textContent=text;m.className='msg sm'+(text?' '+kind:'')}
  const visible=()=>!$('setupView').hidden;

  async function api(method,path,body){
    const r=await fetch(path,method==='GET'?{cache:'no-store'}:{method,headers:HDR,body:JSON.stringify(body||{},(k,v)=>nfc(v))});
    const d=await r.json().catch(()=>({ok:false,error:'Máy chủ trả dữ liệu không đọc được.'}));
    if(!r.ok||d.ok===false)throw new Error(d.error||('Lỗi '+r.status));
    return d;
  }

  // Ô token chỉ tạo khi trang Cài đặt mở từ chính VPS (trang công khai không có ô mật khẩu nào).
  function tokenInput(){
    if($('zlBotToken'))return $('zlBotToken');
    const t=el('input');t.id='zlBotToken';t.type='password';t.maxLength=240;t.spellcheck=false;t.autocomplete='new-password';
    t.placeholder='Token Zalo gửi cho bạn (dạng 1234567890:AbC…)';t.setAttribute('aria-label','Token bot Zalo');
    $('zlBotTokenSlot').replaceWith(t);return t;
  }

  async function load(){
    if(loading)return;
    tokenInput();
    loading=true;
    try{data=await api('GET','/api/zl');lastLoad=Date.now();render()}
    catch(e){msg('bad','Không đọc được danh sách Zalo: '+e.message)}
    finally{loading=false}
  }

  async function act(fn,okText){
    if(busy)return null;
    busy=true;msg('warn','Đang xử lý…');
    try{const r=await fn();if(okText)msg('ok',okText);else msg('','');await load();return r}
    catch(e){msg('bad',e.message);return null}
    finally{busy=false}
  }

  function checkBlock(c){
    const box=el('div','zl-check');
    if(!c)return box;
    box.append(el('div','tg-sum '+c.level,(c.ok?'Đạt: ':c.level==='bad'?'Chưa đạt: ':'Chưa chắc: ')+c.summary));
    const ul=el('ul','tg-res');
    for(const it of c.items||[])ul.append(el('li',it.ok===true?'ok':it.ok===false?'bad':'warn',it.text));
    box.append(ul);
    const now=Math.floor(Date.now()/1000);
    if(c.at)box.append(el('div','hint','Kiểm tra lúc '+new Date(c.at*1000).toLocaleString('vi-VN')+(now-c.at>=0?' ('+ago(now-c.at)+' trước)':'')));
    return box;
  }

  function syncLine(){
    const s=data.sync||{mode:'local'};
    let t;
    if(s.mode==='local')t='Chưa kết nối Worker: cấu hình Zalo chỉ lưu trên VPS này. Khi kết nối Worker, cấu hình tự gửi lên để Worker gửi thay khi VPS mất kết nối.';
    else if(s.error)t='Chưa đồng bộ được với Worker: '+s.error+'. Thay đổi vẫn được lưu trên VPS và sẽ tự gửi lên ở lần liên lạc sau.';
    else if(s.dirty)t='Đang gửi thay đổi lên Worker…';
    else t='Đã đồng bộ với Worker'+(s.at?' ('+ago(Math.max(0,Math.floor(Date.now()/1000)-s.at))+' trước)':'')+'. Sửa ở đây hay ở trang Worker (tab Zalo) đều được.';
    $('zlSync').textContent=t;
  }

  function botOptions(sel,cur){
    sel.replaceChildren();
    const none=el('option','','— Chưa gán bot —');none.value='';sel.append(none);
    for(const b of data.bots){const o=el('option','',b.name+(b.account_name&&b.account_name!==b.name?' ('+b.account_name+')':''));o.value=b.id;if(b.id===cur)o.selected=true;sel.append(o)}
    if(!cur)none.selected=true;
  }

  // ---------- "Lấy ID nhóm": các chat bot vừa nhận (Server gọi getUpdates, không gửi tin) ----------
  function foundBlock(b){
    const f=found[b.id];
    const box=el('div','zl-found');box.dataset.found=b.id;
    if(!f)return box;
    if(f.error){box.append(el('div','tg-sum bad',f.error));return box}
    const list=f.chats||[];
    const groups=list.filter(c=>String(c.chat_type||'').toUpperCase()==='GROUP');
    if(list.length===0){
      box.append(el('div','tg-sum warn','Chưa thấy tin nào gửi cho bot. Vào nhóm Zalo, gõ @'+(b.account_name||b.name)+' id rồi bấm Lấy ID nhóm lại (Zalo chỉ báo cho bot những tin có @nhắc tên bot).'));
      return box;
    }
    box.append(el('div','hint',groups.length?'Bot vừa nhận tin từ '+groups.length+' nhóm. Bấm "Dùng ID này" rồi đặt tên nhóm và bấm Thêm nhóm.':'Bot chỉ mới nhận tin chat riêng (không phải nhóm). Gõ @tên bot trong nhóm rồi bấm lại.'));
    const ul=el('div','zl-found-list');
    for(const c of list){
      const isG=String(c.chat_type||'').toUpperCase()==='GROUP';
      const known=data.groups.find(g=>g.chat_id===c.chat_id);
      const r=el('div','zl-found-row');r.dataset.fxKey='zfound-'+c.chat_id;
      r.append(el('span','zl-pill '+(isG?'g':'p'),isG?'Nhóm':'Chat riêng'),el('span','tg-sub',c.chat_id),
        el('span','hint',(c.from_name?c.from_name+': ':'')+(c.text?'"'+String(c.text).slice(0,60)+'"':'')+(c.at?' · '+ago(Math.max(0,Math.floor(Date.now()/1000)-Math.floor(c.at>1e12?c.at/1000:c.at)))+' trước':'')),el('span','tg-sp'));
      if(known)r.append(el('span','tg-state ok','Đã có: '+known.name));
      else if(isG)r.append(btn('Dùng ID này','primary',()=>{
        $('zlGroupId').value=c.chat_id;$('zlGroupBot').value=b.id;
        const n=$('zlGroupName');n.focus();try{n.scrollIntoView({block:'center',behavior:'smooth'})}catch(e){}
        msg('ok','Đã điền ID nhóm '+c.chat_id+'. Đặt tên nhóm rồi bấm Thêm nhóm.');
      }));
      ul.append(r);
    }
    box.append(ul);
    return box;
  }

  function botRow(b){
    const row=el('div','tg-row');row.dataset.zlBot=b.id;row.dataset.fxKey='zbot-'+b.id;
    const top=el('div','tg-top');
    top.append(el('span','tg-name',b.name),el('span','tg-sub',(b.account_name?b.account_name+' · ':'')+b.token_hint),el('span','hint',b.groups+' nhóm'));
    if(b.can_join_groups===false)top.append(el('span','tg-state warn','Chưa cho vào nhóm'));
    else if(b.can_join_groups===true)top.append(el('span','tg-state ok','Được vào nhóm'));
    top.append(el('span','tg-sp'));
    const acts=el('span','zl-acts');top.append(acts);
    acts.append(btn('Kiểm tra','ghost',()=>act(()=>api('POST','/api/zl/bots/'+b.id+'/check'))));
    acts.append(btn('Lấy ID nhóm','primary',async()=>{
      if(busy)return;
      busy=true;msg('warn','Đang hỏi Zalo các tin bot vừa nhận…');
      try{const r=await api('POST','/api/zl/bots/'+b.id+'/discover');found[b.id]={chats:r.chats||[]};msg('','')}
      catch(e){found[b.id]={error:e.message};msg('','')}
      finally{busy=false}
      render();
    }));
    acts.append(btn('Sửa','ghost',()=>{editing['b'+b.id]=!editing['b'+b.id];if(!editing['b'+b.id])delete editing['b'+b.id];render()}));
    acts.append(btn('Xóa','ghost danger',()=>ask('Xóa bot Zalo "'+b.name+'"? '+(b.groups>0?b.groups+' nhóm đang dùng bot này sẽ về "chưa gán bot" và ngừng nhận tín hiệu.':'Token sẽ bị xóa khỏi máy này.'),
      ()=>act(()=>api('DELETE','/api/zl/bots/'+b.id),'Đã xóa bot Zalo.'),{ok:'Xóa',danger:true})));
    row.append(top);
    // Bot này đang gửi cho nhóm nào (bấm tên nhóm để mở nhóm đó).
    if(window.oceanGroups)row.append(window.oceanGroups.pairs('zl',b,data.groups,$('zlGroups')));
    if(editing['b'+b.id]){
      const f=el('div','tg-edit');
      const n=el('input');n.type='text';n.value=b.name;n.maxLength=60;n.setAttribute('aria-label','Tên bot Zalo');
      const t=el('input');t.type='password';t.placeholder='Token mới (để trống = giữ token cũ)';t.autocomplete='new-password';t.setAttribute('aria-label','Token mới');
      f.append(n,t,btn('Lưu','primary',async()=>{
        const body={name:n.value};if(t.value.trim())body.token=t.value.trim();
        if(await act(()=>api('PATCH','/api/zl/bots/'+b.id,body),'Đã lưu bot Zalo.')){delete editing['b'+b.id];render()}
      }),btn('Hủy','ghost',()=>{delete editing['b'+b.id];render()}));
      row.append(f);
    }
    row.append(checkBlock(b.check),foundBlock(b));
    return row;
  }

  // Chữ báo/tóm tắt của khối send-options (trường chart_send_mode, auto_react_enabled; vắng = bản chưa có send-options).
  const sendSaved=b=>'chart_send_mode' in b?(b.chart_send_mode==='with_entry'?'Đã lưu: ảnh chart gửi chung với tin Entry.':'Đã lưu: ảnh chart gửi riêng sau tin Entry.'):'auto_react_enabled' in b?(b.auto_react_enabled?'Đã bật tự thả emoji cho nhóm.':'Đã tắt tự thả emoji cho nhóm.'):'Đã lưu.';
  const sendSum=(x,tg)=>(x.chart_send_mode==='with_entry'?'Ảnh gửi chung tin Entry':'Ảnh gửi riêng')+(tg?' · '+(x.auto_react_enabled?'tự thả emoji':'không thả emoji'):'');
  const botOf=id=>{const b=id&&data.bots.find(x=>x.id===id);return b?{name:b.name}:null};
  function groupRow(g){
    const G=window.oceanGroups;
    const state={cls:!g.bot?'warn':g.enabled?'ok':'off',text:!g.bot?'Chưa gán bot':g.enabled?'Đang nhận tín hiệu':'Tạm tắt'};
    const sel=el('select');sel.setAttribute('aria-label','Bot của nhóm '+g.name);botOptions(sel,g.bot);
    sel.addEventListener('change',()=>act(()=>api('PATCH','/api/zl/groups/'+g.id,{bot:sel.value||null}),sel.value?'Đã gán bot cho nhóm. Bấm Gửi thử để chắc bot đã ở trong nhóm.':'Đã bỏ gán bot: nhóm này ngừng nhận tín hiệu.'));
    const tog=(label,key,title)=>{const l=el('label','tg-inl');const i=el('input');i.type='checkbox';i.checked=!!g[key];i.dataset.k=key;i.title=title;l.title=title;
      i.addEventListener('change',()=>{const b={};b[key]=i.checked;act(()=>api('PATCH','/api/zl/groups/'+g.id,b))});l.append(i,document.createTextNode(' '+label));return l};
    const tEn=tog('Nhận tín hiệu','enabled','Tắt = tạm không gửi tín hiệu vào nhóm này');
    const tQu=tog('Trích tin Entry','quote_prev','Zalo không trả lời được vào tin cũ: bật thì tin 30%, TP, SL mở đầu bằng một dòng nhắc lại lệnh Entry (ví dụ ↪ BUY XAUUSD · M15 · Entry 4088.7)');
    const tNe=tog('Cần tin Entry làm mốc','need_entry','Bật = tin 30%, TP, SL chỉ gửi khi nhóm đã nhận tin Entry của chính lệnh đó');
    const tCa=tog('Nhận ảnh tổng kết','card','Nhận ảnh tổng kết lợi nhuận (cài ở mục Ảnh tổng kết lợi nhuận)');
    const ck=btn('Kiểm tra','ghost',()=>act(()=>api('POST','/api/zl/groups/'+g.id+'/check')));
    const ts=btn('Gửi thử','primary',()=>ask('Gửi một tin thử vào nhóm "'+g.name+'"? Tin này tính vào hạn mức tin hàng tháng của bot Zalo.',()=>act(()=>api('POST','/api/zl/groups/'+g.id+'/test'),'Đã gửi tin thử. Mở nhóm Zalo xem đã có tin chưa.'),{ok:'Gửi thử'}));
    if(!g.bot){ck.disabled=true;ck.title='Gán bot trước';ts.disabled=true;ts.title='Gán bot trước'}
    const nTpl=Object.keys(g.tpl||{}).length;
    const tplBtn=btn('Mẫu tin'+(nTpl?' ('+nTpl+')':''),'ghost',()=>{editing['t'+g.id]=!editing['t'+g.id];if(!editing['t'+g.id])delete editing['t'+g.id];render()});
    const editBtn=btn('Sửa','ghost',()=>{editing['c'+g.id]=!editing['c'+g.id];if(!editing['c'+g.id])delete editing['c'+g.id];render()});
    const delBtn=btn('Xóa','ghost danger',()=>ask('Xóa nhóm Zalo "'+g.name+'" khỏi danh sách? Bot vẫn ở trong nhóm trên Zalo, chỉ là không gửi tín hiệu vào đó nữa.',()=>act(()=>api('DELETE','/api/zl/groups/'+g.id),'Đã xóa nhóm khỏi danh sách.'),{ok:'Xóa',danger:true}));
    let editForm=null;
    if(editing['c'+g.id]){
      const f=el('div','tg-edit');
      const n=el('input');n.type='text';n.value=g.name;n.maxLength=60;n.setAttribute('aria-label','Tên nhóm Zalo');
      const id=el('input');id.type='text';id.value=g.chat_id;id.maxLength=64;id.setAttribute('aria-label','ID nhóm Zalo');
      f.append(n,id,btn('Lưu','primary',async()=>{if(await act(()=>api('PATCH','/api/zl/groups/'+g.id,{name:n.value,chat_id:id.value}),'Đã lưu nhóm.')){delete editing['c'+g.id];render()}}),btn('Hủy','ghost',()=>{delete editing['c'+g.id];render()}));
      editForm=f;
    }
    const sl=Array.isArray(g.syms)?g.syms:['XAUUSD'];
    const syr=el('div','tg-top tg-syms');syr.dataset.syms=g.id;
    const syi=el('input');syi.type='text';syi.maxLength=400;syi.spellcheck=false;syi.value=sl.join(', ');syi.placeholder='Để trống = mọi symbol';
    syi.setAttribute('aria-label','Symbol gửi Zalo của nhóm '+g.name);syi.dataset.k='syms';syi.title='Cách nhau bằng dấu phẩy, ví dụ XAUUSD,USDJPY,EURUSD. Để trống = gửi mọi symbol.';
    const saveSyms=()=>act(()=>api('PATCH','/api/zl/groups/'+g.id,{syms:syi.value}),syi.value.trim()?'Đã lưu symbol gửi Zalo của nhóm.':'Đã lưu: nhóm nhận mọi symbol.');
    syi.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();saveSyms()}});
    syr.append(el('span','tg-name tg-fl','Symbol gửi Zalo'),syi,btn('Lưu symbol','primary',saveSyms),el('span','tg-sub','Đang gửi: '+(sl.length?sl.join(', '):'mọi symbol')+(g.syms_default?' (mặc định)':'')));
    const fr=el('div','tg-top tg-syms');fr.dataset.follow=g.id;
    const fi=el('input');fi.type='text';fi.maxLength=120;fi.spellcheck=false;fi.value=g.follow||'';fi.placeholder='Để trống = không vẽ dải cuối ảnh';
    fi.setAttribute('aria-label','Link theo dõi của nhóm Zalo '+g.name);fi.dataset.k='follow';fi.title='Ví dụ https://t.me/oceansignalgood, @oceansignalgood hoặc trang web. Hiện ở dải cuối ảnh tổng kết lợi nhuận gửi vào nhóm này.';
    const saveFollow=()=>act(()=>api('PATCH','/api/zl/groups/'+g.id,{follow:fi.value}),fi.value.trim()?'Đã lưu link theo dõi của nhóm.':'Đã lưu: ảnh gửi vào nhóm này không có dải link theo dõi.');
    fi.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();saveFollow()}});
    fr.append(el('span','tg-name tg-fl','Link theo dõi'),fi,btn('Lưu link','primary',saveFollow),el('span','tg-sub',g.follow_default?'(mặc định)':'ở dải cuối ảnh tổng kết'));
    // Bỏ qua từng loại tin (msg-skip): khối dùng chung với nhóm Telegram (ui/telegram.js → window.oceanSkip). Entry khóa bật.
    const skip=window.oceanSkip?window.oceanSkip.block(g,list=>act(()=>api('PATCH','/api/zl/groups/'+g.id,{skip:list}),list.length?'Đã lưu: nhóm bỏ qua '+list.length+' loại tin.':'Đã lưu: nhóm nhận mọi loại tin.'),'Zalo '+g.name):null;
    // Ảnh chart vị thế kèm tin Entry (chart-capture, ui/chart.js). Ảnh Zalo tính vào hạn mức tin của bot.
    const chart=window.oceanChart?window.oceanChart.row(g,b=>act(()=>api('PATCH','/api/zl/groups/'+g.id,b),'chart_style' in b?(b.chart_style===null?'Đã đưa kiểu ảnh chart của nhóm về mặc định.':'Đã lưu kiểu ảnh chart của nhóm.'):b.chart?'Đã bật: tin Entry gửi vào nhóm Zalo này sẽ kèm ảnh chart (mỗi ảnh tính vào hạn mức tin của bot).':'Đã tắt ảnh chart của nhóm này.')):null;
    // Cách gửi ảnh chart + tự thả emoji (send-options 0.2.2 Beta, ui/send-opts.js): có tệp đó thì thêm khối, không thì bỏ qua.
    const send=window.oceanSendOpts?window.oceanSendOpts.block(g,b=>act(()=>api('PATCH','/api/zl/groups/'+g.id,b),sendSaved(b)),{channel:'zl',name:g.name}):null;
    const noBot=g.bot?null:el('div','tg-sum warn','Chưa gán bot: nhóm này chưa nhận tín hiệu. Chọn bot ở ô bên trái.');
    if(!G){
      // Không có ui/groups.js: vẽ phẳng như bản 0.2.1.
      const row=el('div','tg-row');row.dataset.zlGroup=g.id;row.dataset.fxKey='zchat-'+g.id;
      const top=el('div','tg-top');
      top.append(el('span','tg-name',g.name),el('span','tg-sub',g.chat_id),el('span','tg-sp'),el('span','tg-state '+state.cls,state.text));
      row.append(top);
      const ctl=el('div','tg-top');ctl.append(sel,tEn,tQu,tNe,tCa);row.append(ctl);
      const bar=el('div','tg-top zl-bar');bar.append(el('span','tg-sp'),ck,ts,tplBtn,editBtn,delBtn);row.append(bar);
      if(editForm)row.append(editForm);
      if(editing['t'+g.id])row.append(tplEditor(g));
      row.append(syr,fr);
      if(skip)row.append(skip);
      if(chart)row.append(chart);
      if(send)row.append(send);
      if(noBot)row.append(noBot);
      row.append(checkBlock(g.check));
      return row;
    }
    const skipList=Array.isArray(g.skip)?g.skip:[];
    const tEnQ=el('span','gs-quick');tEnQ.append(tEn);
    return G.card({platform:'zl',group:g,dataKey:'zlGroup',fxKey:'zchat-'+g.id,name:g.name,sub:g.chat_id,bot:botOf(g.bot),state,
      quick:[tEnQ],bar:[sel,tQu,tNe,tCa,el('span','tg-sp'),ck,ts],tail:[editBtn,delBtn],extra:[editForm],
      ctx:{data,patch:(b,t)=>act(()=>api('PATCH','/api/zl/groups/'+g.id,b),t)},
      copy:{groups:data.groups,patch:(id,b)=>api('PATCH','/api/zl/groups/'+id,b).then(()=>true),done:(ok,t)=>{if(ok){msg('ok',t);load()}else if(ok===false)load();else render()}},
      sections:[
        {key:'filter',label:'Symbol và link theo dõi',order:20,summary:'Đang gửi: '+(sl.length?sl.join(', '):'mọi symbol'),chip:sl.length?sl.join(', '):'Mọi symbol',render:()=>{const d=el('div','tg-fields');d.append(syr,fr);return d}},
        skip?{key:'types',label:'Loại tin gửi vào nhóm',order:30,summary:skipList.length?'Bỏ '+skipList.length+' loại tin':'Gửi mọi loại tin',chip:skipList.length?'Bỏ '+skipList.length+' loại tin':'',render:()=>skip}:null,
        {key:'messages',label:'Mẫu tin',order:40,lazy:true,summary:nTpl?nTpl+' mẫu riêng':'Định dạng mặc định',chip:nTpl?nTpl+' mẫu riêng':'',render:()=>tplEditor(g)},
        chart?{key:'chart',label:'Ảnh chart vị thế',order:50,beta:true,summary:g.chart?'Đang bật (mỗi ảnh tính vào hạn mức tin)':'Đang tắt',chip:g.chart?'Ảnh chart':'',render:()=>chart}:null,
        send?{key:'send',label:'Cách gửi ảnh chart',order:60,beta:true,summary:sendSum(g,false),render:()=>send}:null],
      footer:[noBot,checkBlock(g.check)]});
  }

  // ---------- Mẫu tin (cùng chỗ trống và từ khóa với Telegram, xem trước dạng Zalo) ----------
  function previewInto(slot,body){
    slot.replaceChildren(el('div','hint fx-skel','Đang dựng bản xem trước…'));
    api('POST','/api/zl/preview',body).then(r=>{
      const KL={};for(const k of data.fmt_meta.kinds)KL[k.key]=k.label;
      const max=r.max||data.text_max||2000;
      const head=el('div','hint',(r.kind?'Nhận là: '+KL[r.kind]:'Không khớp từ khóa nào')+' · '+(r.used==='template'?'dùng mẫu này':'định dạng mặc định')+' · '+r.length+'/'+max+' ký tự');
      const box=el('div','tg-prev zl-prev');
      if(Array.isArray(r.runs))for(const x of r.runs)box.append(el('span',(x.st||[]).map(c=>'st-'+c).join(' '),x.text));
      else box.textContent=r.text||'';
      slot.replaceChildren(head,box);
      for(const w of r.warn||[])slot.append(el('div','tg-sum warn',w));
    }).catch(e=>slot.replaceChildren(el('div','tg-sum bad',e.message)));
  }
  function tplEditor(g){
    const meta=data.fmt_meta;
    const box=el('div','tg-tpl');
    const OB=window.oceanBlocks;
    box.append(el('div','hint',OB?'Mỗi loại thông báo một mẫu riêng cho nhóm Zalo này. Chưa sửa = định dạng mặc định (giống Telegram). Soạn bằng khối, không cần gõ thẻ HTML: Zalo hiện được in đậm (B), nghiêng (I), gạch chân (U), gạch ngang (S). Tối đa '+(data.text_max||2000)+' ký tự một tin.':'Mỗi loại thông báo một mẫu riêng cho nhóm Zalo này. Chưa sửa = định dạng mặc định (giống Telegram). Zalo hiện được in đậm <b>…</b>, nghiêng <i>…</i>, gạch chân <u>…</u>, gạch ngang <s>…</s>; <code>…</code> hiện như chữ thường. Tối đa '+(data.text_max||2000)+' ký tự một tin.'));
    if(OB)box.append(obGallery(g));
    let lastTa=null;
    const chips=el('div','tg-toks');chips.append(el('span','hint','Bấm để chèn vào mẫu đang sửa:'));if(OB)chips.hidden=true;
    for(const p of meta.placeholders){const b=el('button','tg-tok','{'+p.key+'}');b.type='button';b.title=p.text;
      b.addEventListener('click',()=>{const ta=lastTa||box.querySelector('textarea');if(!ta)return;const a=ta.selectionStart==null?ta.value.length:ta.selectionStart,e=ta.selectionEnd==null?a:ta.selectionEnd,t='{'+p.key+'}';
        ta.value=ta.value.slice(0,a)+t+ta.value.slice(e);ta.focus();try{ta.setSelectionRange(a+t.length,a+t.length)}catch(x){}ta.dispatchEvent(new Event('input'))});chips.append(b)}
    box.append(chips);
    for(const k of meta.kinds){
      const own=g.tpl&&typeof g.tpl[k.key]==='string';
      const dk=g.id+'|'+k.key;
      const blk=el('div','tg-kind');blk.dataset.kind=k.key;
      const top=el('div','tg-top');
      top.append(el('span','tg-name',k.label),el('span','tg-badge '+(own?'own':'def'),own?'Mẫu riêng':'Mặc định'),el('span','tg-sp'));
      const ta=el('textarea','tg-ta');ta.rows=6;ta.maxLength=meta.template_max;ta.spellcheck=false;ta.setAttribute('aria-label','Mẫu '+k.label+' của nhóm Zalo '+g.name);
      ta.value=drafts[dk]!==undefined?drafts[dk]:(own?g.tpl[k.key]:k.default_template);
      const cnt=el('span','tg-cnt',ta.value.length+'/'+meta.template_max);
      ta.addEventListener('input',()=>{drafts[dk]=ta.value;cnt.textContent=ta.value.length+'/'+meta.template_max});ta.addEventListener('focus',()=>{lastTa=ta});
      const slot=el('div','tg-prev-slot');
      top.append(btn('Xem trước','ghost',()=>previewInto(slot,{kind:k.key,template:ta.value})));
      top.append(btn('Lưu','primary',async()=>{const b={};b[k.key]=ta.value;if(await act(()=>api('PATCH','/api/zl/groups/'+g.id,{tpl:b}),'Đã lưu mẫu "'+k.label+'".')){delete drafts[dk];render()}}));
      const rs=btn('Về mặc định','ghost',()=>ask('Bỏ mẫu riêng "'+k.label+'" của nhóm này, dùng lại định dạng mặc định?',async()=>{const b={};b[k.key]=null;if(await act(()=>api('PATCH','/api/zl/groups/'+g.id,{tpl:b}),'Đã về định dạng mặc định.')){delete drafts[dk];render()}},{ok:'Về mặc định'}));
      if(!own)rs.disabled=true;
      top.append(rs);
      const ed=OB?OB.editor(ta,{meta,kind:k.key,platform:'zl',brand:data.fmt&&data.fmt.brand,max:data.text_max||2000,preview:t=>api('POST','/api/zl/preview',{kind:k.key,template:t})}):ta;
      blk.append(top,ed,cnt,slot);
      box.append(blk);
    }
    if(OB)OB.tabs(box,{kinds:meta.kinds.map(k=>({key:k.key,label:k.label,own:!!(g.tpl&&typeof g.tpl[k.key]==='string')})),active:obTab[g.id],onChange:k=>{obTab[g.id]=k}});
    return box;
  }
  // 10 mẫu tin có sẵn (src/shared/msg-presets.ts), cùng bộ với Telegram: nạp vào loại đang mở (chưa lưu) hoặc lưu cho cả 6 loại.
  function obGallery(g){
    const meta=data.fmt_meta;
    return window.oceanBlocks.gallery({meta,platform:'zl',brand:data.fmt&&data.fmt.brand,open:!g.tpl||Object.keys(g.tpl).length===0,
      current:()=>obTab[g.id]||'entry',
      onOne:(k,t,name)=>{drafts[g.id+'|'+k]=t;obTab[g.id]=k;render();msg('ok','Đã nạp mẫu "'+name+'" vào loại đang mở. Sửa tiếp nếu cần rồi bấm Lưu.')},
      onAll:(map,name)=>ask('Lưu mẫu "'+name+'" cho cả 6 loại thông báo của nhóm Zalo "'+g.name+'"? Mẫu riêng hiện có của nhóm sẽ được thay.',async()=>{
        if(await act(()=>api('PATCH','/api/zl/groups/'+g.id,{tpl:map}),'Đã lưu mẫu "'+name+'" cho cả 6 loại.')){for(const k of meta.kinds)delete drafts[g.id+'|'+k.key];render()}},{ok:'Áp cả 6 loại'})});
  }

  function render(){
    if(!data)return;
    syncLine();
    // Hướng dẫn mở sẵn khi chưa có bot hoặc nhóm nào.
    const guide=$('zlGuide');if(guide&&!guide.dataset.touched&&(data.bots.length===0||data.groups.length===0))guide.open=true;
    const bl=[];
    if(data.bots.length===0)bl.push(el('div','tg-empty','Chưa có bot Zalo nào. Làm bước 1 ở hướng dẫn trên để nhận token, rồi dán vào ô bên dưới.'));
    for(const b of data.bots)bl.push(botRow(b));
    const bw=$('zlBots');if(!bw.firstChild)bw.append(el('div','tg-list'));swap(bw.firstChild,bl);
    const cl=[];
    if(data.groups.length===0)cl.push(el('div','tg-empty','Chưa có nhóm Zalo nào. Thêm bot vào nhóm, gõ @tên bot trong nhóm, rồi bấm "Lấy ID nhóm" ở bot.'));
    for(const g of data.groups)cl.push(groupRow(g));
    const cw=$('zlGroups');if(!cw.firstChild)cw.append(el('div','tg-list'));swap(cw.firstChild,cl);
    // Thanh tìm/lọc nhóm (ui/groups.js).
    if(window.oceanGroups)window.oceanGroups.toolbar('zl',cw).update(data.groups,data.bots);
    const keep=$('zlGroupBot').value;
    botOptions($('zlGroupBot'),keep||(data.bots.length===1?data.bots[0].id:''));
  }

  const g=$('zlGuide');if(g)g.addEventListener('toggle',()=>{g.dataset.touched='1'});
  $('zlBotForm').addEventListener('submit',async e=>{
    e.preventDefault();
    const name=$('zlBotName').value,token=tokenInput().value.trim();
    if(!token){msg('bad','Dán token bot Zalo (Zalo Bot Manager gửi cho bạn sau khi tạo bot).');return}
    if(await act(()=>api('POST','/api/zl/bots',{name,token}),'Đã lưu bot Zalo. Bấm Kiểm tra để xem token đúng chưa và bot có được vào nhóm không.')){$('zlBotName').value='';$('zlBotToken').value=''}
  });
  $('zlGroupForm').addEventListener('submit',async e=>{
    e.preventDefault();
    const body={name:$('zlGroupName').value,chat_id:$('zlGroupId').value.trim(),bot:$('zlGroupBot').value||null,quote_prev:$('zlGroupQuote').checked,need_entry:$('zlGroupNeedEntry').checked,card:$('zlGroupCard').checked,syms:$('zlGroupSyms').value};
    if(!body.chat_id){msg('bad','Nhập ID nhóm Zalo (bấm "Lấy ID nhóm" ở bot để lấy tự động).');return}
    if(await act(()=>api('POST','/api/zl/groups',body),body.bot?'Đã thêm nhóm. Bấm Gửi thử để chắc bot đã ở trong nhóm.':'Đã thêm nhóm (chưa gán bot).')){$('zlGroupName').value='';$('zlGroupId').value='';$('zlGroupSyms').value='XAUUSD'}
  });

  // Chỉ tải khi trang Cài đặt đang mở; nối thêm vào onData (setup.js, telegram.js), không thay thế.
  const prev=window.onData;
  let shown=false;
  window.onData=(i,d)=>{
    if(typeof prev==='function')prev(i,d);
    const v=visible();
    if(v&&!shown)load();
    else if(v&&Date.now()-lastLoad>20000&&Object.keys(editing).length===0&&!$('zlCard').contains(document.activeElement))load();
    shown=v;
  };
  window.addEventListener('hashchange',()=>{setTimeout(()=>{const v=visible();if(v&&!shown)load();shown=v},0)});
  window.zlReload=load;
  window.zlRender=render;
})();

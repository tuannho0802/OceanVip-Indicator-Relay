// Mục "4 · Telegram" trong trang Cài đặt: lưu bot (token + tên), nhóm/kênh (chat ID + tên), gán bot cho nhóm, công tắc, nút Kiểm tra.
// Chỉ dùng khi xem từ chính VPS (Server từ chối mọi nơi khác). Token không bao giờ quay lại trình duyệt: Server chỉ trả dạng rút gọn.
// Mọi chữ hiện ra đều đi qua textContent (không innerHTML).
(function(){
  const HDR={'content-type':'application/json','x-ocean-setup':'1'};
  const $=id=>document.getElementById(id);
  // Hộp xác nhận có hiệu ứng (ui/fx.js); thiếu fx.js thì dùng window.confirm.
  const askFx=(m,o)=>window.oceanFx&&window.oceanFx.confirm?window.oceanFx.confirm(m,o):Promise.resolve(window.confirm(m));
  const el=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e};
  // Nút chờ máy chủ thì hiện vòng quay và không bấm lặp được (ui/fx.js).
  const btn=(text,cls,fn)=>{const b=el('button','btn sm '+(cls||'ghost'),text);b.type='button';b.addEventListener('click',e=>{const r=fn(e);if(window.oceanFx)window.oceanFx.busy(b,r)});return b};
  const ago=s=>s<60?s+' giây':s<3600?Math.floor(s/60)+' phút':s<86400?Math.floor(s/3600)+' giờ':Math.floor(s/86400)+' ngày';
  const TYPE={private:'chat riêng',group:'nhóm',supergroup:'supergroup',channel:'kênh'};
  let data=null,loading=false,busy=false,lastLoad=0;
  const editing={};
  // Bản nháp mẫu tin đang gõ (chưa lưu), khóa "<chat>|<loại>": giữ lại khi danh sách vẽ lại.
  const drafts={};
  // Trình soạn khối (ui/blocks.js, Beta): loại thông báo đang mở của từng nhóm.
  const obTab={};
  const nfc=s=>typeof s==='string'&&s.normalize?s.normalize('NFC'):s;

  function msg(kind,text){const m=$('tgMsg');m.textContent=text;m.className='msg sm'+(text?' '+kind:'')}
  const visible=()=>!$('setupView').hidden;
  // Dựng lại một khung, phần đổi có hiệu ứng (ui/fx.js swap theo data-fx-key).
  const swapFx=(box,fn)=>window.oceanFx?window.oceanFx.swap(box,fn):fn();

  // ---------- Bỏ qua từng loại tin theo nhóm (msg-skip, src/shared/msg-skip.ts) ----------
  // Dùng chung cho nhóm Telegram (mục này) và nhóm Zalo (ui/zalo.js gọi window.oceanSkip.block). Công tắc bật = gửi loại tin đó vào nhóm;
  // tắt = bỏ qua. Entry luôn bật, khóa (tin mốc của lệnh: các tin sau trả lời/trích đúng tin này). test/msg-skip.test.ts kiểm danh sách khớp Server.
  const SKIP_KINDS=[
    ['entry','Entry','Tin vào lệnh luôn được gửi: các tin sau của lệnh trả lời (Telegram) hoặc trích (Zalo) đúng tin này.'],
    ['protect','30%','Tin "TP 30% PROTECTED" (dời SL về hòa vốn).'],
    ['tp1','TP1','Tin chạm TP1.'],['tp2','TP2','Tin chạm TP2.'],['tp3','TP3','Tin chạm TP3.'],['sl','SL','Tin chạm Stop Loss.'],
    ['other','Tin khác','Tin cập nhật của lệnh không khớp từ khóa loại nào ở trên.'],
    ['card_period','Ảnh định kỳ','Ảnh tổng kết lợi nhuận gửi theo chu kỳ.'],['card_goal','Ảnh chạm mốc','Ảnh gửi khi lợi nhuận chạm mốc trong khung giờ đã đặt.']];
  // item: nhóm (có `skip`), save(list) → Promise (PATCH {skip}), name: tên để đọc màn hình.
  function skipBlock(item,save,name){
    const skip=Array.isArray(item.skip)?item.skip:[];
    const box=el('div','tg-top tg-syms tg-skip');box.dataset.skip=item.id;
    box.append(el('span','tg-name tg-fl','Loại tin gửi vào nhóm'));
    const wrap=el('div','tg-skip-list');wrap.setAttribute('role','group');wrap.setAttribute('aria-label','Loại tin gửi vào nhóm '+name);
    const boxes=[];
    for(const [k,label,title] of SKIP_KINDS){
      const l=el('label','tg-inl tg-chip'+(k==='entry'?' lock':''));l.title=title;
      const i=el('input');i.type='checkbox';i.dataset.skipKind=k;
      if(k==='entry'){i.checked=true;i.disabled=true;l.title=title+' Không tắt được.'}
      else{i.checked=skip.indexOf(k)<0;boxes.push(i)}
      l.classList.toggle('off',!i.checked);
      l.append(i,document.createTextNode(' '+label+(k==='entry'?' (luôn gửi)':'')));wrap.append(l);
    }
    const now=el('span','tg-sub',skip.length?'Đang bỏ: '+SKIP_KINDS.filter(x=>skip.indexOf(x[0])>=0).map(x=>x[1]).join(', '):'Gửi mọi loại tin (mặc định)');now.dataset.skipNow=item.id;
    for(const i of boxes)i.addEventListener('change',()=>{
      i.parentNode.classList.toggle('off',!i.checked);
      const list=boxes.filter(x=>!x.checked).map(x=>x.dataset.skipKind);
      // Khóa các công tắc khi đang lưu (bấm dồn không bị mất); lỗi thì trả công tắc về như cũ.
      for(const x of boxes)x.disabled=true;
      Promise.resolve(save(list)).then(r=>{
        for(const x of boxes)x.disabled=false;
        if(!r){i.checked=!i.checked;i.parentNode.classList.toggle('off',!i.checked)}
      });
    });
    box.append(wrap,now);
    return box;
  }
  window.oceanSkip={block:skipBlock,kinds:SKIP_KINDS};

  async function api(method,path,body){
    // Chữ Việt gõ trên Windows có thể ở dạng dấu tách rời (NFD): chuẩn về NFC trước khi gửi (Server cũng chuẩn lại lần nữa).
    const r=await fetch(path,method==='GET'?{cache:'no-store'}:{method,headers:HDR,body:JSON.stringify(body||{},(k,v)=>nfc(v))});
    const d=await r.json().catch(()=>({ok:false,error:'Máy chủ trả dữ liệu không đọc được.'}));
    if(!r.ok||d.ok===false)throw new Error(d.error||('Lỗi '+r.status));
    return d;
  }

  // Ô token chỉ được tạo khi trang Cài đặt mở từ chính VPS (trang công khai không có ô mật khẩu nào).
  function tokenInput(){
    if($('tgBotToken'))return $('tgBotToken');
    const t=el('input');t.id='tgBotToken';t.type='password';t.maxLength=120;t.spellcheck=false;t.autocomplete='new-password';
    t.placeholder='Token từ BotFather (123456789:AAE…)';t.setAttribute('aria-label','Token bot');
    $('tgBotTokenSlot').replaceWith(t);return t;
  }

  async function load(){
    if(loading)return;
    tokenInput();
    loading=true;
    try{data=await api('GET','/api/tg');lastLoad=Date.now();render()}
    catch(e){msg('bad','Không đọc được danh sách Telegram: '+e.message)}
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
    const box=el('div');box.dataset.fxKey='check';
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
    const s=data.sync;
    if(s.mode==='local'){$('tgSync').textContent='Chưa kết nối Worker: cấu hình chỉ lưu trên VPS này. Khi kết nối Worker, cấu hình sẽ tự gửi lên Worker để Worker đẩy thay khi VPS mất kết nối.';return}
    if(s.error)$('tgSync').textContent='Chưa đồng bộ được với Worker: '+s.error+'. Thay đổi vẫn được lưu trên VPS và sẽ tự gửi lên ở lần liên lạc sau.';
    else if(s.dirty)$('tgSync').textContent='Đang gửi thay đổi lên Worker…';
    else $('tgSync').textContent='Đã đồng bộ với Worker'+(s.at?' ('+ago(Math.max(0,Math.floor(Date.now()/1000)-s.at))+' trước)':'')+'. Sửa ở đây hay ở trang Worker đều được, hai bên tự cập nhật cho nhau.';
  }

  function botOptions(sel,cur){
    sel.replaceChildren();
    const none=el('option','', '— Chưa gán bot —');none.value='';sel.append(none);
    for(const b of data.bots){const o=el('option','',b.name+(b.username?' (@'+b.username+')':''));o.value=b.id;if(b.id===cur)o.selected=true;sel.append(o)}
    if(!cur)none.selected=true;
  }

  function botRow(b){
    const row=el('div','tg-row');row.dataset.bot=b.id;row.dataset.fxKey='bot-'+b.id;
    const top=el('div','tg-top');
    top.append(el('span','tg-name',b.name),el('span','tg-sub',(b.username?'@'+b.username+' · ':'')+b.token_hint),el('span','hint',b.chats+' nhóm'),el('span','tg-sp'));
    top.append(btn('Kiểm tra','ghost',()=>act(()=>api('POST','/api/tg/bots/'+b.id+'/check'))));
    top.append(btn('Sửa','ghost',()=>{editing['b'+b.id]=!editing['b'+b.id];render()}));
    top.append(btn('Xóa','ghost danger',()=>{
      return askFx('Xóa bot "'+b.name+'"? '+(b.chats>0?b.chats+' nhóm đang dùng bot này sẽ về "chưa gán bot" và ngừng nhận tín hiệu.':'Token sẽ bị xóa khỏi máy này.'),{ok:'Xóa',danger:true}).then(ok=>ok&&act(()=>api('DELETE','/api/tg/bots/'+b.id),'Đã xóa bot.'));
    }));
    row.append(top);
    // Bot này đang gửi cho nhóm nào (bấm tên nhóm để mở nhóm đó).
    if(window.oceanGroups)row.append(window.oceanGroups.pairs('tg',b,data.chats,$('tgChats')));
    if(editing['b'+b.id]){
      const f=el('div','tg-edit');f.dataset.fxKey='edit';
      const n=el('input');n.type='text';n.value=b.name;n.maxLength=60;n.setAttribute('aria-label','Tên bot');
      const t=el('input');t.type='password';t.placeholder='Token mới (để trống = giữ token cũ)';t.autocomplete='new-password';t.setAttribute('aria-label','Token mới');
      f.append(n,t,btn('Lưu','primary',async()=>{
        const body={name:n.value};if(t.value.trim())body.token=t.value.trim();
        if(await act(()=>api('PATCH','/api/tg/bots/'+b.id,body),'Đã lưu bot.'))delete editing['b'+b.id],render();
      }),btn('Hủy','ghost',()=>{delete editing['b'+b.id];render()}));
      row.append(f);
    }
    row.append(checkBlock(b.check));
    return row;
  }

  // Chữ báo/tóm tắt của khối send-options (trường chart_send_mode, auto_react_enabled; vắng = bản chưa có send-options).
  const sendSaved=b=>'chart_send_mode' in b?(b.chart_send_mode==='with_entry'?'Đã lưu: ảnh chart gửi chung với tin Entry.':'Đã lưu: ảnh chart gửi riêng sau tin Entry.'):'auto_react_enabled' in b?(b.auto_react_enabled?'Đã bật tự thả emoji cho nhóm.':'Đã tắt tự thả emoji cho nhóm.'):'Đã lưu.';
  const sendSum=(x,tg)=>(x.chart_send_mode==='with_entry'?'Ảnh gửi chung tin Entry':'Ảnh gửi riêng')+(tg?' · '+(x.auto_react_enabled?'tự thả emoji':'không thả emoji'):'');
  // Tên bot của nhóm (cho dòng tóm tắt và bộ lọc theo bot).
  const botOf=id=>{const b=id&&data.bots.find(x=>x.id===id);return b?{name:b.name+(b.username?' (@'+b.username+')':'')}:null};
  function chatRow(c){
    const G=window.oceanGroups;
    const sub=c.chat_id+(c.chat_type?' · '+(TYPE[c.chat_type]||c.chat_type):'')+(c.title&&c.title!==c.name?' · '+c.title:'');
    const state={cls:!c.bot?'warn':c.enabled?'ok':'off',text:!c.bot?'Chưa gán bot':c.enabled?'Đang nhận tín hiệu':'Tạm tắt'};
    const sel=el('select');sel.setAttribute('aria-label','Bot của nhóm '+c.name);botOptions(sel,c.bot);
    sel.addEventListener('change',()=>act(()=>api('PATCH','/api/tg/chats/'+c.id,{bot:sel.value||null}),sel.value?'Đã gán bot cho nhóm. Bấm Kiểm tra để xem bot đã vào nhóm và đủ quyền chưa.':'Đã bỏ gán bot: nhóm này ngừng nhận tín hiệu.'));
    const tog=(label,key,title)=>{const l=el('label','tg-inl');const i=el('input');i.type='checkbox';i.checked=!!c[key];i.dataset.k=key;i.title=title;
      i.addEventListener('change',()=>{const b={};b[key]=i.checked;act(()=>api('PATCH','/api/tg/chats/'+c.id,b))});l.append(i,document.createTextNode(' '+label));return l};
    const tEn=tog('Nhận tín hiệu','enabled','Tắt = tạm không đẩy tín hiệu vào nhóm này');
    const tRp=tog('Trả lời tin cũ','reply_prev','Khi lệnh chạm SL/TP, bot trả lời vào đúng tin tín hiệu trước đó');
    const tNe=tog('Cần tin Entry làm mốc','need_entry','Bật = tin 30%, TP, SL chỉ gửi khi nhóm đã nhận tin Entry của chính lệnh đó (không gửi tin lẻ không có Entry)');
    const ck=btn('Kiểm tra','primary',()=>act(async()=>{const r=await api('POST','/api/tg/chats/'+c.id+'/check');if(r.migrated)msg('ok','Nhóm đã đổi chat ID, đã tự cập nhật.');return r}));
    if(!c.bot){ck.disabled=true;ck.title='Gán bot trước'}
    const nTpl=Object.keys(c.tpl||{}).length;
    const tplBtn=btn('Mẫu tin'+(nTpl?' ('+nTpl+')':''),'ghost',()=>{editing['t'+c.id]=!editing['t'+c.id];if(!editing['t'+c.id])delete editing['t'+c.id];render()});
    const editBtn=btn('Sửa','ghost',()=>{editing['c'+c.id]=!editing['c'+c.id];render()});
    const delBtn=btn('Xóa','ghost danger',()=>{
      return askFx('Xóa nhóm "'+c.name+'" khỏi danh sách? Bot vẫn ở trong nhóm trên Telegram, chỉ là không đẩy tín hiệu vào đó nữa.',{ok:'Xóa',danger:true}).then(ok=>ok&&act(()=>api('DELETE','/api/tg/chats/'+c.id),'Đã xóa nhóm khỏi danh sách.'));
    });
    let editForm=null;
    if(editing['c'+c.id]){
      const f=el('div','tg-edit');f.dataset.fxKey='edit';
      const n=el('input');n.type='text';n.value=c.name;n.maxLength=60;n.setAttribute('aria-label','Tên nhóm');
      const id=el('input');id.type='text';id.value=c.chat_id;id.maxLength=64;id.setAttribute('aria-label','Chat ID');
      f.append(n,id,btn('Lưu','primary',async()=>{if(await act(()=>api('PATCH','/api/tg/chats/'+c.id,{name:n.value,chat_id:id.value}),'Đã lưu nhóm.'))delete editing['c'+c.id],render()}),btn('Hủy','ghost',()=>{delete editing['c'+c.id];render()}));
      editForm=f;
    }
    // Symbol gửi Telegram của nhóm (mặc định XAUUSD; để trống = mọi symbol).
    const sl=c.syms||['XAUUSD'];
    const syr=el('div','tg-top tg-syms');syr.dataset.syms=c.id;
    const syi=el('input');syi.type='text';syi.maxLength=400;syi.spellcheck=false;syi.value=sl.join(', ');syi.placeholder='Để trống = mọi symbol';
    syi.setAttribute('aria-label','Symbol gửi Telegram của nhóm '+c.name);syi.dataset.k='syms';syi.title='Cách nhau bằng dấu phẩy, ví dụ XAUUSD,USDJPY,EURUSD. Để trống = gửi mọi symbol.';
    const syl=el('span','tg-sub','Đang gửi: '+(sl.length?sl.join(', '):'mọi symbol')+(c.syms_default?' (mặc định)':''));syl.dataset.symsNow=c.id;
    const saveSyms=()=>act(()=>api('PATCH','/api/tg/chats/'+c.id,{syms:syi.value}),syi.value.trim()?'Đã lưu symbol gửi Telegram của nhóm.':'Đã lưu: nhóm nhận mọi symbol.');
    syi.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();saveSyms()}});
    syr.append(el('span','tg-name tg-fl','Symbol gửi Telegram'),syi,btn('Lưu symbol','primary',saveSyms),syl);
    // Link theo dõi ở dải cuối ảnh tổng kết lợi nhuận của nhóm (mặc định https://t.me/oceansignalgood; để trống = không vẽ dải).
    const fr=el('div','tg-top tg-syms');fr.dataset.follow=c.id;
    const fi=el('input');fi.type='text';fi.maxLength=120;fi.spellcheck=false;fi.value=c.follow||'';fi.placeholder='Để trống = không vẽ dải cuối ảnh';
    fi.setAttribute('aria-label','Link theo dõi của nhóm '+c.name);fi.dataset.k='follow';fi.title='Ví dụ https://t.me/oceansignalgood, @oceansignalgood hoặc trang web. Hiện ở dải cuối ảnh tổng kết lợi nhuận gửi vào nhóm này.';
    const saveFollow=()=>act(()=>api('PATCH','/api/tg/chats/'+c.id,{follow:fi.value}),fi.value.trim()?'Đã lưu link theo dõi của nhóm.':'Đã lưu: ảnh gửi vào nhóm này không có dải link theo dõi.');
    fi.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();saveFollow()}});
    fr.append(el('span','tg-name tg-fl','Link theo dõi'),fi,btn('Lưu link','primary',saveFollow),el('span','tg-sub',c.follow_default?'(mặc định)':'ở dải cuối ảnh tổng kết'));
    // Bỏ qua từng loại tin (msg-skip): công tắc mỗi loại, Entry khóa bật.
    const skip=skipBlock(c,list=>act(()=>api('PATCH','/api/tg/chats/'+c.id,{skip:list}),list.length?'Đã lưu: nhóm bỏ qua '+list.length+' loại tin.':'Đã lưu: nhóm nhận mọi loại tin.'),c.name);
    // Ảnh chart vị thế kèm tin Entry (chart-capture, ui/chart.js).
    const chart=window.oceanChart?window.oceanChart.row(c,b=>act(()=>api('PATCH','/api/tg/chats/'+c.id,b),'chart_style' in b?(b.chart_style===null?'Đã đưa kiểu ảnh chart của nhóm về mặc định.':'Đã lưu kiểu ảnh chart của nhóm.'):b.chart?'Đã bật: tin Entry gửi vào nhóm này sẽ kèm ảnh chart vị thế.':'Đã tắt ảnh chart của nhóm này.')):null;
    // Cách gửi ảnh chart + tự thả emoji (send-options 0.2.2 Beta, ui/send-opts.js): có tệp đó thì thêm khối, không thì bỏ qua.
    const send=window.oceanSendOpts?window.oceanSendOpts.block(c,b=>act(()=>api('PATCH','/api/tg/chats/'+c.id,b),sendSaved(b)),{channel:'tg',name:c.name}):null;
    const noBot=c.bot?null:el('div','tg-sum warn','Chưa gán bot: nhóm này chưa nhận tín hiệu. Chọn bot ở ô bên trái.');
    if(!G){
      // Không có ui/groups.js: vẽ phẳng như bản 0.2.1.
      const row=el('div','tg-row');row.dataset.chat=c.id;row.dataset.fxKey='chat-'+c.id;
      const top=el('div','tg-top');
      top.append(el('span','tg-name',c.name),el('span','tg-sub',sub),el('span','tg-sp'),el('span','tg-state '+state.cls,state.text));
      row.append(top);
      const ctl=el('div','tg-top');
      ctl.append(sel,tEn,tRp,tNe,el('span','tg-sp'),ck,tplBtn,editBtn,delBtn);
      row.append(ctl);
      if(editForm)row.append(editForm);
      if(editing['t'+c.id])row.append(tplEditor(c));
      const fields=el('div','tg-fields');
      fields.append(syr,fr,skip);if(chart)fields.append(chart);if(send)fields.append(send);
      row.append(fields);
      if(noBot)row.append(noBot);
      row.append(checkBlock(c.check));
      return row;
    }
    const skipList=Array.isArray(c.skip)?c.skip:[];
    const tEnQ=el('span','gs-quick');tEnQ.append(tEn);
    return G.card({platform:'tg',group:c,dataKey:'chat',fxKey:'chat-'+c.id,name:c.name,sub,bot:botOf(c.bot),state,
      quick:[tEnQ],bar:[sel,tRp,tNe,el('span','tg-sp'),ck],tail:[editBtn,delBtn],extra:[editForm],
      ctx:{data,patch:(b,t)=>act(()=>api('PATCH','/api/tg/chats/'+c.id,b),t)},
      copy:{groups:data.chats,patch:(id,b)=>api('PATCH','/api/tg/chats/'+id,b).then(()=>true),done:(ok,t)=>{if(ok){msg('ok',t);load()}else if(ok===false)load();else render()}},
      sections:[
        {key:'filter',label:'Symbol và link theo dõi',order:20,summary:'Đang gửi: '+(sl.length?sl.join(', '):'mọi symbol'),chip:sl.length?sl.join(', '):'Mọi symbol',render:()=>{const d=el('div','tg-fields');d.append(syr,fr);return d}},
        {key:'types',label:'Loại tin gửi vào nhóm',order:30,summary:skipList.length?'Bỏ '+skipList.length+' loại tin':'Gửi mọi loại tin',chip:skipList.length?'Bỏ '+skipList.length+' loại tin':'',render:()=>skip},
        {key:'messages',label:'Mẫu tin',order:40,lazy:true,summary:nTpl?nTpl+' mẫu riêng':'Định dạng mặc định',chip:nTpl?nTpl+' mẫu riêng':'',render:()=>tplEditor(c)},
        chart?{key:'chart',label:'Ảnh chart vị thế',order:50,beta:true,summary:c.chart?'Đang bật':'Đang tắt',chip:c.chart?'Ảnh chart':'',render:()=>chart}:null,
        send?{key:'send',label:'Cách gửi ảnh chart và emoji',order:60,beta:true,summary:sendSum(c,true),chip:c.auto_react_enabled?'Tự thả emoji':'',render:()=>send}:null],
      footer:[noBot,checkBlock(c.check)]});
  }

  // ---------- Mẫu tin theo loại thông báo (src/shared/tg-format.ts) ----------
  // Bản xem trước dựng từ các đoạn chữ Server trả về (textContent), giống cách Telegram hiện HTML đơn giản.
  function runsView(r){
    const box=el('div','tg-prev');
    for(const x of r.runs||[]){const sp=el('span',(x.st||[]).map(c=>'st-'+c).join(' '),x.text);box.append(sp)}
    return box;
  }
  function previewInto(slot,body){
    swapFx(slot,()=>slot.replaceChildren(el('div','hint fx-skel','Đang dựng bản xem trước…')));
    api('POST','/api/tg/preview',body).then(r=>{
      const KL={};for(const k of data.fmt_meta.kinds)KL[k.key]=k.label;
      const head=el('div','hint',(r.kind?'Nhận là: '+KL[r.kind]:'Không khớp từ khóa nào')+' · '+(r.used==='template'?'dùng mẫu này':'định dạng mặc định')+' · '+r.length+'/4096 ký tự');
      swapFx(slot,()=>{slot.replaceChildren(head,runsView(r));for(const w of r.warn||[])slot.append(el('div','tg-sum warn',w))});
    }).catch(e=>swapFx(slot,()=>slot.replaceChildren(el('div','tg-sum bad',e.message))));
  }
  function tplEditor(c){
    const meta=data.fmt_meta;
    const box=el('div','tg-tpl');box.dataset.fxKey='tpl';
    const OB=window.oceanBlocks;
    box.append(el('div','hint',OB?'Mỗi loại thông báo một mẫu riêng cho nhóm này. Chưa sửa = định dạng mặc định. Soạn bằng khối (không cần gõ thẻ HTML), bấm B/I/U để in đậm, nghiêng, gạch chân, "Chép" để giá bấm là chép trên Telegram. Dòng mà mọi chỗ trống đều rỗng sẽ tự bỏ.':'Mỗi loại thông báo một mẫu riêng cho nhóm này. Chưa sửa = định dạng mặc định. Viết được tiếng Việt có dấu và biểu tượng; in đậm <b>…</b>, nghiêng <i>…</i>, gạch chân <u>…</u>, mã <code>…</code>. Dòng mà mọi chỗ trống đều rỗng sẽ tự bỏ.'));
    if(OB)box.append(obGallery(c));
    // Chỗ trống: bấm để chèn vào ô mẫu đang gõ (ô gần nhất được chọn); danh sách đầy đủ kèm giải thích ở dưới.
    let lastTa=null;
    const chips=el('div','tg-toks');chips.append(el('span','hint','Bấm để chèn vào mẫu đang sửa:'));if(OB)chips.hidden=true;
    for(const p of meta.placeholders){const b=el('button','tg-tok','{'+p.key+'}');b.type='button';b.title=p.text;
      b.addEventListener('click',()=>{const ta=lastTa||box.querySelector('textarea');if(!ta)return;const a=ta.selectionStart==null?ta.value.length:ta.selectionStart,e=ta.selectionEnd==null?a:ta.selectionEnd,t='{'+p.key+'}';
        ta.value=ta.value.slice(0,a)+t+ta.value.slice(e);ta.focus();try{ta.setSelectionRange(a+t.length,a+t.length)}catch{}ta.dispatchEvent(new Event('input'))});chips.append(b)}
    box.append(chips);
    const ph=el('details','tg-ph');ph.append(el('summary','','Các chỗ trống dùng được'));
    const ul=el('ul','tg-res');for(const p of meta.placeholders)ul.append(el('li','','{'+p.key+'}: '+p.text));ph.append(ul);box.append(ph);
    for(const k of meta.kinds){
      const own=c.tpl&&typeof c.tpl[k.key]==='string';
      const dk=c.id+'|'+k.key;
      const blk=el('div','tg-kind');blk.dataset.kind=k.key;
      const top=el('div','tg-top');
      top.append(el('span','tg-name',k.label),el('span','tg-badge '+(own?'own':'def'),own?'Mẫu riêng':'Mặc định'),el('span','tg-sp'));
      const ta=el('textarea','tg-ta');ta.rows=6;ta.maxLength=meta.template_max;ta.spellcheck=false;ta.setAttribute('aria-label','Mẫu '+k.label+' của nhóm '+c.name);
      ta.value=drafts[dk]!==undefined?drafts[dk]:(own?c.tpl[k.key]:k.default_template);
      ta.addEventListener('input',()=>{drafts[dk]=ta.value;cnt.textContent=ta.value.length+'/'+meta.template_max});ta.addEventListener('focus',()=>{lastTa=ta});
      const cnt=el('span','tg-cnt',ta.value.length+'/'+meta.template_max);
      const slot=el('div','tg-prev-slot');
      top.append(btn('Xem trước','ghost',()=>previewInto(slot,{kind:k.key,template:ta.value})));
      top.append(btn('Lưu','primary',async()=>{const b={};b[k.key]=ta.value;if(await act(()=>api('PATCH','/api/tg/chats/'+c.id,{tpl:b}),'Đã lưu mẫu "'+k.label+'".'))delete drafts[dk],render()}));
      const rs=btn('Về mặc định','ghost',async()=>{if(!await askFx('Bỏ mẫu riêng "'+k.label+'" của nhóm này, dùng lại định dạng mặc định?',{ok:'Về mặc định'}))return;const b={};b[k.key]=null;if(await act(()=>api('PATCH','/api/tg/chats/'+c.id,{tpl:b}),'Đã về định dạng mặc định.'))delete drafts[dk],render()});
      if(!own)rs.disabled=true;
      top.append(rs);
      const ed=OB?OB.editor(ta,{meta,kind:k.key,platform:'tg',brand:data.fmt&&data.fmt.brand,max:4096,preview:t=>api('POST','/api/tg/preview',{kind:k.key,template:t})}):ta;
      blk.append(top,ed,cnt,slot);
      box.append(blk);
    }
    if(OB)OB.tabs(box,{kinds:meta.kinds.map(k=>({key:k.key,label:k.label,own:!!(c.tpl&&typeof c.tpl[k.key]==='string')})),active:obTab[c.id],onChange:k=>{obTab[c.id]=k}});
    return box;
  }
  // 10 mẫu tin có sẵn (src/shared/msg-presets.ts): nạp vào loại đang mở (chưa lưu) hoặc lưu cho cả 6 loại của nhóm.
  function obGallery(c){
    const meta=data.fmt_meta;
    return window.oceanBlocks.gallery({meta,platform:'tg',brand:data.fmt&&data.fmt.brand,open:!c.tpl||Object.keys(c.tpl).length===0,
      current:()=>obTab[c.id]||'entry',
      onOne:(k,t,name)=>{drafts[c.id+'|'+k]=t;obTab[c.id]=k;render();msg('ok','Đã nạp mẫu "'+name+'" vào loại đang mở. Sửa tiếp nếu cần rồi bấm Lưu.')},
      onAll:async(map,name)=>{if(!await askFx('Lưu mẫu "'+name+'" cho cả 6 loại thông báo của nhóm "'+c.name+'"? Mẫu riêng hiện có của nhóm sẽ được thay.',{ok:'Áp cả 6 loại'}))return;
        if(await act(()=>api('PATCH','/api/tg/chats/'+c.id,{tpl:map}),'Đã lưu mẫu "'+name+'" cho cả 6 loại.')){for(const k of meta.kinds)delete drafts[c.id+'|'+k.key];render()}}});
  }

  // Từ khóa nhận diện loại thông báo (chung cho cả VPS) + thử một alert.
  function fmtCard(){
    const meta=data.fmt_meta,f=data.fmt;
    const box=el('div','tg-fmt');
    box.append(el('div','hint','Mỗi tin của indicator được nhận ra loại (Entry, 30%, TP1, TP2, TP3, Stop Loss) bằng từ khóa: không phân biệt hoa thường, gõ có dấu hay không dấu đều được, bỏ qua các trường giá (Entry: …, SL: …). Nhiều từ khóa cách nhau bằng dấu phẩy. Khớp nhiều loại thì ưu tiên: '+meta.priority.map(k=>meta.kinds.find(x=>x.key===k).label).join(' > ')+'. Không khớp loại nào thì tin vẫn gửi theo định dạng mặc định.'));
    const inputs={};
    for(const k of meta.kinds){
      const row=el('label','tg-kw');row.append(el('span','tg-kw-l',k.label));
      const i=el('input');i.type='text';i.spellcheck=false;i.maxLength=800;i.value=(f.keywords[k.key]||[]).join(', ');i.setAttribute('aria-label','Từ khóa '+k.label);i.placeholder=k.default_keywords.join(', ');
      inputs[k.key]=i;row.append(i);box.append(row);
    }
    const tzRow=el('label','tg-kw');tzRow.append(el('span','tg-kw-l','Giờ của {time}'));
    const tz=el('select');tz.setAttribute('aria-label','Múi giờ của {time}');
    for(let h=-12;h<=14;h++){const o=el('option','','UTC'+(h>=0?'+':'')+h+(h===7?' (Việt Nam)':''));o.value=String(h*60);if(h*60===f.tz)o.selected=true;tz.append(o)}
    tzRow.append(tz);box.append(tzRow);
    // Tên thương hiệu ở dòng cuối tin (thay cho tên indicator "OCEAN VIP by Duong"); trống = không ghi dòng này.
    const brRow=el('label','tg-kw');brRow.append(el('span','tg-kw-l','Tên cuối tin'));
    const br=el('input');br.type='text';br.id='tgBrand';br.maxLength=meta.brand_max||40;br.value=f.brand==null?(meta.brand_default||'OCEAN VIP'):f.brand;br.placeholder='để trống = không ghi dòng tên';br.setAttribute('aria-label','Tên thương hiệu cuối tin');
    brRow.append(br);box.append(brRow,el('div','hint','Dòng chữ nghiêng cuối mỗi tin tín hiệu và chỗ trống {indicator} (mặc định OCEAN VIP). Tên này cũng hiện trên thanh trên cùng của trang bản cài.'));
    const bar=el('div','tg-top');
    bar.append(btn('Lưu từ khóa','primary',()=>{const kw={};for(const k in inputs)kw[k]=inputs[k].value;return act(()=>api('PATCH','/api/tg/format',{keywords:kw,tz:Number(tz.value),brand:br.value}),'Đã lưu từ khóa.')}));
    bar.append(btn('Về từ khóa mặc định','ghost',()=>askFx('Dùng lại từ khóa mặc định cho mọi loại?',{ok:'Về mặc định'}).then(ok=>ok&&act(()=>api('PATCH','/api/tg/format',{reset:true}),'Đã về từ khóa mặc định.'))));
    box.append(bar);
    const t=el('textarea','tg-ta');t.rows=2;t.spellcheck=false;t.placeholder='Dán một alert để thử, ví dụ: OCEAN VIP by Duong | SELL | TP 30% PROTECTED | XAUUSD | M3 | Entry: 3603.680 | SL: 3612.245';t.setAttribute('aria-label','Alert để thử nhận diện');t.id='tgTryAlert';
    const slot=el('div','tg-prev-slot');
    const tb=el('div','tg-top');tb.append(btn('Thử nhận diện','ghost',()=>{const kw={};for(const k in inputs)kw[k]=inputs[k].value;previewInto(slot,{sample:t.value,keywords:kw,brand:br.value})}));
    box.append(t,tb,slot);
    return box;
  }

  function render(){
    if(!data)return;
    syncLine();
    const bl=el('div','tg-list');
    if(data.bots.length===0)bl.append(el('div','tg-empty','Chưa có bot nào. Tạo bot ở @BotFather (/newbot), dán token vào ô bên dưới.'));
    for(const b of data.bots)bl.append(botRow(b));
    swapFx($('tgBots'),()=>$('tgBots').replaceChildren(bl));
    const cl=el('div','tg-list');
    if(data.chats.length===0)cl.append(el('div','tg-empty','Chưa có nhóm/kênh nào.'));
    for(const c of data.chats)cl.append(chatRow(c));
    swapFx($('tgChats'),()=>$('tgChats').replaceChildren(cl));
    // Thanh tìm/lọc nhóm (ui/groups.js): dựng một lần, cập nhật số đếm và áp lại bộ lọc sau mỗi lần vẽ.
    if(window.oceanGroups)window.oceanGroups.toolbar('tg',$('tgChats')).update(data.chats,data.bots);
    if($('tgFmt')&&data.fmt_meta&&!$('tgFmt').contains(document.activeElement))swapFx($('tgFmt'),()=>$('tgFmt').replaceChildren(fmtCard()));
    const keep=$('tgChatBot').value;
    botOptions($('tgChatBot'),keep||(data.bots.length===1?data.bots[0].id:''));
  }

  $('tgBotForm').addEventListener('submit',async e=>{
    e.preventDefault();
    const name=$('tgBotName').value,token=tokenInput().value.trim();
    if(!token){msg('bad','Dán token của bot (lấy ở @BotFather).');return}
    if(await act(()=>api('POST','/api/tg/bots',{name,token}),'Đã lưu bot. Bấm Kiểm tra để xem token đúng chưa.')){$('tgBotName').value='';$('tgBotToken').value=''}
  });
  $('tgChatForm').addEventListener('submit',async e=>{
    e.preventDefault();
    const body={name:$('tgChatName').value,chat_id:$('tgChatId').value,bot:$('tgChatBot').value||null,reply_prev:$('tgChatReply').checked,need_entry:$('tgChatNeedEntry')?$('tgChatNeedEntry').checked:true};
    if($('tgChatSyms'))body.syms=$('tgChatSyms').value;
    if(await act(()=>api('POST','/api/tg/chats',body),body.bot?'Đã thêm nhóm. Bấm Kiểm tra để xem bot đã vào nhóm và đủ quyền chưa.':'Đã thêm nhóm (chưa gán bot).')){$('tgChatName').value='';$('tgChatId').value='';if($('tgChatSyms'))$('tgChatSyms').value='XAUUSD'}
  });

  // Chỉ tải khi trang Cài đặt đang mở (setup.js quyết định ai được xem). Nối thêm vào onData của setup.js, không thay thế.
  const prev=window.onData;
  let shown=false;
  window.onData=(i,d)=>{
    if(typeof prev==='function')prev(i,d);
    const v=visible();
    if(v&&!shown)load();
    // Đang mở: làm mới trạng thái đồng bộ mỗi ~20 giây, trừ khi người dùng đang gõ/sửa (khỏi mất chữ đang nhập).
    else if(v&&Date.now()-lastLoad>20000&&Object.keys(editing).length===0&&!$('tgCard').contains(document.activeElement))load();
    shown=v;
  };
  window.addEventListener('hashchange',()=>{setTimeout(()=>{const v=visible();if(v&&!shown)load();shown=v},0)});
  window.tgReload=load;
  window.tgRender=render;
})();

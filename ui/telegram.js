// Mục "4 · Telegram" trong trang Cài đặt: lưu bot (token + tên), nhóm/kênh (chat ID + tên), gán bot cho nhóm, công tắc, nút Kiểm tra.
// Chỉ dùng khi xem từ chính VPS (Server từ chối mọi nơi khác). Token không bao giờ quay lại trình duyệt: Server chỉ trả dạng rút gọn.
// Mọi chữ hiện ra đều đi qua textContent (không innerHTML).
(function(){
  const HDR={'content-type':'application/json','x-ocean-setup':'1'};
  const $=id=>document.getElementById(id);
  const el=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e};
  const btn=(text,cls,fn)=>{const b=el('button','btn sm '+(cls||'ghost'),text);b.type='button';b.addEventListener('click',fn);return b};
  const ago=s=>s<60?s+' giây':s<3600?Math.floor(s/60)+' phút':s<86400?Math.floor(s/3600)+' giờ':Math.floor(s/86400)+' ngày';
  const TYPE={private:'chat riêng',group:'nhóm',supergroup:'supergroup',channel:'kênh'};
  let data=null,loading=false,busy=false,lastLoad=0;
  const editing={};

  function msg(kind,text){const m=$('tgMsg');m.textContent=text;m.className='msg sm'+(text?' '+kind:'')}
  const visible=()=>!$('setupView').hidden;

  async function api(method,path,body){
    const r=await fetch(path,method==='GET'?{cache:'no-store'}:{method,headers:HDR,body:JSON.stringify(body||{})});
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
    const box=el('div');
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
    const row=el('div','tg-row');row.dataset.bot=b.id;
    const top=el('div','tg-top');
    top.append(el('span','tg-name',b.name),el('span','tg-sub',(b.username?'@'+b.username+' · ':'')+b.token_hint),el('span','hint',b.chats+' nhóm'),el('span','tg-sp'));
    top.append(btn('Kiểm tra','ghost',()=>act(()=>api('POST','/api/tg/bots/'+b.id+'/check'))));
    top.append(btn('Sửa','ghost',()=>{editing['b'+b.id]=!editing['b'+b.id];render()}));
    top.append(btn('Xóa','ghost danger',()=>{
      if(!window.confirm('Xóa bot "'+b.name+'"? '+(b.chats>0?b.chats+' nhóm đang dùng bot này sẽ về "chưa gán bot" và ngừng nhận tín hiệu.':'Token sẽ bị xóa khỏi máy này.')))return;
      act(()=>api('DELETE','/api/tg/bots/'+b.id),'Đã xóa bot.');
    }));
    row.append(top);
    if(editing['b'+b.id]){
      const f=el('div','tg-edit');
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

  function chatRow(c){
    const row=el('div','tg-row');row.dataset.chat=c.id;
    const top=el('div','tg-top');
    top.append(el('span','tg-name',c.name),el('span','tg-sub',c.chat_id+(c.chat_type?' · '+(TYPE[c.chat_type]||c.chat_type):'')+(c.title&&c.title!==c.name?' · '+c.title:'')),el('span','tg-sp'));
    row.append(top);
    const ctl=el('div','tg-top');
    const sel=el('select');sel.setAttribute('aria-label','Bot của nhóm '+c.name);botOptions(sel,c.bot);
    sel.addEventListener('change',()=>act(()=>api('PATCH','/api/tg/chats/'+c.id,{bot:sel.value||null}),sel.value?'Đã gán bot cho nhóm. Bấm Kiểm tra để xem bot đã vào nhóm và đủ quyền chưa.':'Đã bỏ gán bot: nhóm này ngừng nhận tín hiệu.'));
    const tog=(label,key,title)=>{const l=el('label','tg-inl');const i=el('input');i.type='checkbox';i.checked=!!c[key];i.dataset.k=key;i.title=title;
      i.addEventListener('change',()=>{const b={};b[key]=i.checked;act(()=>api('PATCH','/api/tg/chats/'+c.id,b))});l.append(i,document.createTextNode(' '+label));return l};
    ctl.append(sel,tog('Nhận tín hiệu','enabled','Tắt = tạm không đẩy tín hiệu vào nhóm này'),tog('Trả lời tin cũ','reply_prev','Khi lệnh chạm SL/TP, bot trả lời vào đúng tin tín hiệu trước đó'),el('span','tg-sp'));
    const ck=btn('Kiểm tra','primary',()=>act(async()=>{const r=await api('POST','/api/tg/chats/'+c.id+'/check');if(r.migrated)msg('ok','Nhóm đã đổi chat ID, đã tự cập nhật.');return r}));
    if(!c.bot){ck.disabled=true;ck.title='Gán bot trước'}
    ctl.append(ck,btn('Sửa','ghost',()=>{editing['c'+c.id]=!editing['c'+c.id];render()}),btn('Xóa','ghost danger',()=>{
      if(!window.confirm('Xóa nhóm "'+c.name+'" khỏi danh sách? Bot vẫn ở trong nhóm trên Telegram, chỉ là không đẩy tín hiệu vào đó nữa.'))return;
      act(()=>api('DELETE','/api/tg/chats/'+c.id),'Đã xóa nhóm khỏi danh sách.');
    }));
    row.append(ctl);
    if(editing['c'+c.id]){
      const f=el('div','tg-edit');
      const n=el('input');n.type='text';n.value=c.name;n.maxLength=60;n.setAttribute('aria-label','Tên nhóm');
      const id=el('input');id.type='text';id.value=c.chat_id;id.maxLength=64;id.setAttribute('aria-label','Chat ID');
      f.append(n,id,btn('Lưu','primary',async()=>{if(await act(()=>api('PATCH','/api/tg/chats/'+c.id,{name:n.value,chat_id:id.value}),'Đã lưu nhóm.'))delete editing['c'+c.id],render()}),btn('Hủy','ghost',()=>{delete editing['c'+c.id];render()}));
      row.append(f);
    }
    if(!c.bot)row.append(el('div','tg-sum warn','Chưa gán bot: nhóm này chưa nhận tín hiệu. Chọn bot ở ô bên trái.'));
    row.append(checkBlock(c.check));
    return row;
  }

  function render(){
    if(!data)return;
    syncLine();
    const bl=el('div','tg-list');
    if(data.bots.length===0)bl.append(el('div','tg-empty','Chưa có bot nào. Tạo bot ở @BotFather (/newbot), dán token vào ô bên dưới.'));
    for(const b of data.bots)bl.append(botRow(b));
    $('tgBots').replaceChildren(bl);
    const cl=el('div','tg-list');
    if(data.chats.length===0)cl.append(el('div','tg-empty','Chưa có nhóm/kênh nào.'));
    for(const c of data.chats)cl.append(chatRow(c));
    $('tgChats').replaceChildren(cl);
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
    const body={name:$('tgChatName').value,chat_id:$('tgChatId').value,bot:$('tgChatBot').value||null,reply_prev:$('tgChatReply').checked};
    if(await act(()=>api('POST','/api/tg/chats',body),body.bot?'Đã thêm nhóm. Bấm Kiểm tra để xem bot đã vào nhóm và đủ quyền chưa.':'Đã thêm nhóm (chưa gán bot).')){$('tgChatName').value='';$('tgChatId').value=''}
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
})();

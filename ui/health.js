// Phần "Cảnh báo hệ thống" trong mục 4 · Telegram của trang Cài đặt: chọn nhóm nhận cảnh báo, bật/tắt từng loại, ngưỡng phút, gửi thử.
// Chỉ dùng khi xem từ chính VPS. Cấu hình đồng bộ với Worker như bot/nhóm. Mọi chữ hiện ra đều đi qua textContent (không innerHTML).
(function(){
  const HDR={'content-type':'application/json','x-ocean-setup':'1'};
  const $=id=>document.getElementById(id);
  // Dựng lại một khung, phần đổi có hiệu ứng (ui/fx.js swap): dòng mới trượt vào, dòng mất thu lại, chữ đổi mờ vào.
  const swapFx=(box,fn)=>window.oceanFx?window.oceanFx.swap(box,fn):fn();
  const el=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e};
  const btn=(text,cls,fn)=>{const b=el('button','btn sm '+(cls||'ghost'),text);b.type='button';b.addEventListener('click',e=>{const r=fn(e);if(window.oceanFx)window.oceanFx.busy(b,r)});return b};
  const ago=s=>s<60?s+' giây':s<3600?Math.floor(s/60)+' phút':s<86400?Math.floor(s/3600)+' giờ':Math.floor(s/86400)+' ngày';
  const plain=t=>String(t).replace(/<[^>]*>/g,'').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&');
  let tg=null,hc=null,loading=false,busy=false,lastLoad=0,dirty=false;

  function msg(kind,text){const m=$('hcMsg');if(!m)return;m.textContent=text;m.className='msg sm'+(text?' '+kind:'')}
  const visible=()=>!$('setupView').hidden;
  async function api(method,path,body){
    const r=await fetch(path,method==='GET'?{cache:'no-store'}:{method,headers:HDR,body:JSON.stringify(body||{})});
    const d=await r.json().catch(()=>({ok:false,error:'Máy chủ trả dữ liệu không đọc được.'}));
    if(!r.ok||d.ok===false)throw new Error(d.error||('Lỗi '+r.status));
    return d;
  }
  async function load(){
    if(loading||!$('tgHealth'))return;
    loading=true;
    try{const [a,b]=await Promise.all([api('GET','/api/tg'),api('GET','/api/tg/health')]);tg=a;hc=b;lastLoad=Date.now();dirty=false;render()}
    catch(e){msg('bad','Không đọc được cấu hình cảnh báo: '+e.message)}
    finally{loading=false}
  }

  const LABEL={vps:'VPS mất liên lạc với Worker (Worker báo, vì VPS sập thì không tự báo được)',term:'Terminal mất liên lạc hoặc mất kết nối sàn',algo:'Algo Trading bị tắt trên terminal (cần EA bản mới)',tg:'Gửi tín hiệu sang Telegram bị lỗi hoặc ứ'};
  const MIN={vps:['vps_min',3,120],term:['term_min',1,120],tg:['tg_min',2,120]};

  function render(){
    if(!tg||!hc)return;
    const cfg=hc.health,box=$('tgHealth');
    const out=el('div','tg-list');
    // Nhóm nhận
    const chats=el('div','tg-row');
    chats.append(el('div','tg-name','Nhóm nhận cảnh báo'));
    if(tg.chats.length===0)chats.append(el('div','tg-empty','Chưa có nhóm nào. Thêm nhóm ở trên trước (nên dùng một nhóm riêng cho quản trị, không phải nhóm tín hiệu).'));
    for(const c of tg.chats){
      const l=el('label','tg-inl');const i=el('input');i.type='checkbox';i.dataset.chat=c.id;i.checked=cfg.chats.includes(c.id);
      if(!c.bot){i.disabled=!i.checked;i.title='Nhóm chưa gán bot'}
      i.addEventListener('change',()=>{dirty=true});
      l.append(i,document.createTextNode(' '+c.name+(c.bot?'':' (chưa gán bot)')+(c.enabled?'':' · đang tắt nhận tín hiệu')));
      chats.append(l,el('br'));
    }
    out.append(chats);
    // Loại cảnh báo
    const kinds=el('div','tg-row');
    kinds.append(el('div','tg-name','Loại cảnh báo'));
    for(const k of ['vps','term','algo','tg']){
      const line=el('div','tg-top');
      const l=el('label','tg-inl');const i=el('input');i.type='checkbox';i.dataset.k=k;i.checked=!!cfg[k];i.addEventListener('change',()=>{dirty=true});
      l.append(i,document.createTextNode(' '+LABEL[k]));line.append(l);
      if(MIN[k]){
        const [key,lo,hi]=MIN[k];
        const n=el('input');n.type='number';n.min=lo;n.max=hi;n.value=cfg[key];n.dataset.min=key;n.style.width='5em';n.setAttribute('aria-label','Số phút');n.addEventListener('input',()=>{dirty=true});
        const mn=el('span','hc-min');mn.append(el('span','hint','sau'),n,el('span','hint','phút'));line.append(mn);
      }
      kinds.append(line);
    }
    out.append(kinds);
    const act=el('div','tg-top');
    act.append(btn('Lưu cảnh báo','primary',save),btn('Gửi thử','ghost',test),el('span','tg-sp'));
    out.append(act);
    if(hc.missing&&hc.missing.length)out.append(el('div','tg-sum warn','Có '+hc.missing.length+' nhóm đã chọn không còn hoặc chưa gán bot: các nhóm đó sẽ không nhận cảnh báo.'));
    // Sự cố đang có
    const st=hc.status;
    if(st){
      const now=Math.floor(Date.now()/1000);
      const ul=el('ul','tg-res');ul.dataset.fxKey='active';
      for(const a of st.active||[])ul.append(el('li','fx-msg '+(a.sent?'bad':'warn'),plain(a.text)+' · từ '+ago(Math.max(0,now-a.since))+' trước'+(a.sent?'':' (chưa đủ ngưỡng để báo)')));
      for(const [id,e] of Object.entries(st.errors||{})){const c=tg.chats.find(x=>x.id===id);ul.append(el('li','fx-msg bad','Gửi cảnh báo tới "'+(c?c.name:id)+'" lỗi: '+e.error))}
      if(ul.childNodes.length)out.append(el('div','tg-name','Trên VPS này'),ul);
      else if(cfg.chats.length)out.append(el('div','tg-sum ok','Không có sự cố nào VPS này đang theo dõi.'));
    }
    swapFx(box,()=>box.replaceChildren(out));
  }

  async function save(){
    if(busy)return;busy=true;msg('warn','Đang lưu…');
    const body={chats:[...document.querySelectorAll('#tgHealth input[data-chat]')].filter(i=>i.checked).map(i=>i.dataset.chat)};
    for(const i of document.querySelectorAll('#tgHealth input[data-k]'))body[i.dataset.k]=i.checked;
    for(const i of document.querySelectorAll('#tgHealth input[data-min]'))body[i.dataset.min]=Number(i.value);
    try{await api('PATCH','/api/tg/health',body);msg('ok',body.chats.length?'Đã lưu. Bấm Gửi thử để xem nhóm nhận được tin chưa.':'Đã lưu: chưa chọn nhóm nào nên không gửi cảnh báo.');dirty=false;busy=false;await load()}
    catch(e){msg('bad',e.message)}
    finally{busy=false}
  }
  async function test(){
    if(busy)return;
    if(dirty){msg('warn','Bấm Lưu cảnh báo trước rồi mới gửi thử.');return}
    busy=true;msg('warn','Đang gửi tin thử…');
    try{const r=await api('POST','/api/tg/health/test');const bad=r.results.filter(x=>!x.ok);
      msg(bad.length?'bad':'ok',bad.length?'Chưa gửi được tới: '+bad.map(x=>x.name+' ('+x.error+')').join(', '):'Đã gửi tin thử tới '+r.results.length+' nhóm.')}
    catch(e){msg('bad',e.message)}
    finally{busy=false}
  }

  const prev=window.onData;let shown=false;
  window.onData=(i,d)=>{
    if(typeof prev==='function')prev(i,d);
    const v=visible();
    if(v&&!shown)load();
    else if(v&&!dirty&&Date.now()-lastLoad>20000&&!$('tgHealth').contains(document.activeElement))load();
    shown=v;
  };
  window.addEventListener('hashchange',()=>{setTimeout(()=>{const v=visible();if(v&&!shown)load();shown=v},0)});
  // Nhóm vừa thêm/xóa ở phần trên: tải lại danh sách nhóm của phần cảnh báo.
  const tgMsg=$('tgMsg');
  if(tgMsg)new MutationObserver(()=>{if(visible()&&!dirty)setTimeout(load,300)}).observe(tgMsg,{childList:true,characterData:true,subtree:true});
  window.hcReload=load;
})();

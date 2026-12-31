// 0.2.4 (terminal-health): mục "Tình trạng terminal" ở trang Cài đặt (#setup) và ô "Terminal x/y" ở trang chính.
// Trang Cài đặt: GET /api/terms (chỉ từ chính VPS) mỗi 5 giây khi đang mở: ô tổng (đang nối / có lỗi / cần xem / mất kết nối), dòng Gateway,
// thẻ từng terminal với lỗi đang gặp + cách sửa + bản cài đang tự sửa gì, nút Xóa terminal (chỉ bật khi EA đã mất kết nối ≥ 60 giây; Server
// kiểm lại), số ngày tự gỡ terminal im lặng. Trang chính: ô đếm terminal đang nối cạnh tiêu đề (bấm vào thì tới bảng, chỉ trên VPS).
// Mọi chữ đi qua textContent (không innerHTML).
(function(){
  const HDR={'content-type':'application/json','x-ocean-setup':'1'};
  const $=id=>document.getElementById(id);
  const el=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e};
  const askFx=(m,o)=>window.oceanFx&&window.oceanFx.confirm?window.oceanFx.confirm(m,o):Promise.resolve(window.confirm(m));
  const busyFx=(b,p)=>{if(window.oceanFx&&window.oceanFx.busy)window.oceanFx.busy(b,p);return p};
  const swapFx=(box,fn)=>window.oceanFx?window.oceanFx.swap(box,fn):fn();
  const ago=s=>s<60?s+' giây':s<3600?Math.floor(s/60)+' phút':s<86400?Math.floor(s/3600)+' giờ':Math.floor(s/86400)+' ngày';
  const when=u=>new Date(u*1000).toLocaleString('vi-VN',{hour12:false,day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'});
  let local=false;

  // ---- Trang chính: ô "Terminal 3/4 đang nối" cạnh tiêu đề ----
  function headPill(d){
    const P=$('termPill');if(!P)return;
    const T=(d&&d.terminals)||[];
    if(!T.length){P.hidden=true;return}
    const on=T.filter(t=>t.online).length,bad=T.filter(t=>t.health&&(t.health.state==='bad')).length;
    P.hidden=false;
    P.textContent=on+'/'+T.length+' đang nối'+(bad?' · '+bad+' lỗi':'');
    P.className='pill '+(on===T.length&&!bad?'ok':on?'warn':'bad');
    P.title=local?'Xem tình trạng từng terminal và xóa terminal không dùng nữa':'';
    if(local)P.setAttribute('href','#setup');else P.removeAttribute('href');
  }
  const prevOnData=window.onData;
  window.onData=function(info,d){
    local=!!(info&&info.local);
    try{headPill(d)}catch{}
    if(typeof prevOnData==='function')return prevOnData(info,d);
  };
  const pill=$('termPill');
  if(pill)pill.addEventListener('click',()=>{if(!local)return;setTimeout(()=>{const s=$('secTerms');if(s&&s.scrollIntoView)s.scrollIntoView({behavior:'smooth',block:'start'})},350)});

  // ---- Trang Cài đặt: bảng đầy đủ ----
  const card=$('secTerms');
  if(!card)return;
  const visible=()=>location.hash==='#setup'&&$('setupView')&&!$('setupView').hidden;
  let timer=null,board=null;
  const STATE={ok:'Đang chạy tốt',warn:'Cần xem',bad:'Có lỗi',off:'Mất kết nối'};
  function msg(kind,text){const m=$('tmMsg');m.textContent=text;m.className='msg sm'+(text?' '+kind:'')}

  function issue(x){
    const li=el('li',x.level);li.dataset.code=x.code;li.append(el('span',null,x.text));
    if(x.fix)li.append(el('small',null,'Cách sửa: '+x.fix));
    if(x.auto)li.append(el('small',null,'Tự sửa: '+x.auto));
    return li}
  function tile(cls,num,label){const t=el('div','tm-tile '+cls);t.append(el('b',null,String(num)),el('span',null,label));return t}
  function termCard(r){
    const c=el('div','tm-card '+r.state);c.dataset.tid=r.tid;c.dataset.fxKey='tm-'+r.key;
    const hd=el('div','tm-head');
    hd.append(el('span','tm-dot '+(r.online?r.state:'off')),el('b',null,r.login?'#'+r.login:r.tid));
    if(r.platform)hd.append(el('span','tm-badge',r.platform));
    hd.append(el('span','tm-badge',r.ea_ver?'EA '+r.ea_ver:'EA ?'));
    if(r.drops24h){const b=el('span','tm-badge','rớt '+r.drops24h+' lần/24h');b.title='Số lần mất kết nối trong 24 giờ qua';hd.append(b)}
    c.append(hd,el('div','tm-state '+r.state,r.title));
    const m=el('div','tm-meta');
    const row=(k,v)=>m.append(el('span',null,k),el('span',null,v));
    row('Sàn',r.server||'?');
    row('Ping cuối',r.online?'vừa xong ('+ago(r.ago_sec)+' trước)':when(r.last_seen)+' · '+ago(r.ago_sec)+' trước');
    row('Nối lần đầu',when(r.first_seen));
    if(r.login&&r.tid!==r.login+'@'+(r.server||''))row('Mã terminal',r.tid);
    c.append(m);
    if(r.issues.length){const u=el('ul','tm-iss');u.append(...r.issues.map(issue));c.append(u)}
    const del=el('div','tm-del');
    const b=el('button','btn sm danger','Xóa terminal');b.type='button';b.dataset.tid=r.tid;b.dataset.name=r.login?'#'+r.login:r.tid;
    b.disabled=!r.can_delete;b.title=r.can_delete?'Xóa terminal này khỏi danh sách':r.delete_why;
    del.append(b);if(!r.can_delete)del.append(el('small',null,r.delete_why));
    c.append(del);
    return c}

  function render(b){
    board=b;
    const B=$('tmBody');
    swapFx(B,()=>{
      const out=[];
      const sum=el('div','tm-sum');
      sum.append(tile(b.total&&b.online===b.total?'ok':b.online?'warn':'bad',b.online+'/'+b.total,'đang kết nối'),tile(b.bad?'bad':'ok',b.bad,'có lỗi'),tile(b.warn?'warn':'ok',b.warn,'cần xem'),tile(b.offline?'off':'ok',b.offline,'mất kết nối'));
      out.push(sum);
      const gw=el('div','tm-gw '+b.gateway.state);gw.append(el('b',null,'Gateway'),el('span',null,b.gateway.text));out.push(gw);
      for(const x of (b.common||[]))if(x.code!=='gateway_down'&&x.code!=='gateway_error'){const u=el('ul','tm-iss');u.style.marginBottom='10px';u.append(issue(x));out.push(u)}
      if(!b.rows.length)out.push(el('div','empty','Chưa có EA nào kết nối Gateway.'));
      else{const g=el('div','tm-grid');g.append(...b.rows.map(termCard));out.push(g)}
      if(b.recent&&b.recent.length){
        const box=el('div','hint');box.append(el('b',null,'Đã xóa gần đây'));
        const u=el('ul','tm-log');u.append(...b.recent.map(x=>el('li',null,when(x.at)+': '+(x.login?'#'+x.login:x.tid)+' ('+(x.by==='auto'?'tự gỡ':x.by==='worker'?'xóa ở trang Worker':'xóa ở trang này')+', đã im lặng '+ago(x.silentSec)+')')));
        box.append(u);out.push(box)}
      B.replaceChildren(...out)});
    const f=$('tmForget');if(document.activeElement!==f)f.value=String(b.forgetDays);
  }

  async function load(){
    clearTimeout(timer);
    if(!visible()){timer=setTimeout(load,3000);return}
    try{
      const r=await fetch('/api/terms',{cache:'no-store'});
      if(r.status===403||r.status===404){card.hidden=true;return}
      if(!r.ok)throw new Error('HTTP '+r.status);
      card.hidden=false;render(await r.json());
    }catch(e){msg('bad','Không đọc được tình trạng terminal: '+e.message)}
    timer=setTimeout(load,5000);
  }

  $('tmBody').addEventListener('click',async ev=>{
    const b=ev.target&&ev.target.closest?ev.target.closest('button[data-tid]'):null;
    if(!b||b.disabled)return;
    const name=b.dataset.name;
    const ok=await askFx('Xóa terminal '+name+' khỏi danh sách? Chỉ xóa được khi EA đã mất kết nối. EA nối lại thì terminal tự hiện lại; cài đặt riêng của tài khoản (bật/tắt từ xa, input, lọc symbol/khung) vẫn giữ. Trang Worker cũng gỡ tài khoản này khỏi tab Bật/tắt EA nếu không còn terminal nào dùng nó.',{ok:'Xóa',danger:true});
    if(!ok)return;
    try{
      const r=await busyFx(b,fetch('/api/terms/delete',{method:'POST',headers:HDR,body:JSON.stringify({tid:b.dataset.tid})}));
      const d=await r.json().catch(()=>({ok:false}));
      if(d.board)render(d.board);
      if(!r.ok||!d.ok){msg('bad',d.message||('Lỗi '+r.status));return}
      msg('ok','Đã xóa terminal '+name+'.'+(d.login_gone?' Tài khoản này không còn terminal nào: đã báo Worker gỡ khỏi tab Bật/tắt EA.':''));
    }catch(e){msg('bad','Không gọi được Server: '+e.message)}
  });
  $('tmSave').addEventListener('click',async()=>{
    const v=$('tmForget').value.trim();
    try{
      const r=await busyFx($('tmSave'),fetch('/api/terms',{method:'PATCH',headers:HDR,body:JSON.stringify({forgetDays:v===''?7:Number(v)})}));
      const d=await r.json().catch(()=>({ok:false}));
      if(!r.ok||!d.ok){msg('bad',d.message||('Lỗi '+r.status));return}
      render(d.board);
      msg('ok',d.forgetDays>0?'Đã lưu: tự gỡ terminal im lặng quá '+d.forgetDays+' ngày.':'Đã tắt tự gỡ terminal.');
    }catch(e){msg('bad','Không gọi được Server: '+e.message)}
  });
  $('tmRefresh').addEventListener('click',()=>{msg('','');load()});
  window.addEventListener('hashchange',()=>{clearTimeout(timer);timer=setTimeout(load,300)});
  timer=setTimeout(load,500);
})();

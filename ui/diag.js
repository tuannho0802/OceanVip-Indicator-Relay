// Mục "Chẩn đoán" ở trang Cài đặt (#setup): tóm tắt nhanh tình trạng (hàng đợi Telegram/Zalo, ảnh chart, tín hiệu khuôn lạ,
// terminal, số cảnh báo/lỗi gần đây), nút tải gói chẩn đoán (.json, không chứa khóa) và nút bật log chi tiết 30 phút.
// Chỉ chạy khi xem từ chính VPS (Server trả 403 cho người xem từ xa). Mọi chữ đi qua textContent (không innerHTML).
(function(){
  const HDR={'content-type':'application/json','x-ocean-setup':'1'};
  const $=id=>document.getElementById(id);
  const card=$('diagCard');
  if(!card)return;
  const el=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e};
  const visible=()=>location.hash==='#setup'&&!$('setupView').hidden;
  let timer=null,data=null;
  function msg(kind,text){const m=$('diagMsg');m.textContent=text;m.className='msg sm'+(text?' '+kind:'')}
  const sum=o=>Object.values(o||{}).reduce((a,b)=>a+(typeof b==='number'?b:0),0);
  const ago=s=>s===null||s===undefined?'':s<90?s+' giây trước':s<5400?Math.round(s/60)+' phút trước':s<172800?Math.round(s/3600)+' giờ trước':Math.round(s/86400)+' ngày trước';

  // Mỗi dòng: [mức ok/warn/bad, chữ]. Chỉ nêu điều người dùng cần biết; chi tiết nằm trong tệp tải về.
  function lines(d){
    const L=[];
    const sig=d.signals||{};
    if(sig.last)L.push(['ok','Tín hiệu mới nhất: #'+sig.last.id+' '+(sig.last.symbol||'')+' '+(sig.last.tf||'')+' ('+ago(sig.last.ago_sec)+')']);
    else if(!sig.error)L.push(['warn','Chưa nhận tín hiệu nào']);
    const unk=(sig.last24h||{}).unknown||0;
    if(unk>0)L.push(['warn',unk+' alert trong 24 giờ không đọc được (khuôn lạ). Lý do gần nhất: '+((sig.unknown_recent||[])[0]||{}).reason]);
    const out=d.telegram_zalo||{};
    for(const ch of ['telegram','zalo']){
      const st=(out.last24h||{})[ch];if(!st)continue;
      const bad=(st.failed||0)+(st.expired||0);
      L.push([bad>0?'bad':'ok',(ch==='zalo'?'Zalo':'Telegram')+' 24 giờ: đã gửi '+((st.sent||0)+(st.remote||0))+(bad?', lỗi '+bad:'')+(st.skipped?', bỏ qua '+st.skipped:'')]);
    }
    if(out.pending>0)L.push([out.oldest_pending_age_sec>120?'bad':'warn',out.pending+' tin đang chờ gửi (lâu nhất '+ago(out.oldest_pending_age_sec)+')']);
    const p=(out.problems||[])[0];
    if(p&&p.error)L.push(['bad','Lỗi gửi gần nhất: '+p.error+' ('+ago(p.ago_sec)+')']);
    const ch=(d.chart||{}).last24h||{};
    const chBad=sum(Object.fromEntries(Object.entries(ch).map(([k,v])=>[k,(v.failed||0)+(v.expired||0)])));
    if(chBad>0)L.push(['warn','Ảnh chart 24 giờ: '+chBad+' ảnh không gửi được']);
    const t=(d.ea||{}).terminals||[];
    const on=t.filter(x=>x.last_seen_ago_sec<=60).length;
    if(t.length)L.push([on?'ok':'warn','Terminal: '+on+'/'+t.length+' đang kết nối']);
    const db=d.db||{};
    if(db.quick_check&&db.quick_check!=='ok')L.push(['bad','Tệp dữ liệu có lỗi: '+db.quick_check]);
    const lc=(d.logs||{}).counts;
    if(lc)L.push([lc.error?'bad':lc.warn?'warn':'ok','Log gần đây: '+lc.error+' lỗi, '+lc.warn+' cảnh báo']);
    const cfg=d.config||{};
    if(cfg.debug_until)L.push(['warn','Đang bật log chi tiết tới '+new Date(cfg.debug_until).toLocaleTimeString('vi-VN',{hour12:false})]);
    return L;
  }

  function render(d){
    data=d;card.hidden=false;
    $('diagStatus').replaceChildren(...lines(d).map(([k,t])=>el('li',k,t)));
    const rp=((d.logs||{}).recent_problems||[]).slice(-40);
    $('diagLog').textContent=rp.length?rp.map(x=>x.at.replace('T',' ').slice(0,19)+' '+x.level.toUpperCase()+' '+x.msg).join('\n'):'(không có cảnh báo/lỗi nào gần đây)';
    $('diagDebug').textContent=(d.config||{}).debug_until?'Tắt log chi tiết':'Bật log chi tiết 30 phút';
  }

  async function load(){
    clearTimeout(timer);
    if(!visible()){timer=setTimeout(load,3000);return}
    try{
      const r=await fetch('/api/diag',{cache:'no-store'});
      if(r.status===403||r.status===404){card.hidden=true;return}
      if(!r.ok)throw new Error('HTTP '+r.status);
      render(await r.json());
    }catch(e){msg('bad','Không đọc được chẩn đoán: '+e.message)}
    timer=setTimeout(load,60000);
  }

  $('diagRefresh').addEventListener('click',()=>{msg('','');load()});
  $('diagDebug').addEventListener('click',async()=>{
    const on=!!(data&&data.config&&data.config.debug_until);
    try{
      const r=await fetch('/api/diag/debug',{method:'POST',headers:HDR,body:JSON.stringify({minutes:on?0:30})});
      const d=await r.json().catch(()=>({ok:false}));
      if(!r.ok||!d.ok){msg('bad',d.error||('Lỗi '+r.status));return}
      msg('ok',d.debugUntil?'Đã bật log chi tiết tới '+new Date(d.debugUntil).toLocaleTimeString('vi-VN',{hour12:false})+'. Làm lại thao tác bị lỗi rồi tải gói chẩn đoán.':'Đã tắt log chi tiết.');
      load();
    }catch(e){msg('bad','Không gọi được Server: '+e.message)}
  });
  window.addEventListener('hashchange',()=>{clearTimeout(timer);timer=setTimeout(load,300)});
  timer=setTimeout(load,700);
})();

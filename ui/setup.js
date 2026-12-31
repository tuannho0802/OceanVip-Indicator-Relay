// Trang Cài đặt (#setup). Chỉ hiện khi xem từ chính VPS (server báo info.local); người xem từ xa không thấy nút này.
// Mọi chữ hiện ra đều đi qua textContent (không innerHTML) nên dữ liệu lạ không thể chèn HTML.
(function(){
  const HDR={'content-type':'application/json','x-ocean-setup':'1'};
  // Tự chứa helper (không dựa vào app.js) để thứ tự nạp tệp không ảnh hưởng.
  const $=id=>document.getElementById(id);
  // Dựng lại một khung, phần đổi có hiệu ứng (ui/fx.js swap): dòng mới trượt vào, dòng mất thu lại, chữ đổi mờ vào.
  const swapFx=(box,fn)=>window.oceanFx?window.oceanFx.swap(box,fn):fn();
  // Hộp xác nhận có hiệu ứng (ui/fx.js); thiếu fx.js thì dùng window.confirm.
  const askFx=(m,o)=>window.oceanFx&&window.oceanFx.confirm?window.oceanFx.confirm(m,o):Promise.resolve(window.confirm(m));
  const el=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e};
  const ago=s=>s<60?s+'s':s<3600?Math.floor(s/60)+'m':s<86400?Math.floor(s/3600)+'h':Math.floor(s/86400)+'d';
  let info=null,live=null,loaded=false,autoOpened=false,saving=false,gwPort=null;

  // Lệnh cho MT4 (chuyển cổng 80 -> cổng Gateway): số cổng cuối lệnh luôn theo cổng Gateway đang dùng.
  function mt4Ports(port){
    $('mt4Cmd').textContent='netsh interface portproxy add v4tov4 listenaddress=127.0.0.1 listenport=80 connectaddress=127.0.0.1 connectport='+port;
    $('mt4Row').textContent='127.0.0.1  80  127.0.0.1  '+port;
  }

  const isSetup=()=>location.hash==='#setup'&&!!info&&info.local===true;

  function route(){
    const on=isSetup();
    $('app').hidden=on;$('setupView').hidden=!on;
    $('banner').hidden=on||!(info&&info.local&&info.needsSetup);
    if(on&&!loaded)load();
    if(on)renderChecks();
  }

  function msg(kind,text){const m=$('setupMsg');m.textContent=text;m.className='msg'+(text?' '+kind:'')}

  function fill(v){
    $('codeCurrent').textContent=v.connected
      ?'Đang dùng: Server ID "'+v.serverId+'"'+(v.workerUrl?' · Worker '+v.workerUrl.replace(/^https:\/\//,''):'')+(v.source==='env'?' (đặt trong server.env)':'')
      :'Chưa kết nối. Dán mã của bạn vào ô bên dưới.';
    $('btnDisc').hidden=!v.connected;
    $('fCode').value='';
    $('fAccounts').value=(v.accounts||[]).join(', ');
    $('fMap').value=v.symbolMap?Object.entries(v.symbolMap).map(([a,b])=>a+'='+b).join(', '):'';
    $('fTfs').value=v.tfs&&v.tfs.length?v.tfs.join(','):'';
    $('fSyms').value=v.symbolFilter||'';
    const rs=Object.entries(v.remoteSymbols||{});
    $('symsRemote').hidden=rs.length===0;
    $('symsRemote').textContent=rs.length?'Worker đang đặt (thắng ô trên): '+rs.map(([a,b])=>a+': '+b).join(' · '):'';
    $('fTfsAcc').value=v.tfFilter||'';
    const rt=Object.entries(v.remoteTfs||{});
    $('tfsRemote').hidden=rt.length===0;
    $('tfsRemote').textContent=rt.length?'Worker đang đặt (thắng ô trên): '+rt.map(([a,b])=>a+': '+b).join(' · '):'';
    // Cổng Gateway: để trống = mặc định. Địa chỉ cần thêm vào Allow WebRequest của MT5 luôn theo cổng đang dùng.
    gwPort=v.gatewayPort;
    $('fPort').value=v.gatewayPort===v.defaultGatewayPort?'':String(v.gatewayPort);
    $('fPort').placeholder='mặc định '+v.defaultGatewayPort;
    $('fRet').value=v.retentionDays===v.defaultRetentionDays?'':String(v.retentionDays);
    $('fRet').placeholder='mặc định '+v.defaultRetentionDays;
    // Lọc trùng giá (0.2.3): ô trống = mặc định của bộ cài.
    const dd=v.dedup||{on:true,tol:0,min:15},d0=v.defaultDedup||{on:true,tol:0,min:15};
    $('fDdOn').checked=dd.on!==false;
    $('fDdTol').value=dd.tol===d0.tol?'':String(dd.tol);
    $('fDdTol').placeholder='mặc định '+d0.tol;
    $('fDdMin').value=dd.min===d0.min?'':String(dd.min);
    $('fDdMin').placeholder='mặc định '+d0.min;
    const ddCustom=dd.on!==d0.on||dd.tol!==d0.tol||dd.min!==d0.min;
    $('gwUrl').textContent='http://127.0.0.1:'+v.gatewayPort;
    mt4Ports(v.gatewayPort);
    if(v.symbolMap||(v.tfs&&v.tfs.length)||v.symbolFilter||v.tfFilter||v.gatewayPort!==v.defaultGatewayPort||v.retentionDays!==v.defaultRetentionDays||ddCustom)$('adv').open=true;
    // 0.2.4 (filter-ui): bộ chọn bấm-chọn (ui/pick.js) đọc lại các ô vừa nạp; tóm tắt bộ lọc hiện ngay trên dòng tiêu đề mục Nâng cao.
    known=Array.isArray(v.knownAccounts)?v.knownAccounts:[];
    $('fRet').setAttribute('data-pick-default',String(v.defaultRetentionDays));
    $('fDdTol').setAttribute('data-pick-default',String(d0.tol));
    $('fDdMin').setAttribute('data-pick-default',String(d0.min));
    advSummary(v);
    if(window.oceanPick)window.oceanPick.refresh(true);
  }

  // Tóm tắt bộ lọc đang áp dụng trên dòng tiêu đề mục Nâng cao (nhìn thấy cả khi mục đang gập).
  function advSummary(v){
    const n=t=>String(t||'').split(/\n/).filter(x=>x.trim()).length,P=[];
    if(v.tfs&&v.tfs.length)P.push('khung chung '+v.tfs.join(','));
    if(v.tfFilter)P.push('khung theo '+n(v.tfFilter)+' tài khoản');
    if(v.symbolFilter)P.push('symbol theo '+n(v.symbolFilter)+' tài khoản');
    if(v.symbolMap)P.push('đổi tên '+Object.keys(v.symbolMap).length+' symbol');
    const s=$('advSum');if(!s)return;
    s.textContent=P.length?'Đang lọc: '+P.join(' · '):'Chưa lọc: nhận mọi khung, mọi symbol';
    s.classList.toggle('off',!P.length);
  }

  // Gợi ý cho bộ chọn: tài khoản đã thấy trên máy (đủ số, chỉ /api/setup trả cho người ngồi trên VPS), symbol có trong tín hiệu,
  // tên symbol ở sàn (lệnh đang mở / lệnh chờ của EA). Gợi ý đổi (terminal mới, tín hiệu mới) thì bộ chọn vẽ lại khi không đang gõ.
  let known=[],pickSig='';
  const words=v=>String(v||'').split(/[\s,;:=|]+/).map(x=>x.trim()).filter(Boolean);
  if(window.oceanPick){
    window.oceanPick.source('accounts',()=>{
      const out=known.map(a=>({v:String(a.login),note:(a.online?'đang online':'offline')+(a.server?' · '+a.server:'')}));
      for(const x of words($('fAccounts').value))if(/^\d{3,12}$/.test(x))out.push({v:x,note:'trong mục 2'});
      for(const x of words($('fSyms').value+' '+$('fTfsAcc').value))if(/^\d{3,12}$/.test(x))out.push({v:x,note:'đã đặt lọc'});
      return out});
    window.oceanPick.source('symbols',()=>{
      const out=[];
      if(live)for(const sg of live.signals||[])if(sg.symbol)out.push({v:sg.symbol,note:'có trong tín hiệu'});
      for(const p of words($('fMap').value).filter((_x,i)=>i%2===0))out.push({v:p,note:'đã đổi tên'});
      return out});
    window.oceanPick.source('brokerSymbols',()=>{
      const out=[];
      if(live)for(const t of live.terminals||[])for(const x of (t.positions||[]).concat(t.orders||[]))if(x&&x.symbol)out.push({v:x.symbol,note:'ở sàn'+(t.login?' #'+t.login:'')});
      return out});
  }
  function pickData(){
    if(!window.oceanPick||!live)return;
    const sig=(live.signals||[]).map(x=>x.symbol).join()+'|'+(live.terminals||[]).map(t=>t.login+(t.online?1:0)+(t.positions||[]).map(p=>p.symbol).join()).join();
    if(sig===pickSig)return;pickSig=sig;window.oceanPick.refresh(true);
  }

  async function load(){
    try{
      const r=await fetch('/api/setup',{cache:'no-store'});
      if(!r.ok)throw new Error('HTTP '+r.status);
      fill(await r.json());loaded=true;
    }catch(e){msg('bad','Không đọc được cài đặt hiện tại: '+e.message)}
  }

  function check(kind,text){const li=el('li',kind,text);return li}
  function renderChecks(){
    if(!info)return;
    const L=[];
    L.push(check('ok','Server đang chạy (phiên bản '+info.version+')'));
    const w=info.worker;
    if(!w)L.push(check('warn','Chưa kết nối Worker: dán mã kết nối ở bước 1'));
    else if(w.lastPollAgoSec!==null&&!w.error)L.push(check('ok','Đã kết nối Worker (liên lạc lần cuối '+ago(w.lastPollAgoSec)+' trước)'));
    else L.push(check('bad','Chưa thông với Worker: '+(w.error||'đang thử kết nối…')));
    if(w){
      const t=info.tunnel;
      if(t&&t.state==='ok')L.push(check('ok','Tunnel đang hoạt động: '+t.url+(t.checkedAgoSec!==null?' (kiểm tra '+ago(t.checkedAgoSec)+' trước'+(t.rttMs!==null?', '+t.rttMs+' ms':'')+')':'')));
      else if(t&&t.state==='down')L.push(check('bad','Tunnel đã rớt'+(t.lastUrl?': địa chỉ '+t.lastUrl+' không còn dùng được':'')+(t.error?' ('+t.error+')':'')+'. cloudflared vừa thoát nên Server đang tạo tunnel mới và sẽ báo địa chỉ mới cho Worker. Trong lúc này Server vẫn kéo tín hiệu từ Worker'+(t.restarts?' (đã chạy lại tunnel '+t.restarts+' lần)':'')+'.'));
      else if(t)L.push(check('warn','Đang tạo/kiểm tra tunnel'+(t.lastUrl?' '+t.lastUrl:'')+' (mất vài chục giây). Địa chỉ chỉ được báo cho Worker sau khi cloudflared nối tới Cloudflare.'+(t.restarts?' Đã chạy lại '+t.restarts+' lần'+(t.error?', lần gần nhất: '+t.error:'')+'.':'')));
      else if(info.baseUrl)L.push(check('ok','Địa chỉ nhận tín hiệu: '+info.baseUrl));
      else L.push(check('warn','Đang tạo địa chỉ công khai (mất vài chục giây). Trong lúc này Server vẫn tự lấy tín hiệu từ Worker.'));
    }
    const g=info.gateway;
    if(g){
      if(g.lastSeenAgoSec===null||g.lastSeenAgoSec>30)L.push(check('warn','Chưa thấy Gateway báo về: Gateway chưa chạy, hoặc là bản cũ (chạy lại bộ cài mới nhất)'));
      else if(g.error)L.push(check('bad','Gateway chưa mở được cổng '+g.port+': '+g.error+'. Đổi sang cổng khác ở mục Nâng cao'+(g.listening?' (tạm giữ cổng '+g.listening+')':'')));
      else if(g.listening===g.port){$('gwUrl').textContent='http://127.0.0.1:'+g.port;mt4Ports(g.port);L.push(check('ok','Gateway đang nghe cổng '+g.port+' (địa chỉ cho MT5: http://127.0.0.1:'+g.port+')'))}
      else L.push(check('warn','Gateway đang chuyển sang cổng '+g.port+'…'));
      // 0.2.4: Gateway từng tắt và được bật lại (vòng giám sát của Gateway, hoặc Server tự bật lại tác vụ).
      const w=g.watch,ago=s=>s<90?s+' giây':s<5400?Math.round(s/60)+' phút':Math.round(s/3600)+' giờ';
      if(w){
        if(w.lastStartOk===false)L.push(check('bad','Server thử bật lại Gateway nhưng lỗi ('+ago(w.lastStartAgoSec||0)+' trước). Mở mục "Dùng MT4?" › Kiểm tra kết nối hoặc chạy bộ cài mới nhất.'));
        else if(w.starts>0)L.push(check('warn','Gateway từng dừng hẳn: Server đã tự bật lại '+w.starts+' lần, gần nhất '+ago(w.lastStartAgoSec||0)+' trước.'));
        if(w.run>1)L.push(check('warn','Gateway đã tự chạy lại '+(w.run-1)+' lần từ lúc tác vụ bắt đầu (lần trước thoát mã '+(w.lastExit??'?')+'). Lý do ở dòng ERROR trong gateway.log.'));
      }
    }
    const on=live?live.terminals.filter(t=>t.online).length:0;
    L.push(on>0?check('ok',on+' terminal MT5 đang online'):check('warn','Chưa thấy EA nào: làm bước 3 trong MT5. Dùng MT4 mà Experts báo err=5200: mở mục "Dùng MT4?" ở bước 3'));
    // Chuyển cổng 80 cho MT4 (mt4port.js): chỉ có dòng khi máy dùng MT4 hoặc đã bấm Kiểm tra.
    const m4=window.oceanMt4&&window.oceanMt4.line();
    if(m4)L.push(check(m4[0],m4[1]));
    L.forEach(x=>x.classList.add('fx-msg'));swapFx($('checks'),()=>$('checks').replaceChildren(...L));
  }

  window.oceanSetupRefresh=()=>{if(isSetup())renderChecks()};

  async function post(body){
    if(saving)return;
    saving=true;$('btnSave').disabled=true;$('btnDisc').disabled=true;
    msg('warn','Đang lưu và kiểm tra kết nối… (có thể mất vài giây)');
    try{
      const r=await fetch('/api/setup',{method:'POST',headers:HDR,body:JSON.stringify(body)});
      const d=await r.json().catch(()=>({ok:false,error:'Máy chủ trả dữ liệu không đọc được.'}));
      if(!r.ok||!d.ok){msg('bad',d.error||('Lỗi '+r.status));return}
      const before=gwPort;
      fill(d.view);
      const portNote=(before!==null&&d.view.gatewayPort!==before)?' Cổng Gateway đã đổi sang '+d.view.gatewayPort+': thêm http://127.0.0.1:'+d.view.gatewayPort+' vào Allow WebRequest của MT5 và sửa InpGateway của EA (bước 3).':'';
      if(d.worker===null)msg('ok','Đã lưu cài đặt.'+portNote);
      else if(d.worker.ok)msg('ok','Đã lưu và kết nối Worker thành công. Từ giờ tín hiệu TradingView sẽ về máy này.'+portNote);
      else msg('warn','Đã lưu, nhưng chưa kết nối được Worker: '+(d.worker.error||'không rõ lý do')+'. Kiểm tra lại mã kết nối (hoặc xin người quản trị cấp lại).'+portNote);
    }catch(e){msg('bad','Không gọi được Server: '+e.message)}
    finally{saving=false;$('btnSave').disabled=false;$('btnDisc').disabled=false}
  }

  $('btnSave').addEventListener('click',()=>{
    const b={},code=$('fCode').value.trim();
    if(code)b.connectCode=code;
    b.accounts=$('fAccounts').value;
    b.symbolMap=$('fMap').value.trim()===''?null:$('fMap').value;
    b.tfs=$('fTfs').value.trim()===''?null:$('fTfs').value;
    b.symbolFilter=$('fSyms').value.trim()===''?null:$('fSyms').value;
    b.tfFilter=$('fTfsAcc').value.trim()===''?null:$('fTfsAcc').value;
    b.gatewayPort=$('fPort').value.trim()===''?null:$('fPort').value.trim();
    b.retentionDays=$('fRet').value.trim()===''?null:$('fRet').value.trim();
    b.dedupOn=$('fDdOn').checked?null:false;
    b.dedupTol=$('fDdTol').value.trim()===''?null:$('fDdTol').value.trim();
    b.dedupMin=$('fDdMin').value.trim()===''?null:$('fDdMin').value.trim();
    const p=post(b);if(window.oceanFx)window.oceanFx.busy($('btnSave'),p);
  });
  $('btnDisc').addEventListener('click',()=>{
    askFx('Ngắt kết nối Worker? Máy này sẽ không nhận tín hiệu cho tới khi bạn dán mã lại.',{ok:'Ngắt kết nối',danger:true}).then(ok=>{if(ok)post({connectCode:''})});
  });
  $('btnPortFocus').addEventListener('click',()=>{$('adv').open=true;if($('fPort').scrollIntoView)$('fPort').scrollIntoView({block:'center'});$('fPort').focus()});
  $('btnCopy').addEventListener('click',async()=>{
    const t=$('gwUrl').textContent;
    try{await navigator.clipboard.writeText(t);$('btnCopy').textContent='Đã chép'}
    catch{const r=document.createRange();r.selectNodeContents($('gwUrl'));const s=getSelection();s.removeAllRanges();s.addRange(r);$('btnCopy').textContent='Bôi đen xong, bấm Ctrl+C'}
    setTimeout(()=>{$('btnCopy').textContent='Chép'},2500);
  });

  document.querySelectorAll('[data-copy]').forEach(b=>b.addEventListener('click',async()=>{
    const src=$(b.getAttribute('data-copy'));if(!src)return;
    try{await navigator.clipboard.writeText(src.textContent);b.textContent='Đã chép'}
    catch{const r=document.createRange();r.selectNodeContents(src);const s=getSelection();s.removeAllRanges();s.addRange(r);b.textContent='Bôi đen xong, bấm Ctrl+C'}
    setTimeout(()=>{b.textContent='Chép'},2500);
  }));

  // Dọn log tín hiệu: chỉ hiện khi xem từ chính VPS (server chỉ trả info.retention cho người ngồi trên VPS).
  function logMsg(kind,text){const m=$('logMsg');m.textContent=text;m.className='msg sm'+(text?' '+kind:'')}
  function renderLogTools(i){
    const r=i&&i.local?i.retention:null;
    $('logTools').hidden=!r;
    if(!r)return;
    const parts=['Đang lưu '+r.count+' tín hiệu'];
    parts.push(r.days>0?'tự xóa sau '+r.days+' ngày (mỗi ngày lúc '+String(r.hour).padStart(2,'0')+':00)':'không tự xóa');
    if(r.lastAt!==null)parts.push('lần dọn gần nhất '+ago(Math.max(0,i.now-r.lastAt))+' trước, xóa '+r.lastDeleted+(r.lastAuto?' (tự động)':' (thủ công)'));
    $('logInfo').textContent=parts.join(' · ');
  }
  let purging=false;
  async function purge(body,what){
    if(purging)return;
    if(!await askFx('Xóa '+what+'? Tín hiệu còn hạn giao cho EA được giữ lại. Không hoàn tác được.',{ok:'Xóa',danger:true}))return;
    purging=true;$('btnPurgeN').disabled=true;$('btnPurgeAll').disabled=true;logMsg('warn','Đang xóa…');
    try{
      const r=await fetch('/api/signals/purge',{method:'POST',headers:HDR,body:JSON.stringify(body)});
      const d=await r.json().catch(()=>({ok:false,error:'Máy chủ trả dữ liệu không đọc được.'}));
      if(!r.ok||!d.ok){logMsg('bad',d.error||('Lỗi '+r.status));return}
      logMsg('ok','Đã xóa '+d.deleted+' tín hiệu'+(d.kept_fresh>0?' (giữ lại '+d.kept_fresh+' tín hiệu còn hạn)':'')+'.');
      if(typeof window.poll==='function')window.poll();
    }catch(e){logMsg('bad','Không gọi được Server: '+e.message)}
    finally{purging=false;$('btnPurgeN').disabled=false;$('btnPurgeAll').disabled=false}
  }
  $('btnPurgeN').addEventListener('click',()=>{
    const n=Number($('purgeDays').value);
    if(!Number.isInteger(n)||n<1||n>3650){logMsg('bad','Số ngày phải là số nguyên từ 1 đến 3650.');return}
    purge({mode:'older',days:n},'các tín hiệu cũ hơn '+n+' ngày');
  });
  $('btnPurgeAll').addEventListener('click',()=>purge({mode:'all'},'TẤT CẢ tín hiệu đã xong'));

  window.onData=(i,d)=>{
    info=i;live=d;
    renderLogTools(i);
    if(isSetup())pickData();
    $('setupBtn').hidden=!(i&&i.local);
    // Lần đầu mở sau khi cài: đưa thẳng tới trang Cài đặt để người dùng làm ngay.
    if(!autoOpened&&i&&i.local&&i.needsSetup&&location.hash===''){autoOpened=true;location.hash='#setup'}
    route();
  };
  window.addEventListener('hashchange',route);
})();
// Bản 0.1.8 (ui-parity): mục lục trang Cài đặt sáng theo mục đang xem (cuộn tới đâu sáng tới đó, điện thoại tự cuộn
// thanh mục lục cho mục đó lọt vào màn hình) và nút "Lên đầu trang" khi trang dài. Chỉ đọc vị trí cuộn, không đổi dữ liệu.
(function(){
  const nav=document.querySelector('.setup-nav');
  if(!nav)return;
  const links=Array.prototype.slice.call(nav.querySelectorAll('a[data-goto]'));
  const ids=links.map(a=>a.getAttribute('data-goto'));
  let cur='';
  function mark(id){
    if(id===cur)return;cur=id;
    for(const a of links){const on=a.getAttribute('data-goto')===id;a.classList.toggle('on',on);if(on)a.setAttribute('aria-current','true');else a.removeAttribute('aria-current')}
    const a=links[ids.indexOf(id)];
    if(a&&nav.scrollWidth>nav.clientWidth+4){
      const l=a.offsetLeft-nav.offsetLeft,r=l+a.offsetWidth;
      if(l<nav.scrollLeft+16||r>nav.scrollLeft+nav.clientWidth-16)nav.scrollTo({left:Math.max(0,l-nav.clientWidth/2+a.offsetWidth/2),behavior:'smooth'});
    }
  }
  // Mục đang xem = mục cuối cùng có mép trên đã qua 40% chiều cao màn hình (mục ẩn bỏ qua).
  function spy(){
    const view=document.getElementById('setupView');
    if(!view||view.hidden)return;
    const y=window.innerHeight*0.4;let best=ids[0];
    for(const id of ids){const s=document.getElementById(id);if(!s||s.hidden||!s.offsetParent)continue;if(s.getBoundingClientRect().top<=y)best=id}
    if(window.innerHeight+window.scrollY>=document.documentElement.scrollHeight-4){for(let i=ids.length-1;i>=0;i--){const s=document.getElementById(ids[i]);if(s&&!s.hidden&&s.offsetParent){best=ids[i];break}}}
    mark(best);
  }
  nav.addEventListener('click',ev=>{const a=ev.target&&ev.target.closest?ev.target.closest('a[data-goto]'):null;if(a)mark(a.getAttribute('data-goto'))});
  // Nút lên đầu trang.
  const top=document.createElement('button');top.type='button';top.className='to-top';top.setAttribute('aria-label','Lên đầu trang');top.title='Lên đầu trang';top.textContent='↑';
  top.addEventListener('click',()=>{const rm=window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)').matches;window.scrollTo({top:0,behavior:rm?'auto':'smooth'})});
  document.body.appendChild(top);
  let tick=false;
  function onScroll(){if(tick)return;tick=true;requestAnimationFrame(()=>{tick=false;top.classList.toggle('show',window.scrollY>900);spy()})}
  window.addEventListener('scroll',onScroll,{passive:true});
  window.addEventListener('resize',onScroll);
  window.addEventListener('hashchange',()=>setTimeout(onScroll,60));
  setTimeout(onScroll,300);
})();

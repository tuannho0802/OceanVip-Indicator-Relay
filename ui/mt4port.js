// Mục "Dùng MT4?" ở trang Cài đặt (#setup, bước 3): kiểm tra và tự sửa chuyển cổng 80 cho MT4 (bản 0.2.3, xem src/server/mt4-port.ts).
// Nút Kiểm tra kết nối MT4 / Sửa ngay / Debug và công tắc Tự sửa. Trang KHÔNG gửi lệnh nào: Server tự chẩn đoán lại và chỉ chạy
// các bước lập sẵn cho lỗi vừa thấy. Chỉ chạy khi xem từ chính VPS (Server trả 403 cho người xem từ xa). Mọi chữ đi qua textContent.
(function(){
  const HDR={'content-type':'application/json','x-ocean-setup':'1'};
  const $=id=>document.getElementById(id);
  const box=$('mt4Auto');
  if(!box)return;
  const el=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e};
  const askFx=(m,o)=>window.oceanFx&&window.oceanFx.confirm?window.oceanFx.confirm(m,o):Promise.resolve(window.confirm(m));
  const busyFx=(b,p)=>{if(window.oceanFx&&window.oceanFx.busy)window.oceanFx.busy(b,p);return p};
  const ago=s=>s<90?s+' giây trước':s<5400?Math.round(s/60)+' phút trước':s<172800?Math.round(s/3600)+' giờ trước':Math.round(s/86400)+' ngày trước';
  const visible=()=>location.hash==='#setup'&&$('setupView')&&!$('setupView').hidden;
  const STEP={delete:'Xóa rule cổng 80',add:'Thêm rule 80 → Gateway',restart_iphlp:'Khởi động lại IP Helper',start_iphlp:'Bật IP Helper',enable_iphlp:'Đặt IP Helper tự chạy (Auto)',start_gateway:'Bật lại Gateway',wait:'Chờ'};
  let view=null,report=null,lastFix=null,loaded=false,timer=null;

  function msg(kind,text){const m=$('mt4Msg');m.textContent=text;m.className='msg sm'+(text?' '+kind:'')}

  function renderVerdict(v,when){
    const p=$('mt4Verdict');p.replaceChildren();
    if(!v){p.className='mt4-verdict';return}
    p.className='mt4-verdict '+(v.ok?'ok':v.code==='not_windows'?'warn':'bad');
    p.append(document.createTextNode((v.ok?'✓ ':'✕ ')+v.title+(when!==undefined?' ('+ago(when)+')':'')));
    const d=el('small',null,v.detail+(v.manual?' '+v.manual:''));p.append(d);
    $('mt4Fix').hidden=!v.fix;
    $('mt4Fix').textContent=v.code==='rule_missing'?'Cài chuyển cổng 80':v.ok?'Đặt IP Helper Auto':'Sửa ngay';
    const todo=v.mt4Todo||[];
    $('mt4Todo').hidden=todo.length===0;
    $('mt4TodoList').replaceChildren(...todo.map(t=>el('li',null,t)));
  }
  function renderChecks(rows){
    $('mt4Checks').replaceChildren(...(rows||[]).map(r=>el('li',r.state,r.text)));
  }
  function renderAuto(){
    if(!view)return;
    $('mt4AutoFix').checked=!!view.autoFix;
    const t=[];
    if(!view.windows)t.push('Máy này không phải Windows nên không tự kiểm.');
    else if(!view.autoFix)t.push('Đang tắt: bản cài không tự sửa, bạn bấm Kiểm tra / Sửa khi cần.');
    else if(!view.mt4InUse)t.push('Đang bật, nhưng chưa thấy MT4 trên máy này (chưa có rule cổng 80 và chưa có terminal MT4) nên chưa tự kiểm. Cài chuyển cổng xong là tự kiểm mỗi 2 phút.');
    else if(view.autoPaused)t.push('Tạm ngừng tự sửa: đã thử '+view.autoFails+' lần liền mà chưa thông. Bấm Kiểm tra kết nối MT4 hoặc Sửa ngay để xem lỗi, hoặc tắt rồi bật lại công tắc.');
    else t.push('Đang bật: cứ 2 phút gọi thử http://127.0.0.1/v1/status; hỏng thì chẩn đoán và tự sửa (rule chết, rule trỏ sai cổng, IP Helper dừng, Gateway tắt), tối đa 15 phút một lần. Không đụng chương trình khác giữ cổng 80.');
    if(view.lastQuick)t.push('Lần tự kiểm gần nhất '+ago(view.lastQuick.agoSec)+': '+(view.lastQuick.ok?'thông':'hỏng ('+view.lastQuick.error+')')+'.');
    const f=view.lastFix;
    if(f)t.push('Lần sửa gần nhất '+ago(f.agoSec)+' ('+(f.source==='auto'?'tự động':'bấm tay')+'): '+(f.fixed?'đã thông':'chưa thông, lỗi còn lại '+f.after)+'.');
    $('mt4AutoInfo').textContent=t.join(' ');
  }
  function rawText(r,fx){
    const L=[];
    const add=(x)=>{L.push('> '+x.cmd+'   [mã '+(x.code===null?'-':x.code)+', '+x.ms+' ms]');if(x.out)L.push(x.out.trimEnd());if(x.err)L.push('! '+x.err.trimEnd());L.push('')};
    if(fx){L.push('=== Các bước sửa ('+(fx.source==='auto'?'tự động':'bấm tay')+', lỗi trước: '+fx.before+') ===');for(const s of fx.steps)add({cmd:s.cmd,code:s.code,ms:s.ms,out:s.out,err:''});L.push('=== Kiểm lại sau khi sửa ===')}
    if(r){
      L.push('Kết luận: '+r.verdict.code+' · '+r.verdict.title);
      L.push('Cổng Gateway: '+r.facts.gwPort+' · Gateway báo về: '+(r.facts.gwReportAgoSec===null?'chưa':r.facts.gwReportAgoSec+' giây trước')+(r.facts.gwError?' · lỗi: '+r.facts.gwError:''));
      L.push('');
      for(const x of r.raw)add(x);
    }
    return L.join('\n');
  }
  function renderRaw(){
    const t=rawText(report,lastFix);
    $('mt4Raw').textContent=t||'Chưa có kết quả: bấm Kiểm tra kết nối MT4.';
  }

  async function load(){
    try{
      const r=await fetch('/api/mt4port',{cache:'no-store'});
      if(!r.ok)throw new Error('HTTP '+r.status);
      view=await r.json();loaded=true;
      renderAuto();
      if(view.last&&!report){renderVerdict(view.last.verdict,view.last.agoSec);renderChecks(view.last.verdict.checks)}
      // Máy dùng MT4 mà lần kiểm gần nhất hỏng: mở sẵn mục này cho người dùng thấy.
      if(view.mt4InUse&&view.last&&!view.last.verdict.ok&&$('mt4'))$('mt4').open=true;
      if(window.oceanSetupRefresh)window.oceanSetupRefresh();
    }catch(e){/* 403 khi xem từ xa: bỏ qua */}
  }

  async function post(path,body){
    const r=await fetch(path,{method:'POST',headers:HDR,body:JSON.stringify(body||{})});
    const d=await r.json().catch(()=>({ok:false,error:'Máy chủ trả dữ liệu không đọc được.'}));
    if(!r.ok||!d.ok)throw new Error(d.error||('Lỗi '+r.status));
    return d;
  }

  async function check(){
    msg('warn','Đang kiểm tra (gọi thử cổng 80, đọc netsh, netstat, IP Helper)… mất vài giây.');
    try{
      const d=await post('/api/mt4port/check');
      report=d.report;lastFix=null;view=d.view;
      renderVerdict(report.verdict);renderChecks(report.verdict.checks);renderAuto();renderRaw();
      msg(report.verdict.ok?'ok':'bad',report.verdict.ok?'Đã kiểm tra: đường cổng 80 cho MT4 thông.':'Đã kiểm tra: '+report.verdict.title+'.'+(report.verdict.fix?' Bấm '+$('mt4Fix').textContent+' để sửa.':''));
      if(window.oceanSetupRefresh)window.oceanSetupRefresh();
    }catch(e){msg('bad','Không kiểm tra được: '+e.message)}
  }

  async function fix(){
    const v=report&&report.verdict||view&&view.last&&view.last.verdict;
    const plan=v&&v.fix?v.fix.map(s=>STEP[s]||s).filter(s=>s!=='Chờ').join(' → '):'';
    const ok=await askFx('Chạy các bước sửa trên VPS ('+(plan||'theo kết quả kiểm tra mới nhất')+')? Server kiểm lại trước khi chạy, mỗi bước được ghi log. MT4 có thể mất kết nối vài giây trong lúc sửa.',{ok:'Sửa ngay'});
    if(!ok)return;
    msg('warn','Đang sửa và kiểm lại… (có thể mất tới 30 giây)');
    try{
      const d=await post('/api/mt4port/fix');
      lastFix=d.fix;report=d.fix.after;view=d.view;
      renderVerdict(report.verdict);renderChecks(report.verdict.checks);renderAuto();renderRaw();
      const failed=d.fix.steps.filter(s=>!s.ok&&s.id!=='wait'&&s.id!=='delete');
      if(d.fix.steps.length===0)msg(report.verdict.ok?'ok':'warn',report.verdict.ok?'Không cần sửa: đường cổng 80 đang thông.':'Không có bước tự sửa cho lỗi này: '+(report.verdict.manual||report.verdict.detail));
      else if(d.fix.fixed)msg('ok','Đã sửa xong: http://127.0.0.1/v1/status đã tới Gateway. Nếu MT4 vẫn báo lỗi, làm 2 việc trong MT4 bên dưới.');
      else msg('bad','Đã chạy '+d.fix.steps.filter(s=>s.id!=='wait').length+' bước nhưng vẫn chưa thông ('+report.verdict.title+')'+(failed.length?'. Bước lỗi: '+failed.map(s=>s.cmd).join('; '):'')+'. Bấm Debug, chép kết quả gửi người hỗ trợ.');
      if(window.oceanSetupRefresh)window.oceanSetupRefresh();
    }catch(e){msg('bad','Không sửa được: '+e.message)}
  }

  $('mt4Check').addEventListener('click',()=>busyFx($('mt4Check'),check()));
  $('mt4Fix').addEventListener('click',()=>busyFx($('mt4Fix'),fix()));
  $('mt4Debug').addEventListener('click',async()=>{
    const b=$('mt4DebugBox');
    if(!report&&!lastFix)await busyFx($('mt4Debug'),check());
    renderRaw();b.hidden=false;b.open=true;
  });
  $('mt4AutoFix').addEventListener('change',async()=>{
    const want=$('mt4AutoFix').checked;
    try{
      const r=await fetch('/api/mt4port',{method:'PATCH',headers:HDR,body:JSON.stringify({autoFix:want})});
      const d=await r.json();
      if(!r.ok||!d.ok)throw new Error(d.error||('Lỗi '+r.status));
      view=d;renderAuto();msg('ok',want?'Đã bật tự sửa cổng 80.':'Đã tắt tự sửa cổng 80.');
    }catch(e){$('mt4AutoFix').checked=!want;msg('bad','Không lưu được: '+e.message)}
  });

  // Dòng tóm tắt cho mục Trạng thái (setup.js gọi). null = không có gì để nói (máy không dùng MT4 hoặc chưa kiểm).
  window.oceanMt4={line(){
    if(!view||!view.windows)return null;
    const v=report?report.verdict:view.last?view.last.verdict:null;
    if(view.lastQuick&&view.mt4InUse&&(!v||(view.last&&view.lastQuick.at>=view.last.at)))return view.lastQuick.ok?['ok','MT4: đường cổng 80 thông (tự kiểm '+ago(view.lastQuick.agoSec)+')']:['bad','MT4: đường cổng 80 hỏng ('+view.lastQuick.error+'). Mở "Dùng MT4?" ở bước 3 để xem và sửa'];
    if(!v)return null;
    if(v.ok)return['ok','MT4: đường cổng 80 thông'];
    if(!view.mt4InUse&&v.code==='rule_missing')return null;
    return['bad','MT4: '+v.title+'. Mở "Dùng MT4?" ở bước 3 để sửa'];
  }};

  function tick(){if(visible()){if(!loaded)load();else if(!timer)timer=setTimeout(()=>{timer=null;load()},30000)}}
  window.addEventListener('hashchange',tick);
  setInterval(tick,5000);
  tick();
})();

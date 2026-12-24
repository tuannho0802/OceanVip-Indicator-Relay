// Mục "Cập nhật phần mềm" ở trang Cài đặt (#setup): bản đang chạy, bản mới nhất trên GitHub, chu kỳ tự kiểm (mặc định 6 giờ,
// có Tắt), tự cài lúc rảnh, nút Kiểm tra ngay / Cập nhật ngay. Chỉ chạy khi xem từ chính VPS (Server trả 403 cho người xem từ xa).
// Mọi chữ đi qua textContent (không innerHTML).
(function(){
  const HDR={'content-type':'application/json','x-ocean-setup':'1'};
  const $=id=>document.getElementById(id);
  // Dựng lại một khung, phần đổi có hiệu ứng (ui/fx.js swap): dòng mới trượt vào, dòng mất thu lại, chữ đổi mờ vào.
  const swapFx=(box,fn)=>window.oceanFx?window.oceanFx.swap(box,fn):fn();
  // Hộp xác nhận có hiệu ứng (ui/fx.js); thiếu fx.js thì dùng window.confirm.
  const askFx=(m,o)=>window.oceanFx&&window.oceanFx.confirm?window.oceanFx.confirm(m,o):Promise.resolve(window.confirm(m));
  const el=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e};
  const card=$('updCard');
  if(!card)return;
  let view=null,timer=null,busy=false;
  const PHASE={checking:'Đang hỏi GitHub…',downloading:'Đang tải bộ cài mới và kiểm SHA-256…',waiting_idle:'Đã tải xong, đang chờ lúc không có tín hiệu để cài (không cắt ngang lúc đang giao lệnh)…',installing:'Đang cài bản mới: Server sẽ tắt và bật lại trong vài phút.'};
  const RESULT={ok:'thành công',rolled_back:'không thành công, đã tự quay lại bản cũ',rollback_failed:'không thành công và quay lại bản cũ cũng lỗi',failed:'không thành công (chưa cài gì)',unknown:'không rõ kết quả'};
  const when=ms=>{if(!ms)return '';const d=new Date(ms);return d.toLocaleString('vi-VN',{hour12:false})};
  const visible=()=>location.hash==='#setup'&&!$('setupView').hidden;

  function msg(kind,text){const m=$('updMsg');m.textContent=text;m.className='msg sm'+(text?' '+kind:'')}

  function render(v){
    view=v;card.hidden=false;
    const L=[];
    L.push(el('li','ok','Đang chạy phiên bản '+v.current));
    if(v.latest){
      if(v.newer)L.push(el('li','warn','Có bản mới '+v.latest.version+(v.latest.publishedAt?' (phát hành '+when(Date.parse(v.latest.publishedAt))+')':'')+(v.failedVersion===v.latest.version?'. Lần cài trước của bản này không thành công nên không tự cài lại; bấm Cập nhật ngay nếu muốn thử lại.':'')));
      else L.push(el('li','ok','Đã là bản mới nhất ('+v.latest.version+')'));
    }else if(v.lastCheckOk)L.push(el('li','warn','Chưa có bản phát hành nào trên GitHub'));
    if(v.lastCheckAt)L.push(el('li',v.lastCheckOk?'ok':'bad','Kiểm tra lần cuối: '+when(v.lastCheckAt)+(v.lastCheckOk?'':' (không thành công)')));
    if(v.nextCheckAt)L.push(el('li','ok','Lần kiểm tra tới: '+when(v.nextCheckAt)));
    else if(v.settings.checkHours===0)L.push(el('li','warn','Đã tắt tự kiểm tra bản mới'));
    if(v.lastError)L.push(el('li','bad',v.lastError));
    if(!v.canInstall)L.push(el('li','warn',v.cannotInstallReason));
    if(v.phase!=='idle')L.push(el('li','warn',PHASE[v.phase]||v.phase));
    else if(v.installing)L.push(el('li','warn','Đang cài bản '+v.installing.version+': Server sẽ tắt và bật lại trong vài phút.'));
    if(v.lastInstall)L.push(el('li',v.lastInstall.result==='ok'?'ok':'bad','Lần cập nhật gần nhất ('+v.lastInstall.from+' → '+v.lastInstall.to+', '+when(v.lastInstall.at)+'): '+(RESULT[v.lastInstall.result]||v.lastInstall.result)+(v.lastInstall.message?'. '+v.lastInstall.message:'')));
    L.forEach(x=>x.classList.add('fx-msg'));swapFx($('updStatus'),()=>$('updStatus').replaceChildren(...L));
    if(document.activeElement!==$('updHours'))$('updHours').value=String(v.settings.checkHours);
    if(![...$('updHours').options].some(o=>o.value===String(v.settings.checkHours))){$('updHours').append(el('option','',v.settings.checkHours+' giờ'));$('updHours').lastChild.value=String(v.settings.checkHours);$('updHours').value=String(v.settings.checkHours)}
    $('updAuto').checked=!!v.settings.autoInstall;
    const working=v.phase!=='idle'||!!v.installing;
    $('btnUpdInstall').hidden=!(v.newer&&v.canInstall);
    $('btnUpdInstall').disabled=working||busy;
    $('btnUpdInstall').textContent=v.newer&&v.latest?'Cập nhật ngay lên '+v.latest.version:'Cập nhật ngay';
    $('btnUpdCheck').disabled=working||busy;
    schedule(working?3000:30000);
  }

  function schedule(ms){clearTimeout(timer);timer=setTimeout(load,ms)}

  async function load(){
    if(!visible()){schedule(2000);return}
    try{
      const r=await fetch('/api/update',{cache:'no-store'});
      if(r.status===403||r.status===404){card.hidden=true;return}
      if(!r.ok)throw new Error('HTTP '+r.status);
      render(await r.json());
    }catch(e){
      // Lúc đang cài, Server tắt vài phút là bình thường: cứ hỏi lại.
      if(view&&(view.installing||view.phase==='installing'))msg('warn','Server đang khởi động lại để cập nhật…');
      schedule(5000);
    }
  }

  async function post(body){
    busy=true;$('btnUpdCheck').disabled=true;$('btnUpdInstall').disabled=true;
    try{
      const r=await fetch('/api/update',{method:'POST',headers:HDR,body:JSON.stringify(body)});
      const d=await r.json().catch(()=>({ok:false,error:'Máy chủ trả dữ liệu không đọc được.'}));
      busy=false;
      if(d.view)render(d.view);
      if(!r.ok||!d.ok){msg('bad',d.error||('Lỗi '+r.status));return null}
      return d;
    }catch(e){busy=false;msg('bad','Không gọi được Server: '+e.message);return null}
  }

  $('btnUpdCheck').addEventListener('click',async()=>{
    msg('warn','Đang hỏi GitHub…');
    const d=await post({action:'check'});
    if(!d)return;
    const v=d.view;
    if(v.lastError)msg('bad',v.lastError);
    else if(v.newer)msg('ok','Có bản mới '+v.latest.version+'.'+(v.canInstall?(v.settings.autoInstall?' Server sẽ tự cài lúc không có tín hiệu, hoặc bấm Cập nhật ngay.':' Bấm Cập nhật ngay để cài.'):''));
    else msg('ok','Đang dùng bản mới nhất.');
  });
  $('btnUpdInstall').addEventListener('click',async()=>{
    if(!view||!view.latest)return;
    if(!await askFx('Cập nhật lên bản '+view.latest.version+'? Server sẽ đợi lúc không có tín hiệu, rồi tắt và bật lại trong vài phút. Cài đặt, khóa và dữ liệu được giữ nguyên; cài hỏng thì tự quay lại bản cũ.',{ok:'Cập nhật'}))return;
    const d=await post({action:'install'});
    if(d)msg('ok','Đã bắt đầu: tải bộ cài, kiểm SHA-256, chờ lúc rảnh rồi cài.');
  });
  const saveSettings=async()=>{
    const d=await post({action:'settings',checkHours:Number($('updHours').value),autoInstall:$('updAuto').checked});
    if(d)msg('ok','Đã lưu cài đặt cập nhật.');
  };
  $('updHours').addEventListener('change',saveSettings);
  $('updAuto').addEventListener('change',saveSettings);

  window.addEventListener('hashchange',()=>schedule(300));
  // setup.js hiện trang Cài đặt sau khi có /api/info: hỏi lại sau một nhịp.
  schedule(500);
})();

// Nến cho ảnh chart (bản 0.2.1): bảng mọi terminal MT4/MT5 đang nối với VPS. Mỗi dòng: công tắc "Lấy nến" (tắt = Server không hỏi nến
// terminal đó), Vai trò (Tự động / Vẽ ảnh / Kiểm chéo, tối đa 2), bản EA (cảnh báo khi cần biên dịch lại), kết nối. Dòng trên bảng ghi
// ảnh gần nhất lấy nến của terminal nào. Nút "Kiểm tra nến" xin nến của mọi terminal ngay, kiểm như ảnh thật, không gửi gì.
// API (chỉ từ chính VPS): GET /api/chart/terminals, POST /api/chart/check {symbol, tf}; lưu bằng POST /api/setup {chartMain, chartCheck, chartOff}.
(function(){
  const $=id=>document.getElementById(id);
  if(!$('ctCard'))return;
  const HDR={'content-type':'application/json','x-ocean-setup':'1'};
  const el=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e};
  const fx=()=>window.oceanFx;
  const msg=(cls,t)=>{const m=$('ctMsg');m.className='msg sm '+(cls||'');m.textContent=t||''};
  const ago=s=>s<60?s+' giây trước':s<3600?Math.round(s/60)+' phút trước':Math.round(s/3600)+' giờ trước';
  const hm=t=>{const d=new Date(t*1000);return String(d.getHours()).padStart(2,'0')+':'+String(d.getMinutes()).padStart(2,'0')};
  const NEWEST='MT4 0.11.0 / MT5 0.12.0';
  let view=null;

  // Bản EA: không gửi nến = không bao giờ dùng; gửi nến nhưng không báo MT4/MT5 = bản trước 0.2.0, chạy được nhưng nên biên dịch lại.
  function eaCell(t){
    const v=t.ea_ver?('OceanRelay '+t.ea_ver):'chưa rõ';
    if(!t.bars_cap)return el('td','bad',v+' · EA không gửi nến, không dùng');
    if(!t.ea_current)return el('td','warn',v+' · nên biên dịch EA mới ('+NEWEST+')');
    return el('td','ok',v);
  }
  function roleOf(t){
    if(view.off.indexOf(t.login)>=0)return'off';
    if(t.login&&view.main===t.login)return'main';
    if(t.login&&view.check.indexOf(t.login)>=0)return'check';
    return'auto';
  }
  function lastLine(){
    const box=$('ctLast');
    const l=view&&view.last;
    if(!l){box.replaceChildren(el('p','hint','Chưa có ảnh chart nào được vẽ bằng bản này.'));return}
    const nat=l.srcMin===l.tfMin;
    const txt='Ảnh gần nhất (tín hiệu #'+l.signal+', '+hm(l.at)+'): nến của tài khoản '+(l.login||l.tid)+' · '+(nat?'nến M'+l.tfMin+' của chính terminal':'gộp M'+l.tfMin+' từ nến M'+l.srcMin)+'.';
    box.replaceChildren(el('p','tg-sum ok',txt));
  }
  function sync(tbl){
    // Một Vẽ ảnh; tối đa 2 Kiểm chéo; terminal tắt Lấy nến thì không chọn vai trò.
    for(const tr of tbl.querySelectorAll('tr[data-login]')){
      const on=tr.querySelector('input.ct-use'),sel=tr.querySelector('select.ct-role');
      sel.disabled=!on.checked||on.disabled;
    }
  }
  function render(){
    lastLine();
    const box=$('ctList');
    if(!view||!view.terminals.length){box.replaceChildren(el('p','hint','Chưa có terminal nào nối qua Gateway. Gắn EA OceanRelay ('+NEWEST+') vào MT4/MT5 trên VPS này.'));return}
    const tbl=el('table','ct-tbl');
    const hd=el('tr');for(const h of ['Lấy nến','Vai trò','Tài khoản','Sàn','MT4/MT5','Bản EA','Kết nối'])hd.append(el('th','',h));
    tbl.append(hd);
    const now=Math.floor(Date.now()/1000);
    for(const t of view.terminals){
      const tr=el('tr');tr.dataset.login=t.login||'';
      const r=roleOf(t);
      const use=el('input','ct-use');use.type='checkbox';use.checked=r!=='off'&&t.bars_cap;use.disabled=!t.login||!t.bars_cap;
      use.setAttribute('aria-label','Lấy nến từ tài khoản '+(t.login||t.tid));
      const lab=el('label','ct-sw');lab.append(use,el('span','',use.checked?'Bật':'Tắt'));
      use.addEventListener('change',()=>{lab.lastChild.textContent=use.checked?'Bật':'Tắt';sync(tbl);msg('','')});
      const sel=el('select','ct-role');sel.setAttribute('aria-label','Vai trò của tài khoản '+(t.login||t.tid));
      for(const [v,lb] of [['auto','Tự động'],['main','Vẽ ảnh'],['check','Kiểm chéo']]){const o=el('option','',lb);o.value=v;sel.append(o)}
      sel.value=r==='off'?'auto':r;
      sel.addEventListener('change',()=>{
        if(sel.value==='main')for(const x of tbl.querySelectorAll('select.ct-role'))if(x!==sel&&x.value==='main')x.value='auto';
        const checks=[...tbl.querySelectorAll('select.ct-role')].filter(x=>x.value==='check');
        if(checks.length>2){sel.value='auto';msg('bad','Chọn tối đa 2 terminal Kiểm chéo.')}else msg('','');
      });
      const td0=el('td');td0.append(lab);const td1=el('td');td1.append(sel);
      tr.append(td0,td1,el('td','',t.login||'?'),el('td','',t.server||''),el('td','',t.platform||'?'),eaCell(t),
        el('td',t.online?'ok':'bad',t.online?'Đang nối':'Mất kết nối · '+ago(Math.max(0,now-t.last_seen))));
      tbl.append(tr);
    }
    sync(tbl);
    const main=view.terminals.find(t=>t.role==='main');
    const note=el('p','hint',main?('Vẽ ảnh bằng nến tài khoản '+main.login+(view.check.length?', kiểm chéo với '+view.check.join(', '):', không kiểm chéo')+'.'):('Tự động: terminal có nến khung thật (MT5 có M3) được ưu tiên, rồi tới MT4 gộp từ M1'+(view.check.length?'; kiểm chéo với '+view.check.join(', '):'')+'.'));
    // Kiểm chéo nến là tính năng thử nghiệm (Beta): nhãn vẽ bằng CSS từ data-beta (ui/groups.css).
    const bt=el('p','hint ct-beta','Vai trò Kiểm chéo: so nến của 1 đến 2 terminal khác trước khi gửi ảnh, khác nhau thì không gửi ảnh.');bt.dataset.beta='';
    box.replaceChildren(tbl,note,bt);
  }
  async function load(){
    try{
      const r=await fetch('/api/chart/terminals',{cache:'no-store'});
      if(!r.ok)throw new Error('HTTP '+r.status);
      view=await r.json();view.off=view.off||[];view.check=view.check||[];render();
    }catch(e){$('ctList').replaceChildren(el('p','tg-sum bad','Không tải được danh sách terminal: '+e.message))}
  }
  async function save(){
    const rows=[...$('ctList').querySelectorAll('tr[data-login]')];
    let main=null;const check=[],off=[];
    for(const tr of rows){
      const login=tr.dataset.login;if(!login)continue;
      const use=tr.querySelector('input.ct-use');
      if(!use.disabled&&!use.checked){off.push(login);continue}
      const v=tr.querySelector('select').value;
      if(v==='main')main=login;
      if(v==='check')check.push(login);
    }
    if(check.length>2){msg('bad','Chọn tối đa 2 terminal Kiểm chéo.');return}
    const r=await fetch('/api/setup',{method:'POST',headers:HDR,body:JSON.stringify({chartMain:main,chartCheck:check.length?check:null,chartOff:off.length?off:null})});
    const d=await r.json().catch(()=>({ok:false,error:'Máy chủ trả dữ liệu không đọc được.'}));
    if(!r.ok||!d.ok){msg('bad',d.error||('Lỗi '+r.status));return}
    msg('ok','Đã lưu. Ảnh chart từ tín hiệu kế tiếp dùng cài đặt mới.');
    await load();
  }
  function result(d){
    const out=[];
    const by=d.drawn_by;
    out.push(el('div',d.ok?'tg-sum ok':'tg-sum bad',(d.ok?'Đạt: ':'Chưa đạt: ')+d.symbol+' '+d.tf+(by?' · ảnh sẽ vẽ bằng nến tài khoản '+by.login+(by.native?' (nến '+d.tf+' của chính terminal)':' (gộp từ M'+by.src_tf+')'):' · không terminal nào dùng được')+(d.ok?'':' · với cài đặt hiện tại ảnh chart sẽ bị bỏ')));
    if(d.missing&&d.missing.length)out.push(el('div','tg-sum bad','Tài khoản đã chọn nhưng không trả nến: '+d.missing.join(', ')+' (kiểm tra terminal đang mở, EA đã gắn và là bản mới).'));
    if(!d.terminals.length){out.push(el('p','hint','Không terminal nào trả nến trong thời gian chờ.'));return out}
    const tbl=el('table','ct-tbl');
    const hd=el('tr');for(const h of ['Tài khoản','Vai trò','Kết quả','Nến','Nến cuối','Giá đóng','Bản EA','Chi tiết'])hd.append(el('th','',h));tbl.append(hd);
    const roleTxt={main:'Vẽ ảnh',check:'Kiểm chéo',auto:'Vẽ ảnh (tự động)',off:'Tắt lấy nến','':'—'};
    for(const t of d.terminals){
      const tr=el('tr');
      tr.append(el('td','',t.login||t.tid),el('td','',roleTxt[t.role]||'—'),el('td',t.ok?'ok':'bad',t.reason_text),
        el('td','',t.bars?(t.native?d.tf+' của terminal':'gộp từ M'+t.src_tf)+' · '+t.bars+' nến':''),
        el('td','',t.last_time),el('td','',t.last_close===null?'':String(t.last_close)),
        el('td',t.ea_current?'':'warn',(t.ea_ver||'?')+(t.platform?' '+t.platform:'')),el('td','',t.detail||''));
      tbl.append(tr);
    }
    out.push(tbl);
    for(const c of d.cross)out.push(el('div',c.ok?'tg-sum ok':'tg-sum bad','So '+c.a+' với '+c.b+': '+c.detail));
    return out;
  }
  async function check(){
    const box=$('ctResult');
    box.replaceChildren(el('p','hint fx-skel','Đang xin nến của các terminal (chờ vài giây)…'));
    try{
      const r=await fetch('/api/chart/check',{method:'POST',headers:HDR,body:JSON.stringify({symbol:$('ctSym').value.trim()||'XAUUSD',tf:$('ctTf').value})});
      if(!r.ok)throw new Error('HTTP '+r.status);
      box.replaceChildren(...result(await r.json()));
    }catch(e){box.replaceChildren(el('div','tg-sum bad','Không kiểm tra được: '+e.message))}
  }
  $('ctReload').addEventListener('click',()=>{const p=load();if(fx())fx().busy($('ctReload'),p)});
  $('ctSave').addEventListener('click',()=>{const p=save();if(fx())fx().busy($('ctSave'),p)});
  $('ctCheck').addEventListener('click',()=>{const p=check();if(fx())fx().busy($('ctCheck'),p)});
  window.oceanCandles={load,result,render:()=>render()};
  load();
})();

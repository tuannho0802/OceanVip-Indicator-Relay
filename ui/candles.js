// Terminal lấy nến cho ảnh chart (bản 0.2.0): danh sách terminal MT4/MT5 đang kết nối, chọn terminal Vẽ ảnh và 1-2 terminal Kiểm chéo,
// nút "Kiểm tra nến" (xin nến của mọi terminal ngay, kiểm như ảnh thật, so các terminal với nhau; không gửi gì).
// API (chỉ từ chính VPS): GET /api/chart/terminals, POST /api/chart/check {symbol, tf}; lưu vai trò bằng POST /api/setup {chartMain, chartCheck}.
(function(){
  const $=id=>document.getElementById(id);
  if(!$('ctCard'))return;
  const HDR={'content-type':'application/json','x-ocean-setup':'1'};
  const el=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e};
  const fx=()=>window.oceanFx;
  const msg=(cls,t)=>{const m=$('ctMsg');m.className='msg sm '+(cls||'');m.textContent=t||''};
  const ago=s=>s<60?s+' giây trước':s<3600?Math.round(s/60)+' phút trước':Math.round(s/3600)+' giờ trước';
  let view=null;

  function roleOf(t){return t.login&&view&&view.main===t.login?'main':(t.login&&view&&view.check.indexOf(t.login)>=0?'check':'')}
  function render(){
    const box=$('ctList');
    if(!view||!view.terminals.length){box.replaceChildren(el('p','hint','Chưa có terminal nào kết nối qua Gateway. Gắn EA OceanRelay (MT5 0.12.0 / MT4 0.11.0) vào MT4/MT5 trên VPS này.'));return}
    const tbl=el('table','ct-tbl');
    const hd=el('tr');for(const h of ['Vai trò','Tài khoản','Sàn','Nền tảng','EA','Nến','Kết nối'])hd.append(el('th','',h));
    tbl.append(hd);
    const now=Math.floor(Date.now()/1000);
    for(const t of view.terminals){
      const tr=el('tr');tr.dataset.login=t.login||'';
      const sel=el('select','ct-role');sel.setAttribute('aria-label','Vai trò của tài khoản '+(t.login||t.tid));
      for(const [v,lab] of [['','Không dùng'],['main','Vẽ ảnh'],['check','Kiểm chéo']]){const o=el('option','',lab);o.value=v;sel.append(o)}
      sel.value=roleOf(t);if(!t.login)sel.disabled=true;
      sel.addEventListener('change',()=>{
        if(sel.value==='main')for(const x of tbl.querySelectorAll('select.ct-role'))if(x!==sel&&x.value==='main')x.value='';
        const checks=[...tbl.querySelectorAll('select.ct-role')].filter(x=>x.value==='check');
        if(checks.length>2){sel.value='';msg('bad','Chọn tối đa 2 terminal Kiểm chéo.')}else msg('','');
      });
      const td0=el('td');td0.append(sel);
      tr.append(td0,el('td','',t.login||'?'),el('td','',t.server||''),el('td','',t.platform||'?'),el('td','',t.ea_ver||'?'),
        el('td',t.bars_cap?'ok':'bad',t.bars_cap?'Có':'Không (EA cũ)'),el('td',t.online?'ok':'bad',t.online?'Đang kết nối':'Mất kết nối · '+ago(Math.max(0,now-t.last_seen))));
      tbl.append(tr);
    }
    const note=el('p','hint',view.main?('Đang vẽ ảnh bằng nến tài khoản '+view.main+(view.check.length?', kiểm chéo với '+view.check.join(', '):', không kiểm chéo')+'.'):('Chưa chọn terminal Vẽ ảnh: terminal nào trả nến đúng giờ trước thì dùng'+(view.check.length?', kiểm chéo với '+view.check.join(', '):'')+'.'));
    box.replaceChildren(tbl,note);
  }
  async function load(){
    try{
      const r=await fetch('/api/chart/terminals',{cache:'no-store'});
      if(!r.ok)throw new Error('HTTP '+r.status);
      view=await r.json();render();
    }catch(e){$('ctList').replaceChildren(el('p','tg-sum bad','Không tải được danh sách terminal: '+e.message))}
  }
  async function save(){
    const rows=[...$('ctList').querySelectorAll('tr[data-login]')];
    let main=null;const check=[];
    for(const tr of rows){const v=tr.querySelector('select').value;if(v==='main')main=tr.dataset.login;if(v==='check')check.push(tr.dataset.login)}
    if(check.length>2){msg('bad','Chọn tối đa 2 terminal Kiểm chéo.');return}
    if(check.length&&!main&&rows.length<2){msg('bad','Kiểm chéo cần ít nhất hai terminal.');return}
    const r=await fetch('/api/setup',{method:'POST',headers:HDR,body:JSON.stringify({chartMain:main,chartCheck:check.length?check:null})});
    const d=await r.json().catch(()=>({ok:false,error:'Máy chủ trả dữ liệu không đọc được.'}));
    if(!r.ok||!d.ok){msg('bad',d.error||('Lỗi '+r.status));return}
    msg('ok','Đã lưu vai trò terminal. Ảnh chart từ tín hiệu kế tiếp dùng cài đặt mới.');
    await load();
  }
  function result(d){
    const out=[];
    out.push(el('div',d.ok?'tg-sum ok':'tg-sum bad',(d.ok?'Đạt: ':'Chưa đạt: ')+d.symbol+' '+d.tf+(d.ok?' · ảnh chart sẽ gửi được với cài đặt hiện tại':' · với cài đặt hiện tại ảnh chart sẽ bị bỏ')));
    if(d.missing&&d.missing.length)out.push(el('div','tg-sum bad','Tài khoản đã chọn nhưng không trả nến: '+d.missing.join(', ')+' (kiểm tra terminal đang mở, EA đã gắn và là bản mới).'));
    if(!d.terminals.length){out.push(el('p','hint','Không terminal nào trả nến trong thời gian chờ.'));return out}
    const tbl=el('table','ct-tbl');
    const hd=el('tr');for(const h of ['Tài khoản','Vai trò','Kết quả','Nến cuối','Giá đóng','Số nến','Chi tiết'])hd.append(el('th','',h));tbl.append(hd);
    const roleTxt={main:'Vẽ ảnh',check:'Kiểm chéo',auto:'Vẽ ảnh (tự chọn)','':'—'};
    for(const t of d.terminals){
      const tr=el('tr');
      tr.append(el('td','',t.login||t.tid),el('td','',roleTxt[t.role]||'—'),el('td',t.ok?'ok':'bad',t.reason_text),el('td','',t.last_time),el('td','',t.last_close===null?'':String(t.last_close)),
        el('td','',t.bars+' (nguồn M'+t.src_tf+')'),el('td','',(t.detail||'')+(t.new_ea?'':' · EA cũ: nên biên dịch lại EA mới')));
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

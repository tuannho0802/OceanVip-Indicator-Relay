const $=id=>document.getElementById(id);
const el=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e};
// Hiệu ứng dùng chung (ui/fx.js); trình duyệt không hỗ trợ thì làm như thường, không hiệu ứng.
const FX=()=>window.oceanFx||null;
const swapFx=(box,fn)=>FX()?FX().swap(box,fn):fn();
const fmt=n=>n===null||n===undefined?'–':Number(n).toLocaleString('en-US',{maximumFractionDigits:5});
// Độ trễ: 850ms, 1.2s, 75s (khớp fmtMs ở src/shared/latency.ts).
const ms=v=>v===null||v===undefined?'–':Math.abs(v)<1000?Math.round(v)+'ms':Math.abs(v)<10000?(v/1000).toFixed(1)+'s':Math.round(v/1000)+'s';
const q2=q=>q&&q.n?ms(q.p50)+' / '+ms(q.p95):'–';
function latLine(l){if(!l)return null;const p=[];
  if(l.wv_ms!==null&&l.wv_ms!==undefined)p.push('Worker→VPS ≈'+ms(Math.max(0,l.wv_ms)));else if(l.via==='pull')p.push('VPS kéo bù');
  if(l.ea_ms!==null)p.push('EA nhận +'+ms(l.ea_ms));if(l.fill_ms!==null)p.push('EA báo vào lệnh +'+ms(l.fill_ms));
  return p.length?el('div','del lat','Độ trễ: '+p.join(' · ')):null}
const ago=s=>s<60?s+'s':s<3600?Math.floor(s/60)+'m':s<86400?Math.floor(s/3600)+'h':Math.floor(s/86400)+'d';
function lv(label,val,cls){const d=el('div',cls);d.append(el('small','',label),el('span','',fmt(val)));return d}
function signalCard(s,now){
  const c=el('div','card sig'+(s.side==='buy'||s.side==='sell'?' sig-'+s.side:'')+(s.expired?' exp':'')+(s.kind==='dup'?' dup':''));c.dataset.fxKey='sig-'+s.id;const r=el('div','row');
  if(s.kind==='entry')r.append(el('span','badge '+s.side,s.side.toUpperCase()+' ENTRY'));
  else if(s.kind==='update')r.append(el('span','badge upd',(s.side||'').toUpperCase()+' · '+s.status));
  // Lọc trùng giá (0.2.3): tín hiệu đến sau trùng giá tín hiệu đến trước, đã hủy (không EA, không Telegram/Zalo).
  else if(s.kind==='dup')r.append(el('span','badge dup','TRÙNG · '+(s.side||'').toUpperCase()+(s.tp1!==null&&s.tp1!==undefined?' ENTRY':' · '+(s.status||'cập nhật'))));
  else r.append(el('span','badge unk','KHÔNG ĐỌC ĐƯỢC'));
  if(s.symbol)r.append(el('span','sym',s.symbol),el('span','tf',s.tf||''));
  if(s.src==='worker')r.append(el('span','src','qua Worker'));r.append(el('span','time','#'+s.id+' · '+ago(Math.max(0,now-s.received_at))+' trước'));c.append(r);
  if(s.kind==='entry'){const g=el('div','lv');g.append(lv('Entry',s.entry),lv('SL',s.sl,'sl'),lv('TP1 40%',s.tp1,'tp'),lv('TP2 80%',s.tp2,'tp'),lv('TP3 100%',s.tp3,'tp'));c.append(g);
    if(s.rr)c.append(el('div','del','R:R theo TP3 ≈ 1:'+String(Math.round(s.rr*100)/100)))}
  else if(s.kind==='update'){const g=el('div','lv');g.append(lv('Entry',s.entry),lv('SL',s.sl,'sl'),lv('TP',s.tp,'tp'));c.append(g)}
  else if(s.kind==='dup'){const g=el('div','lv');if(s.tp1!==null&&s.tp1!==undefined)g.append(lv('Entry',s.entry),lv('SL',s.sl,'sl'),lv('TP1 40%',s.tp1,'tp'),lv('TP2 80%',s.tp2,'tp'),lv('TP3 100%',s.tp3,'tp'));else g.append(lv('Entry',s.entry),lv('SL',s.sl,'sl'),lv('TP',s.tp,'tp'));c.append(g);
    c.append(el('div','del','Đã hủy: '+(s.note||'trùng giá với tín hiệu đến trước')+'. Không giao cho EA, không gửi Telegram/Zalo.'));return c}
  else{c.append(el('div','del','Lý do: '+(s.note||'')));c.append(el('div','raw',s.raw))}
  if(s.kind!=='unknown'){const L=latLine(s.lat);if(L)c.append(L)}
  if(s.kind!=='unknown'){const d=s.deliveries.length?'Terminal: '+s.deliveries.map(x=>x.tid+' → '+x.result).join(' · '):(s.expired?'Quá hạn, không giao cho EA':'Chưa terminal nào nhận');c.append(el('div','del',d))}
  return c}
const ON=v=>v==='1'||v==='true';
const SETUP_LABELS=[['InpAllowTrading','Đánh lệnh (công tắc tổng)','b'],['InpLotPerOrder','Lot mỗi lệnh'],['InpMaxTotalLots','Tổng lot tối đa'],['InpTP3Only','Chỉ 1 lệnh TP3','b'],['InpMaxAgeSec','Bỏ tín hiệu cũ hơn (s)'],['InpMaxDevPips','Sai số giá cho phép (pip)'],['InpMaxDevPoints','Sai số giá cho phép (point)'],['InpSlippagePts','Trượt giá tối đa (point)'],['InpCloseBadFill','Đóng lệnh khớp lệch','b'],['InpRetrySec','Thử lại mỗi (s)'],['InpRetryMaxSec','Thử lại tối đa (s)'],['InpMakeupEnable','Bù lệnh','b'],['InpMakeupExpirySec','Hạn bù / lệnh chờ (s)'],['InpBEEnable','BreakEven','b'],['InpBETrigger','Kích hoạt BreakEven',v=>'Sau TP'+v],['InpBEOffset','Khoảng cách BE (N)'],['InpBEUnit','Đơn vị N',v=>v==='1'?'pip':'giá'],['InpBELockProfit','BE khóa lãi','b'],['InpUsePauseFilter','Lọc giờ ngừng vào lệnh','b'],['InpUseNewsFilter','Lọc tin mạnh','b'],['InpNewsBeforeMin','Ngừng trước tin (phút)'],['InpNewsAfterMin','Ngừng sau tin (phút)'],['InpRiskPercent','% rủi ro mỗi tín hiệu',v=>Number(v)>0?v+'%':'TẮT (lot cố định)'],['InpRiskBase','Tính % rủi ro theo',v=>v==='1'?'Equity':'Balance'],['InpRiskUseMinLot','Lot quá nhỏ: vào lot tối thiểu','b'],['InpRiskFallback','Không tính được lot',v=>v==='1'?'bỏ tín hiệu':'dùng lot cố định'],['InpDailyLossPct','Lỗ tối đa trong ngày (%)',v=>Number(v)>0?v+'%':'TẮT'],['InpDailyLossMoney','Lỗ tối đa trong ngày (tiền)',v=>Number(v)>0?v:'TẮT'],['InpDayStartHour','Giờ bắt đầu ngày (giờ sàn)',v=>v+':00'],['InpDailyLossCloseAll','Chạm giới hạn: đóng hết lệnh EA','b'],['DailyLoss','Lỗ hôm nay'],['DailyLimit','Giới hạn lỗ hôm nay',v=>Number(v)>0?v:'không đặt'],['DailyStop','Ngừng vì lỗ trong ngày',v=>v==='1'?'ĐANG NGỪNG VÀO LỆNH':'không'],['InpMagic','Magic'],['InpComment','Comment']];
const ORD_NAME={buylimit:'Buy Limit',buystop:'Buy Stop',selllimit:'Sell Limit',sellstop:'Sell Stop'};
// --- Terminal MT5: lệnh mặc định THU GỌN, nhớ mở/gọn theo từng terminal (localStorage) ---
const TUI_KEY='ocean.termui.v1';
const tui=(()=>{try{const v=JSON.parse(localStorage.getItem(TUI_KEY)||'{}');return v&&typeof v==='object'?v:{}}catch{return {}}})();
function tuiSave(){try{localStorage.setItem(TUI_KEY,JSON.stringify(tui))}catch{}}
function tuiSet(key,part,open){const o=tui[key]||{};if(open)o[part]=1;else delete o[part];if(Object.keys(o).length)tui[key]=o;else delete tui[key];tuiSave()}
function keepOpen(d,key,part){d.open=!!(tui[key]&&tui[key][part]);d.addEventListener('toggle',()=>tuiSet(key,part,d.open))}
function fold(key,part,summary,body){const d=el('details','fold');d.dataset.part=part;const s=el('summary','fold-sum');s.append(...summary);d.append(s,body);keepOpen(d,key,part);return d}
const fmtLot=v=>fmt(Math.round(v*100)/100);
function posSummary(P){
  const b=P.filter(p=>p.side==='buy').length,lots=P.reduce((a,p)=>a+(Number(p.volume)||0),0),pl=Math.round(P.reduce((a,p)=>a+(Number(p.profit)||0),0)*100)/100;
  return [el('b','','Lệnh đang mở ('+P.length+')'),el('span','','Buy '+b+' / Sell '+(P.length-b)+' · '+fmtLot(lots)+' lot · P/L'),el('span',pl>=0?'pos-buy':'pos-sell',(pl>0?'+':'')+fmt(pl))]}
function chip(label,on){return el('span','chip '+(on?'on':'off'),label+': '+(on?'BẬT':'TẮT'))}
function setupBlock(t,key){
  const S=t.setup,box=el('div','setup-box');
  if(!S){box.append(el('div','del','EA chưa báo cấu hình (EA đời cũ): cập nhật EA lên bản mới để xem Setup và dùng bù lệnh.'));return box}
  const trading=ON(S.InpAllowTrading);
  const chips=el('div','chips');chips.append(chip('Đánh lệnh',trading),chip('BreakEven',trading&&ON(S.InpBEEnable)),chip('Bù lệnh',trading&&ON(S.InpMakeupEnable)));
  if(S.InpRiskPercent!==undefined)chips.append(chip('Lot theo % rủi ro',Number(S.InpRiskPercent)>0),chip('Giới hạn lỗ ngày',Number(S.InpDailyLossPct)>0||Number(S.InpDailyLossMoney)>0));
  if(S.InpTP3Only!==undefined)chips.append(chip('Chỉ TP3',ON(S.InpTP3Only)));
  box.append(chips);
  const det=el('details','setup-det');det.append(el('summary','','Setup của terminal'));keepOpen(det,key,'setup');
  const tb=el('table');const known=new Set();
  for(const [k,label,f] of SETUP_LABELS){if(S[k]===undefined)continue;known.add(k);
    const v=f==='b'?(ON(S[k])?'BẬT':'TẮT'):typeof f==='function'?f(S[k]):S[k];
    const tr=el('tr');tr.append(el('td','',label),el('td','',v));tb.append(tr)}
  for(const k of Object.keys(S)){if(known.has(k))continue;const tr=el('tr');tr.append(el('td','',k),el('td','',S[k]));tb.append(tr)}
  det.append(tb);box.append(det);return box}
function ordersBlock(t,key){
  const O=t.orders||[];const box=el('div','orders-box');
  if(!O.length){box.append(el('div','del','Lệnh chờ (0): không có'));return box}
  const tb=el('table');const h=el('tr');for(const x of ['Ticket','Symbol','Loại','Lot','Giá','SL','TP','Hết hạn'])h.append(el('th','',x));tb.append(h);
  for(const o of O){const tr=el('tr');tr.append(el('td','',o.ticket),el('td','',o.symbol),el('td',o.type.startsWith('buy')?'pos-buy':'pos-sell',ORD_NAME[o.type]||o.type),el('td','',fmt(o.volume)),el('td','',fmt(o.price)),el('td','',fmt(o.sl)),el('td','',fmt(o.tp)),el('td','',o.expires==null?'–':o.expires+'s'));tb.append(tr)}
  const cnt={};for(const o of O){const n=ORD_NAME[o.type]||o.type;cnt[n]=(cnt[n]||0)+1}
  const sum=[el('b','','Lệnh chờ ('+O.length+')'),el('span','',Object.entries(cnt).map(([n,c])=>c+' '+n).join(' · ')+' · '+fmtLot(O.reduce((a,o)=>a+(Number(o.volume)||0),0))+' lot')];
  box.append(fold(key,'ord',sum,tb));return box}
function termCard(t,now){
  const key=t.key||t.tid;const c=el('div','card term'+(t.online?'':' off'));c.dataset.key=key;const r=el('div','row');r.append(el('span','dot'+(t.online?' on':'')),el('b','',t.login?('#'+t.login):t.tid),el('span','tf',t.server||''),el('span','time',t.online?'online':'mất '+ago(now-t.last_seen)));c.append(r);
  // 0.2.4: một dòng trạng thái có màu (Đang chạy tốt / Cần xem / Có lỗi / Mất kết nối); chi tiết và nút Xóa ở trang Cài đặt > Terminal.
  if(t.health){const hl=el('div','term-hl '+t.health.state,t.health.text);c.append(hl)}
  if(t.remote===false){const rc=el('div','chips');rc.append(chip('Nhận tín hiệu (bật/tắt từ xa)',false));c.append(rc)}
  if(t.setup&&t.setup.DailyStop==='1'){const rc=el('div','chips');rc.append(el('span','chip off','ĐANG NGỪNG VÀO LỆNH: lỗ trong ngày đã chạm giới hạn (tự chạy lại khi sang ngày mới theo giờ sàn)'));c.append(rc)}
  if(t.remote_params){const rp=t.remote_params,rc=el('div','chips');rc.append(el('span','chip '+(rp.applied?'on':'off'),'Input do Worker đặt: '+rp.keys.length+' giá trị · '+(rp.applied?'EA đã áp':'chờ EA nhận')));c.append(rc);if(rp.keys.length)c.append(el('div','del','Đang ghi đè: '+rp.keys.join(', ')))}
  const m=el('div','metrics');for(const [k,v] of [['Balance',t.balance],['Equity',t.equity],['Margin',t.margin],['Free margin',t.free_margin]]){const d=el('div');d.append(el('small','',k),el('span','',fmt(v)));m.append(d)}c.append(m);
  const P=t.positions||[];if(P.length){const tb=el('table');const h=el('tr');for(const x of ['Ticket','Symbol','Loại','Lot','Giá mở','SL','TP','P/L'])h.append(el('th','',x));tb.append(h);
    for(const p of P){const tr=el('tr');tr.append(el('td','',p.ticket),el('td','',p.symbol),el('td','pos-'+p.side,p.side),el('td','',fmt(p.volume)),el('td','',fmt(p.open)),el('td','',fmt(p.sl)),el('td','',fmt(p.tp)),el('td',p.profit>=0?'pos-buy':'pos-sell',fmt(p.profit)));tb.append(tr)}c.append(fold(key,'pos',posSummary(P),tb))}
  else c.append(el('div','del','Không có lệnh đang mở'));
  c.append(ordersBlock(t,key));c.append(setupBlock(t,key));
  if(t.lat&&(t.lat.ea.n||t.lat.fill.n))c.append(el('div','del lat','Độ trễ 24h (trung vị / p95): EA nhận '+q2(t.lat.ea)+' · EA báo vào lệnh '+q2(t.lat.fill)));
  c.append(el('div','del','EA '+(t.ea_ver||'?')));return c}
// Cập nhật danh sách terminal TẠI CHỖ theo key ổn định: chỉ dựng lại thẻ có dữ liệu đổi, giữ thứ tự Server trả về,
// giữ trạng thái mở/gọn và vị trí cuộn ngang của bảng (trước đây replaceChildren dựng lại toàn bộ mỗi 2 giây).
const termNodes=new Map();
// Con thật của khung (bỏ qua bản sao đang thu lại của ui/fx.js).
const real=T=>[...T.children].filter(x=>!x.classList.contains('fx-ghost'));
function termSig(t,now){const {last_seen,...rest}=t;return JSON.stringify(rest)+'|'+(t.online?'':ago(Math.max(0,now-last_seen)))}
function renderTerms(list,now){
  const T=$('terms');
  if(!list.length){if(!termNodes.size&&T.querySelector('.empty'))return;termNodes.clear();swapFx(T,()=>T.replaceChildren(el('div','empty','Chưa có EA nào kết nối Gateway.')));return}
  const seen=new Set();let i=0;
  for(const t of list){
    const key=t.key||t.tid;if(seen.has(key))continue;seen.add(key);
    const sig=termSig(t,now);let it=termNodes.get(key);
    if(!it||it.sig!==sig){
      const node=termCard(t,now);
      if(it&&it.node.parentNode===T){const sc=[...it.node.querySelectorAll('table')].map(x=>x.scrollLeft);if(FX())FX().replace(it.node,node);else it.node.replaceWith(node);node.querySelectorAll('table').forEach((x,j)=>{if(sc[j])x.scrollLeft=sc[j]})}
      else node.dataset.fxNew='1';
      it={node,sig};termNodes.set(key,it)}
    const at=real(T)[i];if(at!==it.node)T.insertBefore(it.node,at||null);
    // Terminal mới kết nối: thẻ trượt vào (thẻ chỉ đổi số liệu thì không).
    if(it.node.dataset.fxNew){delete it.node.dataset.fxNew;if(FX())FX().enter(it.node)}
    i++}
  // Terminal biến mất / dòng "chưa có EA": thu lại rồi mới gỡ.
  const gone=n=>FX()?FX().remove(n):n.remove();
  for(const [k,it] of termNodes)if(!seen.has(k)){gone(it.node);termNodes.delete(k)}
  const keep=new Set([...termNodes.values()].map(x=>x.node));for(const n of real(T))if(!keep.has(n))gone(n);
  let pruned=false;for(const k of Object.keys(tui))if(!seen.has(k)){delete tui[k];pruned=true}if(pruned)tuiSave()}
const ago2=s=>s==null?'chưa':ago(s)+' trước';
// Tên thương hiệu trên thanh trên cùng và tiêu đề tab: Server trả info.brand (cài ở mục Ảnh tổng kết); chưa có thì "OCEAN VIP".
let brandNow='';
function setBrand(name){
  name=String(name||'').trim().slice(0,40)||'OCEAN VIP';if(name===brandNow)return;brandNow=name;
  const B=$('brand');if(B){const i=name.lastIndexOf(' ');B.replaceChildren();if(i>0){B.append(name.slice(0,i));B.append(el('b','',name.slice(i)))}else B.append(name);B.dataset.brand=name}
  document.querySelectorAll('[data-brand-text]').forEach(x=>{x.textContent=name});
  document.title=name}
// Tín hiệu mới (chưa thấy ở lần vẽ trước) trượt nhẹ vào; lần vẽ đầu không có hiệu ứng.
let seenSig=null;
async function poll(){
  try{
    const [r,i]=await Promise.all([fetch('/api/state',{cache:'no-store'}),fetch('/api/info',{cache:'no-store'})]);
    if(!r.ok)throw new Error('HTTP '+r.status);
    const d=await r.json(),info=i.ok?await i.json():null;
    $('conn').textContent='kết nối tốt';$('conn').className='pill ok';
    $('age').textContent='tín hiệu hết hạn sau '+d.maxAgeSec+'s';
    const W=$('worker');
    if(info&&info.worker){W.hidden=false;const ok=info.worker.lastPollAgoSec!==null&&!info.worker.error;
      W.textContent='Worker: '+(ok?'thông ('+ago2(info.worker.lastPollAgoSec)+')':(info.worker.error||'chưa thông'));W.className='pill '+(ok?'ok':'bad')}
    else W.hidden=true;
    const TP=$('tunnel');
    if(info&&info.tunnel){const t=info.tunnel;TP.hidden=false;
      TP.textContent=t.state==='ok'?'Tunnel: thông':t.state==='down'?'Tunnel: đã rớt, đang tạo lại':'Tunnel: đang tạo…';
      TP.className='pill '+(t.state==='ok'?'ok':t.state==='down'?'bad':'')}
    else TP.hidden=true;
    // Lệch giờ VPS ↔ Worker: cảnh báo từ 30 giây, đỏ từ 120 giây (chữ ký bị từ chối khi quá 300 giây).
    const CK=$('clock'),ck=d.clock;
    if(ck&&ck.level!=='ok'){const sec=Math.round(ck.skew_ms/1000);CK.hidden=false;CK.className='pill '+(ck.level==='alert'?'bad':'warn');
      CK.textContent='Lệch giờ: VPS '+(sec>=0?'nhanh':'chậm')+' '+Math.abs(sec)+'s';
      CK.title='Đồng hồ VPS lệch so với Worker. Quá 300 giây tín hiệu sẽ bị từ chối: đồng bộ giờ Windows (Settings → Time & language → Sync now).'}
    else CK.hidden=true;
    const LS=$('latSum'),ls=d.latency;
    if(ls&&ls.n){LS.hidden=false;LS.textContent='Độ trễ 24h ('+ls.n+' tín hiệu, trung vị / p95): Worker→VPS '+q2(ls.wv)+' · VPS→EA nhận '+q2(ls.ea)+' · VPS→EA báo vào lệnh '+q2(ls.fill)}
    else LS.hidden=true;
    if(info)setBrand(info.brand);
    // Tín hiệu mới trượt vào, tín hiệu bị xóa thu lại (ui/fx.js swap theo khóa sig-<id>); thiếu fx.js thì dùng lớp fx-new như cũ.
    const first=seenSig===null,ids=new Set();
    const S=$('signals');swapFx(S,()=>S.replaceChildren(...(d.signals.length?d.signals.map(s=>{const c=signalCard(s,d.now);ids.add(s.id);if(!FX()&&!first&&!seenSig.has(s.id))c.classList.add('fx-new');return c}):[el('div','empty','Chưa có tín hiệu nào. Hãy gắn webhook vào alert TradingView.')])));
    seenSig=ids;
    renderTerms(d.terminals,d.now);
    if(window.onData)window.onData(info,d);
  }catch{if(!document)return;$('conn').textContent='mất kết nối';$('conn').className='pill bad'}}
setInterval(poll,2000);poll();

// Tùy chọn gửi theo nhóm (bản 0.2.2, send-options, Beta): kiểu gửi ảnh chart (gửi riêng / gửi chung với tin Entry) và tự thả emoji.
// Dùng chung cho ui/telegram.js và ui/zalo.js: window.oceanSendOpts.block(group, save, {channel, name}) trả về một khối.
// save(part) → Promise (PATCH {chart_send_mode} / {auto_react_enabled} / {auto_react_emojis}). Chữ hiện ra đều qua textContent.
// Danh sách emoji khớp src/shared/send-options.ts (TG_REACTION_EMOJIS); test/send-options.test.ts kiểm hai danh sách giống nhau.
(function(){
  const el=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e};
  const EMOJIS=['❤','👍','👎','🔥','🥰','👏','😁','🤔','🤯','😱','🤬','😢','🎉','🤩','🤮','💩','🙏','👌','🕊','🤡','🥱','🥴','😍','🐳','❤‍🔥','🌚','🌭','💯','🤣','⚡','🍌','🏆','💔','🤨','😐','🍓','🍾','💋','🖕','😈','😴','😭','🤓','👻','👨‍💻','👀','🎃','🙈','😇','😨','🤝','✍','🤗','🫡','🎅','🎄','☃','💅','🤪','🗿','🆒','💘','🙉','🦄','😘','💊','🙊','😎','👾','🤷‍♂','🤷','🤷‍♀','😡'];
  // Hiện trước các emoji hợp nhóm tín hiệu; phần còn lại mở bằng "Thêm emoji".
  const QUICK=['🔥','👍','💯','🏆','⚡','👏','🎉','❤','🤩','😎','🙏','👌','🫡','🤝','👀','🆒'];
  const DEF=['🔥','👍','💯','🏆','⚡','👏'];
  const MAX=12,WAIT=15;
  const open={};

  function beta(){const b=el('span','oc-beta','Beta');b.title='Chức năng mới, đang thử nghiệm: báo lại nếu thấy gì lạ.';return b}

  function block(g,save,o){
    const ch=(o&&o.channel)==='zl'?'zl':'tg',name=(o&&o.name)||g.name||'';
    const box=el('div','oc-send');box.dataset.sendOpts=g.id;box.dataset.fxKey='send-'+g.id;
    const head=el('div','tg-top tg-syms');
    head.append(el('span','tg-name tg-fl','Gửi ảnh & emoji'),beta());
    box.append(head);
    // 1) Kiểu gửi ảnh chart.
    const mode=g.chart_send_mode==='with_entry'?'with_entry':'separate';
    const mr=el('div','tg-top tg-syms oc-send-mode');mr.setAttribute('role','radiogroup');mr.setAttribute('aria-label','Kiểu gửi ảnh chart của nhóm '+name);
    mr.append(el('span','tg-name tg-fl','Ảnh chart'));
    const opts=[['separate','Gửi riêng (sau tin Entry)','Tin chữ Entry đi ngay, ảnh chart đến sau vài giây, trả lời đúng tin Entry'+(ch==='zl'?' (Zalo: ngay sau tin Entry).':'.')],
      ['with_entry','Gửi chung với tin Entry','Một tin ảnh, chữ Entry làm chú thích dưới ảnh. Chờ ảnh tối đa '+WAIT+' giây; nến chưa đúng giờ thì tin Entry vẫn đi ngay bằng chữ. '+(ch==='zl'?'Zalo: chú thích ảnh là chữ thường (không in đậm), tiết kiệm 1 tin hạn mức mỗi lệnh.':'Telegram: chú thích tối đa 1024 ký tự, dài hơn thì gửi riêng.')]];
    const radios=[];
    for(const [v,label,title] of opts){
      const l=el('label','tg-inl tg-chip'+(v===mode?'':' off'));l.title=title;
      const r=el('input');r.type='radio';r.name='send-mode-'+g.id;r.value=v;r.checked=v===mode;r.dataset.sendMode=v;radios.push(r);
      r.addEventListener('change',()=>{if(!r.checked)return;for(const x of radios){x.disabled=true;x.parentNode.classList.toggle('off',!x.checked)}
        Promise.resolve(save({chart_send_mode:v})).then(ok=>{for(const x of radios){x.disabled=false;if(!ok)x.checked=x.value===mode;x.parentNode.classList.toggle('off',!x.checked)}})});
      l.append(r,document.createTextNode(' '+label));mr.append(l);
    }
    mr.append(el('span','tg-sub',g.chart?(mode==='with_entry'?'Ảnh đi chung tin Entry':'Ảnh đi riêng (mặc định)'):'Bật "Gửi ảnh chart kèm tin Entry" để dùng'));
    box.append(mr);
    // 2) Tự thả emoji ngẫu nhiên.
    const rr=el('div','tg-top tg-syms oc-send-react');
    rr.append(el('span','tg-name tg-fl','Tự thả emoji'));
    if(ch==='zl'||g.auto_react_supported===false){
      rr.append(el('span','tg-sub','Zalo chưa cho bot thả emoji (Zalo Bot API không có chức năng reaction), nên nhóm Zalo chưa bật được.'));
      box.append(rr);return box;
    }
    const lab=el('label','tg-inl');const sw=el('input');sw.type='checkbox';sw.checked=!!g.auto_react_enabled;sw.dataset.k='auto_react_enabled';
    sw.title='Bật = sau khi gửi tin tín hiệu vào nhóm, bot tự thả 1 emoji ngẫu nhiên trong các emoji đã chọn (bot chỉ thả được 1 emoji mỗi tin). Không thả vào tin chạm SL.';
    sw.addEventListener('change',()=>{sw.disabled=true;Promise.resolve(save({auto_react_enabled:sw.checked})).then(ok=>{sw.disabled=false;if(!ok)sw.checked=!sw.checked})});
    lab.append(sw,document.createTextNode(' Bật'));lab.title=sw.title;
    const cur=Array.isArray(g.auto_react_emojis)&&g.auto_react_emojis.length?g.auto_react_emojis.slice():DEF.slice();
    const now=el('span','tg-sub',(g.auto_react_enabled?'Đang thả ngẫu nhiên: ':'Tắt (mặc định). Emoji sẽ dùng: ')+cur.join(' '));now.dataset.reactNow=g.id;
    rr.append(lab,now);box.append(rr);
    // Bảng chọn emoji: bấm để thêm/bỏ, lưu ngay.
    const pick=el('div','tg-skip-list oc-emoji');pick.setAttribute('role','group');pick.setAttribute('aria-label','Emoji tự thả của nhóm '+name);
    const all=open[g.id]?EMOJIS:QUICK.concat(cur.filter(e=>QUICK.indexOf(e)<0));
    const chips=[];
    let saving=false;
    for(const e of all){
      const c=el('button','tg-chip oc-emo'+(cur.indexOf(e)>=0?'':' off'),e);c.type='button';c.dataset.emoji=e;c.setAttribute('aria-pressed',cur.indexOf(e)>=0?'true':'false');
      c.title=cur.indexOf(e)>=0?'Bỏ '+e+' khỏi danh sách':'Thêm '+e+' vào danh sách';
      c.addEventListener('click',()=>{
        if(saving)return;
        const i=cur.indexOf(e);
        const next=i>=0?cur.filter(x=>x!==e):cur.concat([e]);
        if(next.length===0){now.textContent='Cần giữ ít nhất 1 emoji.';return}
        if(next.length>MAX){now.textContent='Tối đa '+MAX+' emoji.';return}
        saving=true;for(const x of chips)x.disabled=true;
        Promise.resolve(save({auto_react_emojis:next})).then(()=>{saving=false;for(const x of chips)x.disabled=false});
      });
      chips.push(c);pick.append(c);
    }
    const more=el('button','btn sm ghost',open[g.id]?'Thu gọn':'Thêm emoji');more.type='button';
    more.title='Telegram chỉ cho bot thả các emoji trong bảng này ('+EMOJIS.length+' emoji).';
    more.addEventListener('click',()=>{open[g.id]=!open[g.id];box.replaceWith(block(g,save,o))});
    const reset=el('button','btn sm ghost','Mặc định');reset.type='button';reset.title='Về bộ emoji mặc định: '+DEF.join(' ');
    reset.addEventListener('click',()=>save({auto_react_emojis:null}));
    pick.append(more,reset);
    box.append(pick);
    return box;
  }
  window.oceanSendOpts={block,emojis:EMOJIS,defaults:DEF};
})();

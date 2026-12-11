// Landing page sections: the simulation tabs, the accordions and the handle preview.
// Extracted from an inline block so the page can run without 'unsafe-inline'.
(function(){
  function esc(t){return String(t==null?'':t).replace(/[&<>"']/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]})}

  // Capture ?ref=CODE (or ?invite=CODE) on the landing page and carry it into /app sign-up
  (function captureRef(){
    try{
      var p=new URLSearchParams(location.search);
      var raw=(p.get('ref')||p.get('invite')||'').trim().toUpperCase();
      var code=/^[2-9A-HJKMNP-Z]{8}$/.test(raw)?raw:'';
      if(code){
        try{localStorage.setItem('dovi.invite',code);}catch(_){}
        try{sessionStorage.setItem('dovi.invite',code);}catch(_){}
      }else{
        try{code=(sessionStorage.getItem('dovi.invite')||localStorage.getItem('dovi.invite')||'').trim().toUpperCase();}catch(_){}
        if(!/^[2-9A-HJKMNP-Z]{8}$/.test(code))code='';
      }
      if(!code)return;
      [].slice.call(document.querySelectorAll('a[href^="/app"]')).forEach(function(a){
        var h=a.getAttribute('href')||'';
        if(/[?&](ref|invite)=/i.test(h))return;
        var hashIdx=h.indexOf('#');
        var base=hashIdx>=0?h.slice(0,hashIdx):h;
        var hash=hashIdx>=0?h.slice(hashIdx):'';
        a.setAttribute('href',base+(base.indexOf('?')>=0?'&':'?')+'ref='+encodeURIComponent(code)+hash);
      });
    }catch(_){}
  })();

  function initTabs(selector){
    var tl=document.querySelector(selector);
    if(!tl)return null;
    var tabs=[].slice.call(tl.querySelectorAll('[role=tab]'));
    function sel(t,focus){
      tabs.forEach(function(x){
        var on=x===t;
        x.setAttribute('aria-selected',String(on));
        x.tabIndex=on?0:-1;
        var p=document.getElementById(x.getAttribute('aria-controls'));
        if(p)p.hidden=!on;
      });
      if(focus)t.focus();
      tl.dispatchEvent(new CustomEvent('tabchange',{detail:{id:t.id}}));
    }
    tabs.forEach(function(t,i){
      t.addEventListener('click',function(){sel(t,false)});
      t.addEventListener('keydown',function(e){
        var n=null;
        if(e.key==='ArrowRight')n=tabs[(i+1)%tabs.length];
        else if(e.key==='ArrowLeft')n=tabs[(i-1+tabs.length)%tabs.length];
        else if(e.key==='Home')n=tabs[0];
        else if(e.key==='End')n=tabs[tabs.length-1];
        if(n){e.preventDefault();sel(n,true);}
      });
    });
    return {sel:sel,tabs:tabs};
  }

  initTabs('[data-sim-tabs]');

  // Film modal
  var fd=document.getElementById('filmdlg'),fv=document.getElementById('filmv');
  var filmBtn=document.getElementById('film'),filmClose=document.getElementById('filmclose');
  if(filmBtn&&fd&&fv){
    filmBtn.addEventListener('click',function(){
      if(fv.dataset.poster&&!fv.poster)fv.poster=fv.dataset.poster;
      if(!fv.getAttribute('src'))fv.setAttribute('src','/assets/dovi-film.mp4');
      if(fd.showModal)fd.showModal();else fd.setAttribute('open','');
      var pp=fv.play();if(pp&&pp.catch)pp.catch(function(){});
    });
    filmClose.addEventListener('click',function(){fd.close()});
    fd.addEventListener('close',function(){fv.pause();fv.currentTime=0});
    fd.addEventListener('click',function(e){if(e.target===fd)fd.close()});
  }

  // Self-hosted DOVI 3D interactive emblem + revolving ring
  var stage=document.getElementById('stage'),mv=document.getElementById('mv'),rv=document.getElementById('ringv');
  var calm=matchMedia('(prefers-reduced-motion: reduce)').matches;
  if(stage&&innerWidth>860){
    if(rv&&!calm){rv.play().then(function(){stage.classList.add('vplay')},function(){})}
    var cn=navigator.connection||{},slow=cn.saveData||/(^|-)2g$/.test(cn.effectiveType||'');
    var go3d=function(){
      var sc=document.createElement('script');sc.type='module';sc.src='/assets/model-viewer.min.js';document.head.appendChild(sc);
      if(mv)mv.setAttribute('src','/assets/d.glb');
    };
    if(!slow){
      addEventListener('load',function(){
        setTimeout(function(){(window.requestIdleCallback||function(f){f()})(go3d)},1800);
      });
    }
    if(mv){
      mv.addEventListener('load',function(){
        stage.classList.add('ready');
        if(calm)return;
        var last=-9999,t0=performance.now();
        mv.addEventListener('camera-change',function(e){if(e.detail&&e.detail.source==='user-interaction')last=performance.now()});
        (function sway(t){
          if(!window.__pause&&t-last>3000){var a=t-t0;mv.cameraOrbit=(90+16*Math.sin(a/1900)).toFixed(2)+'deg '+(82+3*Math.sin(a/2600)).toFixed(2)+'deg auto'}
          requestAnimationFrame(sway);
        })(performance.now());
      });
    }
  }

  // Hydrate live Base metrics. Everything that moved counts: the dollar rail and the stock rail.
  // Live tokenized stocks preview on the landing page (3 by default, expandable via Show more)
  (function initLiveStocks(){
    var grid=document.getElementById('ls-grid'),btn=document.getElementById('ls-toggle'),mkt=document.getElementById('ls-mkt');
    if(!grid)return;
    var all=[],expanded=false;
    function spark(pts,cls){
      if(!pts||pts.length<2)return '<svg class="ls-spk flat" viewBox="0 0 120 36" aria-hidden="true"><line x1="2" y1="18" x2="118" y2="18" stroke="currentColor" stroke-width="1.6" stroke-dasharray="3 4" opacity=".45"/></svg>';
      var mn=Math.min.apply(null,pts),mx=Math.max.apply(null,pts),span=mx-mn||1;
      var d=pts.map(function(v,i){var x=(2+(i/(pts.length-1))*116).toFixed(1);var y=(32-((v-mn)/span)*26).toFixed(1);return (i?'L':'M')+x+' '+y;}).join(' ');
      return '<svg class="ls-spk '+cls+'" viewBox="0 0 120 36" preserveAspectRatio="none" aria-hidden="true"><path d="'+d+'" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    }
    function render(){
      var list=expanded?all:all.slice(0,3);
      if(!list.length){grid.innerHTML='<div class="ls-card"><div class="ls-top"><span class="ls-ico">S</span><div class="ls-id"><b>Stocks on Base</b><small>Open the app to browse live tickers</small></div></div></div>';if(btn)btn.hidden=true;return;}
      grid.innerHTML=list.map(function(s){
        var ch=s.changePct;
        var cls=ch==null?'flat':ch>0?'up':ch<0?'down':'flat';
        var chgText=ch==null?'Live':(ch>0?'+':'')+ch.toFixed(2)+'%';
        var px=s.priceUsd!=null?('$'+Number(s.priceUsd).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})):'Live';
        var ico=s.logo?'<span class="ls-ico"><img src="'+esc(s.logo)+'" alt="" width="22" height="22" loading="lazy" decoding="async"></span>':'<span class="ls-ico">'+esc(String(s.symbol||'').replace(/c$/,'').slice(0,3))+'</span>';
        return '<a class="ls-card" href="/app#stocks/'+encodeURIComponent(s.symbol)+'">'
          +'<div class="ls-top">'+ico+'<div class="ls-id"><b>'+esc(s.symbol)+'</b><small>'+esc(s.name)+'</small></div></div>'
          +spark(s.points,cls)
          +'<div class="ls-foot"><span class="ls-px">'+esc(px)+'</span><span class="ls-chg '+cls+'">'+esc(chgText)+'</span></div>'
          +'</a>';
      }).join('');
      if(btn){
        btn.hidden=all.length<=3;
        btn.textContent=expanded?'Show fewer':'Show more stocks ('+(all.length-3)+' more)';
      }
    }
    if(btn)btn.addEventListener('click',function(){expanded=!expanded;render();});
    fetch('/api/public/stocks').then(function(r){return r.ok?r.json():null;}).then(function(d){
      if(!d||!Array.isArray(d.stocks))return;
      all=d.stocks;
      if(mkt&&d.market&&d.market.label)mkt.textContent=d.market.label;
      render();
    }).catch(function(){render();});
  })();

  fetch('/api/public/stats').then(function(r){return r.ok?r.json():null}).then(function(d){
    if(!d||!d.payments)return;
    function num(v){if(v==null||v==='')return 0;var n=Number(v);return Number.isFinite(n)?n:0;}
    function setLbl(id,txt){var el=document.getElementById(id);if(el)el.textContent=txt;}
    function big(n){return '$'+Math.round(n).toLocaleString('en-US');}
    var syncing=d.syncing===true;
    var st=d.stock||{};
    var stockTrades=syncing?0:num(st.trades);
    var stockUsd=syncing?0:Math.round(num(st.volumeMicro)/1e6);
    var allPay=syncing?0:(num(d.allPayments)||(num(d.payments.sent)+stockTrades));
    var allVolUsd=syncing?0:Math.round(num(d.allVolumeMicro)/1e6);
    var settled=syncing?0:(num(d.payments.claimed)+num(st.claimsSettled));
    var handles=syncing?0:num(d.handlesPaid);
    var accounts=syncing?0:(num(d.accounts)+num(st.traders));
    var blkNum=d.indexedToBlock==null||d.indexedToBlock===''?null:Number(d.indexedToBlock);
    var blk=blkNum!=null&&Number.isFinite(blkNum)&&blkNum>0?('#'+blkNum.toLocaleString('en-US')):'Base';
    setLbl('ht-sent-lbl','payments sent');
    setLbl('ht-stk-lbl','stock trades on chain');
    setLbl('ht-blk-lbl',blk==='Base'?'live mainnet':'indexed block');
    setLbl('st-claimed-lbl','payments settled on chain');
    setLbl('st-handles-lbl','unique people paid');
    setLbl('st-stock-lbl','stock volume, USDC');
    setLbl('st-accts-lbl','accounts and stock traders');
    var pairs=[
      ['ht-sent',allPay.toLocaleString('en-US')],
      ['ht-stk',stockTrades.toLocaleString('en-US')],
      ['ht-blk',blk],
      ['st-claimed',settled.toLocaleString('en-US')],
      ['st-handles',handles.toLocaleString('en-US')],
      ['st-stock',big(stockUsd)],
      ['st-accts',accounts.toLocaleString('en-US')]
    ];
    // The volume belongs beside the counts, and only once something has actually moved.
    if(allVolUsd>0){setLbl('ht-sent-lbl','payments sent, '+big(allVolUsd)+' moved');}
    if(window.__doviStats){window.__doviStats(pairs)}
    else{window.__doviStatsQueue=pairs;pairs.forEach(function(p){var el=document.getElementById(p[0]);if(el)el.textContent=p[1];})}
  }).catch(function(){});

  // Interactive simulator state
  var amt=10, isExisting=false, currentMode='sm-send', ngAmt=50, capUsd=10, fxRate=null, bankCount=253;
  var f=document.getElementById('dmf'),h=document.getElementById('dmh'),aIn=document.getElementById('dma'),errEl=document.getElementById('dme'),subBtn=document.getElementById('dmb');
  var devBadge=document.getElementById('dev-badge'),devBody=document.getElementById('dev-body'),capNote=document.getElementById('dm-cap-note');
  var lastProfile=null;

  fetch('/api/status').then(function(r){return r.ok?r.json():null}).then(function(s){
    if(s&&s.claims&&s.claims.perClaimCapMicro){
      capUsd=Number(s.claims.perClaimCapMicro)/1e6;
      updateMath();
    }
  }).catch(function(){});
  fetch('/api/public/fx').then(function(r){return r.ok?r.json():null}).then(function(fx){
    if(fx&&fx.available&&Number(fx.rate)>0){
      fxRate=Number(fx.rate);
      if(currentMode==='sm-naira')renderNairaPreview();
    }
  }).catch(function(){});
  fetch('/api/v1/banks').then(function(r){return r.ok?r.json():null}).then(function(j){
    var list=(j&&Array.isArray(j.banks)?j.banks:[]).filter(function(b){return b&&String(b.name||'').trim();});
    if(!list.length)return;
    var sel=document.getElementById('ng-bank');
    if(!sel)return;
    var prev=sel.value;
    sel.innerHTML=list.map(function(b){var name=String(b.name).trim();return '<option value="'+esc(name)+'">'+esc(name)+'</option>';}).join('');
    if(prev&&[].some.call(sel.options,function(o){return o.value===prev;}))sel.value=prev;
    bankCount=list.length;
    [].forEach.call(document.querySelectorAll('[data-bank-count]'),function(el){el.textContent=String(bankCount);});
    if(currentMode==='sm-naira')renderNairaPreview();
  }).catch(function(){});

  function resetIdlePreview(){
    lastProfile=null;
    if(currentMode!=='sm-send')return;
    var clean=h.value.trim().replace(/^@/,'')||'smartcoded';
    devBadge.textContent='Live X lookup';
    devBody.innerHTML='<div class="dev-av" aria-hidden="true">'+esc(clean.charAt(0).toUpperCase())+'</div><div class="dev-name">@'+esc(clean)+'</div><div class="dev-amt">$'+Number(amt).toFixed(2)+'</div><p class="dev-sub">Press Preview the claim to load a real profile and simulate a one-login claim.</p>';
  }

  function calcFee(n){if(isExisting)return 0;return Math.max(0.10,Math.round(n*0.01*100)/100)}
  function updateMath(){
    var clean=Math.min(500,Math.max(1,Number(amt)||1));
    var fee=calcFee(clean),tot=clean+fee;
    document.getElementById('m-rec').textContent='$'+clean.toFixed(2)+' USDC';
    document.getElementById('m-fee').textContent=isExisting?'$0.00 (DOVI member)':'$'+fee.toFixed(2)+' (paid on claim)';
    document.getElementById('m-tot').textContent='$'+tot.toFixed(2)+' USDC';
    if(capNote){
      if(!isExisting&&clean>capUsd){
        capNote.style.color='var(--warn)';
        capNote.textContent='Above the $'+capUsd.toFixed(2)+' beta escrow cap for new handles. Switch to Existing DOVI user or lower the amount.';
      }else{
        capNote.style.color='var(--muted)';
        capNote.textContent='Beta new-handle escrow cap: $'+capUsd.toFixed(2)+' per claim. Existing DOVI members settle directly.';
      }
    }
    if(currentMode==='sm-send'&&lastProfile)renderSendPreview(lastProfile);
    else if(currentMode==='sm-send')resetIdlePreview();
  }

  function renderSendPreview(j){
    lastProfile=j;
    var pr=j.profile||{};
    var cleanHandle='@'+String(j.handle||'smartcoded').replace(/^@/,'');
    var name=pr.name||cleanHandle;
    var av=pr.avatarUrl?'<img class="dev-av" src="'+esc(pr.avatarUrl)+'" alt="Recipient profile avatar" width="70" height="70" referrerpolicy="no-referrer">':'<div class="dev-av" aria-hidden="true">'+esc(cleanHandle.charAt(1).toUpperCase())+'</div>';
    devBadge.textContent=j.unverified?'Sample preview':'Profile verified';
    devBody.innerHTML=av
      +'<div class="dev-name">'+esc(name)+'</div>'
      +'<div class="dev-handle">'+esc(cleanHandle)+'</div>'
      +'<div class="dev-amt">$'+Number(amt).toFixed(2)+'</div>'
      +'<p class="dev-sub">'+(j.unverified?'Live X lookup is unavailable right now. Previewing a sample one-login claim.':'Ready to claim with one X or email login.')+'</p>'
      +'<button class="btn sm" id="dmg" type="button" style="margin-top:8px">Simulate one-login claim</button>';
    document.getElementById('dmg').addEventListener('click',function(){
      var g=this;g.disabled=true;g.textContent='Signing in...';
      setTimeout(function(){
        devBadge.textContent='Simulated claim complete';
        devBody.innerHTML='<div class="dev-ok"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7"/></svg></div>'
          +'<div class="dev-amt">$'+Number(amt).toFixed(2)+'</div>'
          +'<div class="dev-name">Claimed by '+esc(cleanHandle)+'</div>'
          +'<p class="dev-sub">The claim is in the account on Base.</p>'
          +'<a class="btn sm ghost-dark" href="/app" style="margin-top:10px">Try real flow in DOVI</a>';
      },650);
    });
  }

  function renderNairaPreview(){
    var bank=document.getElementById('ng-bank').value;
    var ngnEst=fxRate?('~₦'+Math.round(Number(ngAmt)*fxRate*0.99).toLocaleString('en-NG')+' (at ₦'+fxRate.toLocaleString('en-NG',{maximumFractionDigits:2})+'/$1, 1% fee)'):'Indicative rate loading';
    devBadge.textContent='Test bank rail';
    devBody.innerHTML='<dl class="ledger-preview">'
      +'<div class="lp-row"><dt class="lp-k">Asset locked</dt> <dd class="lp-v">$'+Number(ngAmt).toFixed(2)+' USDC</dd></div>'
      +'<div class="lp-row"><dt class="lp-k">Estimated payout</dt> <dd class="lp-v">'+esc(ngnEst)+'</dd></div>'
      +'<div class="lp-row"><dt class="lp-k">Bank destination</dt> <dd class="lp-v">'+esc(bank)+'</dd></div>'
      +'<div class="lp-row"><dt class="lp-k">Supported network</dt> <dd class="lp-v">'+bankCount+' Nigerian banks</dd></div>'
      +'<div class="lp-row"><dt class="lp-k">Failure guarantee</dt> <dd class="lp-v masked">Returns USDC if bank rejects; unconfirmed reviewed</dd></div>'
      +'<div class="lp-row"><dt class="lp-k">Settlement status</dt> <dd class="lp-v">Simulated quote</dd></div>'
      +'</dl>'
      +'<a class="btn sm" href="/app" style="margin-top:16px">Open naira cashout in app</a>';
  }

  [].forEach.call(document.querySelectorAll('[data-handle]'),function(btn){
    btn.addEventListener('click',function(){
      h.value=btn.getAttribute('data-handle');
      [].forEach.call(document.querySelectorAll('[data-handle]'),function(x){x.setAttribute('aria-pressed',String(x===btn))});
      resetIdlePreview();
    });
  });
  h.addEventListener('input',function(){
    var v=h.value.trim().toLowerCase();
    [].forEach.call(document.querySelectorAll('[data-handle]'),function(x){x.setAttribute('aria-pressed',String(x.getAttribute('data-handle').toLowerCase()===v))});
    resetIdlePreview();
  });
  document.getElementById('dmc').addEventListener('click',function(ev){
    var c=ev.target.closest('.chip');if(!c)return;
    amt=Number(c.getAttribute('data-v'));aIn.value=amt;errEl.textContent='';
    [].forEach.call(document.querySelectorAll('#dmc .chip'),function(x){x.setAttribute('aria-pressed',String(x===c))});
    updateMath();
  });
  aIn.addEventListener('input',function(){
    var v=Number(aIn.value);
    if(v>=1&&v<=500){errEl.textContent='';amt=v;[].forEach.call(document.querySelectorAll('#dmc .chip'),function(x){x.setAttribute('aria-pressed',String(Number(x.getAttribute('data-v'))===v))});updateMath()}
    else if(aIn.value.trim()!==''){errEl.textContent='Enter an amount between $1 and $500.';}
  });
  document.getElementById('dm-rstatus').addEventListener('click',function(ev){
    var c=ev.target.closest('.chip');if(!c)return;
    isExisting=c.getAttribute('data-existing')==='1';
    [].forEach.call(document.querySelectorAll('#dm-rstatus .chip'),function(x){x.setAttribute('aria-pressed',String(x===c))});
    updateMath();
  });

  f.addEventListener('submit',function(ev){
    ev.preventDefault();errEl.textContent='';
    var clean=h.value.trim().replace(/^@/,'');
    if(!/^[A-Za-z0-9_]{1,15}$/.test(clean)){errEl.textContent='Enter a valid X handle such as @smartcoded.';return}
    var v=Number(aIn.value);
    if(!(v>=1&&v<=500)){errEl.textContent='Enter an amount between $1 and $500.';return}
    amt=v;
    subBtn.disabled=true;subBtn.textContent='Looking up handle...';
    fetch('/api/pay/handle/'+encodeURIComponent(clean))
      .then(function(r){return r.json().then(function(j){if(!r.ok)throw new Error(j.message||'Account not found');return j})})
      .then(function(j){renderSendPreview(j)})
      .catch(function(){renderSendPreview({handle:'@'+clean,profile:{name:'@'+clean},unverified:true})})
      .then(function(){subBtn.disabled=false;subBtn.textContent='Preview the claim'});
  });

  document.getElementById('ng-chips').addEventListener('click',function(ev){
    var c=ev.target.closest('.chip');if(!c)return;
    ngAmt=Number(c.getAttribute('data-ng'));document.getElementById('ng-amt').value=ngAmt;
    [].forEach.call(document.querySelectorAll('#ng-chips .chip'),function(x){x.setAttribute('aria-pressed',String(x===c))});
    if(currentMode==='sm-naira')renderNairaPreview();
  });
  document.getElementById('ng-amt').addEventListener('input',function(){
    var v=Number(this.value);
    if(v>=1){ngAmt=v;[].forEach.call(document.querySelectorAll('#ng-chips .chip'),function(x){x.setAttribute('aria-pressed',String(Number(x.getAttribute('data-ng'))===v))});if(currentMode==='sm-naira')renderNairaPreview()}
  });
  document.getElementById('ng-bank').addEventListener('change',function(){if(currentMode==='sm-naira')renderNairaPreview()});

  var tabList=document.querySelector('[data-sim-tabs]');
  if(tabList){
    tabList.addEventListener('tabchange',function(e){
      currentMode=e.detail.id;
      if(currentMode==='sm-naira')renderNairaPreview();
      else if(lastProfile)renderSendPreview(lastProfile);
      else resetIdlePreview();
    });
  }
  updateMath();
})();

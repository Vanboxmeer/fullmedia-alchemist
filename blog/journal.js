/* Journal helpers: category filter + slider buttons. The page works without this file. */
(function(){
  document.querySelectorAll('[data-slider]').forEach(function(s){
    var tr=s.querySelector('.track'); if(!tr) return;
    s.querySelectorAll('[data-dir]').forEach(function(b){
      b.addEventListener('click',function(){
        var d=+b.getAttribute('data-dir'), w=tr.querySelector('.slide'); var step=(w?w.getBoundingClientRect().width:280)+14;
        tr.scrollBy({left:d*step,behavior:'smooth'});
      });
    });
  });
  var chips=document.querySelectorAll('.chip[data-cat]'); if(!chips.length) return;
  var cards=document.querySelectorAll('.card[data-cat]'), feat=document.querySelector('.featured[data-cat]');
  function apply(cat){
    chips.forEach(function(c){c.setAttribute('aria-pressed',c.getAttribute('data-cat')===cat?'true':'false')});
    cards.forEach(function(c){c.hidden=!(cat==='all'||c.getAttribute('data-cat')===cat)});
    if(feat) feat.hidden=!(cat==='all'||feat.getAttribute('data-cat')===cat);
    try{history.replaceState(null,'',cat==='all'?location.pathname:'#'+cat)}catch(e){}
  }
  chips.forEach(function(c){c.addEventListener('click',function(){apply(c.getAttribute('data-cat'))})});
  var h=(location.hash||'').replace('#',''); if(h&&document.querySelector('.chip[data-cat="'+h+'"]')) apply(h);
})();
/* 2026-12-29: a clear next step on every post. Readers who scroll into the article see a slim bar with one
   button; the end-of-post box and mid-post links are marked so the visit counter sees the click. New posts get
   this too, because every post loads this file. */
(function(){
  var art=document.querySelector('article .prose'); if(!art||!/^\/blog\/[^/]+\/?$/.test(location.pathname)) return;
  var slug=location.pathname.replace(/^\/blog\/|\/$/g,'');
  document.querySelectorAll('.endcta a.btn, .midcta a, a.midcta-link').forEach(function(a){ if(!a.hasAttribute('data-cta')) a.setAttribute('data-cta','blog-'+(a.closest('.endcta')?'end':'mid')); });
  var eb=(document.querySelector('.post-head .eyebrow')||{}).textContent||'';
  var reach=/reach|outreach/i.test(eb);
  var href=(reach?'/reach/':'/dashboard/')+'?utm_source=blog&utm_medium=article&utm_campaign='+encodeURIComponent(slug)+'-bar';
  var bar=document.createElement('div'); bar.className='readbar'; bar.setAttribute('role','complementary'); bar.setAttribute('aria-label','Try Fullmedia Alchemist');
  bar.innerHTML='<img src="/assets/logo-mark.svg" alt="" width="28" height="28"><p><b></b><span></span></p><a class="btn btn-gold" data-cta="blog-bar"></a><button type="button" class="rb-x" aria-label="Hide">&times;</button>';
  bar.querySelector('b').textContent=reach?'Find who could feature you, and send the pitch.':'Turn your website into a week of posts.';
  bar.querySelector('span').textContent=reach?'Reach is free to start. Nothing is sent without your OK.':'Free plan, 30 credits a month. No card.';
  var go=bar.querySelector('a'); go.href=href; go.textContent=reach?'Try Reach free':'Start free';
  var hid=false; try{hid=sessionStorage.getItem('fma-rb')==='x'}catch(e){}
  if(hid) return;
  document.body.appendChild(bar);
  bar.querySelector('.rb-x').onclick=function(){bar.classList.remove('on');try{sessionStorage.setItem('fma-rb','x')}catch(e){} setTimeout(function(){bar.remove()},300)};
  var end=document.querySelector('.endcta');
  function chk(){
    var r=art.getBoundingClientRect(), past=(-r.top)/Math.max(r.height,1);
    var atEnd=end&&end.getBoundingClientRect().top<innerHeight;
    bar.classList.toggle('on', (past>0.25 || scrollY>650) && !atEnd);
  }
  addEventListener('scroll',chk,{passive:true}); chk();
})();

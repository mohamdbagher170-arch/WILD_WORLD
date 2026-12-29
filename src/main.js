import './style.css';

const API='https://api.gbif.org/v1';
const INAT='https://api.inaturalist.org/v1';
const PAGE=30, TARGET=5000;
const groups=[
 {id:'all',fa:'همه جانوران',en:'All animals',icon:'✦',key:null},
 {id:'mammals',fa:'پستانداران',en:'Mammals',icon:'🐾',key:359},
 {id:'birds',fa:'پرندگان',en:'Birds',icon:'🪽',key:212},
 {id:'reptiles',fa:'خزندگان',en:'Reptiles',icon:'🦎',key:358},
 {id:'amphibians',fa:'دوزیستان',en:'Amphibians',icon:'🐸',key:131},
 {id:'fishes',fa:'ماهیان',en:'Fishes',icon:'🐟',key:204},
 {id:'insects',fa:'حشرات',en:'حشرات',icon:'🦋',key:216},
 {id:'arachnids',fa:'عنکبوتیان',en:'Arachnids',icon:'🕷️',key:367},
 {id:'other',fa:'سایر جانوران',en:'Other animals',icon:'🪼',key:1}
];
let lang='fa', active='all', query='', favorites=new Set(JSON.parse(localStorage.getItem('ww-favs')||'[]'));
let species=[], visible=PAGE, loading=false, offset=0, total=0, searchTimer, imageCache=new Map(), detailCache=new Map();
const $=s=>document.querySelector(s), fa=(x,y)=>lang==='fa'?x:y;
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function category(key){
 if(key===359)return'mammals'; if(key===212)return'birds'; if(key===358)return'reptiles'; if(key===131)return'amphibians'; if(key===204)return'fishes'; if(key===216)return'insects'; if(key===367)return'arachnids'; return'other';
}
function groupName(id){const g=groups.find(x=>x.id===id);return lang==='fa'?g?.fa:g?.en}
function imageFallback(name){return 'https://images.unsplash.com/photo-1500530855697-b586d89ba3ee?w=700&auto=format&fit=crop'}
async function getPhoto(s){
 if(imageCache.has(s.key))return imageCache.get(s.key);
 try{
  const r=await fetch(INAT+'/taxa?q='+encodeURIComponent(s.scientificName)+'&per_page=1');
  if(!r.ok)throw 0; const j=await r.json(); const t=j.results?.[0];
  const photo=t?.default_photo?.medium_url||t?.default_photo?.square_url||'';
  imageCache.set(s.key,photo); return photo;
 }catch{imageCache.set(s.key,'');return ''}
}
function card(s){
 const img=s.photo||'';
 return '<article class="card" data-id="'+s.key+'"><div class="photo">'+(img?'<img loading="lazy" src="'+esc(img)+'" alt="'+esc(s.scientificName)+'" onerror="this.parentElement.classList.add(\'no-photo\');this.remove()">':'<div class="photo-wait">🌿</div>')+'<span class="tag">'+esc(groupName(s.group))+'</span><button class="heart '+(favorites.has(s.key)?'saved':'')+'" data-fav="'+s.key+'" aria-label="favorite">'+(favorites.has(s.key)?'♥':'♡')+'</button></div><div class="card-info"><h3>'+esc(s.vernacular||s.scientificName)+'</h3><i>'+esc(s.scientificName)+'</i><div class="card-foot"><span>GBIF · '+(s.rank||'SPECIES')+'</span><b>↗</b></div></div></article>';
}
function render(){
 document.documentElement.lang=lang;document.documentElement.dir=lang==='fa'?'rtl':'ltr';
 $('#language').textContent=lang==='fa'?'EN':'فا';
 $('#search').placeholder=fa('نام فارسی، انگلیسی یا علمی جانور را جست‌وجو کن...','Search common or scientific name...');
 $('#categories').innerHTML=groups.map(g=>'<button class="chip '+(active===g.id?'active':'')+'" data-group="'+g.id+'">'+g.icon+' '+(lang==='fa'?g.fa:g.en)+'</button>').join('');
 $('#categories').querySelectorAll('button').forEach(b=>b.onclick=()=>{active=b.dataset.group;loadCategory()});
 const rows=species.filter(s=>(active==='all'||s.group===active)&&(!query||(s.scientificName+' '+(s.vernacular||'')).toLowerCase().includes(query.toLowerCase()))&&(!$('#fav-toggle').classList.contains('selected')||favorites.has(s.key)));
 $('#grid').innerHTML=rows.slice(0,visible).map(card).join('');
 $('#result-count').textContent=fa('نمایش '+rows.length+' از '+(total||TARGET)+' گونه','Showing '+rows.length+' of '+(total||TARGET)+' species');
 $('#empty').hidden=rows.length>0;
 $('#load-more').hidden=rows.length<=visible||species.length>=TARGET;
 $('#grid').querySelectorAll('.card').forEach(c=>c.onclick=e=>{if(!e.target.closest('[data-fav]'))openDetail(+c.dataset.id)});
 $('#grid').querySelectorAll('[data-fav]').forEach(b=>b.onclick=e=>{e.stopPropagation();toggle(+b.dataset.fav)});
 $('#fav-toggle').textContent=fa('♡ علاقه‌مندی‌ها','♡ Favorites');
}
async function loadCategory(){
 species=[];offset=0;visible=PAGE;total=0;$('#grid').innerHTML='';$('#loading').hidden=false;$('#empty').hidden=true;
 await loadMore(true);
}
async function loadMore(reset=false){
 if(loading)return;loading=true;$('#loading').hidden=false;
 try{
  const g=groups.find(x=>x.id===active);
  const params=new URLSearchParams({rank:'SPECIES',status:'ACCEPTED',limit:String(Math.min(300,TARGET-species.length)),offset:String(offset),highertaxon_key:String(g?.key||1)});
  if(active==='all')params.set('highertaxon_key','1');
  if(query)params.set('q',query);
  const r=await fetch(API+'/species/search?'+params);if(!r.ok)throw Error('GBIF '+r.status);
  const data=await r.json();total=Math.min(data.count||0,TARGET);
  const list=(data.results||[]).filter(x=>x.rank==='SPECIES'&&x.scientificName).slice(0,TARGET-species.length).map(x=>({key:x.key,scientificName:x.scientificName,vernacular:x.vernacularName||'',group:category(x.classKey),rank:x.rank,photo:''}));
  const known=new Set(species.map(x=>x.key));species.push(...list.filter(x=>!known.has(x.key)));offset+=300;
  if(species.length<TARGET&&offset<(data.count||0)&&species.length<visible+PAGE){} 
  await fillPhotos(species.slice(reset?0:Math.max(0,species.length-list.length),species.length));
 }catch(e){$('#error').textContent=fa('دریافت اطلاعات از GBIF انجام نشد. اینترنت را بررسی و دوباره تلاش کن.','Could not load GBIF data. Check your connection and retry.');$('#error').hidden=false;$('#retry').hidden=false}
 loading=false;$('#loading').hidden=true;$('#retry').hidden=$('#error').hidden;render();
}
async function fillPhotos(items){
 // Photos are requested only for the current page; this avoids thousands of simultaneous requests.
 const batch=items.slice(0,PAGE);
 await Promise.all(batch.map(async s=>{if(!s.photo){s.photo=await getPhoto(s)}}));
}
function toggle(id){favorites.has(id)?favorites.delete(id):favorites.add(id);localStorage.setItem('ww-favs',JSON.stringify([...favorites]));render()}
async function openDetail(id){
 const s=species.find(x=>x.key===id);if(!s)return;
 $('#modal').hidden=false;document.body.classList.add('locked');
 $('#detail').innerHTML='<div class="detail-loading">در حال دریافت اطلاعات گونه…</div>';
 let extra=detailCache.get(id);
 if(!extra){
  try{const [v,p]=await Promise.all([fetch(API+'/species/'+id+'/vernacularNames').then(r=>r.json()).catch(()=>({results:[]})),getPhoto(s)]);
   const names=(v.results||[]);const persian=names.find(n=>/^persian$/i.test(n.language)||/فارسی/.test(n.vernacularName||''));const english=names.find(n=>/^eng$/i.test(n.language));
   extra={persian:persian?.vernacularName||'',english:english?.vernacularName||'',photo:p};detailCache.set(id,extra);
  }catch{extra={}}
 }
 const title=lang==='fa'?(extra.persian||s.vernacular||s.scientificName):(extra.english||s.vernacular||s.scientificName);
 $('#detail').innerHTML='<div class="detail-photo">'+(extra.photo?'<img src="'+esc(extra.photo)+'" alt="'+esc(s.scientificName)+'">':'<div>🌿</div>')+'<button id="detail-fav" class="heart '+(favorites.has(id)?'saved':'')+'">'+(favorites.has(id)?'♥':'♡')+'</button></div><div class="detail-content"><span class="eyebrow">'+esc(groupName(s.group))+' · '+esc(s.rank)+'</span><h2>'+esc(title)+'</h2><i>'+esc(s.scientificName)+'</i><section><h3>'+fa('شناسه علمی GBIF','GBIF taxon ID')+'</h3><p>'+s.key+'</p></section><section><h3>'+fa('درباره اطلاعات','About this record')+'</h3><p>'+fa('این رکورد از پایگاه جهانی تنوع زیستی GBIF دریافت شده است. جزئیات علمی تکمیلی در صفحه منبع قابل مشاهده است.','This taxonomic record is retrieved from the GBIF global biodiversity database. See the source for additional details.')+'</p></section><a class="source" target="_blank" rel="noopener" href="https://www.gbif.org/species/'+s.key+'">'+fa('مشاهده رکورد معتبر در GBIF','View verified GBIF record')+' ↗</a></div>';
 $('#detail-fav').onclick=()=>toggle(id);
}
$('#search').addEventListener('input',e=>{query=e.target.value.trim();clearTimeout(searchTimer);searchTimer=setTimeout(()=>{if(query.length>=2){active='all';loadCategory()}else if(!query){active='all';loadCategory()}},450)});
$('#language').onclick=()=>{lang=lang==='fa'?'en':'fa';render()};
$('#fav-toggle').onclick=()=>{$('#fav-toggle').classList.toggle('selected');render()};
$('#load-more').onclick=async()=>{visible+=PAGE;if(species.length<visible&&species.length<TARGET)await loadMore();else{await fillPhotos(species.slice(visible-PAGE,visible));render()}};
document.addEventListener('click',e=>{if(e.target.matches('[data-close]')){$('#modal').hidden=true;document.body.classList.remove('locked')}});
$('#retry').onclick=()=>loadCategory();
loadCategory();

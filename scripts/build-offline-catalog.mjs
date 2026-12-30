import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';

const API='https://api.gbif.org/v1';
const TARGET=5000;
const CANDIDATE_TARGET=5400;
const OUT='public/offline';
const IMG=path.join(OUT,'images');
const CANDIDATE_FILE=path.join(OUT,'candidates.json');
const CHECKPOINT_FILE=path.join(OUT,'catalog.checkpoint.json');
const PAGE=300;
const MAX_OFFSET=100000;
const LICENSES=['CC0_1_0','CC_BY_4_0','CC_BY_3_0','CC_BY_2_0','CC_BY_SA_4_0','CC_BY_SA_3_0','CC_BY_SA_2_0'];
const sleep=ms=>new Promise(r=>setTimeout(r,ms));

async function json(url){
  for(let n=0;n<6;n++){
    try{
      const r=await fetch(url,{headers:{accept:'application/json','user-agent':'WILD-WORLD-offline-catalog/1.0'}});
      if(r.ok)return await r.json();
      if(r.status!==429&&r.status<500)throw new Error('HTTP '+r.status+' '+url);
    }catch(e){if(n===5)throw e;}
    await sleep(Math.min(15000,800*Math.pow(2,n)));
  }
  throw new Error('Request failed: '+url);
}
function category(className){
  const v=String(className||'').toLowerCase().trim();
  if(v==='mammalia')return'mammals';
  if(v==='aves')return'birds';
  if(v==='reptilia')return'reptiles';
  if(v==='amphibia')return'amphibians';
  if(['actinopterygii','chondrichthyes','myxini','petromyzonti'].includes(v))return'fishes';
  if(v==='insecta')return'insects';
  if(['arachnida','merostomata','pycnogonida'].includes(v))return'arachnids';
  return'other';
}
function goodLicense(s){
  const v=String(s||'').trim().toLowerCase();
  if(!v || /\b(nc|nd)\b|non.?commercial|no.?derivatives/.test(v))return false;
  return /creativecommons\.org\/(publicdomain\/zero\/1\.0|licenses\/(by|by-sa)\/(2\.0|3\.0|4\.0))/.test(v)
    || /^(cc0|cc-by|cc-by-sa)(-|_|$)/i.test(v);
}
function extFromType(type){
  if((type||'').includes('png'))return'png';
  if((type||'').includes('gif'))return'gif';
  return'jpg';
}
async function downloadImage(url,dest){
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),25000);
  try{
    const r=await fetch(url,{signal:controller.signal,headers:{'user-agent':'WILD-WORLD-offline-catalog/1.0'}});
    if(!r.ok)throw new Error('Image HTTP '+r.status);
    const type=r.headers.get('content-type')||'';
    if(!type.startsWith('image/'))throw new Error('Not an image');
    const buf=Buffer.from(await r.arrayBuffer());
    if(buf.length<3000||buf.length>20*1024*1024)throw new Error('Image size rejected: '+buf.length);
    await sharp(buf,{limitInputPixels:40000000}).rotate().resize({width:900,height:700,fit:'inside',withoutEnlargement:true}).webp({quality:76, effort:4}).toFile(dest);
    const st=await fs.stat(dest);
    if(st.size<1500)throw new Error('Processed image too small');
    return st.size;
  } finally {clearTimeout(timer);}
}
async function mapLimit(items,limit,fn){
  let next=0;
  const workers=Array.from({length:limit},async()=>{
    while(true){const i=next++;if(i>=items.length)return;await fn(items[i],i);}
  });
  await Promise.all(workers);
}
await fs.mkdir(IMG,{recursive:true});
let candidates=[];
try {
  const saved=JSON.parse(await fs.readFile(CANDIDATE_FILE,'utf8'));
  if(Array.isArray(saved)) candidates=saved;
} catch {}
if(candidates.length<CANDIDATE_TARGET){
  const taxa=new Map(candidates.map(t=>[t.key,t]));
  const classData=await json(API+'/species/search?rank=CLASS&higherTaxonKey=1&limit=1000');
  const classes=(classData.results||[]).filter(x=>x.key).map(x=>({key:x.key,name:x.scientificName||''}));
  console.log('Searching '+classes.length+' animal classes for additional licensed species photos.');
  for(const cls of classes){
    if(taxa.size>=CANDIDATE_TARGET)break;
    let exhausted=false;
    for(let base=0;base<MAX_OFFSET&&taxa.size<CANDIDATE_TARGET&&!exhausted;base+=PAGE*8){
      const offsets=Array.from({length:8},(_,i)=>base+i*PAGE).filter(x=>x<MAX_OFFSET);
      const pages=await Promise.all(offsets.map(async offset=>{
        const limit=Math.min(PAGE,MAX_OFFSET-offset);
        return {offset,page:await json(API+'/occurrence/search?classKey='+cls.key+'&media_type=StillImage&limit='+limit+'&offset='+offset)};
      }));
      pages.sort((x,y)=>x.offset-y.offset);
      for(const {page} of pages){
        for(const o of page.results||[]){
          const key=o.speciesKey||o.acceptedTaxonKey;
          const scientificName=o.acceptedScientificName||o.species;
          if(!key||!scientificName||!o.classKey||taxa.has(key))continue;
          const media=(o.media||[]).find(m=>m.type==='StillImage'&&m.identifier&&String(m.identifier).startsWith('https://')&&goodLicense(m.license));
          if(!media)continue;
          taxa.set(key,{key,scientificName,commonName:o.vernacularName||'',group:category(o.class),kingdom:o.kingdom||'Animalia',phylum:o.phylum||'',className:o.class||'',order:o.order||'',family:o.family||'',genus:o.genus||'',iucnRedListCategory:o.iucnRedListCategory||'',media});
          if(taxa.size>=CANDIDATE_TARGET)break;
        }
        if(taxa.size>=CANDIDATE_TARGET)break;
        if(page.endOfRecords||!(page.results||[]).length)exhausted=true;
      }
      candidates=[...taxa.values()];
      await fs.writeFile(CANDIDATE_FILE,JSON.stringify(candidates));
      console.log('Candidate taxa checkpoint ('+cls.name+'): '+candidates.length+'/'+TARGET);
    }
  }
}

if(candidates.length<TARGET)throw new Error('Only '+candidates.length+' unique taxa with reusable image records found; refusing to build a misleading 5,000-species APK.');
let records=[];
try { const saved=JSON.parse(await fs.readFile(CHECKPOINT_FILE,'utf8')); if(Array.isArray(saved)) records=saved; } catch {}
// Enrich every species with language-tagged names and sourced encyclopedia summaries.
async function enrichRecord(record){
  if(record.facts?.descriptionFa && record.persianName && record.englishName)return record;
  try{
    const names=await json(API+'/species/'+record.key+'/vernacularNames');
    const list=Array.isArray(names)?names:[];
    const faName=list.find(x=>['fa','fas','per'].includes(String(x.language||'').toLowerCase()))?.vernacularName||'';
    const enName=list.find(x=>['en','eng'].includes(String(x.language||'').toLowerCase()))?.vernacularName||record.englishName||record.commonName||'';
    record.persianName=record.persianName||faName;
    record.englishName=record.englishName||enName;
    if(!record.persianName && record.englishName){
      try{
        const trName=await json('https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=fa&dt=t&q='+encodeURIComponent(record.englishName));
        const translatedName=Array.isArray(trName?.[0])?trName[0].map(x=>x?.[0]||'').join(''):'';
        if(translatedName)record.persianName=translatedName;
      }catch{}
    }
  }catch{}
  try{
    const title=encodeURIComponent(record.scientificName.replace(/ /g,'_'));
    const summary=await json('https://en.wikipedia.org/api/rest_v1/page/summary/'+title);
    const english=String(summary.extract||'').trim();
    if(english && !record.facts?.descriptionEn){
      record.facts=record.facts||{};
      record.facts.descriptionEn=english;
      try{
        const tr=await json('https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=fa&dt=t&q='+encodeURIComponent(english.slice(0,3500)));
        const translated=Array.isArray(tr?.[0])?tr[0].map(x=>x?.[0]||'').join(''):'';
        if(translated)record.facts.descriptionFa=translated;
      }catch{}
    }
  }catch{}
  record.persianName=record.persianName||'';
  record.englishName=record.englishName||record.commonName||'';
  record.facts=record.facts||{};
  return record;
}
const doneKeys=new Set(records.map(x=>x.key));
let completed=0,failed=0,totalBytes=0;
const pending=candidates.filter(t=>!doneKeys.has(t.key));
await mapLimit(pending,16,async(t)=>{
  const filename=String(t.key)+'.webp';
  const filepath=path.join(IMG,filename);
  try{
    let bytes=0;
    try { const st=await fs.stat(filepath); if(st.size>=1500) bytes=st.size; else throw Error('bad cached image'); }
    catch { bytes=await downloadImage(t.media.identifier,filepath); }
    totalBytes+=bytes;
    records.push({
      key:t.key,scientificName:t.scientificName,commonName:t.commonName||'',
      englishName:t.commonName||'',group:t.group,className:t.className,offline:true,
      taxonomy:{kingdom:t.kingdom||'Animalia',phylum:t.phylum||'',class:t.className||'',order:t.order||'',family:t.family||'',genus:t.genus||''},
      photo:{url:'/offline/images/'+filename,creator:t.media.creator||t.media.rightsHolder||'GBIF media contributor',license:t.media.license||'',reference:t.media.references||t.media.identifier,occurrence:t.media.key||null},
      facts:{description:'',habitat:'',diet:'',behavior:'',reproduction:'',lifespan:'',enemies:'',predators:'',prey:'',status:t.iucnRedListCategory||''},
      source:{gbif:'https://www.gbif.org/species/'+t.key,occurrence:t.media.references||''}
    });
  }catch(e){
    failed++;
    await fs.rm(filepath,{force:true}).catch(()=>{});
    console.warn('Skipped '+t.scientificName+': '+e.message);
  }
  completed++;
  if(completed%10===0){
    await fs.writeFile(CHECKPOINT_FILE,JSON.stringify(records));
    console.log('Images '+completed+'/'+pending.length+' this run; usable '+records.length+'; failed '+failed+' (checkpoint saved)');
  }
});
// Existing checkpoints also need enrichment; old builds stored empty facts.
let enriched=0;
await mapLimit(records,8,async(record)=>{
  await enrichRecord(record);
  enriched++;
  if(enriched%25===0){
    await fs.writeFile(CHECKPOINT_FILE,JSON.stringify(records));
    console.log('Species names and descriptions enriched: '+enriched+'/'+records.length);
  }
});
await fs.writeFile(CHECKPOINT_FILE,JSON.stringify(records));
await fs.writeFile(CHECKPOINT_FILE,JSON.stringify(records));
records.sort((a,b)=>a.scientificName.localeCompare(b.scientificName));
if(records.length<TARGET)throw new Error('Only '+records.length+' valid bundled images remained after download; target is '+TARGET+'.');
records=records.slice(0,TARGET);
const catalog={version:1,generatedAt:new Date().toISOString(),count:records.length,fullyOffline:true,records};
await fs.writeFile(path.join(OUT,'catalog.json'),JSON.stringify(catalog));
console.log('OFFLINE CATALOG READY: '+records.length+' species, '+(totalBytes/1024/1024).toFixed(1)+' MiB images, '+failed+' failed downloads.');

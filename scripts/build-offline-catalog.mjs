import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';

const API='https://api.gbif.org/v1';
const TARGET=5000;
const OUT='public/offline';
const IMG=path.join(OUT,'images');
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
const taxa=new Map();
for(let offset=0;offset<MAX_OFFSET&&taxa.size<TARGET;offset+=PAGE){
  const url=API+'/occurrence/search?kingdomKey=1&media_type=StillImage&limit='+PAGE+'&offset='+offset;
  const page=await json(url);
  for(const o of page.results||[]){
    const key=o.speciesKey||o.acceptedTaxonKey;
    const scientificName=o.acceptedScientificName||o.species;
    if(!key||!scientificName||!o.classKey||taxa.has(key))continue;
    const media=(o.media||[]).find(m=>m.type==='StillImage'&&m.identifier&&/^https:\/\//i.test(m.identifier)&&goodLicense(m.license));
    if(!media)continue;
    taxa.set(key,{key,scientificName,commonName:o.vernacularName||'',group:category(o.class),className:o.class||'',country:o.country||'',locality:o.locality||'',eventDate:o.eventDate||'',media});
    if(taxa.size>=TARGET)break;
  }
  console.log('Candidate taxa: '+taxa.size+'/'+TARGET+' (offset '+offset+')');
  if(page.endOfRecords||!(page.results||[]).length)break;
}
const candidates=[...taxa.values()];
if(candidates.length<TARGET)throw new Error('Only '+candidates.length+' unique taxa with reusable image records found; refusing to build a misleading 5,000-species APK.');
const records=[];
let completed=0,failed=0,totalBytes=0;
await mapLimit(candidates,8,async(t)=>{
  const filename=String(t.key)+'.webp';
  const filepath=path.join(IMG,filename);
  try{
    const bytes=await downloadImage(t.media.identifier,filepath);
    totalBytes+=bytes;
    const speciesUrl=API+'/species/'+t.key;
    let taxon={};
    try{taxon=await json(speciesUrl);}catch{}
    let descriptions=[];
    let names=[];
    try{descriptions=(await json(speciesUrl+'/descriptions')).results||[];}catch{}
    try{names=(await json(speciesUrl+'/vernacularNames')).results||[];}catch{}
    const faName=names.find(x=>/^persian$/i.test(x.language)||/فارسی/.test(x.vernacularName||''))?.vernacularName||'';
    const enName=names.find(x=>/^eng$/i.test(x.language))?.vernacularName||t.commonName||'';
    const description=descriptions.find(x=>x.description&&x.language==='eng')?.description||descriptions.find(x=>x.description)?.description||'';
    records.push({
      key:t.key,scientificName:t.scientificName,commonName:faName||enName||t.commonName||'',
      englishName:enName,group:t.group,className:t.className,offline:true,
      photo:{url:'/offline/images/'+filename,creator:t.media.creator||t.media.rightsHolder||'GBIF media contributor',license:t.media.license||'',reference:t.media.references||t.media.identifier,occurrence:t.media.key||null},
      facts:{
        description:description.replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').trim(),
        habitat:[t.country,t.locality].filter(Boolean).join(' — '),
        diet:'',behavior:'',reproduction:'',lifespan:'',enemies:'',predators:'',prey:'',
        status:taxon.taxonomicStatus||''
      },
      source:{gbif:'https://www.gbif.org/species/'+t.key,occurrence:t.media.references||''}
    });
  }catch(e){
    failed++;
    await fs.rm(filepath,{force:true}).catch(()=>{});
    console.warn('Skipped '+t.scientificName+': '+e.message);
  }
  completed++;
  if(completed%50===0)console.log('Images '+completed+'/'+candidates.length+'; usable '+records.length+'; failed '+failed);
});
records.sort((a,b)=>a.scientificName.localeCompare(b.scientificName));
if(records.length<TARGET)throw new Error('Only '+records.length+' valid bundled images remained after download; target is '+TARGET+'.');
const catalog={version:1,generatedAt:new Date().toISOString(),count:records.length,fullyOffline:true,records};
await fs.writeFile(path.join(OUT,'catalog.json'),JSON.stringify(catalog));
console.log('OFFLINE CATALOG READY: '+records.length+' species, '+(totalBytes/1024/1024).toFixed(1)+' MiB images, '+failed+' failed downloads.');

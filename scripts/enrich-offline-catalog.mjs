import fs from 'node:fs/promises';

const file='public/offline/catalog.json';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function getJson(url){
  for(let n=0;n<5;n++){
    try{
      const r=await fetch(url,{headers:{accept:'application/json','user-agent':'WILD-WORLD/1.0 (offline encyclopedia)'}});
      if(r.ok)return await r.json();
      if(r.status!==429&&r.status<500)throw new Error('HTTP '+r.status);
    }catch(e){if(n===4)throw e;}
    await sleep(700*Math.pow(2,n));
  }
  throw new Error('Request failed');
}
async function translate(text){
  if(!text)return '';
  const chunks=text.match(/[\\s\\S]{1,3000}/g)||[];
  const out=[];
  for(const chunk of chunks){
    try{
      const data=await getJson('https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=fa&dt=t&q='+encodeURIComponent(chunk));
      out.push(Array.isArray(data?.[0])?data[0].map(x=>x?.[0]||'').join(''):'');
    }catch{out.push('');}
  }
  return out.join(' ').trim();
}
async function namesFor(record){
  try{
    const data=await getJson('https://api.gbif.org/v1/species/'+record.key+'/vernacularNames');
    const rows=Array.isArray(data)?data:[];
    const fa=rows.find(x=>['fa','fas','per'].includes(String(x.language||'').toLowerCase()))?.vernacularName||'';
    const en=rows.find(x=>['en','eng'].includes(String(x.language||'').toLowerCase()))?.vernacularName||'';
    if(fa)record.persianName=fa;
    if(en)record.englishName=en;
  }catch{}
  record.englishName=record.englishName||record.commonName||record.scientificName;
  if(!record.persianName&&record.englishName&&record.englishName!==record.scientificName){
    const fa=await translate(record.englishName);
    if(fa)record.persianName=fa;
  }
}
async function wikipediaSummary(record){
  const candidates=[record.englishName,record.commonName,record.scientificName].filter(Boolean);
  for(const term of candidates){
    try{
      const search=await getJson('https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch='+encodeURIComponent(term)+'&srlimit=3&format=json');
      const hits=search?.query?.search||[];
      for(const hit of hits){
        const title=String(hit.title||'').replace(/ /g,'_');
        if(!title)continue;
        try{
          const summary=await getJson('https://en.wikipedia.org/api/rest_v1/page/summary/'+encodeURIComponent(title));
          const description=String(summary.extract||'').trim();
          if(description.length>80)return description;
        }catch{}
      }
    }catch{}
  }
  return '';
}
async function worker(items,limit,fn){
  let index=0,done=0;
  await Promise.all(Array.from({length:limit},async()=>{
    while(true){
      const i=index++;
      if(i>=items.length)return;
      await fn(items[i]);
      done++;
      if(done%25===0)console.log('Enriched '+done+'/'+items.length);
    }
  }));
}
const catalog=JSON.parse(await fs.readFile(file,'utf8'));
if(!Array.isArray(catalog.records)||catalog.records.length<5000)throw new Error('Offline catalog is missing or has fewer than 5,000 records.');
let names=0,descriptions=0;
await worker(catalog.records,10,async record=>{
  if(!record.persianName||!record.englishName)await namesFor(record);
  record.facts=record.facts||{};
  if(!record.facts.descriptionEn||String(record.facts.descriptionEn).length<80){
    const description=await wikipediaSummary(record);
    if(description)record.facts.descriptionEn=description;
  }
  if(!record.facts.descriptionFa&&record.facts.descriptionEn){
    const fa=await translate(record.facts.descriptionEn.slice(0,5000));
    if(fa)record.facts.descriptionFa=fa;
  }
  if(record.persianName)names++;
  if(record.facts.descriptionFa||record.facts.descriptionEn)descriptions++;
});
catalog.generatedAt=new Date().toISOString();
catalog.localization={processed:catalog.records.length,persianNames:names,descriptions};
await fs.writeFile(file,JSON.stringify(catalog));
console.log('Localization complete: '+names+' Persian names; '+descriptions+' descriptions.');

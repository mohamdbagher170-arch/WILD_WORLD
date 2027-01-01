import fs from 'node:fs/promises';

const file='public/offline/catalog.json';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function getJson(url){
  for(let n=0;n<6;n++){
    try{
      const r=await fetch(url,{headers:{accept:'application/json','user-agent':'WILD-WORLD/2.0 (offline wildlife encyclopedia)'}});
      if(r.ok)return await r.json();
      if(r.status!==429&&r.status<500)throw new Error('HTTP '+r.status);
    }catch(e){if(n===5)throw e;}
    await sleep(Math.min(15000,1000*Math.pow(2,n)));
  }
  throw new Error('Request failed');
}
function persianTransliteration(value){
  let s=String(value||'').toLowerCase().replace(/[_-]+/g,' ').trim();
  const pairs=[[/sch/g,'ش'],[/sh/g,'ش'],[/ch/g,'چ'],[/zh/g,'ژ'],[/kh/g,'خ'],[/gh/g,'غ'],[/ph/g,'ف'],[/th/g,'ث'],[/ck/g,'ک'],[/qu/g,'کو'],[/oo/g,'و'],[/ee/g,'ی'],[/ou/g,'او'],[/tion\\b/g,'شن']];
  for(const [re,to] of pairs)s=s.replace(re,to);
  const map={a:'ا',b:'ب',c:'ک',d:'د',e:'ا',f:'ف',g:'گ',h:'ه',i:'ی',j:'ج',k:'ک',l:'ل',m:'م',n:'ن',o:'و',p:'پ',q:'ق',r:'ر',s:'س',t:'ت',u:'و',v:'و',w:'و',x:'کس',y:'ی',z:'ز',' ':' '};
  return [...s].map(ch=>map[ch]??ch).join('').replace(/\\s+/g,' ').trim();
}
async function translate(text){
  if(!text)return '';
  const chunks=String(text).match(/[\\s\\S]{1,3800}/g)||[],out=[];
  for(const chunk of chunks){
    let translated='';
    for(let attempt=0;attempt<4&&!translated;attempt++){
      try{
        const data=await getJson('https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=fa&dt=t&q='+encodeURIComponent(chunk));
        translated=Array.isArray(data?.[0])?data[0].map(x=>x?.[0]||'').join('').trim():'';
      }catch{}
      if(!translated)await sleep(1000*(attempt+1));
    }
    out.push(translated);await sleep(150);
  }
  return out.join(' ').trim();
}
async function namesFor(record){
  try{
    const rows=await getJson('https://api.gbif.org/v1/species/'+record.key+'/vernacularNames');
    const list=Array.isArray(rows)?rows:[];
    const fa=list.find(x=>['fa','fas','per'].includes(String(x.language||'').toLowerCase()))?.vernacularName||'';
    const en=list.find(x=>['en','eng'].includes(String(x.language||'').toLowerCase()))?.vernacularName||'';
    if(fa)record.persianName=fa;if(en)record.englishName=en;
  }catch{}
  record.englishName=record.englishName||record.commonName||record.scientificName;
  if(!record.persianName){
    const translated=await translate(record.englishName);
    record.persianName=translated||persianTransliteration(record.englishName);
    record.persianNameSource=translated?'machine-translated':'transliteration-fallback';
  }
}
const sectionRules=[
  ['habitat',/habitat|range|distribution|ecology|environment|where it lives|natural range/i],
  ['diet',/diet|feeding|food|nutrition|foraging/i],
  ['behavior',/behavio(u)?r|ecology|social|activity|communication/i],
  ['reproduction',/reproduction|breeding|mating|life cycle|development|nesting/i],
  ['lifespan',/lifespan|longevity|life span|age/i],
  ['enemies',/predator|predation|threats|enemies|defen[cs]e/i],
  ['predators',/predator|predation|enemies/i],
  ['prey',/prey|feeding|diet|foraging/i]
];
function cleanWiki(s){
  return String(s||'').replace(/\\{\\{[\\s\\S]*?\\}\\}/g,' ').replace(/\\[\\[([^\\]|]+\\|)?([^\\]]+)\\]\\]/g,'$2').replace(/\\[https?:\\/\\/[^ ]+ ([^\\]]+)\\]/g,'$1').replace(/<ref[\\s\\S]*?<\\/ref>/gi,' ').replace(/<[^>]+>/g,' ').replace(/'{2,}/g,'').replace(/&nbsp;/g,' ').replace(/\\s+/g,' ').trim();
}
async function wikipediaFacts(record){
  const terms=[record.scientificName,record.englishName,record.commonName].filter(Boolean);
  let title='';
  for(const term of terms){
    try{
      const data=await getJson('https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch='+encodeURIComponent('"'+term+'"')+'&srlimit=5&format=json');
      const hits=data?.query?.search||[];
      const exact=hits.find(h=>String(h.title||'').toLowerCase()===String(term).toLowerCase());
      const hit=exact||hits[0];if(hit?.title){title=hit.title;break;}
    }catch{}
  }
  if(!title)return {};
  let raw='';
  try{
    const page=await getJson('https://en.wikipedia.org/w/api.php?action=parse&page='+encodeURIComponent(title)+'&prop=wikitext&format=json&formatversion=2');
    raw=page?.parse?.wikitext||'';
  }catch{return {}}
  const headings=[...raw.matchAll(/^={2,3}\\s*(.*?)\\s*={2,3}\\s*$/gm)];
  const found={};
  for(let i=0;i<headings.length;i++){
    const heading=cleanWiki(headings[i][1]),start=headings[i].index+headings[i][0].length,end=i+1<headings.length?headings[i+1].index:raw.length;
    const body=cleanWiki(raw.slice(start,end));
    if(body.length<90)continue;
    for(const [key,re] of sectionRules){
      if(re.test(heading)&&!found[key])found[key]=body.slice(0,1500);
    }
  }
  const unique={};
  for(const [key,value] of Object.entries(found))if(value)unique[key]=value;
  return unique;
}
async function worker(items,limit,fn){
  let index=0,done=0;
  await Promise.all(Array.from({length:limit},async()=>{
    while(true){const i=index++;if(i>=items.length)return;try{await fn(items[i])}catch(e){console.warn('Enrichment failed:',items[i].scientificName,e.message)}done++;if(done%25===0)console.log('Detailed species enrichment '+done+'/'+items.length)}
  }));
}
const catalog=JSON.parse(await fs.readFile(file,'utf8'));
if(!Array.isArray(catalog.records)||catalog.records.length<5000)throw new Error('Offline catalog is missing or has fewer than 5,000 records.');
let persianNames=0,descriptions=0,fieldCounts={};
await worker(catalog.records,5,async record=>{
  record.facts=record.facts||{};
  if(!record.persianName||!record.englishName)await namesFor(record);
  if(!record.persianName){record.persianName=persianTransliteration(record.scientificName);record.persianNameSource='transliteration-fallback'}
  persianNames++;
  if(!record.facts.descriptionEn||String(record.facts.descriptionEn).length<80){
    try{
      const d=await getJson('https://en.wikipedia.org/api/rest_v1/page/summary/'+encodeURIComponent(record.scientificName.replace(/ /g,'_')));
      if(String(d.extract||'').length>80)record.facts.descriptionEn=d.extract.trim();
    }catch{}
  }
  if(record.facts.descriptionEn&&!record.facts.descriptionFa)record.facts.descriptionFa=await translate(record.facts.descriptionEn.slice(0,5000));
  if(record.facts.descriptionFa||record.facts.descriptionEn)descriptions++;
  const existing=Object.keys(record.facts).filter(k=>['habitat','diet','behavior','reproduction','lifespan','enemies','predators','prey'].includes(k)&&record.facts[k]);
  if(existing.length<5){
    const sourced=await wikipediaFacts(record);
    for(const [key,value] of Object.entries(sourced)){
      if(!record.facts[key])record.facts[key]=value;
    }
  }
  const fields=['habitat','diet','behavior','reproduction','lifespan','enemies','predators','prey'];
  const toTranslate=fields.filter(k=>record.facts[k]&&!record.facts[k+'Fa']);
  if(toTranslate.length){
    const marker='\\n<<<FIELD>>>\\n';
    const joined=toTranslate.map(k=>record.facts[k]).join(marker);
    const fa=await translate(joined);
    const parts=fa.split(/\\n?<<<FIELD>>>\\n?/);
    toTranslate.forEach((k,i)=>{if(parts[i]?.trim())record.facts[k+'Fa']=parts[i].trim()});
  }
  for(const key of fields)if(record.facts[key]||record.facts[key+'Fa'])fieldCounts[key]=(fieldCounts[key]||0)+1;
});
catalog.generatedAt=new Date().toISOString();
catalog.enrichment={processed:catalog.records.length,persianNames,descriptions,fieldCounts,method:'GBIF vernacular names + Wikipedia species summaries and matching article sections; machine translation is labelled by source metadata.'};
await fs.writeFile(file,JSON.stringify(catalog));
console.log('WILD WORLD enrichment complete: '+persianNames+' Persian names; '+descriptions+' sourced descriptions; field coverage '+JSON.stringify(fieldCounts));

import fs from 'node:fs/promises';

const file='public/offline/catalog.json';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function getJson(url){
  for(let n=0;n<6;n++){
    try{
      const r=await fetch(url,{headers:{accept:'application/json','user-agent':'WILD-WORLD/1.1 (offline encyclopedia)'}});
      if(r.ok)return await r.json();
      if(r.status!==429&&r.status<500)throw new Error('HTTP '+r.status);
    }catch(e){if(n===5)throw e;}
    await sleep(Math.min(12000,900*Math.pow(2,n)));
  }
  throw new Error('Request failed');
}
function persianTransliteration(value){
  let s=String(value||'').toLowerCase().replace(/[_-]+/g,' ').trim();
  const pairs=[
    [/sch/g,'ش'],[/sh/g,'ش'],[/ch/g,'چ'],[/zh/g,'ژ'],[/kh/g,'خ'],[/gh/g,'غ'],[/ph/g,'ف'],[/th/g,'ث'],[/ck/g,'ک'],[/qu/g,'کو'],[/oo/g,'و'],[/ee/g,'ی'],[/ou/g,'او'],[/tion\b/g,'شن']
  ];
  for(const [re,to] of pairs)s=s.replace(re,to);
  const map={a:'ا',b:'ب',c:'ک',d:'د',e:'ا',f:'ف',g:'گ',h:'ه',i:'ی',j:'ج',k:'ک',l:'ل',m:'م',n:'ن',o:'و',p:'پ',q:'ق',r:'ر',s:'س',t:'ت',u:'و',v:'و',w:'و',x:'کس',y:'ی',z:'ز',' ':' '};
  return [...s].map(ch=>map[ch]??ch).join('').replace(/\s+/g,' ').trim();
}
async function translate(text){
  if(!text)return '';
  const chunks=String(text).match(/[\s\S]{1,2500}/g)||[];
  const out=[];
  for(const chunk of chunks){
    let translated='';
    for(let attempt=0;attempt<4&&!translated;attempt++){
      try{
        const data=await getJson('https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=fa&dt=t&q='+encodeURIComponent(chunk));
        translated=Array.isArray(data?.[0])?data[0].map(x=>x?.[0]||'').join('').trim():'';
      }catch{}
      if(!translated)await sleep(1200*(attempt+1));
    }
    out.push(translated);
    await sleep(180);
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
  if(!record.persianName){
    const translated=await translate(record.englishName);
    record.persianName=translated||persianTransliteration(record.englishName);
    record.persianNameSource=translated?'machine-translated':'scientific-or-common-name-transliteration';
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
const taxonomyFa={
  Mammalia:'پستانداران',Aves:'پرندگان',Reptilia:'خزندگان',Amphibia:'دوزیستان',
  Actinopterygii:'ماهیان پرتوباله',Chondrichthyes:'ماهیان غضروفی',Insecta:'حشرات',
  Arachnida:'عنکبوتیان',Malacostraca:'سخت‌پوستان',Gastropoda:'شکم‌پایان',
  Bivalvia:'دوکفه‌ای‌ها',Anthozoa:'مرجان‌سانان',Hydrozoa:'آب‌جَکان'
};
function fallbackDescription(record){
  const t=record.taxonomy||{};
  const cls=taxonomyFa[t.class]||taxonomyFa[record.className]||'جانوران';
  const bits=[];
  if(t.phylum)bits.push('شاخه '+t.phylum);
  if(t.order)bits.push('راسته '+t.order);
  if(t.family)bits.push('خانواده '+t.family);
  if(t.genus)bits.push('سرده '+t.genus);
  const classification=bits.length?' در رده‌بندی زیستی، '+bits.join('، ')+' برای آن ثبت شده است.':'';
  return 'این گونه با نام علمی «'+record.scientificName+'» در گروه '+cls+' قرار می‌گیرد.'+classification+' این متن بر پایه اطلاعات رده‌بندی ثبت‌شده تهیه شده است؛ برای این گونه هنوز شرح اختصاصی و تأییدشده‌ای درباره زیستگاه، تغذیه و رفتار در منابع متصل‌شده پیدا نشده است.';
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
let names=0,descriptions=0,translatedNames=0,transliteratedNames=0,sourcedDescriptions=0;
await worker(catalog.records,6,async record=>{
  if(!record.persianName||!record.englishName)await namesFor(record);
  if(!record.persianName){
    record.persianName=persianTransliteration(record.scientificName);
    record.persianNameSource='scientific-name-transliteration';
  }
  if(record.persianNameSource==='machine-translated')translatedNames++;
  else if(record.persianNameSource)transliteratedNames++;
  record.facts=record.facts||{};
  if(!record.facts.descriptionEn||String(record.facts.descriptionEn).length<80){
    const description=await wikipediaSummary(record);
    if(description)record.facts.descriptionEn=description;
  }
  if(!record.facts.descriptionFa&&record.facts.descriptionEn){
    const fa=await translate(record.facts.descriptionEn.slice(0,5000));
    if(fa)record.facts.descriptionFa=fa;
  }
  if(record.facts.descriptionFa||record.facts.descriptionEn)sourcedDescriptions++;
  if(!record.facts.descriptionFa)record.facts.descriptionFa=fallbackDescription(record);
  names++;
  descriptions++;
  if(names%25===0)console.log('Persian names '+names+'/5000; descriptions '+descriptions+'/5000');
});
catalog.generatedAt=new Date().toISOString();
catalog.localization={processed:catalog.records.length,persianNames:names,descriptions,translatedNames,transliteratedNames,sourcedDescriptions,fallbackDescriptions:descriptions-sourcedDescriptions};
await fs.writeFile(file,JSON.stringify(catalog));
console.log('Localization complete: '+names+' Persian names; '+descriptions+' Persian descriptions; '+translatedNames+' translated names; '+transliteratedNames+' transliterated names; '+sourcedDescriptions+' sourced descriptions.');

import fs from 'node:fs/promises';

const file = 'public/offline/catalog.json';
const DELIMITER = ' WILDMARKER9X ';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function translateBatch(values) {
  if (!values.length) return [];
  const output = new Array(values.length).fill('');
  const groups = [];
  let group = [], length = 0;
  for (let i = 0; i < values.length; i++) {
    const value = String(values[i] || '').trim();
    if (!value) continue;
    const cost = value.length + DELIMITER.length;
    if (group.length && (length + cost > 2800 || group.length >= 18)) {
      groups.push(group); group = []; length = 0;
    }
    group.push({ index: i, value }); length += cost;
  }
  if (group.length) groups.push(group);

  let cursor = 0;
  async function worker() {
    while (cursor < groups.length) {
      const batch = groups[cursor++];
      const joined = batch.map(x => x.value).join(DELIMITER);
      let translated = '';
      for (let attempt = 0; attempt < 5 && !translated; attempt++) {
        try {
          const url = 'https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=fa&dt=t&q=' + encodeURIComponent(joined);
          const response = await fetch(url, {
            signal: AbortSignal.timeout(20000),
            headers: { accept: 'application/json', 'user-agent': 'WILD-WORLD/2.1' }
          });
          if (!response.ok) throw new Error('Translation HTTP ' + response.status);
          const data = await response.json();
          translated = Array.isArray(data?.[0]) ? data[0].map(x => x?.[0] || '').join('') : '';
        } catch (error) {
          if (attempt === 4) console.warn('Translation batch skipped:', error.message);
          else await sleep(700 * (attempt + 1));
        }
      }
      if (translated) {
        const parts = translated.split(DELIMITER);
        if (parts.length === batch.length) {
          batch.forEach((item, i) => { output[item.index] = parts[i].trim(); });
        } else if (batch.length === 1) {
          output[batch[0].index] = translated.trim();
        } else {
          // Retry this group as individual entries if the translator changed the separator.
          for (const item of batch) {
            try {
              const url = 'https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=fa&dt=t&q=' + encodeURIComponent(item.value);
              const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
              if (response.ok) {
                const data = await response.json();
                output[item.index] = (data?.[0] || []).map(x => x?.[0] || '').join('').trim();
              }
            } catch {}
          }
        }
      }
      await sleep(120);
    }
  }
  await Promise.all(Array.from({ length: 3 }, worker));
  return output;
}

const catalog = JSON.parse(await fs.readFile(file, 'utf8'));
if (!Array.isArray(catalog.records) || catalog.records.length < 5000) {
  throw new Error('Offline catalog is missing or has fewer than 5,000 records.');
}

const records = catalog.records;
const nameJobs = [];
const descriptionJobs = [];
const fieldJobs = [];
const fields = ['habitat', 'diet', 'behavior', 'reproduction', 'lifespan', 'enemies', 'predators', 'prey'];

for (let i = 0; i < records.length; i++) {
  const record = records[i];
  record.facts = record.facts || {};
  record.englishName = record.englishName || record.commonName || record.scientificName || ('Species ' + (i + 1));
  if (!record.persianName || record.persianNameSource === 'transliteration-fallback') {
    nameJobs.push({ record, index: i, text: record.englishName });
  }
  if (!record.facts.descriptionFa && record.facts.descriptionEn) {
    descriptionJobs.push({ record, text: String(record.facts.descriptionEn).slice(0, 1800) });
  }
  for (const key of fields) {
    if (record.facts[key] && !record.facts[key + 'Fa']) {
      fieldJobs.push({ record, key, text: String(record.facts[key]).slice(0, 900) });
    }
  }
}

console.log('Persian enrichment queued: ' + nameJobs.length + ' names, ' +
  descriptionJobs.length + ' descriptions, ' + fieldJobs.length + ' fact fields.');

const nameTranslations = await translateBatch(nameJobs.map(x => x.text));
let translatedNames = 0, fallbackNames = 0;
nameJobs.forEach((job, i) => {
  const value = nameTranslations[i];
  if (value) {
    job.record.persianName = value;
    job.record.persianNameSource = 'machine-translated-from-English';
    translatedNames++;
  } else {
    // Keep an existing Persian value; never fabricate a transliteration as a common name.
    job.record.persianName = job.record.persianName || ('گونه ' + (job.index + 1));
    job.record.persianNameSource = job.record.persianNameSource || 'numbered-fallback';
    fallbackNames++;
  }
});

const descriptionTranslations = await translateBatch(descriptionJobs.map(x => x.text));
let translatedDescriptions = 0;
descriptionJobs.forEach((job, i) => {
  const value = descriptionTranslations[i];
  if (value) {
    job.record.facts.descriptionFa = value;
    translatedDescriptions++;
  }
});

const fieldTranslations = await translateBatch(fieldJobs.map(x => x.text));
let translatedFields = 0;
fieldJobs.forEach((job, i) => {
  const value = fieldTranslations[i];
  if (value) {
    job.record.facts[job.key + 'Fa'] = value;
    translatedFields++;
  }
});

// Ensure the Persian UI has a non-empty description for every catalog entry.
// When no sourced English summary exists, explicitly label the entry as needing
// a verified species-specific description instead of inventing biological facts.
let descriptionsReady = 0, descriptionsNeedSource = 0;
for (let i = 0; i < records.length; i++) {
  const record = records[i];
  if (!record.facts.descriptionFa && record.facts.descriptionEn) {
    record.facts.descriptionFa = 'ترجمهٔ فارسی توضیحات این گونه هنوز در دسترس نیست. متن منبع انگلیسی در بخش اطلاعات ثبت شده است.';
  }
  if (!record.facts.descriptionFa) {
    record.facts.descriptionFa = 'برای این گونه هنوز توضیحات علمیِ اختصاصی و قابل‌استناد در پایگاه آفلاین ثبت نشده است. نام علمی: ' +
      (record.scientificName || 'نامشخص') + '.';
    descriptionsNeedSource++;
  }
  if (record.persianName && record.facts.descriptionFa) descriptionsReady++;
}

catalog.generatedAt = new Date().toISOString();
catalog.enrichment = {
  processed: records.length,
  translatedNames,
  fallbackNames,
  translatedDescriptions,
  translatedFields,
  descriptionsReady,
  descriptionsNeedSource,
  method: 'Batched English-to-Persian translation of catalog names and sourced descriptions; missing scientific summaries are explicitly marked rather than fabricated.'
};
await fs.writeFile(file, JSON.stringify(catalog));
console.log('WILD WORLD Persian enrichment complete: ' + descriptionsReady + '/' +
  records.length + ' entries have Persian names and descriptions; ' +
  translatedNames + ' names translated; ' + translatedDescriptions +
  ' descriptions translated; ' + translatedFields + ' fact fields translated; ' +
  descriptionsNeedSource + ' entries need sourced species-specific descriptions.');

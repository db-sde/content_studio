// Compares keywords by their words. By meaning alone nearly all our pages look the same: two random ones are 82% alike.
// So what counts is which telling words two keywords share: "fees" tells more than "online", which nearly every one has.

// Words that don't change what someone looks for.
const SMALL = new Set((
  'a an the in of for to is are be was and or with from by on at as it its do does did can could should will would what which how who ' +
  'why when where i you your my we our there this that if about into during per india indian program course university'
).split(' '));

// Different words for the same thing. Others become their singular.
const SAME = {
  fees: 'fee', cost: 'fee', costs: 'fee', price: 'fee', prices: 'fee', pricing: 'fee', charges: 'fee',
  validity: 'valid', eligibility: 'eligible', recognised: 'recognized', recognition: 'recognized', working: 'work', versus: 'vs', top: 'best',
  universities: 'college', colleges: 'college', institutes: 'college', institutions: 'college', programme: 'program', programmes: 'program',
  emba: 'executive mba', cheap: 'cheapest', affordable: 'cheapest'
};
function wordsFor(word) {
  if (Object.hasOwn(SAME, word)) return SAME[word].split(' ');
  let one = word;
  if (/...ies$/.test(word)) one = word.replace(/ies$/, 'y');
  else if (/(ss|sh|ch|x)es$/.test(word)) one = word.slice(0, -2);
  else if (/...s$/.test(word) && !/(ss|us|is)$/.test(word)) one = word.slice(0, -1);
  return [Object.hasOwn(SAME, one) ? SAME[one] : one];
}

// "M.Sc", "Ph.D." and "B Com" the way the others write them, and no years: "fees 2027-28" is "fees".
const tidy = (text) => String(text ?? '').normalize('NFKD').replace(/[\u0300-\u036f\u200b]/g, '').toLowerCase()
  .replace(/['’]s\b/g, '').replace(/\b([a-z])\.(?=[a-z]\b)/g, '$1')
  .replace(/\b([mb])\.?\s?(sc|com|tech|ed)\b/g, '$1$2').replace(/\bph\.?\s?d\b/g, 'phd')
  .replace(/\b20[2-4]\d(?:\s*[-–/]\s*\d{2,4})?\b/g, ' ');

// The words that count in a keyword, each once: "PhD after MBA" -> phd, after:mba. What comes after "after" is kept apart,
// because an MBA after a PhD is something else.
export function tellingWords(text) {
  const found = [];
  let after = '';
  for (const word of tidy(text).match(/[\p{L}\p{N}+]+/gu) || []) {
    if (word === 'after' || word === 'before') { after = `${word}:`; continue; }
    for (const one of wordsFor(word)) {
      if (SMALL.has(one)) continue;
      found.push(after + one);
      after = '';
    }
  }
  return [...new Set(found)];
}

// The same for two keywords that ask for the same thing in other words or another order: "fees of online MBA" and "online MBA
// fees 2027". Never '' for a keyword that has any word.
export const keywordKey = (text) => tellingWords(text).sort().join(' ') || tidy(text).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

// Programs are in very many keywords, and still an MBA's page is never a BBA's.
const PROGRAMS = new Set('mba bba mca bca msc bsc ma ba mcom bcom dba phd pgdm btech mtech'.split(' '));
const LEAST_FOR_PROGRAM = 1.5;
// "Online MBA for government employees" and the same for a BBA share nearly every telling word, and are two blogs.
const ABOUT_ANOTHER = 0.5;
// In some universities' names, and said of any other one's courses, too.
const NOT_A_NAME = new Set(['online', 'distance', 'learning', 'education']);

function programsIn(words) {
  const named = words.map(word => word.replace(/^\w+:/, '')).filter(word => PROGRAMS.has(word));
  return words.includes('executive') ? named.map(name => (name === 'mba' ? 'executive mba' : name)) : named;
}

// How alike two keywords are, 0 to 1, once `known` says which words are common: our own pages' keywords. `universitiesOf(text)`:
// the universities that a text names, { ids, words }, the words being their names as the text has them. Returns { read(keyword),
// overlap(a, b), apart(a, b), weightOf(word) }, where a and b are what `read` gives. `apart`: they're about different programs or
// universities, so they're never one topic.
export function comparison(known, universitiesOf = () => ({ ids: [], words: '' })) {
  const times = new Map();
  for (const keyword of known) for (const word of new Set(tellingWords(keyword))) times.set(word, (times.get(word) || 0) + 1);
  const weightOf = (word) => {
    const weight = Math.log((known.length + 1) / ((times.get(word) || 0) + 0.5));
    return Math.max(weight, PROGRAMS.has(word.replace(/^\w+:/, '')) ? LEAST_FOR_PROGRAM : 0.1);
  };
  const sum = (words) => words.reduce((total, word) => total + weightOf(word), 0);
  const read = (keyword) => {
    const words = tellingWords(keyword);
    const { ids, words: named } = universitiesOf(keyword);
    const names = ids.length ? tellingWords(named).filter(word => !NOT_A_NAME.has(word)) : [];
    const isName = (word) => names.includes(word.replace(/^\w+:/, ''));
    const besidesName = words.filter(word => !isName(word));
    return {
      words, programs: programsIn(words), universities: ids, besidesName,
      // Worked out once: each keyword is compared with a thousand pages.
      weights: { all: sum(words), besidesName: sum(besidesName), name: sum(words.filter(isName)) }
    };
  };
  const apart = (a, b) => {
    const none = a.universities.length + b.universities.length === 0;
    if (!none && !a.universities.some(id => b.universities.includes(id))) return true;
    return a.programs.some(name => !b.programs.includes(name)) && b.programs.some(name => !a.programs.includes(name));
  };
  const overlap = (a, b) => {
    // One university can have many names: "Narsee Monjee" is NMIMS. Two keywords about the same one share its name, whichever they use.
    const sameOne = a.universities.some(id => b.universities.includes(id));
    const name = sameOne ? Math.min(a.weights.name, b.weights.name) : 0;
    const shared = sameOne ? sum(a.besidesName.filter(word => b.besidesName.includes(word))) : sum(a.words.filter(word => b.words.includes(word)));
    if (!(shared + name)) return 0;
    const each = sameOne ? a.weights.besidesName + b.weights.besidesName : a.weights.all + b.weights.all;
    return ((shared + name) / (each - shared + name)) * (apart(a, b) ? ABOUT_ANOTHER : 1);
  };
  return { read, overlap, apart, weightOf };
}

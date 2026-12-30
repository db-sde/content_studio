// What a fact's value comes to, so that two pages can be compared ("Rs 1,79,000" and "₹1.79 lakh" are the
// same fee), and whether a page really says it. Pure, so it's unit-tested (tests/kbFacts.test.js).

const NUMBER_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const TIMES = { lakh: 1e5, lac: 1e5, l: 1e5, crore: 1e7, cr: 1e7, k: 1e3 };

// Lower case, with plain digits: "Two years", "Rs 1,79,000" -> "2 years", "rs 179000".
const withDigits = (text) => String(text ?? '').normalize('NFKC').toLowerCase()
  .replace(/[–—−]/g, '-')
  .replace(/(\d),(?=\d{2,3}(?!\d))/g, '$1')
  .replace(/\b(one|two|three|four|five|six|seven|eight|nine|ten)\b/g, word => NUMBER_WORDS[word]);

const inOrder = (numbers) => [...new Set(numbers)].sort((a, b) => a - b).join('-');

function feeAmount(value) {
  const text = withDigits(value).replace(/(\d+(?:\.\d+)?)\s*(?:-|to)\s*(\d+(?:\.\d+)?)\s*(lakh|lac|k)/g, '$1 $3 - $2 $3');
  const amounts = [...text.matchAll(/(\d+(?:\.\d+)?)\s*(?:(lakh|lac|crore)s?|(l|cr|k))?(?![a-z\d])/g)]
    .map(([, number, word, letter]) => Math.round(Number(number) * (TIMES[word || letter] || 1)))
    .filter(amount => amount >= 500); // "4 semesters", "18% GST"
  if (!amounts.length) return '';
  return `${/\$|\busd\b/.test(text) ? 'usd ' : ''}${inOrder(amounts)}`;
}

const MONTHS = { year: 12, yr: 12, semester: 6, month: 1 };
function months(value) {
  const found = [...withDigits(value).matchAll(/(\d+(?:\.\d+)?)(?:\s*(?:-|to)\s*(\d+(?:\.\d+)?))?[\s-]*(year|yr|semester|month)/g)];
  return inOrder(found.flatMap(([, from, to, unit]) => [from, to].filter(Boolean).map(n => Number(n) * MONTHS[unit])));
}

const naacGrade = (value) => /\b[ABC](?:\+{1,2})?(?![\w+])/.exec(value)?.[0] || '';
const rank = (value) => inOrder((withDigits(value).replace(/\b(?:19|20)\d\d\b/g, '').match(/\d+/g) || []).map(Number));
const approved = (value) => (/\b(?:not|no|isn't|without)\b/i.test(value) ? 'no' : 'yes');
const asWords = (value) => withDigits(value).replace(/[^\p{L}\p{N}%.+]+/gu, ' ').trim();

function examMode(value) {
  const modes = [];
  if (/online|proctor|remote|from home/i.test(value)) modes.push('online');
  if (/offline|cent(?:re|er)|in[- ]person|campus|pen[- ]and[- ]paper/i.test(value)) modes.push('offline');
  return modes.join('+') || asWords(value);
}

const NORMALIZE = {
  fee: feeAmount, duration: months, naac: naacGrade, nirf: rank, ugc_deb: approved, aicte: approved, exam_mode: examMode,
  eligibility: asWords, placement: asWords
};
export const FACT_TYPES = Object.keys(NORMALIZE);

// '' when the value isn't one ("Contact the university" for a fee).
export const normalizeValue = (type, value) => NORMALIZE[type](String(value ?? '').trim());

// ---------------------------------------------------------------- is it in the page?

// A text without its Markdown, for finding a sentence in it.
const plain = (text) => String(text ?? '').normalize('NFKC').toLowerCase()
  .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
  .replace(/[‘’]/g, '\'').replace(/[“”]/g, '"').replace(/[–—−]/g, '-')
  .replace(/:?-{3,}:?/g, ' ')
  .replace(/[*`\\]/g, '')
  .replace(/[_#|]/g, ' ')
  .replace(/\s+/g, ' ').trim();

export const sameSentence = (a, b) => {
  const [first, second] = [plain(a), plain(b)];
  return !!first && !!second && (first.includes(second) || second.includes(first));
};

export const figuresIn = (text) => [
  ...(withDigits(text).match(/\d+(?:\.\d+)?/g) || []).map(n => String(Number(n))),
  ...(String(text ?? '').match(/\b[ABC]\+{1,2}/g) || [])
];

// "Approved" and "Online" aren't figures that can be looked up in their sentence, so the sentence has to say what
// they're about: "Mode: Online" is how the course is taught, not how its exams are taken.
const SUBJECTS = {
  exam_mode: /\bexam|proctor|assess|evaluat|\btests?\b/i,
  ugc_deb: /\bugc|\bdeb\b|university grants commission|distance education bureau/i,
  aicte: /\baicte|council for technical education/i
};
export const namesSubject = (type, quote) => !SUBJECTS[type] || SUBJECTS[type].test(String(quote ?? ''));

// Whether the page has the sentence a fact was taken from, and that sentence has the fact's figures: Claude
// may misread a figure, or put a sentence together that isn't there.
export function isStated({ value, quote }, pageText) {
  const sentence = plain(quote).replace(/[\s.,:;]+$/, '');
  if (!sentence || !plain(pageText).includes(sentence)) return false;
  const figures = new Set(figuresIn(quote));
  return figuresIn(value).every(figure => figures.has(figure));
}

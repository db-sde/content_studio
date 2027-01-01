// Finding topics for the automated blogs: what the browser and the server both need to know (server/blogTopics/).

// What's found out about a topic, in this order. Each one is stored when it's done.
export const TOPIC_STEPS = [
  { key: 'keywords', name: 'Keyword data', doing: 'Asking how often people search for it' },
  { key: 'google', name: 'Competitors', doing: 'Looking at Google\'s top 10' },
  { key: 'pages', name: 'Overlap with your pages', doing: 'Comparing it with our own pages' },
  { key: 'decision', name: 'Decision', doing: 'Asking the decision model' },
  { key: 'angles', name: 'Angles', doing: 'Writing three angles' }
];
// After this many tries without getting further, it waits for a person.
export const MAX_TOPIC_TRIES = 3;

// The parts of a topic's score, from 0 to 100. How much each one counts is a setting.
export const SCORE_PARTS = [
  { key: 'volume', name: 'Searches a month' },
  { key: 'difficulty', name: 'How easy it is' },
  { key: 'competitors', name: 'Competitors ranking' },
  { key: 'fit', name: 'Fit with our pages' }
];

// What may be set (migration 038).
export const TOPIC_LIMITS = { competitors: 10, seeds: 10, ignored: 200, topicsPerSearch: 200, threshold: [50, 95] };

export const VERDICTS = { worth: 'Worth writing', unsure: 'Unsure', skip: 'Skip' };
const UNSURE_FROM = 40;
// The decision model is this sure of its answer, or the topic gets a note to look closer.
const SURE_FROM = 0.7;

// What a topic's decision comes down to: a key of VERDICTS, or null before there's one. `probability`: how likely it's worth
// writing, 0 to 1. `taken`: a page of ours has the same main keyword. `threshold`: in percent, a setting.
export function verdictOf({ probability, taken }, threshold) {
  if (taken) return 'skip';
  if (probability == null) return null;
  const percent = Math.round(probability * 100);
  if (percent >= threshold) return 'worth';
  return percent >= UNSURE_FROM ? 'unsure' : 'skip';
}
export const isSure = (confidence) => confidence == null || confidence >= SURE_FROM;

// What Google's keyword numbers go up to: longer searches have none.
const MOST_WORDS = 10;
const MOST_CHARS = 80;
// "Online MBA after 10 years of work!" as someone types it into Google.
export const asSearch = (text) => text.toLowerCase().replace(/[^\p{L}\p{N}+&.' -]+/gu, ' ').replace(/\s+/g, ' ').trim()
  .split(' ').slice(0, MOST_WORDS).join(' ').slice(0, MOST_CHARS).trim();

// What people want who type it in, in a word (DataForSEO's four kinds).
export const INTENTS = { informational: 'Know', commercial: 'Compare', transactional: 'Buy', navigational: 'Find a site' };

// "https://www.Site.com/blog" -> "site.com", and ".ac.in" stays. '' when it isn't a website.
export function siteName(text) {
  const site = String(text ?? '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/[/?#:].*$/, '');
  return /^\.?[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(site) || /^\.[a-z]{2,}$/.test(site) ? site : '';
}

// ---------------------------------------------------------------- what it costs

// Keywords that are asked for. In a search: of each competitor's blog, around each word to look for, and of each other website. For
// a topic that a person adds: the ones with all its words, and the ones around it.
export const KEYWORDS_ASKED = { competitor: 2000, seed: 300, otherSite: 500, otherSites: 20, ownWith: 50, ownAround: 100 };
// DataForSEO answers with at most this many at once.
export const MOST_PER_REQUEST = 1000;
// In dollars: what it takes for a request and for each keyword, and what one topic's look at Google's top 10 and its angles cost
// on average with the first drafts. Checked 2027-01-01.
const PRICES = { request: 0.012, keyword: 0.00012, google: 0.0055, angles: 0.03 };
const keywordsUsd = (keywords) => Math.ceil(keywords / MOST_PER_REQUEST) * PRICES.request + keywords * PRICES.keyword;

// What a search costs in dollars with these settings, when every list comes back full.
export const searchPriceUsd = ({ competitors, seeds, otherSites, topicsPerSearch }) =>
  competitors.length * keywordsUsd(KEYWORDS_ASKED.competitor) + seeds.length * keywordsUsd(KEYWORDS_ASKED.seed) +
  (otherSites ? KEYWORDS_ASKED.otherSites * keywordsUsd(KEYWORDS_ASKED.otherSite) : 0) + topicsPerSearch * (PRICES.google + PRICES.angles);
// And the checks of a topic that a person adds.
export const ownTopicPriceUsd = () => keywordsUsd(KEYWORDS_ASKED.ownWith) + keywordsUsd(KEYWORDS_ASKED.ownAround) + PRICES.google + PRICES.angles;

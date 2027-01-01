import { TOPIC_STEPS, VERDICTS, isSure, verdictOf } from '../config/topics.js';
import { NEXT_RUN } from './boardRules.js';

// What the topic screens say, in words (TopicsTab.jsx, TopicResearch.jsx).

const count = (n, one, many = `${one}s`) => `${n.toLocaleString('en-IN')} ${n === 1 ? one : many}`;

// A topic's decision: { verdict, text, sure }, or null before there's one. `verdict` is a key of VERDICTS.
export function decisionOf({ probability, confidence, taken }, threshold) {
  const verdict = verdictOf({ probability, taken }, threshold);
  if (!verdict) return null;
  return { verdict, text: probability == null ? VERDICTS[verdict] : `${VERDICTS[verdict]} · ${Math.round(probability * 100)}%`, sure: isSure(confidence) };
}

// "2 named, 1 other"
export const rankingLine = (named, others) => [named && `${named} named`, others && count(others, 'other')].filter(Boolean).join(', ') || 'None';

// What the list shows: every topic that a person added, and the found ones once everything about them is known, or when they can't go
// on without a person. After its search, a found topic is there also while it's checked once more.
export const isShown = (topic) => !!topic.addedBy || topic.finished || topic.stopped || topic.searchDone;
export const TOPIC_TABS = [
  { key: 'all', name: 'All', has: () => true },
  ...Object.entries(VERDICTS).map(([key, name]) => ({ key, name, has: (topic, threshold) => decisionOf(topic, threshold)?.verdict === key })),
  { key: 'own', name: 'Added by you', has: (topic) => !!topic.addedBy }
];

// Where a topic without a decision is: { text, look }.
export function waitingLine({ lookedInto, running, doing, problem, stopped }, { on }) {
  if (!lookedInto) return { text: 'Not checked', look: false };
  if (running) return { text: doing ? `${doing}…` : 'Being checked…', look: false };
  if (problem) return { text: problem, look: stopped };
  return { text: on ? 'Waits to be checked' : 'Not checked', look: false };
}

// How the newest search stands: { text, problem, busy }. `busy`: it isn't finished.
export function searchLine(search) {
  if (!search) return { text: 'No search so far', problem: '', busy: false };
  const { askedAt, finishedAt, running, doing, problem, stopped, chosen, topics } = search;
  const day = new Date(askedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  const found = chosen ? ` · ${count(chosen.keywords, 'keyword')} checked · ${topics} suggested` : '';
  if (finishedAt) return { text: `Last search ${day}${found}`, problem: '', busy: false };
  if (running) return { text: `Searching now${found}${doing ? `. ${doing}.` : ''}`, problem: '', busy: true };
  if (stopped) return { text: `The search of ${day} stopped${found}`, problem, busy: true };
  return { text: `${chosen ? 'The search goes on' : 'The search starts'} ${NEXT_RUN}${found}`, problem: problem || '', busy: true };
}

// The five steps of a topic that's being looked into: [{ key, name, state, line }], `state` being done, now or later. `running`: someone
// is at it.
export function stepLines({ steps, running }, threshold) {
  const next = TOPIC_STEPS.find(({ key }) => !steps[key])?.key;
  return TOPIC_STEPS.map(({ key, name, doing }) => {
    if (steps[key]) return { key, name, state: 'done', line: DONE_LINES[key](steps, threshold) };
    return { key, name, state: key === next && running ? 'now' : 'later', line: key === next && running ? doing : '' };
  });
}
export const searchesLine = ({ volume, difficulty }) => [
  volume == null ? 'Searches not known' : count(volume, 'search a month', 'searches a month'), difficulty == null ? 'difficulty not known' : `difficulty ${difficulty}`
].join(', ');
const DONE_LINES = {
  keywords: ({ keywords: { primary } }) => `“${primary.keyword}”: ${searchesLine(primary)}`,
  google: ({ google: { competitors } }) => {
    if (!competitors.length) return 'No competitor ranks for it';
    const named = competitors.filter(c => c.named).map(c => c.site);
    const others = competitors.length - named.length;
    return `${[...named, ...(others ? [count(others, 'other site')] : [])].join(', ')} ${competitors.length === 1 ? 'ranks' : 'rank'} for it`;
  },
  pages: ({ pages: { closest: [first], taken } }) => {
    if (taken) return `We have a page with this main keyword already: ${first.title}`;
    return first ? `${first.overlap}% with ${first.title}` : 'None of our pages is close';
  },
  decision: ({ decision, pages }, threshold) => decisionOf({ ...decision, taken: pages.taken }, threshold).text,
  angles: ({ angles: { angles } }) => (angles.length ? `${count(angles.length, 'angle')} from Google's top 10` : 'None: a topic marked Skip gets no angles')
};

// An angle as it's put in the blog. The Senior may change it after that.
export const angleText = ({ title, description }) => `${title.replace(/[.:]$/, '')}. ${description}`.replace(/([?!])\. /, '$1 ');

// A page type in words, and whether readers can open it.
const PAGE_TYPES = { blog: 'Blog', course: 'Course page', specialization: 'Specialization page', category: 'Category page', university: 'University page' };
export const pageLine = ({ type, live, blogId }) => (blogId ? 'Blog on its way' : `${PAGE_TYPES[type] || 'Page'} · ${live ? 'live' : 'not live yet'}`);

// How long most of the top pages are (typicalLength in server/blogDrafting/google.js).
const words = (n) => n.toLocaleString('en-IN');
export const lengthLine = (length) => (length ? `${length.from === length.to ? 'About ' : `${words(length.from)} to `}${words(length.to)} words` : 'Too few pages could be read');

// Which topics a search suggests, out of the thousands of keywords that it found.
import { clustersOf, supporting, withWords } from './clusters.js';
import { compareWithPages, fitOf, scoreOf } from './score.js';
import { keywordKey } from './words.js';

// Fewer searches a month than this aren't worth a blog.
const LEAST_SEARCHES = 10;
// From here on a keyword asks the same as a blog that we have, or had.
const SAME_AS_BLOG = 0.75;

const bareName = (site) => site.split('.').slice(0, -1).join('').replace(/[^a-z0-9]/g, '');

// The keywords that can be a topic of ours at all: with enough searches, about what we write about, and not the name of a
// website. `relevanceOf`: see whatWeHave in steps.js.
export function usable(rows, { relevanceOf, sites }) {
  const names = sites.map(bareName).filter(name => name.length >= 5);
  return rows.filter(({ keyword, volume, intent }) => volume >= LEAST_SEARCHES && intent !== 'navigational' &&
    !names.some(name => keyword.replace(/[^a-z0-9]/g, '').includes(name)) && relevanceOf(keyword) > 0);
}

// `rows`: usable keywords, with the websites that were seen for them. `have`: what we have already (whatWeHave), `soFar`: all
// blogs there ever were, [{ topic, keyword }]. `countOf(row)`: how many competitors rank for it. Returns the best `most` topics,
// [{ primary, others, score }], each other keyword with its role.
export function chooseTopics(rows, { have, soFar, countOf, weights, most }) {
  const { known, pages, relevanceOf } = have;
  const earlier = soFar.flatMap(({ topic, keyword }) => [keyword, topic]).filter(Boolean).map(text => ({ key: keywordKey(text), ...known.read(text) }));
  const isNew = (row) => {
    const key = keywordKey(row.keyword);
    return !earlier.some(blog => blog.key === key || known.overlap(blog, row) >= SAME_AS_BLOG);
  };
  return clustersOf(rows, known)
    .filter(({ primary }) => isNew(primary))
    .map(({ primary, others }) => {
      const { overlap, taken } = compareWithPages(primary.keyword, { pages, known });
      const fit = fitOf({ relevance: relevanceOf(primary.keyword), overlap, taken });
      return { primary, others, ...scoreOf({ volume: primary.volume, difficulty: primary.difficulty, competitors: countOf(primary), fit }, weights) };
    })
    .sort((a, b) => b.score - a.score || b.primary.volume - a.primary.volume || (a.primary.keyword < b.primary.keyword ? -1 : 1))
    .slice(0, most)
    .map(({ primary, others, score }) => ({ primary, others: supporting(primary, others, known), score }));
}

// The same topics' supporting keywords once more, when the other websites gave more keywords: { id: [{ ...row, role }] }. `topics`:
// [{ id, primary, others }] as the first step has them. A keyword that one topic has isn't given to another.
export function supportAgain(topics, rows, known) {
  const all = withWords(rows, known);
  const byKeyword = new Map(all.map(row => [row.keyword, row]));
  const taken = new Set(topics.flatMap(({ primary, others }) => [primary, ...others].map(k => k.keyword)));
  return new Map(topics.map(({ id, primary, others }) => {
    const own = new Set(others.map(k => k.keyword));
    const row = byKeyword.get(primary.keyword) || { ...primary, core: null, ...known.read(primary.keyword) };
    const more = supporting(row, all.filter(({ keyword }) => own.has(keyword) || !taken.has(keyword)), known);
    more.forEach(({ keyword }) => taken.add(keyword));
    return [id, more];
  }));
}

// "nmims online mba fees" as a person writes it: "NMIMS online MBA fees". `names`: the words that have capitals.
export function asTopic(keyword, names) {
  const words = keyword.split(' ').map(word => names.get(word) || word).join(' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

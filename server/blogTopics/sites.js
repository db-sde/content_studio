// Which websites in Google's results are competitors: those that sell or compare education, like we do. Not ours, not a
// university's own, and not one that the Admin has on the list of ignored ones.
import { isOwnPage } from '../../src/config/blogs.js';
import { siteName } from '../../src/config/topics.js';
import { namesOf, universityNameKey } from '../../src/config/universities.js';

// Words in universities' names that are in other websites' names, too.
const COMMON = new Set((
  'university online distance learning open school institute college education academy global national international india indian business ' +
  'management science technology studies center centre professional development delhi mumbai pune jaipur navi chandigarh mizoram sikkim kurukshetra ' +
  'golden gate swiss deemed higher'
).split(' '));

// The words by which a university's own website is known: "nmims" for onlinenmims.com.
function namesInAddresses(universities) {
  const names = new Set();
  for (const university of universities) {
    for (const name of namesOf(university)) {
      const words = universityNameKey(name || '').split(' ');
      for (const word of words) if (word.length >= 4 && !COMMON.has(word)) names.add(word);
      // "jain university" as "jainuniversity", and short ones only as the whole name: "lpu.in".
      if (words.length > 1 && words.join('').length >= 6) names.add(words.join(''));
      if (words.length === 1 && words[0].length >= 2 && !COMMON.has(words[0])) names.add(`=${words[0]}`);
    }
  }
  return [...names];
}

export const isIgnored = (site, ignored) => ignored.some(entry => (entry.startsWith('.') ? site.endsWith(entry) : site === entry || site.endsWith(`.${entry}`)));

// Gives a function that says what a website is to us: 'named' (it's one of the Admin's competitors), 'other', or null when it
// doesn't count. `settings`: { competitors, otherSites, ignored }.
export function siteSorter({ competitors, otherSites, ignored }, universities) {
  const names = namesInAddresses(universities);
  const isUniversity = (site) => {
    const label = site.replace(/^(online|distance)\./, '').split('.')[0].replace(/-/g, '');
    return names.some(name => (name.startsWith('=') ? [name.slice(1), `${name.slice(1)}online`, `online${name.slice(1)}`].includes(label) : label.includes(name)));
  };
  return (address) => {
    const site = siteName(address);
    if (!site || isOwnPage(`https://${site}`)) return null;
    if (competitors.some(known => site === known || site.endsWith(`.${known}`))) return 'named';
    return !otherSites || isIgnored(site, ignored) || isUniversity(site) ? null : 'other';
  };
}

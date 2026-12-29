// The shared university list (the universities table): how a typed name is matched to it, and what a
// draft keeps of its university. The server (saves, Micro App pages, the one-time linking script)
// and the form (the picker, pastes, JSON edits) both use this file, so they can't disagree.
//
// A draft has `university_id` next to `university_name`: the id says which university it is (the
// duplicate check and the list filter compare it), the name is what goes to WordPress. A name with no
// id is one nobody has matched to the list yet - the draft can be edited, but not generated, sent on
// or approved until someone picks the university (see fieldPasses in schemas.js).
//
// A university here is { id, officialName, shortName, aliases, mode, modeNote, status }.

export const UNIVERSITY_ID_KEY = 'university_id';
export const UNIVERSITY_NAME_KEY = 'university_name';
const UNIVERSITY_PAGE_TYPES = ['university', 'course', 'specialization'];
export const hasUniversity = (pageType) => UNIVERSITY_PAGE_TYPES.includes(pageType);

export const UNIVERSITY_MODE_LABELS = { online: 'Online', distance: 'Distance', both: 'Online & Distance' };

const textOf = (value) => String(value ?? '').trim();

// The draft's university id as a number, or null when it isn't matched to the list.
export function universityIdOf(formData) {
  const id = Number(formData?.[UNIVERSITY_ID_KEY]);
  return Number.isInteger(id) && id > 0 ? id : null;
}

export const isUniversityUnmatched = (formData) => !!textOf(formData?.[UNIVERSITY_NAME_KEY]) && !universityIdOf(formData);

// What two spellings of one name have in common: case, punctuation and spacing don't count, "&" is
// "and", and initials are one word ("D.Y. Patil", "D Y Patil" and "DY Patil" are the same).
export function universityNameKey(name) {
  return String(name ?? '').toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\b([a-z]) (?=[a-z]\b)/g, '$1');
}
// The same without "online", which the team adds and leaves out freely ("LPU" / "LPU Online").
export const looseKey = (name) => universityNameKey(name).split(' ').filter(word => word !== 'online').join(' ');

export const namesOf = (university) => [university.shortName, university.officialName, ...(university.aliases || [])];

export const isActive = (university) => university.status === 'active';

export function findUniversity(universities, id) {
  return (universities || []).find(u => u.id === Number(id)) || null;
}

// Which university a typed name means. `match` is set only when exactly one fits: "Shobhit
// University" is both the online and the distance one, so it comes back as two `candidates` for a
// person to choose from. Inactive universities are never matched.
export function matchUniversity(name, universities) {
  const active = (universities || []).filter(isActive);
  const withKey = (keyOf, names) => {
    const key = keyOf(name);
    return key ? active.filter(u => names(u).some(n => keyOf(n) === key)) : [];
  };
  let candidates = withKey(universityNameKey, u => [u.shortName]);
  if (!candidates.length) candidates = withKey(universityNameKey, namesOf);
  if (!candidates.length) candidates = withKey(looseKey, namesOf);
  return { match: candidates.length === 1 ? candidates[0] : null, candidates };
}

const withUniversity = (formData, university) => ({ ...formData, [UNIVERSITY_ID_KEY]: university.id, [UNIVERSITY_NAME_KEY]: university.shortName });

function withoutUniversityId(formData) {
  const rest = { ...formData };
  delete rest[UNIVERSITY_ID_KEY];
  return rest;
}

// The two fields for a name that arrives as text in the form (a paste, a JSON edit).
export function universityFieldsFor(name, universities) {
  const { match } = matchUniversity(name, universities);
  return { [UNIVERSITY_ID_KEY]: match?.id ?? null, [UNIVERSITY_NAME_KEY]: match?.shortName ?? textOf(name) };
}

// Whether linkUniversity has anything to do for this change - lets a save that doesn't touch the
// university skip reading the list.
export function needsUniversityLink(before, after) {
  return universityIdOf(before) !== universityIdOf(after)
    || textOf(before?.[UNIVERSITY_NAME_KEY]) !== textOf(after?.[UNIVERSITY_NAME_KEY])
    || isUniversityUnmatched(after);
}

// `after` (a draft's form data as it's about to be saved) with its university id and name made to
// agree; `before` is what was stored.
// - A university picked from the list: its id, and the name the list has for it.
// - A name changed some other way (pasted, edited as JSON, sent by the Micro App): matched to the
//   list if it's clear which one it means; otherwise the name stays as typed, with no id.
// - An older draft whose name was typed before the list existed: gets its id if the name is clear, and
//   keeps its wording (it may already be published under it).
export function linkUniversity(before, after, universities) {
  const id = universityIdOf(after);
  const name = textOf(after?.[UNIVERSITY_NAME_KEY]);
  const idChanged = id !== universityIdOf(before);
  const nameChanged = name !== textOf(before?.[UNIVERSITY_NAME_KEY]);

  if (idChanged && id) {
    const picked = findUniversity(universities, id);
    if (picked && isActive(picked)) return withUniversity(after, picked);
  }
  if (!idChanged && !nameChanged && id) return after;

  const { match } = matchUniversity(name, universities);
  if (!match) return withoutUniversityId(after);
  return nameChanged ? withUniversity(after, match) : { ...after, [UNIVERSITY_ID_KEY]: match.id };
}

// Words that say nothing about which university it is.
const COMMON_WORDS = new Set(['university', 'online', 'distance', 'learning', 'education', 'institute', 'school', 'college', 'centre', 'center', 'of', 'the', 'and', 'for', 'in', 'program', 'mba']);

// The universities a name that couldn't be matched may mean: the ones it fits equally well, else the
// ones sharing the most telling words with it.
export function suggestUniversities(name, universities, limit = 3) {
  const { candidates } = matchUniversity(name, universities);
  if (candidates.length) return candidates.slice(0, limit);
  const words = universityNameKey(name).split(' ').filter(word => word && !COMMON_WORDS.has(word));
  return (universities || []).filter(isActive)
    .map(u => {
      const known = new Set(namesOf(u).flatMap(n => universityNameKey(n).split(' ')));
      return { u, shared: words.filter(word => known.has(word)).length };
    })
    .filter(({ shared }) => shared > 0)
    .sort((a, b) => b.shared - a.shared || a.u.shortName.localeCompare(b.u.shortName))
    .slice(0, limit)
    .map(({ u }) => u);
}

// The picker's search: every word typed starts a word of one of the university's names, so "lpu",
// "lovely" and "prof univ" all find Lovely Professional University. Names that begin with what was
// typed come first. Active universities only, in the list's own order otherwise.
export function searchUniversities(query, universities) {
  const active = (universities || []).filter(isActive);
  const key = universityNameKey(query);
  if (!key) return active;
  const words = key.split(' ');
  const scored = [];
  for (const u of active) {
    const keys = namesOf(u).map(universityNameKey);
    if (keys.some(k => k === key)) scored.push({ u, rank: 0 });
    else if (keys.some(k => k.startsWith(key))) scored.push({ u, rank: 1 });
    else {
      const text = ` ${keys.join(' ')}`;
      if (words.every(word => text.includes(` ${word}`))) scored.push({ u, rank: 2 });
    }
  }
  return scored.sort((a, b) => a.rank - b.rank).map(({ u }) => u);
}

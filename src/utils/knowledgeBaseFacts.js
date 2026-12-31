// How the Knowledge base screen, and a blog's fact check, name facts and group them. Pure, so it's unit-tested (tests/frontend.test.js).

const NAMES = {
  fee: 'fee', duration: 'duration', eligibility: 'eligibility', naac: 'NAAC grade', ugc_deb: 'UGC-DEB approval',
  aicte: 'AICTE approval', nirf: 'NIRF rank', exam_mode: 'exam mode', placement: 'placements'
};
const NAMES_WITH_UNIT = {
  'fee total': 'total fee', 'fee upfront': 'fee when paid upfront', 'fee per year': 'fee per year', 'fee per semester': 'fee per semester',
  'duration maximum': 'maximum duration', 'nirf overall': 'NIRF rank (overall)', 'nirf university': 'NIRF rank (universities)',
  'nirf management': 'NIRF rank (management)', 'nirf other': 'NIRF rank (other)'
};

// "Amity University Online MBA in Finance total fee"
export function factName({ university, mode, program, type, unit }, specialization = null) {
  const words = [university];
  if (program) {
    if (mode === 'distance') words.push('Distance');
    else if (!/\bonline\b/i.test(university)) words.push('Online');
    words.push(program, ...(specialization ? ['in', specialization] : []));
  }
  return [...words, NAMES_WITH_UNIT[`${type} ${unit}`] || NAMES[type]].join(' ');
}

// The table's rows: { key, name, status, facts }. Pages that disagree about one thing are one row.
export function groupFacts(facts) {
  const rows = new Map();
  for (const fact of facts) {
    const subject = [fact.university, fact.mode, fact.program, fact.type, fact.unit].join('|');
    const key = fact.status === 'conflict' ? subject : String(fact.id);
    if (rows.has(key)) rows.get(key).facts.push(fact);
    else rows.set(key, { key, status: fact.status, facts: [fact] });
  }
  return [...rows.values()].map(row => {
    const [first, ...others] = row.facts;
    const sameProgram = others.every(f => f.specialization === first.specialization);
    return { ...row, name: factName(first, sameProgram ? first.specialization : null) };
  });
}

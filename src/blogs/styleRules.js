// What the Style learning tab says about rules.
export const counted = (n, one, more) => `${n.toLocaleString('en-IN')} ${n === 1 ? one : more}`;

export const isChange = (rule) => rule.state !== 'same';

const ORDER = ['new', 'changed', 'same'];
// What a proposal changes comes first.
export const newestFirst = (rules) => [...rules].sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state));

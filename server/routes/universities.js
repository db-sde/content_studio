import { Router } from 'express';
import { asyncRoute } from '../middleware/errorHandler.js';
import { requireRole } from '../middleware/auth.js';
import { findUniversity, universityNameKey } from '../../src/config/universities.js';
import {
  listUniversities, insertUniversity, updateUniversity, listPrograms, insertProgram, updateProgram
} from '../repositories/universitiesRepo.js';

// The shared university and program list. Everyone signed in reads it (the university picker); only
// an Admin adds to it or changes it. Nothing is deleted - see migration 019.
export const universitiesRouter = Router();

const MAX_NAME = 200;
const MAX_ALIASES = 40;
const UNIVERSITY_MODES = ['online', 'distance', 'both'];
const PROGRAM_MODES = ['online', 'distance'];
const STATUSES = ['active', 'inactive'];

function httpError(status, message) {
  const err = new Error(message); err.status = status; return err;
}

function nameOf(value, label, { optional = false } = {}) {
  if (value !== undefined && value !== null && typeof value !== 'string') throw httpError(400, `${label} must be text`);
  const name = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (!name && !optional) throw httpError(400, `${label} is required`);
  if (name.length > MAX_NAME) throw httpError(400, `${label} can be at most ${MAX_NAME} characters`);
  return name || null;
}

function oneOf(value, allowed, label) {
  if (!allowed.includes(value)) throw httpError(400, `${label} must be one of: ${allowed.join(', ')}`);
  return value;
}

function aliasesOf(value) {
  if (!Array.isArray(value)) throw httpError(400, 'Other names must be a list');
  const byKey = new Map();
  for (const entry of value) {
    const alias = nameOf(entry, 'Other names', { optional: true });
    const key = universityNameKey(alias);
    if (key && !byKey.has(key)) byKey.set(key, alias);
  }
  if (byKey.size > MAX_ALIASES) throw httpError(400, `At most ${MAX_ALIASES} other names`);
  return [...byKey.values()];
}

const idOf = (value) => {
  if (!/^\d{1,9}$/.test(value)) throw httpError(404, 'Not found');
  return Number(value);
};

// The request's fields, checked: every one when adding, only the ones sent when editing.
function pickFields(body, readers, { partial }) {
  const out = {};
  for (const [key, read] of Object.entries(readers)) {
    if (partial && body?.[key] === undefined) continue;
    out[key] = read(body?.[key]);
  }
  if (partial && !Object.keys(out).length) throw httpError(400, 'Nothing to change');
  return out;
}

const universityFields = {
  officialName: v => nameOf(v, 'Official name'),
  shortName: v => nameOf(v, 'Name on pages'),
  aliases: v => aliasesOf(v ?? []),
  mode: v => oneOf(v, UNIVERSITY_MODES, 'Mode'),
  modeNote: v => nameOf(v, 'Note', { optional: true })
};
const programFields = {
  program: v => nameOf(v, 'Program'),
  specialization: v => nameOf(v, 'Specialization', { optional: true }),
  mode: v => oneOf(v, PROGRAM_MODES, 'Mode')
};
const status = v => oneOf(v, STATUSES, 'Status');

// Two entries with the same name on pages would be one university listed twice.
function assertShortNameFree(universities, shortName, exceptId = null) {
  const key = universityNameKey(shortName);
  if (!key) throw httpError(400, 'Name on pages must have letters or numbers');
  const taken = universities.find(u => u.id !== exceptId && universityNameKey(u.shortName) === key);
  if (taken) throw httpError(409, `"${taken.shortName}" is already in the list${taken.status === 'inactive' ? ' (inactive)' : ''}`);
}

// A unique index caught what the checks above it couldn't (two Admins adding the same thing at once).
const orConflict = (message) => (err) => { throw err.code === '23505' ? httpError(409, message) : err; };
const PROGRAM_EXISTS = 'This university already has that program';

universitiesRouter.get('/', asyncRoute(async (req, res) => {
  res.json({ universities: await listUniversities() });
}));

universitiesRouter.post('/', requireRole('admin'), asyncRoute(async (req, res) => {
  const fields = pickFields(req.body, universityFields, { partial: false });
  assertShortNameFree(await listUniversities(), fields.shortName);
  const university = await insertUniversity({ ...fields, userId: req.currentUser.id }).catch(orConflict(`"${fields.shortName}" is already in the list`));
  res.status(201).json({ university });
}));

universitiesRouter.patch('/:id', requireRole('admin'), asyncRoute(async (req, res) => {
  const id = idOf(req.params.id);
  const changes = pickFields(req.body, { ...universityFields, status }, { partial: true });
  const universities = await listUniversities();
  if (!findUniversity(universities, id)) throw httpError(404, 'University not found');
  if (changes.shortName) assertShortNameFree(universities, changes.shortName, id);
  const university = await updateUniversity(id, changes, req.currentUser.id).catch(orConflict(`"${changes.shortName}" is already in the list`));
  res.json({ university });
}));

universitiesRouter.get('/:id/programs', asyncRoute(async (req, res) => {
  res.json({ programs: await listPrograms(idOf(req.params.id)) });
}));

universitiesRouter.post('/:id/programs', requireRole('admin'), asyncRoute(async (req, res) => {
  const universityId = idOf(req.params.id);
  const fields = pickFields(req.body, programFields, { partial: false });
  if (!findUniversity(await listUniversities(), universityId)) throw httpError(404, 'University not found');
  const program = await insertProgram({ ...fields, universityId, userId: req.currentUser.id }).catch(orConflict(PROGRAM_EXISTS));
  res.status(201).json({ program });
}));

universitiesRouter.patch('/:id/programs/:programId', requireRole('admin'), asyncRoute(async (req, res) => {
  const changes = pickFields(req.body, { ...programFields, status }, { partial: true });
  const program = await updateProgram(idOf(req.params.id), idOf(req.params.programId), changes, req.currentUser.id).catch(orConflict(PROGRAM_EXISTS));
  if (!program) throw httpError(404, 'Program not found');
  res.json({ program });
}));

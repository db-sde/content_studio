import { Router } from 'express';
import { asyncRoute } from '../middleware/errorHandler.js';
import { requireRole } from '../middleware/auth.js';
import { knowledgeBaseConfigured } from '../kb/documents.js';
import { startSync, syncUnderWay } from '../kb/sync.js';
import { getSyncState, countPagesByType, listPagesWithProblems } from '../repositories/kbRepo.js';
import { countFacts, listFacts, setFactChecked } from '../repositories/kbFactsRepo.js';

// The Admin's Knowledge base screen (src/screens/KnowledgeBasePanel.jsx). Documents themselves are only ever
// changed in Google Drive.
export const knowledgeBaseRouter = Router();
knowledgeBaseRouter.use(requireRole('admin'));

const MAX_PROBLEMS = 50;
const MAX_FACTS = 5000;

function httpError(status, message) {
  const err = new Error(message); err.status = status; return err;
}

async function overview() {
  if (!knowledgeBaseConfigured()) return { configured: false };
  const [state, pageTypes, problems, facts] = await Promise.all([
    getSyncState(), countPagesByType(), listPagesWithProblems(MAX_PROBLEMS), countFacts()
  ]);
  return { configured: true, ...state, syncing: state.syncing || syncUnderWay(), pageTypes, problems, facts };
}

knowledgeBaseRouter.get('/', asyncRoute(async (req, res) => {
  res.json(await overview());
}));

// Starts in the background: a sync can take minutes.
knowledgeBaseRouter.post('/sync', asyncRoute(async (req, res) => {
  if (!knowledgeBaseConfigured()) throw httpError(409, 'The knowledge base isn\'t switched on yet.');
  startSync({ full: true });
  res.status(202).json(await overview());
}));

knowledgeBaseRouter.get('/facts', asyncRoute(async (req, res) => {
  const limit = Math.min(Math.max(Number.parseInt(req.query.limit, 10) || 100, 1), MAX_FACTS);
  res.json({ facts: await listFacts({ toLookAt: req.query.view === 'to-look-at', limit }) });
}));

knowledgeBaseRouter.patch('/facts/:id', asyncRoute(async (req, res) => {
  if (!/^\d{1,9}$/.test(req.params.id)) throw httpError(404, 'Not found');
  if (typeof req.body?.checked !== 'boolean') throw httpError(400, 'checked must be true or false');
  const marked = await setFactChecked(Number(req.params.id), req.body.checked ? req.currentUser.id : null);
  if (!marked) throw httpError(409, 'This fact isn\'t in its page any more, so it can\'t be marked as checked. Fix the page first.');
  res.json({ ok: true });
}));

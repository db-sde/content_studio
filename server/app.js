import express from 'express';
import cors from 'cors';
import { authRouter } from './routes/auth.js';
import { aiRouter } from './routes/ai.js';
import { fieldRecordsRouter } from './routes/fieldRecords.js';
import { learningQueueRouter } from './routes/learningQueue.js';
import { styleVersionsRouter } from './routes/styleVersions.js';
import { draftsRouter } from './routes/drafts.js';
import { notificationsRouter } from './routes/notifications.js';
import { costsRouter } from './routes/costs.js';
import { directoryRouter } from './routes/directory.js';
import { fieldSettingsRouter } from './routes/fieldSettings.js';
import { imagePipelineRouter } from './routes/imagePipeline.js';
import { chatbotRouter } from './routes/chatbot.js';
import { wordpressRouter } from './routes/wordpress.js';
import { universitiesRouter } from './routes/universities.js';
import { reviewRouter } from './routes/review.js';
import { knowledgeBaseRouter } from './routes/knowledgeBase.js';
import { blogTopicsRouter } from './routes/blogTopics.js';
import { blogsRouter } from './routes/blogs.js';
import { importParserDraft } from './routes/parserImport.js';
import { errorHandler } from './middleware/errorHandler.js';
import { requireAuth } from './middleware/auth.js';
import { apiRequestLimiter } from './middleware/limits.js';
import { config } from './config.js';

// Express app factory (kept separate from index.js/boot sequence so it's importable in tests
// without opening a real port or DB connection).
export function createApp() {
  const app = express();

  // credentials: true is required for the session cookie to cross an actual origin boundary
  // (frontend on Vercel, backend on Render) — without it the browser drops Set-Cookie/Cookie on
  // any cross-origin request regardless of `credentials: 'include'` in the frontend's fetch calls.
  // Reflecting the request origin (rather than a bare `cors()`, which sends a literal `*` that
  // browsers refuse to pair with credentials) when FRONTEND_URL isn't set keeps local dev working
  // zero-config — set FRONTEND_URL in production to lock this down to the real deployed frontend.
  app.use(cors({ origin: config.frontendUrl || true, credentials: true }));
  // Server-to-server, signed (not a session) and before the 1 MB JSON parser: the body carries the
  // page's Word document, and the signature is checked on the raw bytes. See routes/parserImport.js.
  app.post('/api/import/parser-draft', express.raw({ type: 'application/json', limit: '12mb' }), importParserDraft);
  app.use(express.json({ limit: '1mb' }));

  // `commit` (Render sets RENDER_GIT_COMMIT) shows from outside which version is actually live
  // after a redeploy.
  app.get('/api/health', (req, res) => {
    res.json({ ok: true, commit: (process.env.RENDER_GIT_COMMIT || '').slice(0, 7) || null });
  });

  app.use('/api/auth', authRouter);
  // Every route beyond /api/auth talks to AI providers, the drafts table, or the audit trail
  // that feeds them — none of it should ever be reachable without a valid session.
  // apiRequestLimiter caps each signed-in user's total request rate (see config.limits) so a
  // runaway client can't hammer the database for everyone.
  const authed = [requireAuth, apiRequestLimiter];
  app.use('/api/ai', ...authed, aiRouter);
  app.use('/api/field-records', ...authed, fieldRecordsRouter);
  app.use('/api/learning-queue', ...authed, learningQueueRouter);
  app.use('/api/style-versions', ...authed, styleVersionsRouter);
  app.use('/api/drafts', ...authed, draftsRouter);
  app.use('/api/notifications', ...authed, notificationsRouter);
  app.use('/api/costs', ...authed, costsRouter);
  app.use('/api/directory', ...authed, directoryRouter);
  app.use('/api/field-settings', ...authed, fieldSettingsRouter);
  app.use('/api/image-pipeline', ...authed, imagePipelineRouter);
  app.use('/api/chatbot', ...authed, chatbotRouter);
  app.use('/api/wordpress', ...authed, wordpressRouter);
  app.use('/api/universities', ...authed, universitiesRouter);
  app.use('/api/review', ...authed, reviewRouter);
  app.use('/api/knowledge-base', ...authed, knowledgeBaseRouter);
  // Before the blogs: "topics" isn't a blog's id.
  app.use('/api/blogs/topics', ...authed, blogTopicsRouter);
  app.use('/api/blogs', ...authed, blogsRouter);

  app.use(errorHandler);

  return app;
}

import { Router } from 'express';
import { asyncRoute } from '../middleware/errorHandler.js';
import { requireRole } from '../middleware/auth.js';
import { startPublishingUpdates, publishingUpdatesStatus } from '../integrations/publishingUpdates.js';

// The Admin's "Publishing updates" panel: applies a change to how pages are published to the pages
// already live, field by field (see server/integrations/publishingUpdates.js).
export const wordpressRouter = Router();

wordpressRouter.get('/publishing-updates', requireRole('admin'), (req, res) => {
  res.json(publishingUpdatesStatus());
});

wordpressRouter.post('/publishing-updates', requireRole('admin'), asyncRoute(async (req, res) => {
  res.status(202).json(await startPublishingUpdates());
}));

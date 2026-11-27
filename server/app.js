// Express application factory (separate from index.js so tests can create it).

import path from 'node:path';
import express from 'express';
import { ROOT_DIR } from './config.js';
import { createI18n } from './i18n.js';
import { createRouter } from './routes.js';

export function createApp({ config, storage, jobs = null, chat = null, i18n = createI18n() } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.locals.config = config;
  app.use(express.static(path.join(ROOT_DIR, 'public')));
  app.use(i18n.middleware);
  app.use(createRouter({ config, storage, jobs, chat, i18n }));
  return app;
}

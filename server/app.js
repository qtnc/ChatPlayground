// Express application factory (separate from index.js so tests can create it).

import path from 'node:path';
import express from 'express';
import { ROOT_DIR } from './config.js';
import { createI18n } from './i18n.js';
import { createRouter } from './routes.js';

export function createApp({ config, storage, jobs = null, chat = null, models, balances, i18n = createI18n() } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.locals.config = config;
  // no-cache: the browser revalidates app.js / styles.css on every page
  // load (a cheap 304), so an updated server never runs with an old cached
  // script (without it, Chrome reuses them for a while by heuristic).
  app.use(express.static(path.join(ROOT_DIR, 'public'), { setHeaders: (res) => res.set('Cache-Control', 'no-cache') }));
  app.use(i18n.middleware);
  // Optional fixed locale for numbers and costs (see views/messages.js numberLocale).
  app.use((req, res, next) => { req.numberLocale = config?.numberLocale || null; next(); });
  app.use(createRouter({ config, storage, jobs, chat, models, balances, i18n }));
  return app;
}

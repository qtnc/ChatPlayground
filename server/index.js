// Entry point: load configuration, start the HTTP server and the WebSocket server.

import http from 'node:http';
import path from 'node:path';
import { parseArgs } from 'node:util';
import express from 'express';
import { loadConfig, ConfigError, ROOT_DIR } from './config.js';
import { setupWebSocket } from './ws.js';

function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.static(path.join(ROOT_DIR, 'public')));

  // Placeholder page, replaced by the real layout in step 6.
  app.get('/', (req, res) => {
    res.type('html').send(`<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>ChatPlayground</title></head>
<body><main><h1>ChatPlayground</h1><p>Server is running.</p></main></body>
</html>`);
  });

  return app;
}

function main() {
  // --config <file> selects another configuration file (e.g. config.mock.json).
  const { values: args } = parseArgs({ options: { config: { type: 'string' } } });
  let config;
  try {
    ({ config } = loadConfig({ configPath: args.config }));
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(`Configuration error: ${err.message}`);
      process.exit(1);
    }
    throw err;
  }

  const server = http.createServer(createApp());
  setupWebSocket(server);

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`Port ${config.port} is already in use on ${config.host}. Change "port" in config.json.`);
    } else {
      console.error('Server error:', err.message);
    }
    process.exit(1);
  });

  server.listen(config.port, config.host, () => {
    console.log(`ChatPlayground listening on http://${config.host}:${config.port}/`);
  });
}

main();

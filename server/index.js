// Entry point: load configuration, start the HTTP server and the WebSocket server.

import http from 'node:http';
import { parseArgs } from 'node:util';
import { loadConfig, ConfigError } from './config.js';
import { createApp } from './app.js';
import { setupWebSocket } from './ws.js';
import { createStorage } from './storage/index.js';
import { JobManager } from './jobs.js';

async function main() {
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

  const storage = createStorage(config);
  try {
    await storage.init();
  } catch (err) {
    console.error(`Cannot initialise storage in ${config.dataDir}: ${err.message}`);
    process.exit(1);
  }
  const count = (await storage.listConversations({ page: 1, perPage: 1 })).total;
  console.log(`Data directory: ${config.dataDir} (${count} conversation${count === 1 ? '' : 's'})`);

  const server = http.createServer(createApp({ config, storage }));
  // In-flight upstream requests, independent of sockets (used from step 8).
  const jobs = new JobManager();
  setupWebSocket(server, { config, storage, jobs });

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

await main();

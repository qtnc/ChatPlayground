// Entry point: load configuration, start the HTTP server and the WebSocket server.

import http from 'node:http';
import { parseArgs } from 'node:util';
import { loadConfig, ConfigError } from './config.js';
import { createApp } from './app.js';
import { setupWebSocket } from './ws.js';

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

  const server = http.createServer(createApp({ config }));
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

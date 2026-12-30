// Entry point: load configuration, start the HTTP server and the WebSocket server.

import http from 'node:http';
import { parseArgs } from 'node:util';
import { loadConfig, ConfigError } from './config.js';
import { createApp } from './app.js';
import { setupWebSocket } from './ws.js';
import { createStorage } from './storage/index.js';
import { JobManager } from './jobs.js';
import { createLlmClient } from './llm.js';
import { createChat } from './chat.js';
import { createModels } from './models.js';
import { createBalances } from './balance.js';
import { EXAMPLE_SYSTEM_PROMPTS } from './system-prompts.js';

async function main() {
  // --config <file> selects another configuration file (e.g. config.mock.json).
  const { values: args } = parseArgs({ options: { config: { type: 'string' } } });
  let config;
  let getApiKey;
  try {
    ({ config, getApiKey } = loadConfig({ configPath: args.config }));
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
    // First start: example system prompts (e.g. suggested replies).
    if (await storage.seedSystemPrompts(EXAMPLE_SYSTEM_PROMPTS)) console.log('Example system prompts created');
    // Uploads never sent (older than a day) and files of deleted conversations.
    const cleaned = await storage.cleanAttachments();
    if (cleaned) console.log(`Attachments: ${cleaned} orphan file(s) removed`);
  } catch (err) {
    console.error(`Cannot initialise storage in ${config.dataDir}: ${err.message}`);
    process.exit(1);
  }
  const count = (await storage.listConversations({ page: 1, perPage: 1 })).total;
  console.log(`Data directory: ${config.dataDir} (${count} conversation${count === 1 ? '' : 's'})`);

  // In-flight upstream requests, independent of sockets.
  const jobs = new JobManager();
  const llm = createLlmClient({ config, getApiKey });
  // The chat is shared by the HTTP routes and the WebSocket layer; its
  // notifications go to the sockets subscribed to a conversation.
  // Models list: loaded in the background now (cache or fetch), so pages
  // can show model names without waiting.
  const models = createModels({ config, storage, getApiKey });
  models.list().then((list) => console.log(`Models: ${list.length} available`));
  let ws = null;
  const chat = createChat({
    config, storage, jobs, llm, models, notify: (...args) => ws?.publish(...args), notifyAll: (message) => ws?.broadcast(message),
  });
  const server = http.createServer(createApp({ config, storage, jobs, chat, models, balances: createBalances({ config, getApiKey }) }));
  ws = setupWebSocket(server, { config, storage, jobs, chat, models });

  // Clean shutdown: pending requests are stopped so their unanswered user
  // messages are removed, as with the stop button.
  let shuttingDown = false;
  async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`${signal} received, stopping…`);
    await chat.shutdown();
    ws.close();
    server.close();
    process.exit(0);
  }
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGBREAK']) process.on(signal, () => shutdown(signal));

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

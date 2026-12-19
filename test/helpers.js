// Shared test helpers.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createStorage } from '../server/storage/index.js';
import { PROVIDER_DEFAULTS } from '../server/config.js';

/**
 * Configuration with one provider ("Mock") from a flat object: the
 * provider options are moved to the provider, the model ids completed.
 */
export function testConfig(flat) {
  const config = {};
  const provider = { ...PROVIDER_DEFAULTS, name: 'Mock' };
  for (const [key, value] of Object.entries(flat)) {
    if (key in PROVIDER_DEFAULTS) provider[key] = value;
    else if (['defaultModel', 'titleModel'].includes(key) && typeof value === 'string') config[key] = { provider: 'Mock', model: value };
    else config[key] = value;
  }
  return { ...config, providers: [provider], fallbackProvider: 'Mock' };
}

/** Storage in a new temporary directory. */
export async function tempStorage() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chatpg-test-'));
  const storage = createStorage({ dataDir });
  await storage.init();
  return { storage, dataDir };
}

// Shared test helpers.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createStorage } from '../server/storage/index.js';

/** Storage in a new temporary directory. */
export async function tempStorage() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chatpg-test-'));
  const storage = createStorage({ dataDir });
  await storage.init();
  return { storage, dataDir };
}

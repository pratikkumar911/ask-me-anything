import { createApp } from './app.js';
import { getConfig } from './config.js';
import { createPool, migrate } from './db.js';
import { failStaleProcessing } from './documents/repo.js';
import { createGeminiLlm } from './llm/gemini.js';

const cfg = getConfig();
const pool = createPool(cfg.DATABASE_URL);

// The database may still be starting (docker compose); retry for a while.
for (let attempt = 1; ; attempt++) {
  try {
    await migrate(pool);
    break;
  } catch (err) {
    if (attempt >= 30) throw err;
    console.log(`waiting for database (${attempt}/30)…`);
    await new Promise((r) => setTimeout(r, 2000));
  }
}
await failStaleProcessing(pool);

const app = createApp({ cfg, pool, llm: createGeminiLlm(cfg) });
const server = app.listen(cfg.PORT, () => console.log(`API listening on :${cfg.PORT}`));

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => server.close(() => void pool.end().then(() => process.exit(0))));
}

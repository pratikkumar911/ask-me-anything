import { createApp } from './app.js';
import { getConfig } from './config.js';
import { createDatabase } from './db.js';
import { failStaleProcessing } from './documents/repo.js';
import { createGeminiLlm } from './llm/gemini.js';

const cfg = getConfig();
const database = createDatabase(cfg.SUPABASE_URL, cfg.SUPABASE_SERVICE_ROLE_KEY);

for (let attempt = 1; ; attempt++) {
  try {
    await failStaleProcessing(database);
    break;
  } catch (err) {
    if (attempt >= 30) throw err;
    console.log(`waiting for Supabase (${attempt}/30)…`);
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
}

const app = createApp({ cfg, database, llm: createGeminiLlm(cfg) });
const server = app.listen(cfg.PORT, () => console.log(`API listening on :${cfg.PORT}`));

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => server.close(() => process.exit(0)));
}

#!/usr/bin/env node
const { loadConfig } = require('./src/config');
const { ConfigError } = require('./src/errors');
try {
  const cfg = loadConfig();
  console.log(`would listen on ${cfg.host}:${cfg.port} (log ${cfg.logLevel})`);
  if (cfg.debug) console.log(JSON.stringify({ ...cfg, sources: cfg.sources }, null, 2));
} catch (e) {
  if (!(e instanceof ConfigError)) throw e;
  console.error(`config error: ${e.message}`);
  process.exit(78);
}

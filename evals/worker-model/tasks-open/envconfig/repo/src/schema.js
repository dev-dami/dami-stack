// Every setting the server understands. Keys are camelCase; flags use kebab-case.
const SCHEMA = {
  port:           { type: 'int',    default: 3000, min: 1, max: 65535 },
  host:           { type: 'string', default: '127.0.0.1' },
  logLevel:       { type: 'enum',   default: 'info', values: ['debug', 'info', 'warn', 'error'] },
  debug:          { type: 'bool',   default: false },
  maxRetries:     { type: 'int',    default: 3, min: 0, max: 20 },
  dataDir:        { type: 'path',   default: './data' },
  allowedOrigins: { type: 'list',   default: [] },
};

const kebab = k => k.replace(/[A-Z]/g, c => '-' + c.toLowerCase());
const camel = s => s.replace(/-([a-z])/g, (_, c) => c.toUpperCase());

module.exports = { SCHEMA, kebab, camel };

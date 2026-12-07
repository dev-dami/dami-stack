const path = require('path');
const { ConfigError } = require('./errors');

const TRUE = new Set(['true', '1', 'yes', 'on']);
const FALSE = new Set(['false', '0', 'no', 'off']);

// Turns a raw value into the schema type. Raw values are strings when they come
// from text sources (command line) and JSON values when they come from the file.
// `base` is the directory relative paths are resolved against.
function coerce(key, spec, raw, { source, base }) {
  const bad = (code, why) => new ConfigError(code, { key, source, message: `${key} (${source}): ${why}` });
  const text = typeof raw === 'string';
  switch (spec.type) {
    case 'int': {
      const n = text ? (/^-?\d+$/.test(raw.trim()) ? Number(raw) : NaN) : raw;
      if (!Number.isInteger(n)) throw bad('E_CONFIG_TYPE', `expected an integer, got ${JSON.stringify(raw)}`);
      if ((spec.min != null && n < spec.min) || (spec.max != null && n > spec.max))
        throw bad('E_CONFIG_RANGE', `${n} is outside ${spec.min}..${spec.max}`);
      return n;
    }
    case 'bool': {
      if (typeof raw === 'boolean') return raw;
      const s = text ? raw.trim().toLowerCase() : '';
      if (TRUE.has(s)) return true;
      if (FALSE.has(s)) return false;
      throw bad('E_CONFIG_TYPE', `expected a boolean, got ${JSON.stringify(raw)}`);
    }
    case 'enum': {
      if (!spec.values.includes(raw)) throw bad('E_CONFIG_RANGE', `must be one of ${spec.values.join(', ')}`);
      return raw;
    }
    case 'string': {
      if (typeof raw !== 'string') throw bad('E_CONFIG_TYPE', 'expected a string');
      return raw;
    }
    case 'path': {
      if (typeof raw !== 'string' || raw === '') throw bad('E_CONFIG_TYPE', 'expected a path');
      return path.resolve(base, raw);
    }
    case 'list': {
      if (Array.isArray(raw)) return raw.map(String);
      if (!text) throw bad('E_CONFIG_TYPE', 'expected a list');
      return raw.split(',').map(s => s.trim()).filter(Boolean);
    }
    default:
      throw new Error(`schema bug: unknown type ${spec.type} for ${key}`);
  }
}

module.exports = { coerce };

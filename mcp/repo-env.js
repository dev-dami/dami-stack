// Kept apart from salvage.js so store.js can use it without a require cycle (salvage -> cleanup
// -> team-state -> store).
// Variables that point git at one repo, index or object store. A program started in another
// folder must not inherit them; the rest (GIT_SSH_COMMAND, GIT_ASKPASS, GIT_CONFIG_*) it may need.
const REPO_ENV_NAMES = ['DIR', 'WORK_TREE', 'IMPLICIT_WORK_TREE', 'COMMON_DIR', 'INDEX_FILE', 'PREFIX', 'NAMESPACE', 'OBJECT_DIRECTORY',
  'ALTERNATE_OBJECT_DIRECTORIES', 'QUARANTINE_PATH', 'SHALLOW_FILE', 'GRAFT_FILE', 'REPLACE_REF_BASE'].map((n) => `GIT_${n}`);
const REPO_ENV = new RegExp(`^(${REPO_ENV_NAMES.join('|')})$`, 'i');
const withoutRepoEnv = (from = process.env) => Object.fromEntries(Object.entries(from).filter(([name]) => !REPO_ENV.test(name)));

module.exports = { REPO_ENV, REPO_ENV_NAMES, withoutRepoEnv };

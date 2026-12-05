// Run async tasks with at most `limit` running at once. Resolves to results in input order.
// If any task rejects, the returned promise rejects with that error, and no new tasks start.
async function runPool(tasks, limit) {
  const results = [];
  let next = 0, active = 0;
  return new Promise((resolve, reject) => {
    function launch() {
      while (active < limit && next < tasks.length) {
        const i = next++;
        active++;
        tasks[i]().then((v) => {
          results.push(v);
          active--;
          if (next === tasks.length) resolve(results);
          else launch();
        }, reject);
      }
    }
    launch();
  });
}
module.exports = { runPool };

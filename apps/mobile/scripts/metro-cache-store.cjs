// Cache reads run before Metro's transform-worker pool. A warm graph can issue
// thousands of fs.promises.readFile opens together, exhausting Windows' file
// descriptors even with very few transform workers. Bound cache I/O separately.
const MAX_CONCURRENT_CACHE_OPERATIONS = 64;

module.exports = function limitMetroCacheStore(store) {
  let active = 0;
  const waiting = [];

  async function run(operation) {
    await new Promise((resolve) => {
      if (active < MAX_CONCURRENT_CACHE_OPERATIONS) {
        active += 1;
        resolve();
      } else {
        waiting.push(resolve);
      }
    });

    try {
      return await operation();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active -= 1;
    }
  }

  return {
    get: (key) => run(() => store.get(key)),
    set: (key, value) => run(() => store.set(key, value)),
    clear: () => store.clear(),
  };
};

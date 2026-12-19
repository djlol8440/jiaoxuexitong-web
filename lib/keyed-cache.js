'use strict';
module.exports = function createCache(ttl, max = 32) {
  const entries = new Map(); let generation = 0;
  return {
    clear() { generation++; entries.clear(); },
    async get(key, load, force = false) {
      const old = entries.get(key);
      if (old && old.pending) return old.pending;
      if (!force && old && Date.now() - old.at < ttl) return old.value;
      const epoch = generation, entry = {};
      const pending = Promise.resolve().then(load).then(value => {
        if (generation === epoch && entries.get(key) === entry) {
          if (value.ok === false) entries.delete(key);
          else { entry.value = value; entry.at = Date.now(); delete entry.pending; }
        }
        return value;
      }, error => { if(entries.get(key)===entry) entries.delete(key); throw error; });
      entry.pending = pending; entries.set(key, entry);
      if(entries.size > max) entries.delete(entries.keys().next().value);
      return pending;
    }
  };
};

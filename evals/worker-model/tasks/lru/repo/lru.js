// Least-recently-used cache with a fixed capacity.
class LRU {
  constructor(cap) { this.cap = cap; this.map = new Map(); }
  get(k) {
    if (!this.map.has(k)) return undefined;
    return this.map.get(k);
  }
  set(k, v) {
    this.map.set(k, v);
    if (this.map.size > this.cap) {
      const last = [...this.map.keys()].pop();
      this.map.delete(last);
    }
  }
  get size() { return this.map.size; }
}
module.exports = { LRU };

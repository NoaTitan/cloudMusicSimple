export const pageCacheTtlMs = 10 * 60 * 1000

export interface PageCacheOptions<T> {
  maxEntries?: number
  maxWeight?: number
  weightOf?: (data: T) => number
}

interface CacheEntry<T> {
  data: T
  expiresAt: number
  weight: number
}

export class PageCache<T> {
  private entries = new Map<string, CacheEntry<T>>()
  private pending = new Map<string, Promise<T>>()
  private readonly maxEntries: number
  private readonly maxWeight: number
  private readonly weightOf: (data: T) => number
  private totalWeight = 0

  constructor(options: PageCacheOptions<T> = {}) {
    this.maxEntries = options.maxEntries ?? 48
    this.maxWeight = options.maxWeight ?? Infinity
    this.weightOf = options.weightOf ?? (() => 1)
  }

  private pruneExpired(exceptKey?: string) {
    const now = Date.now()
    for (const [key, entry] of this.entries) {
      if (key === exceptKey || now < entry.expiresAt) continue
      this.entries.delete(key)
      this.totalWeight -= entry.weight
    }
  }

  private evict() {
    for (const [key, entry] of this.entries) {
      if (this.entries.size <= this.maxEntries && this.totalWeight <= this.maxWeight) break
      this.entries.delete(key)
      this.totalWeight -= entry.weight
    }
  }

  read(key: string) {
    // Keep the requested stale entry as a refresh-failure fallback, but release other expired pages.
    this.pruneExpired(key)
    const entry = this.entries.get(key)
    if (!entry) return undefined
    this.entries.delete(key)
    this.entries.set(key, entry)
    return { data: entry.data, fresh: Date.now() < entry.expiresAt }
  }

  load(key: string, fetchPage: () => Promise<T>, force = false): Promise<T> {
    const active = this.pending.get(key)
    if (active) return active
    const cached = this.read(key)
    if (cached?.fresh && !force) return Promise.resolve(cached.data)

    const request = Promise.resolve().then(fetchPage).then(data => {
      if (this.pending.get(key) === request) {
        this.pruneExpired(key)
        const previous = this.entries.get(key)
        if (previous) this.totalWeight -= previous.weight
        this.entries.delete(key)
        const weight = Math.max(0, this.weightOf(data))
        this.entries.set(key, { data, expiresAt: Date.now() + pageCacheTtlMs, weight })
        this.totalWeight += weight
        this.evict()
      }
      return data
    }).finally(() => {
      if (this.pending.get(key) === request) this.pending.delete(key)
    })
    this.pending.set(key, request)
    return request
  }

  /**
   * Publish a pre-fetched page that the caller did not request from this cache.
   * The entry is written already expired so readers see it as a refresh fallback: they paint the
   * seeded data immediately and still ask the network, and a failed refresh keeps it on screen.
   */
  seed(key: string, data: T) {
    this.read(key)
    const previous = this.entries.get(key)
    if (previous) this.totalWeight -= previous.weight
    this.entries.delete(key)
    const weight = Math.max(0, this.weightOf(data))
    this.entries.set(key, { data, expiresAt: Date.now(), weight })
    this.totalWeight += weight
    this.evict()
  }

  delete(key: string) {
    const entry = this.entries.get(key)
    if (entry) this.totalWeight -= entry.weight
    this.entries.delete(key)
    this.pending.delete(key)
  }

  clear() {
    this.entries.clear()
    this.pending.clear()
    this.totalWeight = 0
  }
}

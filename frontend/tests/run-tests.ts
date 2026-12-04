// 测试入口：在 Node 里补齐浏览器全局，再加载真实数据层与用例。
const store = new Map<string, string>()
const localStorageShim = {
  getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
  setItem: (key: string, value: string) => void store.set(key, value),
  removeItem: (key: string) => void store.delete(key),
  clear: () => void store.clear(),
}
;(globalThis as Record<string, unknown>).localStorage = localStorageShim
;(globalThis as Record<string, unknown>).window = { localStorage: localStorageShim }

await import('./workflow.test.ts')

// The e2e tests' weather on demo data (design.md "Never blank"): any call to the data source can be made slow, made to
// fail, or have its answer changed, from the test, and every call is counted. A spec sets `globalThis.__flowNet` in
// the main process (app.evaluate; functions defined there run here), keyed by the DataSource method:
//   { delay?: ms, fail?: 'the error', times?: n (then the hook goes), change?: (value, ...args) => value }
// and reads `globalThis.__flowNetCalls[method]`. Only with FLOW_APP_DATA=fixtures (main/index.ts connect).
import type { DataSource } from './datasource'

export interface NetHook {
  delay?: number
  fail?: string
  /** How many calls the hook applies to; it is removed after the last. Unset: every call. */
  times?: number
  change?: (value: unknown, ...args: unknown[]) => unknown
}

type Net = { __flowNet?: Record<string, NetHook | undefined>; __flowNetCalls?: Record<string, number> }

/** `ds` with every method call counted and, while a hook is set for it, slowed, failed or changed. */
export function withNet<T extends DataSource>(ds: T): T {
  const g = globalThis as Net
  g.__flowNetCalls ??= {}
  return new Proxy(ds, {
    get(target, prop, receiver) {
      const v = Reflect.get(target, prop, receiver) as unknown
      if (typeof v !== 'function' || typeof prop !== 'string') return v
      const fn = v as (...a: unknown[]) => unknown
      return (...args: unknown[]) => {
        g.__flowNetCalls![prop] = (g.__flowNetCalls![prop] ?? 0) + 1
        const hook = g.__flowNet?.[prop]
        if (!hook) return fn.apply(target, args)
        if (hook.times !== undefined && --hook.times <= 0) delete g.__flowNet![prop]
        return (async () => {
          if (hook.delay) await new Promise((done) => setTimeout(done, hook.delay))
          if (hook.fail) throw new Error(hook.fail)
          const value = await fn.apply(target, args)
          return hook.change ? hook.change(value, ...args) : value
        })()
      }
    }
  })
}

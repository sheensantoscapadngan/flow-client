// What Settings shows (design.md section 34): Models, Review lanes and Testing, each one store (shared/resource.ts,
// section 42) keyed by machine ('' for This Mac). App holds This Mac's for the whole session, read once Flow answers,
// so Settings and a machine's page show them at once on every open and read again behind them: a read can take a second
// or more (the engine starts a `flow` command, and Models asks each AI tool whether it is signed in).
import { useEffect } from 'react'
import type { LanesView } from '../../shared/lanes'
import type { ModelsView } from '../../shared/models'
import { createResource } from '../../shared/resource'
import type { MachineStorage } from '../../shared/storage'
import type { MachineLine } from '../../shared/line'
import type { TestingSettings } from '../../shared/unblock'
import { flow } from './api'

/** This Mac's key. */
export const THIS_MAC = ''

/** A setting's key: the machine's id, or This Mac's. */
export const settingKey = (machine: string | null) => machine ?? THIS_MAC

const machineOf = (key: string) => key || null

/** The answer's value, or its error thrown: a failed read keeps what was shown (the store's rule). */
export async function answered<T>(call: Promise<{ ok: boolean; error?: string; value?: T }>, empty = false): Promise<T> {
  const r = await call
  if (!r.ok || (r.value === undefined && !empty)) throw new Error(r.error ?? 'Flow did not answer.')
  return r.value as T
}

/** Which AI runs what (section 33), per machine. */
export const models = createResource<ModelsView>({ load: (key) => answered(flow().models(machineOf(key))), max: 20 })

/** Which reviews run on a change, for every repository and the ones named (the cards' repositories). */
export const lanes = createResource<LanesView, string[]>({ load: (key, repos) => answered(flow().lanes(machineOf(key), repos ?? [])), max: 5 })

/** How Flow tests there; null from a Flow too old to have it. */
export const testing = createResource<TestingSettings | null>({
  load: async (key) => (await answered(flow().testing(machineOf(key)), true)) ?? null,
  max: 5
})

/** Docker's storage there, on a machine's own page (section 13); null from a Flow too old, and where no app was set up. */
export const storage = createResource<MachineStorage | null>({
  load: async (key) => (await answered(flow().storage(machineOf(key)), true)) ?? null,
  max: 20
})

/** A machine's line, on its own page (section 55): how many changes it works on at a time, who works and who waits;
 * null from a Flow too old to have it. */
export const line = createResource<MachineLine | null>({
  load: async (key) => (await answered(flow().line(machineOf(key)), true)) ?? null,
  max: 20
})

/** The repositories' key, what makes Review lanes worth reading again. */
export const reposKey = (repos: string[]) => repos.join('\n')

/** Holds This Mac's settings for the session once Flow answers (`on`): read at once, so the first open of Settings has
 * them, and kept while Settings is closed. `repos`: the cards' repositories, for Review lanes. */
export function useSettingsHeld(on: boolean, repos: string[]) {
  useEffect(() => {
    if (!on) return
    const held = [models.want(THIS_MAC, { every: null, arg: undefined }), testing.want(THIS_MAC, { every: null, arg: undefined })]
    return () => held.forEach((h) => h.release())
  }, [on])
  const key = reposKey(repos)
  useEffect(() => {
    if (!on) return
    const held = lanes.want(THIS_MAC, { every: null, arg: key ? key.split('\n') : [], version: key })
    return () => held.release()
  }, [on, key])
}

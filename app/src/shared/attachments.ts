// What a person attaches to something they write (a chat message, a new card's notes, a finding of their own): one
// list, kept the same way in every box (renderer/src/attach.ts useAttachments is its React side). A file shows as a
// chip the moment it is pasted, dropped or picked, uploads to the card at once, and is `ready` with the id the engine
// gave it, or `failed` with the engine's own words for why. This file is the pure part: the list's changes, what a box
// refuses before anything is uploaded, and why what is written cannot go yet.
import { flowWords } from './display'
import type { Attachment } from './chat'

export interface AttachedFile {
  key: string
  name: string
  kind: 'image' | 'file'
  /** A data: URL of an image as sent, for its thumbnail. */
  preview?: string
  state: 'uploading' | 'ready' | 'failed'
  error?: string
  size?: number
  /** The engine's id for it, once uploaded. */
  id?: string
}

/** What a box takes besides the engine's own limits (lib/flowattach.py). */
export interface AttachRule {
  /** Pictures only. */
  only?: 'image'
  /** The most it keeps. */
  most?: number
  /** What it is, in the refusal's words ("a finding"). */
  what: string
}

/** The most pictures a finding of your own keeps (the engine's PICTURES_MAX, lib/flowattach.py). */
export const PICTURES_MAX = 6
/** A finding of your own takes pictures of what you saw. */
export const FINDING_PICTURES: AttachRule = { only: 'image', most: PICTURES_MAX, what: 'a finding' }

const upper = (t: string) => t.charAt(0).toUpperCase() + t.slice(1)

/** Why a box does not take a file, before it is uploaded; null when it does. `held`: how many it holds already. */
export function refusal(f: { name: string; type: string }, held: number, rule?: AttachRule): string | null {
  if (!rule) return null
  if (rule.only === 'image' && !f.type.startsWith('image/')) return `${f.name || 'This file'} is not a picture. ${upper(rule.what)} takes pictures only: PNG, JPEG, GIF or WebP.`
  if (rule.most != null && held >= rule.most) return `${upper(rule.what)} takes up to ${rule.most} pictures.`
  return null
}

/** A file just added: uploading, or refused at once with why. */
export function added(files: AttachedFile[], key: string, f: { name: string; type: string }, refused: string | null = null): AttachedFile[] {
  const base = { key, name: f.name || 'Pasted file', kind: f.type.startsWith('image/') ? 'image' as const : 'file' as const }
  return [...files, refused ? { ...base, state: 'failed', error: refused } : { ...base, state: 'uploading' }]
}

/** One file changed: its name and thumbnail once prepared, its id once uploaded, or why it failed. */
export const patched = (files: AttachedFile[], key: string, patch: Partial<AttachedFile>): AttachedFile[] =>
  files.map((x) => (x.key === key ? { ...x, ...patch } : x))

export const uploaded = (files: AttachedFile[], key: string, a: Pick<Attachment, 'id' | 'kind' | 'size'>): AttachedFile[] =>
  patched(files, key, { id: a.id, kind: a.kind, size: a.size, state: 'ready' })

export const failedWith = (files: AttachedFile[], key: string, e: unknown): AttachedFile[] =>
  patched(files, key, { state: 'failed', error: flowWords(String((e as Error)?.message ?? e)) || undefined })

export const without = (files: AttachedFile[], key: string): AttachedFile[] => files.filter((f) => f.key !== key)

/** How many a box holds toward its limit: the ones not refused. */
export const held = (files: AttachedFile[]): number => files.filter((f) => f.state !== 'failed').length

/** Why what is written cannot go yet, in words for under the box: an upload still running, or a file that was not
 * taken (with what to do: `verb` is the box's own, "send", "add the finding"). Null when it can. */
export function blocked(files: AttachedFile[], verb = 'send', waiting = 'the attachments'): string | null {
  if (files.some((f) => f.state === 'uploading')) return `Waiting for ${waiting} to upload…`
  const failed = files.find((f) => f.state === 'failed')
  return failed ? `${failed.error ?? `${failed.name} was not accepted.`} Remove it to ${verb}.` : null
}

/** The files as they go with what is written: the uploaded ones, by the engine's ids. */
export const sentOf = (files: AttachedFile[]): Attachment[] =>
  files.flatMap((f) => (f.state === 'ready' && f.id ? [{ id: f.id, name: f.name, kind: f.kind, size: f.size, preview: f.preview }] : []))

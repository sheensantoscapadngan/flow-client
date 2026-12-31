// Private details kept out of what Flow posts (design.md section 54): before a pull request, a comment or a reply goes
// to GitHub, Flow checks the text and replaces an email address, a phone number, a customer's name or a key with a
// made-up value. What went up is what the card shows, with how many details were replaced.

/** What a posted text says of the private details Flow replaced in it, or null when it replaced none. */
export function privateNote(n: number | null | undefined): string | null {
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 1) return null
  return `Flow replaced ${n === 1 ? '1 private detail' : `${Math.floor(n)} private details`} before posting.`
}

/** The count as the engine gives it (`private` on a posted comment, a reply, the pull request): a whole number, or 0. */
export const privateCount = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0)

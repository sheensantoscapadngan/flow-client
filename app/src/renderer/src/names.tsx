// A card's names, for every text the card shows (shared/display.ts): the card's view gives them once (CardNames), and
// what is under it shows engine text through useDisplay(), so a sentence that names an id ("A6 covers only an empty cart")
// says the thing's name. A view never takes displayText and the rest from shared/display itself
// (tests/unit/names-guard.test.ts): that would show a card's text without the card's names.
import { createContext, useContext, useEffect, useMemo, useRef, type ReactNode } from 'react'
import { cardShown, codeSpans, displayText, displayTitle, engineLine, plainReason, plainText, shownCard, withNames, type Names } from '../../shared/display'

const NamesContext = createContext<Names | null>(null)

/** The card whose texts are shown under it, by its names (shared/chatrefs.ts cardNames). */
export function CardNames({ names, children }: { names: Names; children: ReactNode }) {
  // The same object for as long as the names say the same, so what shows them is not drawn again for nothing.
  const kept = useRef(names)
  const a = kept.current
  const keys = Object.keys(names)
  if (a !== names && (keys.length !== Object.keys(a).length || keys.some((k) => a[k] !== names[k]))) kept.current = names
  return <NamesContext.Provider value={kept.current}>{children}</NamesContext.Provider>
}

/**
 * Says which card is on screen (shared/display.ts cardShown), from the first line of the card's view: what the view
 * and everything under it builds from shared/ while it draws, or on a click, reads with the card's names when it is
 * given none. `first`: the names the status alone gives, before the view has read the card's record. The function
 * it returns says the fuller names once the view has them. The card leaves the screen with its view.
 */
export function useCardOnScreen(first: Names | null): (names: Names) => void {
  const mine = useRef<Names | null>(null)
  const show = (names: Names | null) => {
    mine.current = names
    cardShown(names)
  }
  show(first)
  useEffect(() => {
    cardShown(mine.current)
    return () => void (shownCard() === mine.current && cardShown(null))
  }, [])
  return show
}

/** The names of the card this is shown on, or null outside a card. */
export const useNames = (): Names | null => useContext(NamesContext)

export interface Display {
  displayText: (text: string | null | undefined) => string
  plainText: (text: string | null | undefined) => string
  displayTitle: (text: string | null | undefined) => string
  engineLine: (text: string | null | undefined) => string
  plainReason: (note: string | null | undefined) => string | null
  codeSpans: (text: string | null | undefined) => { text: string; code: boolean }[]
  /** Builds something from the card's data (rows, a summary) with its names in force. */
  named: <T>(build: () => T) => T
  names: Names | null
}

/** The display functions as shared/display.ts has them, with a card's names. */
export function displayWith(names: Names | null): Display {
  return {
    displayText: (text) => displayText(text, names),
    plainText: (text) => plainText(text, names),
    displayTitle: (text) => displayTitle(text, names),
    engineLine: (text) => engineLine(text, names),
    plainReason: (note) => plainReason(note, names),
    codeSpans: (text) => codeSpans(text, names),
    named: (build) => withNames(names, build),
    names
  }
}

/** Engine text for people, on the card this is shown on. */
export function useDisplay(): Display {
  const names = useNames()
  return useMemo(() => displayWith(names), [names])
}

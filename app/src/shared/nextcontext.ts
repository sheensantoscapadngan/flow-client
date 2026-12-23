// What a card's Next panel goes by beyond its status (shared/stages.ts NextContext), worked out once for the card's page
// and for a notification about it (shared/notice.ts, design.md "Notifications"), so the sentence on the panel and the
// one the person is notified with are the same one. No Node, no DOM: the main process and the pages both read it.
import { attentionContext, attentionOf, recordOnlyNeeds } from './attention'
import { behaviourModel, changeChoices, matchChoices, needsAnswer, withMeaning, type ChangeChoice, type ChoiceMatches, type Walkthrough } from './behaviour'
import { displayText } from './display'
import type { Tally } from './findings'
import { untestedNoStack } from './logic'
import { conflictsOpen, decisionsOpen, openOf, openParts, tabCount } from './open'
import { behaviourCount, behaviourTitle, countsAsBehaviour, followedOf, scenariosFor, type CardRecord, type FollowedView, type RecDecision } from './record'
import type { MeaningMap } from './readmarks'
import type { NextContext } from './stages'
import { stepsOf } from './step'
import type { TaskStatus } from './types'

/** The decisions the built change was seen not to follow, each with what the test saw. */
export const notFollowedOf = (record: CardRecord | null): { d: RecDecision; f: FollowedView }[] =>
  (record?.decisions ?? []).map((d) => ({ d, f: followedOf(record!, d) })).filter((x): x is { d: RecDecision; f: FollowedView } => x.f?.state === 'not_followed')

/** The walkthrough's choices (risks to decide, points worth raising) that still need the person, for a card whose
 * engine doesn't list them itself. */
export function choicesLeft(w: Walkthrough | null, record: CardRecord | null, kind: 'build' | 'review', meaning?: MeaningMap | null): number {
  if (!w || !record) return 0
  const { all, matches } = choicesOf(w, record, kind, meaning)
  return all.filter((c) => c.stake && needsAnswer(matches, c)).length
}

/** The walkthrough's choices, and where each stands in the record. */
export function choicesOf(w: Walkthrough | null, record: CardRecord | null, kind: 'build' | 'review', meaning?: MeaningMap | null): { all: ChangeChoice[]; matches: ChoiceMatches } {
  const all = w ? changeChoices(behaviourModel(w), kind) : []
  return { all, matches: withMeaning(matchChoices(all, record?.decisions ?? [], record?.choices), meaning) }
}

/** A change's Next panel context that comes from its status and record: what isn't proven, the decisions not followed,
 * what is open to decide. `choices`: the walkthrough's choices left, when the engine doesn't list them; `comments`: the
 * comments on its pull request that need the person. */
export function changeContext(s: TaskStatus, record: CardRecord | null, { choices = 0, comments = 0 }: { choices?: number; comments?: number } = {}):
Pick<NextContext, 'unproven' | 'notFollowed' | 'chose' | 'open' | 'conflicts' | 'openParts' | 'comments'> {
  const opened = openOf(s)
  const counts = record ? behaviourCount(record) : null
  // A behaviour whose test is the person's to try (Your step: one Flow couldn't run, or a step only they can do).
  const steps = new Set(stepsOf(s).map((x) => x.id))
  return {
    unproven: record && counts && !untestedNoStack(s)
      ? record.behaviours.filter(countsAsBehaviour).filter((b) => ['unproven', 'fails'].includes(counts.states.get(b.id) ?? ''))
        .map((b) => ({ id: b.id, title: b.short || behaviourTitle(b), why: b.whyNot?.text ?? null, fails: counts.states.get(b.id) === 'fails',
          yours: scenariosFor(record, b).some((id) => steps.has(id)) }))
      : [],
    notFollowed: notFollowedOf(record).map(({ d, f }) => ({ id: d.id, title: displayText(d.chosen ?? d.title), instead: f.instead ? displayText(f.instead) : null })),
    chose: record ? attentionOf(record, attentionContext(s), 'build').look.filter((l) => l.why === 'unasked').map(({ e: { d } }) => ({ id: d.id, title: displayText(d.source === 'deviation' ? d.title : d.chosen ?? d.title) })) : [],
    open: opened ? decisionsOpen(opened, choices) : (record?.summary.open ?? 0) + choices + recordOnlyNeeds(record, s, 'build').faults,
    conflicts: opened ? conflictsOpen(opened) : record?.summary.conflicts ?? 0,
    openParts: opened ? openParts(opened, choices) : null,
    comments
  }
}

type Found = { tally: Tally; left: { findings: number; behaviour: number } } | null

/** What needs the person on a review's Findings tab, as the engine lists it once (shared/open.ts) when it does; else
 * the tab's own count, with the faults and conflicts the record says to answer, which the tab lists too. */
export function findingsHere(s: TaskStatus, record: CardRecord | null, m: Found): number {
  const opened = openOf(s)
  if (opened) return tabCount(opened, 'findings') + tabCount(opened, 'decisions')
  const only = recordOnlyNeeds(record, s, 'review')
  return (m?.left.findings ?? 0) + only.faults + only.conflicts
}

/** A review's findings as its Next panel counts them: the Findings tab's tally, with everything still to decide there
 * (findingsHere) and on the Doesn't work rows on Behaviour. */
export const reviewTally = (s: TaskStatus, record: CardRecord | null, m: Found): Tally | null =>
  m && { ...m.tally, left: findingsHere(s, record, m) + m.left.behaviour }

/** The engine's words on a change's panel, plain: no ids, no `flow` commands, no file of Flow's by its name. */
export function plainStop(why: string): string {
  return displayText(why)
    .replace(/\s*\(`flow [^`]+`\)/g, '')
    .replace(/, or more work in `flow plan`/, ', or keep planning')
    .replace(/:?\s*settle them in `flow plan`/, '')
    .replace(/`flow discuss`/g, 'discuss')
    .replace(/then `flow finish`/g, 'then Finish')
    .replace(/`flow (\w+)`/g, '$1')
    .replace(/plan\.md/g, 'The plan')
    .replace(/^./, (c) => c.toUpperCase())
}

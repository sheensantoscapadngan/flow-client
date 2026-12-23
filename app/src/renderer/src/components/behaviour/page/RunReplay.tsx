// The commands one test ran, as their terminal (CastPlayer.tsx), with the quiet Replay in its bar: the recording plays
// where it is, and Replay runs the test itself again, live, in the pane (Replay.tsx). Where a test can no longer be
// replayed from (a merged card's detail: `replay` false), the terminal alone.
import type { TerminalRun } from '../../../../../shared/session'
import { useQuietReplay } from '../../Replay'
import { BAR_BUTTON, TerminalRunView } from './CastPlayer'

export function RunReplay({ task, run, replay, autoPlay }: { task: string; run: TerminalRun; replay: boolean; autoPlay?: boolean }) {
  const again = useQuietReplay(task, replay && run.scenario ? [run.scenario] : [], { inDetail: true, className: BAR_BUTTON })
  return <TerminalRunView task={task} run={run} size="full" autoPlay={autoPlay} again={again} />
}

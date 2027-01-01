// The first tests (design.md section 51), at the top of Behaviour while they say something the test pass at the end has
// not: the main few of the plan's tests, each with whether it worked, what was seen and its pictures, as they come in
// beside the reviews. Kept apart from the page's proof: the code may still change, and nothing is counted from here.
// They ask nothing: each can be asked about or changed, as everything on a build can. When they could not run, one
// quiet line says why.
import { Check, Circle, CircleHelp, LoaderCircle, Play, X } from 'lucide-react'
import { behaviourRef } from '../../../../shared/behaviour'
import { useDisplay } from '../../names'
import { firstMark, firstSaw, firstTests, type FirstTest } from '../../../../shared/early'
import { posterOf } from '../../../../shared/page'
import type { TaskStatus } from '../../../../shared/types'
import { fileUrl } from '../../api'
import { cn } from '../../ui/cn'
import { Near } from '../../ui/near'
import type { Media } from '../Media'
import { Askable, useBehaviour } from './context'

export function FirstTests({ s }: { s: TaskStatus }) {
  const first = firstTests(s)
  if (!first) return null
  if (first.state === 'none') return <p className="m-0 mt-4 mb-4 text-[13px] text-muted" role="status" data-testid="first-tests-none">{first.line}</p>
  return (
    <section className="mt-4 mb-6" data-part="First tests" data-testid="first-tests" data-state={first.state} data-changed={first.changed || undefined}>
      <h2 className="m-0 text-[15px] font-semibold">First tests</h2>
      <p className="m-0 mt-1 text-[13px] text-muted" role="status" data-testid="first-tests-line">{first.line}</p>
      {first.tests.length > 0 && (
        <div className={cn('mt-3 divide-y divide-border rounded-[10px] border border-border bg-surface', first.changed && 'opacity-75')}>
          {first.tests.map((t) => <FirstRow key={t.id} t={t} seen={first.seen} />)}
        </div>
      )}
    </section>
  )
}

const MARK = { worked: Check, failed: X, none: CircleHelp }

function FirstRow({ t, seen }: { t: FirstTest; seen: string | null }) {
  const { displayText } = useDisplay()
  const { task, zoom } = useBehaviour()
  const name = displayText(t.name)
  const mark = firstMark(t)
  const saw = firstSaw(t)
  const Icon = t.result ? MARK[t.result] : t.trying ? LoaderCircle : Circle
  const video = t.video ? fileUrl(task, t.video, seen) : null
  const media: Media[] = [...(video ? [{ src: video, video: true, caption: name }] : []), ...t.shots.map((p) => ({ src: fileUrl(task, p, seen), caption: name }))]
  // The last picture is how it ended: what worked, or what went wrong.
  const cover = t.shots.length ? fileUrl(task, t.shots[t.shots.length - 1], seen) : video && posterOf(video)
  const about = behaviourRef('scenario', 'behaves', t.name, t.id)
  return (
    <Askable about={about} quote={() => ({ text: `${name}${saw ? `. Seen: ${saw}` : ''}`, where: 'First tests' })}
      attrs={{ 'data-testid': 'first-test', 'data-id': t.id, 'data-result': t.result ?? (t.trying ? 'trying' : 'next') }}>
      <div className="flex items-start gap-3 p-3 text-[13px]">
        <Icon className={cn('mt-0.5 size-4 flex-none', mark.tone === 'ready' ? 'text-ready' : mark.tone === 'failed' ? 'text-failed' : 'text-faint', t.trying && 'animate-spin')} aria-hidden />
        {cover && (
          <button type="button" onClick={() => zoom(t.shots.length ? cover : video!, name, media)} aria-label={`Open the picture: ${name}`} data-testid="first-test-picture"
            className="w-36 flex-none cursor-zoom-in rounded-md p-0 outline-none focus-visible:ring-2 focus-visible:ring-ring/60">
            <Near fixed className="aspect-[16/10] w-full overflow-hidden rounded-md border border-border">
              <img src={cover} alt="" loading="lazy" decoding="async" className="block size-full bg-surface-2 object-cover object-top" />
            </Near>
          </button>
        )}
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="pr-[var(--ask-gutter,4rem)] font-medium" data-testid="first-test-name">{name}</span>
          <span>
            <span className={mark.tone === 'failed' ? 'text-failed' : 'text-muted'} data-testid="first-test-mark">{mark.text}</span>
            {saw && <><span className="text-muted">. Saw: </span><span data-testid="first-test-saw">{saw}</span></>}
          </span>
          {video && (
            <button type="button" onClick={() => zoom(video, name, media)} data-testid="first-test-watch"
              className="inline-flex w-fit cursor-pointer items-center gap-1 rounded-sm text-[12px] text-muted outline-none hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60">
              <Play className="size-3.5" aria-hidden />Watch the recording
            </button>
          )}
        </div>
      </div>
    </Askable>
  )
}

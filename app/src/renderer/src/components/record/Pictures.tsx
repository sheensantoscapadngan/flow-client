// The pictures a person attached to something of theirs on the card (a finding of their own): thumbnails from the
// card's folder, each opening full size. Where the entry can still change, each has Remove. They are Flow's context
// for the models that read the entry, and never go to GitHub.
import { X } from 'lucide-react'
import { fileUrl, WRITTEN_ONCE } from '../../api'
import { cn } from '../../ui/cn'
import { OpenableImage } from '../Media'

export function Pictures({ task, pictures, small, onRemove, testid = 'pictures' }: {
  task: string
  pictures: { id: string; name: string }[]
  /** On a row, beside its title. */
  small?: boolean
  /** Takes one off (its id): shown at once. */
  onRemove?: (id: string) => void
  testid?: string
}) {
  if (!pictures.length) return null
  return (
    <div className={cn('flex min-w-0 flex-wrap items-center', small ? 'flex-none gap-1' : 'gap-2')} data-testid={testid}>
      {pictures.map((p) => (
        <span key={p.id} className="group/pic relative inline-flex flex-none" data-testid="picture" data-picture={p.id}>
          <OpenableImage src={fileUrl(task, `attachments/${p.id}`, WRITTEN_ONCE)} alt={p.name} label={`Open ${p.name}`}
            className={cn('block rounded-md border border-border object-cover', small ? 'size-6' : 'size-14')} />
          {onRemove && (
            <button type="button" aria-label={`Remove ${p.name}`} title="Remove this picture" onClick={(e) => (e.stopPropagation(), onRemove(p.id))}
              data-testid="picture-remove" data-intent="finding.picture.drop"
              className="absolute top-1 right-1 flex size-4 cursor-pointer items-center justify-center rounded-full bg-text/80 text-bg opacity-55 transition-opacity duration-150 group-hover/pic:opacity-100 focus-visible:opacity-100 [&_svg]:size-2.5">
              <X />
            </button>
          )}
        </span>
      ))}
    </div>
  )
}

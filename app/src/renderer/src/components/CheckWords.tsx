// A check's words in a row (This Mac, setup's last step): "Firewall · Off", with what to do under it.
import type { CheckText } from '../../../shared/checks'

export function CheckWords({ words, children }: { words: CheckText; children?: React.ReactNode }) {
  return (
    <span className="min-w-0 flex-1">
      <span className="check-title font-medium">{words.title}</span>
      {words.text && <span className="text-muted"><span aria-hidden className="text-faint"> · </span>{words.text}</span>}
      {words.detail && <span className="block text-[12px] text-muted" data-testid="check-detail">{words.detail}</span>}
      {children}
    </span>
  )
}

// The browser pane's apps for a card across repositories (design.md section 20): one per repository whose app runs in
// a page of its own (the server, the dashboard), each a tab of the pane's one strip (PaneTabs.tsx), so the person flips
// between them as they would between two browser tabs. A repository that runs against another (a CLI) has no page and
// no tab. A repository with several web apps (its profile's `web_apps`: a shop and its admin) has a tab per web app. A
// card with one app has its one app tab, named as the stack names it.
import type { AppState } from '../../../shared/browser'
import { paneApps, type AppTab } from '../../../shared/multi'

/** The card's apps that get a tab of their own: none for a card of one, whose one app tab asks for "the card's app"
 * exactly as before. */
export function useAppTabs(_task: string, app: AppState | null): { apps: AppTab[] } {
  return { apps: paneApps(app?.apps ?? []) }
}

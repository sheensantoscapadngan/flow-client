// How a machine's page opens Settings (App sets the opener), without the machine pages importing the Settings view.
let opener: (() => void) | null = null

export function setSettingsOpener(fn: (() => void) | null) {
  opener = fn
}

export function openSettings() {
  opener?.()
}

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { Overlay } from './views/Overlay'
import { ShotCard } from './views/ShotCard'
import { installEscape } from './ui/escape'
import './styles.css'

// Only the chat box takes files; a drop anywhere else does nothing (and shows the no-drop cursor).
for (const type of ['dragover', 'drop'] as const)
  document.addEventListener(type, (e) => {
    if (e.defaultPrevented) return
    e.preventDefault()
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'none'
  })

// Esc closes the topmost layer only (ui/escape.ts): its listener goes first.
installEscape()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {/* The small window over other apps, and a screenshot's card, are the same page, asked for by name (main/overlay.ts). */}
    {location.hash === '#overlay' ? <Overlay /> : location.hash === '#screenshot' ? <ShotCard /> : <App />}
  </StrictMode>
)

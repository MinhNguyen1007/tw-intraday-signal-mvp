import { StrictMode, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import { Dashboard } from './Dashboard.tsx'
import { Feed } from './feed.ts'
import './style.css'

const feed = new Feed()

function App() {
  return <Dashboard view={useSyncExternalStore(feed.subscribe, feed.getSnapshot)} />
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

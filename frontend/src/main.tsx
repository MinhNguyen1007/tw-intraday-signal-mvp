import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App.tsx'
import { Feed } from './feed.ts'
import './style.css'

const feed = new Feed({ market: true, minuteCandles: true, summary: true })

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App feed={feed} />
  </StrictMode>,
)

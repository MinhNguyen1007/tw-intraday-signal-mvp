import { useEffect, useState, useSyncExternalStore } from 'react'
import { Dashboard } from './Dashboard.tsx'
import type { Feed } from './feed.ts'
import { loadLanguage, saveLanguage } from './language.ts'
import { type Language, TEXTS } from './texts.ts'

/** Connects the page with the feed and with the language of the reader. */
export function App({ feed }: { feed: Feed }) {
  const view = useSyncExternalStore(feed.subscribe, feed.getSnapshot)
  const [language, setLanguage] = useState(loadLanguage)

  useEffect(() => {
    // What lies outside of React: a screen reader needs lang to pronounce the words.
    document.documentElement.lang = language
    document.title = TEXTS[language].title
  }, [language])

  const choose = (next: Language) => {
    saveLanguage(next)
    setLanguage(next)
  }

  return <Dashboard view={view} language={language} onLanguage={choose} />
}

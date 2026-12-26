import { type Language, LANGUAGES } from './texts.ts'

const KEY = 'signal-replay.language'

/** The language chosen on an earlier visit, or English. */
export function loadLanguage(): Language {
  try {
    const saved = localStorage.getItem(KEY)
    return LANGUAGES.find((language) => language === saved) ?? 'en'
  } catch {
    return 'en' // some browsers forbid the storage, and then even looking at it fails
  }
}

export function saveLanguage(language: Language): void {
  try {
    localStorage.setItem(KEY, language)
  } catch {
    // Not remembered. The page still changes its language.
  }
}

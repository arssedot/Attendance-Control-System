import { createContext, useContext, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { translate } from './messages'

type Theme = 'system' | 'light' | 'dark'
type Language = 'ru' | 'en'

function readPreference(key: string) {
  try { return localStorage.getItem(key) } catch { return null }
}

function savePreference(key: string, value: string) {
  try { localStorage.setItem(key, value) } catch { /* Storage is optional in embedded browsers. */ }
}

interface Preferences {
  language: Language
  setLanguage: (language: Language) => void
  theme: Theme
  setTheme: (theme: Theme) => void
  locale: 'ru-RU' | 'en-GB'
  telegram: boolean
  t: (message: string, official?: string | null) => string
}

const PreferencesContext = createContext<Preferences | null>(null)

export function PreferencesProvider({ children, telegram = false, telegramScheme }: {
  children: ReactNode
  telegram?: boolean
  telegramScheme?: 'light' | 'dark'
}) {
  const themeKey = telegram ? 'attendance-telegram-theme' : 'attendance-theme'
  const [theme, setTheme] = useState<Theme>(() => {
    const stored = readPreference(themeKey)
    return stored === 'light' || stored === 'dark' ? stored : 'system'
  })
  const [language, setLanguage] = useState<Language>(() => readPreference('attendance-language') === 'en' ? 'en' : 'ru')

  useLayoutEffect(() => {
    const root = document.documentElement
    root.lang = language
    root.dataset.theme = theme === 'system' ? telegramScheme ?? 'system' : theme
    root.toggleAttribute('data-telegram-palette', telegram && theme === 'system')
    savePreference(themeKey, theme)
    savePreference('attendance-language', language)
  }, [theme, telegram, telegramScheme, themeKey, language])

  return <PreferencesContext value={{
    language, setLanguage, theme, setTheme, telegram,
    locale: language === 'en' ? 'en-GB' : 'ru-RU',
    t: (message, official) => translate(language, message, official),
  }}>{children}</PreferencesContext>
}

export function usePreferences() {
  const settings = useContext(PreferencesContext)
  if (!settings) throw new Error('PreferencesProvider is required')
  return settings
}

export function SettingsButton() {
  const { t, theme, setTheme, language, setLanguage, telegram } = usePreferences()
  const dialog = useRef<HTMLDialogElement>(null)
  const title = useId()

  return <>
    <button className="button settings-trigger" type="button" onClick={() => dialog.current?.showModal()}>
      {t('Настройки')}
    </button>
    <dialog className="settings-dialog" ref={dialog} aria-labelledby={title}>
      <header className="panel-heading">
        <h2 id={title}>{t('Настройки')}</h2>
      </header>
      <div className="settings-fields">
        <label className="field">{t('Оформление')}
          <span className="select-control">
            <select value={theme} onChange={event => setTheme(event.target.value as Theme)}>
              <option value="system">{t(telegram ? 'Как в Telegram' : 'Системная')}</option>
              <option value="light">{t('Светлая')}</option>
              <option value="dark">{t('Тёмная')}</option>
            </select>
          </span>
        </label>
        <label className="field">{t('Язык')}
          <span className="select-control">
            <select value={language} onChange={event => setLanguage(event.target.value as Language)}>
              <option value="ru" lang="ru">Русский</option>
              <option value="en" lang="en">English</option>
            </select>
          </span>
        </label>
      </div>
      <form className="settings-actions" method="dialog">
        <button className="button primary">{t('Готово')}</button>
      </form>
    </dialog>
  </>
}

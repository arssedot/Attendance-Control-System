import { useCallback, useEffect, useLayoutEffect, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { ApiError, apiRequest, attendanceQrToken, type AuthorizedRequest, type Coordinates, type Tokens } from '@attendance/shared'
import { Brand, ErrorNotice, messageOf } from './App'
import { CredentialsForm } from './CredentialsForm'
import { Dashboard } from './Dashboard'
import { currentPosition } from './geolocation'
import { QrConfirmation } from './QrConfirmation'
import { StudentDashboard } from './StudentDashboard'
import './styles.css'
import './telegram.css'

interface TelegramPosition {
  latitude: number
  longitude: number
  horizontal_accuracy: number | null
}

interface LocationManager {
  isLocationAvailable: boolean
  init(callback: () => void): void
  getLocation(callback: (point: TelegramPosition | null) => void): void
}

interface TelegramWebApp {
  initData: string
  colorScheme: 'light' | 'dark'
  onEvent?(name: 'themeChanged', listener: () => void): void
  offEvent?(name: 'themeChanged', listener: () => void): void
  isVersionAtLeast(version: string): boolean
  ready(): void
  close(): void
  showScanQrPopup(options: { text: string }, callback: (content: string) => boolean): void
  LocationManager?: LocationManager
}

declare global {
  interface Window { Telegram?: { WebApp?: TelegramWebApp } }
}

type Theme = 'telegram' | 'light' | 'dark'
type AuthState =
  | { kind: 'checking' }
  | { kind: 'link'; replaceExisting: boolean }
  | { kind: 'signed-out'; message?: string }
  | { kind: 'error'; message: string }
  | { kind: 'signed-in'; session: Tokens }

const themeKey = 'attendance-telegram-theme'
const signOutKey = 'attendance-telegram-signed-out'

function preference(key: string) {
  try { return localStorage.getItem(key) } catch { return null }
}

function savePreference(key: string, value: string) {
  try { localStorage.setItem(key, value) } catch { /* The WebView may block storage. */ }
}

function telegramPosition(webApp: TelegramWebApp, maxAccuracy?: number | null): Promise<Coordinates> {
  const manager = webApp.LocationManager
  if (!manager || !webApp.isVersionAtLeast('8.0')) return currentPosition(maxAccuracy)
  return new Promise<Coordinates | undefined>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Не удалось получить геопозицию. Повторите попытку.')), 12_000)
    manager.init(() => {
      if (!manager.isLocationAvailable) {
        clearTimeout(timeout)
        resolve(undefined)
        return
      }
      manager.getLocation(point => {
        clearTimeout(timeout)
        if (!point) {
          reject(new Error('Разрешите Telegram доступ к геопозиции и повторите попытку.'))
          return
        }
        resolve(point.horizontal_accuracy === null || point.horizontal_accuracy <= 0 ? undefined : {
          latitude: point.latitude, longitude: point.longitude, horizontal_accuracy: point.horizontal_accuracy,
        })
      })
    })
  }).then(point => point ?? currentPosition(maxAccuracy))
}

function Screen({ title, children, themeControl, terminal = false }: {
  title: string; children: ReactNode; themeControl: ReactNode; terminal?: boolean
}) {
  return <div className="telegram-screen">
    <header className="telegram-screen-header"><Brand />{themeControl}</header>
    <main>
      <section className={`panel login-card check-in-card${terminal ? ' terminal-card' : ''}`}>
        <h1>{title}</h1>
        {children}
      </section>
    </main>
  </div>
}

function MiniApp({ webApp, themeControl }: { webApp: TelegramWebApp; themeControl: ReactNode }) {
  const [auth, setAuth] = useState<AuthState>(() =>
    preference(signOutKey) === '1' ? { kind: 'signed-out' } : { kind: 'checking' })
  const [scanError, setScanError] = useState('')
  const [token, setToken] = useState<string>()

  useEffect(() => { webApp.ready() }, [webApp])
  useEffect(() => {
    if (auth.kind !== 'checking') return
    let active = true
    void apiRequest<Tokens>('', '/auth/telegram', { method: 'POST', body: { init_data: webApp.initData } })
      .then(session => {
        if (!active) return
        savePreference(signOutKey, '0')
        setAuth({ kind: 'signed-in', session })
      })
      .catch(cause => {
        if (!active) return
        if (cause instanceof ApiError && cause.code === 'TELEGRAM_NOT_LINKED') setAuth({ kind: 'link', replaceExisting: false })
        else setAuth({ kind: 'error', message: messageOf(cause) })
      })
    return () => { active = false }
  }, [auth.kind, webApp])

  const session = auth.kind === 'signed-in' ? auth.session : null
  const accessToken = session?.access_token
  const request = useCallback<AuthorizedRequest>(async (path, options) => {
    try {
      return await apiRequest('', path, { ...options, token: accessToken })
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 401) {
        setAuth(current => current.kind === 'signed-in' && current.session.access_token === accessToken
          ? { kind: 'signed-out', message: 'Срок входа истёк. Войдите снова.' } : current)
      }
      throw cause
    }
  }, [accessToken])

  async function link(login: string, password: string) {
    const replaceExisting = auth.kind === 'link' && auth.replaceExisting
    const linked = await apiRequest<Tokens>('', '/auth/telegram/link', {
      method: 'POST', body: { init_data: webApp.initData, login, password, replace_existing: replaceExisting },
    })
    savePreference(signOutKey, '0')
    setAuth({ kind: 'signed-in', session: linked })
  }

  async function logout() {
    try {
      await apiRequest('', '/auth/telegram/logout', { method: 'POST', token: accessToken })
    } catch (cause) {
      if (!(cause instanceof ApiError) || cause.status !== 401) throw cause
    }
    savePreference(signOutKey, '1')
    setAuth({ kind: 'signed-out' })
  }

  function signIn() {
    setToken(undefined)
    setScanError('')
    setAuth({ kind: 'checking' })
  }

  function scan() {
    setScanError('')
    try {
      if (!webApp.isVersionAtLeast('6.4')) throw new Error()
      webApp.showScanQrPopup({ text: 'Наведите камеру на QR-код занятия.' }, value => {
        const code = attendanceQrToken(value)
        if (code) setToken(code)
        else setScanError('Этот код не распознан. Отсканируйте QR-код занятия с экрана преподавателя.')
        return true
      })
    } catch {
      setScanError('Сканер недоступен. Откройте Mini App в актуальной версии Telegram на телефоне.')
    }
  }

  if (!session) {
    return <Screen title={auth.kind === 'link' && !auth.replaceExisting ? 'Привязка учётной записи' : 'Вход в кабинет'}
      themeControl={themeControl} terminal={auth.kind === 'link'}>
      {auth.kind === 'error' && <><ErrorNotice message={auth.message} />
        <button className="button secondary" onClick={() => webApp.close()}>Закрыть приложение</button></>}
      {auth.kind === 'link' && <><p className="muted">Используйте логин и пароль от веб-кабинета Attendance.</p>
        <CredentialsForm onEnter={link} />
        {auth.replaceExisting && <button className="button secondary"
          onClick={() => setAuth({ kind: 'signed-out' })}>Назад</button>}</>}
      {auth.kind === 'signed-out' && <>{auth.message && <p className="muted">{auth.message}</p>}
        <button className="button primary" onClick={signIn}>Войти через Telegram</button>
        <button className="button secondary" onClick={() => {
          setToken(undefined)
          setScanError('')
          setAuth({ kind: 'link', replaceExisting: true })
        }}>Войти с логином и паролем</button></>}
      {auth.kind === 'checking' && <p className="muted" role="status">Проверяем вход…</p>}
    </Screen>
  }

  if (session.user.role === 'ROLE_TEACHER') {
    return <Dashboard user={session.user} request={request} themeControl={themeControl} onLogout={logout} telegram />
  }

  const locate: typeof currentPosition = maxAccuracy => telegramPosition(webApp, maxAccuracy)
  if (token) return <Screen title="Подтверждение присутствия" themeControl={themeControl}>
    <QrConfirmation user={session.user} token={token} request={request} locate={locate}
      actionLabel="К расписанию" onAction={() => setToken(undefined)} />
  </Screen>
  return <StudentDashboard user={session.user} request={request} locate={locate} onScan={scan}
    themeControl={themeControl} screenError={scanError} onLogout={logout} />
}

function TelegramApp({ webApp }: { webApp?: TelegramWebApp }) {
  const [theme, setTheme] = useState<Theme>(() => {
    const stored = preference(themeKey)
    return stored === 'light' || stored === 'dark' ? stored : 'telegram'
  })
  const [telegramScheme, setTelegramScheme] = useState(webApp?.colorScheme)

  useEffect(() => {
    if (!webApp) return
    const updateScheme = () => setTelegramScheme(webApp.colorScheme)
    webApp.onEvent?.('themeChanged', updateScheme)
    return () => webApp.offEvent?.('themeChanged', updateScheme)
  }, [webApp])

  useLayoutEffect(() => {
    const root = document.documentElement
    root.dataset.theme = theme === 'telegram' ? telegramScheme ?? 'system' : theme
    root.toggleAttribute('data-telegram-palette', theme === 'telegram' && Boolean(webApp?.initData))
  }, [theme, telegramScheme, webApp])

  const themeControl = <label className="theme-control select-control">
    <select aria-label="Оформление" value={theme} onChange={event => {
      const selected = event.target.value as Theme
      savePreference(themeKey, selected)
      setTheme(selected)
    }}>
      <option value="telegram">Как в Telegram</option>
      <option value="light">Светлая</option>
      <option value="dark">Тёмная</option>
    </select>
  </label>

  return webApp?.initData ? <MiniApp webApp={webApp} themeControl={themeControl} />
    : <Screen title="Attendance в Telegram" themeControl={themeControl}>
      <p className="muted">Откройте мини-приложение из личного чата с ботом Attendance.</p>
    </Screen>
}

createRoot(document.getElementById('root')!).render(<TelegramApp webApp={window.Telegram?.WebApp} />)

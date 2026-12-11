import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { ApiError, apiRequest, attendanceQrToken, type AuthorizedRequest, type Coordinates, type Tokens } from '@attendance/shared'
import { Brand } from './App'
import { CredentialsForm } from './CredentialsForm'
import { Dashboard } from './Dashboard'
import { currentPosition } from './geolocation'
import { PreferencesProvider, SettingsButton, usePreferences } from './Preferences'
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
  showScanQrPopup(options: { text: string }, callback: (content: string) => boolean): void
  LocationManager?: LocationManager
}

declare global {
  interface Window { Telegram?: { WebApp?: TelegramWebApp } }
}

type AuthState = { kind: 'signed-out'; message?: string } | { kind: 'signed-in'; session: Tokens }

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

function Screen({ title, children, terminal = false }: { title: string; children: ReactNode; terminal?: boolean }) {
  return <div className="telegram-screen">
    <header className="telegram-screen-header"><Brand /><SettingsButton /></header>
    <main>
      <section className={`panel login-card check-in-card${terminal ? ' terminal-card' : ''}`}>
        <h1>{title}</h1>
        {children}
      </section>
    </main>
  </div>
}

function MiniApp({ webApp }: { webApp: TelegramWebApp }) {
  const { t } = usePreferences()
  const [auth, setAuth] = useState<AuthState>({ kind: 'signed-out' })
  const [scanError, setScanError] = useState('')
  const [token, setToken] = useState<string>()

  useEffect(() => { webApp.ready() }, [webApp])

  const accessToken = auth.kind === 'signed-in' ? auth.session.access_token : undefined
  const request = useCallback<AuthorizedRequest>(async (path, options) => {
    try {
      return await apiRequest('', path, { ...options, token: accessToken, credentials: 'omit' })
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 401) {
        setAuth(current => current.kind === 'signed-in' && current.session.access_token === accessToken
          ? { kind: 'signed-out', message: 'Срок входа истёк. Войдите снова.' } : current)
      }
      throw cause
    }
  }, [accessToken])

  async function signIn(login: string, password: string) {
    const session = await apiRequest<Tokens>('', '/auth/login', {
      method: 'POST', body: { login, password, remember: false }, credentials: 'omit',
    })
    setToken(undefined)
    setScanError('')
    setAuth({ kind: 'signed-in', session })
  }

  async function logout() {
    await apiRequest('', '/auth/logout', {
      method: 'POST', body: {}, token: accessToken, credentials: 'omit',
    })
    setAuth({ kind: 'signed-out' })
  }

  function scan() {
    setScanError('')
    try {
      if (!webApp.isVersionAtLeast('6.4')) throw new Error()
      webApp.showScanQrPopup({ text: t('Наведите камеру на QR-код занятия.') }, value => {
        const code = attendanceQrToken(value)
        if (code) setToken(code)
        else setScanError('Этот код не распознан. Отсканируйте QR-код занятия с экрана преподавателя.')
        return true
      })
    } catch {
      setScanError('Сканер недоступен. Откройте Mini App в актуальной версии Telegram на телефоне.')
    }
  }

  if (auth.kind === 'signed-out') return <Screen title={t('Вход в кабинет')} terminal>
    <p className="muted">{t('Используйте учётную запись Attendance.')}</p>
    <CredentialsForm initialMessage={auth.message} onEnter={signIn} />
  </Screen>

  const { user } = auth.session
  if (user.role === 'ROLE_TEACHER') {
    return <Dashboard user={user} request={request} onLogout={logout} telegram />
  }

  const locate: typeof currentPosition = maxAccuracy => telegramPosition(webApp, maxAccuracy)
  if (token) return <Screen title={t('Подтверждение присутствия')}>
    <QrConfirmation user={user} token={token} request={request} locate={locate}
      actionLabel={t('К расписанию')} onAction={() => setToken(undefined)} />
  </Screen>
  return <StudentDashboard user={user} request={request} locate={locate} onScan={scan}
    screenError={scanError} onLogout={logout} />
}

function TelegramApp({ webApp }: { webApp?: TelegramWebApp }) {
  const [telegramScheme, setTelegramScheme] = useState(webApp?.colorScheme)

  useEffect(() => {
    if (!webApp) return
    const updateScheme = () => setTelegramScheme(webApp.colorScheme)
    webApp.onEvent?.('themeChanged', updateScheme)
    return () => webApp.offEvent?.('themeChanged', updateScheme)
  }, [webApp])

  return webApp?.initData
    ? <PreferencesProvider telegram telegramScheme={telegramScheme}><MiniApp webApp={webApp} /></PreferencesProvider>
    : <PreferencesProvider><TelegramLaunch /></PreferencesProvider>
}

function TelegramLaunch() {
  const { t } = usePreferences()
  return <Screen title="Attendance">
    <p className="muted">{t('Откройте мини-приложение из личного чата с ботом Attendance.')}</p>
  </Screen>
}

createRoot(document.getElementById('root')!).render(<TelegramApp webApp={window.Telegram?.WebApp} />)

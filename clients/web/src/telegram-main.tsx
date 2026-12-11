import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { ApiError, apiRequest, attendanceQrToken, type AuthorizedRequest, type Coordinates, type Tokens } from '@attendance/shared'
import { Brand, ErrorNotice, messageOf } from './App'
import { CredentialsForm } from './CredentialsForm'
import { currentPosition } from './geolocation'
import { QrConfirmation } from './QrConfirmation'
import { StudentDashboard } from './StudentDashboard'
import './styles.css'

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
  isVersionAtLeast(version: string): boolean
  ready(): void
  close(): void
  showScanQrPopup(options: { text: string }, callback: (content: string) => boolean): void
  LocationManager?: LocationManager
}

declare global {
  interface Window { Telegram?: { WebApp?: TelegramWebApp } }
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

function Screen({ title, children, terminal = false }: { title: string; children: ReactNode; terminal?: boolean }) {
  return <div className="login-page">
    <header className="login-header"><Brand /></header>
    <main className="login-main">
      <section className={`panel login-card check-in-card${terminal ? ' terminal-card' : ''}`}>
        <h1>{title}</h1>
        {children}
      </section>
    </main>
  </div>
}

function MiniApp({ webApp }: { webApp: TelegramWebApp }) {
  const [session, setSession] = useState<Tokens | null>(null)
  const [linkRequired, setLinkRequired] = useState(false)
  const [error, setError] = useState('')
  const [scanError, setScanError] = useState('')
  const [token, setToken] = useState<string>()

  useEffect(() => {
    webApp.ready()
    let active = true
    void apiRequest<Tokens>('', '/auth/telegram', { method: 'POST', body: { init_data: webApp.initData } })
      .then(result => { if (active) setSession(result) })
      .catch(cause => {
        if (!active) return
        if (cause instanceof ApiError && cause.code === 'TELEGRAM_NOT_LINKED') setLinkRequired(true)
        else setError(messageOf(cause))
      })
    return () => { active = false }
  }, [webApp])

  const accessToken = session?.access_token
  const request = useCallback<AuthorizedRequest>(async (path, options) => {
    try {
      return await apiRequest('', path, { ...options, token: accessToken })
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 401) {
        setSession(null)
        setLinkRequired(false)
        setError('Срок входа истёк. Закройте Mini App и откройте его снова из бота.')
      }
      throw cause
    }
  }, [accessToken])

  async function link(login: string, password: string) {
    setSession(await apiRequest<Tokens>('', '/auth/telegram/link', {
      method: 'POST', body: { init_data: webApp.initData, login, password },
    }))
    setLinkRequired(false)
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

  if (!session) return <Screen title={linkRequired ? 'Привязка учётной записи' : 'Attendance в Telegram'} terminal={linkRequired}>
    {error ? <><ErrorNotice message={error} />
      <button className="button secondary" onClick={() => webApp.close()}>Закрыть Mini App</button></>
      : linkRequired ? <><p className="muted">Войдите под своей учётной записью студента Attendance.</p>
        <CredentialsForm onEnter={link} /></> : <p className="muted" role="status">Проверяем вход…</p>}
  </Screen>

  const locate: typeof currentPosition = maxAccuracy => telegramPosition(webApp, maxAccuracy)
  if (token) return <Screen title="Подтверждение присутствия">
    <QrConfirmation user={session.user} token={token} request={request} locate={locate}
      actionLabel="К расписанию" onAction={() => setToken(undefined)} />
  </Screen>
  return <StudentDashboard user={session.user} request={request} locate={locate} onScan={scan}
    themeControl={null} screenError={scanError}
    exitLabel="Закрыть Mini App" onLogout={async () => webApp.close()} />
}

const webApp = window.Telegram?.WebApp
createRoot(document.getElementById('root')!).render(webApp?.initData ? <MiniApp webApp={webApp} />
  : <Screen title="Attendance в Telegram"><p>Откройте Mini App из личного чата с ботом Attendance.</p></Screen>)

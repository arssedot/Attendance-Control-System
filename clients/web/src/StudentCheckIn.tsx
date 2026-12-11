import { useEffect, useState } from 'react'
import {
  ApiError, attendanceQrToken, type User,
} from '@attendance/shared'
import { Brand, ErrorNotice, messageOf } from './App'
import { authorized, login, logout, refresh } from './auth'
import { CredentialsForm } from './CredentialsForm'
import { SettingsButton, usePreferences } from './Preferences'
import { QrConfirmation } from './QrConfirmation'

export function StudentCheckIn() {
  const { t } = usePreferences()
  const [token] = useState(() => attendanceQrToken(new URLSearchParams(location.hash.slice(1)).get('code') ?? ''))
  const [user, setUser] = useState<User | null>(null)
  const [loading, setLoading] = useState(Boolean(token))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!token) return
    void refresh().then(result => {
      if (result.user.role === 'ROLE_STUDENT') setUser(result.user)
    }).catch(cause => {
      if (!(cause instanceof ApiError) || cause.status !== 401) setError(messageOf(cause))
    }).finally(() => setLoading(false))
    const expired = () => {
      setUser(null)
      setError('Срок входа истёк. Войдите снова.')
    }
    window.addEventListener('attendance:expired', expired)
    return () => window.removeEventListener('attendance:expired', expired)
  }, [token])

  async function enter(name: string, password: string) {
    const result = await login(name, password)
    if (result.user.role !== 'ROLE_STUDENT') throw new Error('Войдите под учётной записью студента.')
    setError('')
    setUser(result.user)
  }

  async function switchAccount() {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await logout()
      setUser(null)
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setBusy(false)
    }
  }

  return <div className="login-page">
    <header className="login-header"><Brand /><SettingsButton /></header>
    <main className="login-main">
      <section className={`panel login-card check-in-card${token && !user ? ' terminal-card' : ''}`}>
        <h1>{t('Подтверждение присутствия')}</h1>
        {!token ? <ErrorNotice message="Откройте QR-код занятия с экрана преподавателя." />
          : loading ? <p role="status" className="muted">{t('Подключаемся…')}</p>
            : !user ? <>
              <p className="muted">{t('Войдите под своей учётной записью студента.')}</p>
              <CredentialsForm initialMessage={error} onEnter={enter} />
            </> : <>
              <QrConfirmation user={user} token={token} request={authorized} actionLabel={t('Сменить аккаунт')}
                actionBusy={busy} onAction={() => void switchAccount()} />
              {error && <ErrorNotice message={error} />}
            </>}
      </section>
    </main>
  </div>
}

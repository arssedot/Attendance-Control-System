import { useEffect, useState } from 'react'
import { ApiError, type User } from '@attendance/shared'
import { login, logout, refresh } from './auth'
import { Dashboard } from './Dashboard'
import { StudentDashboard } from './StudentDashboard'
import { CredentialsForm } from './CredentialsForm'
import { SettingsButton, usePreferences } from './Preferences'

export function Brand() {
  return <div className="brand"><span className="brand-sign" aria-hidden="true">A</span>Attendance</div>
}

export function ErrorNotice({ message }: { message: string }) {
  const { t } = usePreferences()
  return <div className="error-notice" role="alert">{t(message)}</div>
}

export const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : 'Операция не выполнена. Повторите попытку.'

export default function App() {
  const { t } = usePreferences()
  const [user, setUser] = useState<User | null>(null)
  const [loading, setLoading] = useState(true)
  const [message, setMessage] = useState('')
  useEffect(() => {
    const expired = () => {
      setUser(null)
      setMessage('Срок входа истёк. Войдите снова.')
    }
    window.addEventListener('attendance:expired', expired)
    void refresh().then(tokens => setUser(tokens.user)).catch((error: unknown) => {
      if (!(error instanceof ApiError) || error.status !== 401) setMessage(messageOf(error))
    }).finally(() => setLoading(false))
    return () => window.removeEventListener('attendance:expired', expired)
  }, [])

  if (loading) return <main className="boot" aria-busy="true"><Brand /><p>{t('Подключение…')}</p></main>
  if (user) {
    const Cabinet = user.role === 'ROLE_TEACHER' ? Dashboard : StudentDashboard
    return <Cabinet key={user.id} user={user} onLogout={async () => {
      await logout()
      setUser(null)
    }} />
  }
  return <LoginPage initialMessage={message} onLogin={setUser} />
}

function LoginPage({ initialMessage, onLogin }: {
  initialMessage: string
  onLogin: (user: User) => void
}) {
  const { t } = usePreferences()
  return <div className="login-page">
    <header className="login-header"><Brand /><SettingsButton /></header>
    <main className="login-main">
      <section className="login-card terminal-card">
        <h1>{t('Вход в кабинет')}</h1>
        <p className="muted">{t('Используйте учётную запись Attendance.')}</p>
        <CredentialsForm initialMessage={initialMessage} onEnter={async (name, password) => {
          onLogin((await login(name, password)).user)
        }} />
      </section>
    </main>
  </div>
}

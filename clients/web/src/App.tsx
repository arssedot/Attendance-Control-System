import { useEffect, useState } from 'react'
import { ApiError, type User } from '@attendance/shared'
import { login, logout, refresh } from './auth'
import { Dashboard } from './Dashboard'
import { StudentDashboard } from './StudentDashboard'
import { CredentialsForm } from './CredentialsForm'

type Theme = 'system' | 'light' | 'dark'

export function Brand() {
  return <div className="brand">Attendance</div>
}

export function ErrorNotice({ message }: { message: string }) {
  return <div className="error-notice" role="alert">{message}</div>
}

export const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : 'Операция не выполнена. Повторите попытку.'

export default function App() {
  const [user, setUser] = useState<User | null>(null)
  const [loading, setLoading] = useState(true)
  const [message, setMessage] = useState('')
  const [theme, setTheme] = useState<Theme>(() => {
    const stored = localStorage.getItem('attendance-theme')
    return stored === 'light' || stored === 'dark' ? stored : 'system'
  })

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    localStorage.setItem('attendance-theme', theme)
  }, [theme])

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

  const themeControl = <label className="theme-control" title="Оформление">
    <select aria-label="Оформление" value={theme} onChange={event => setTheme(event.target.value as Theme)}>
      <option value="system">Системная</option>
      <option value="light">Светлая</option>
      <option value="dark">Тёмная</option>
    </select>
  </label>

  if (loading) return <main className="boot" aria-busy="true"><Brand /><p>Подключение…</p></main>
  if (user) {
    const Cabinet = user.role === 'ROLE_TEACHER' ? Dashboard : StudentDashboard
    return <Cabinet key={user.id} user={user} themeControl={themeControl} onLogout={async () => {
      await logout()
      setUser(null)
    }} />
  }
  return <LoginPage initialMessage={message} themeControl={themeControl} onLogin={setUser} />
}

function LoginPage({ initialMessage, themeControl, onLogin }: {
  initialMessage: string
  themeControl: React.ReactNode
  onLogin: (user: User) => void
}) {
  return <div className="login-page">
    <header className="login-header"><Brand />{themeControl}</header>
    <main className="login-main">
      <section className="login-card terminal-card">
        <h1>Вход в кабинет</h1>
        <p className="muted">Используйте учётную запись Attendance.</p>
        <CredentialsForm initialMessage={initialMessage} onEnter={async (name, password) => {
          onLogin((await login(name, password)).user)
        }} />
      </section>
    </main>
    <footer className="login-footer">Система учёта посещаемости</footer>
  </div>
}

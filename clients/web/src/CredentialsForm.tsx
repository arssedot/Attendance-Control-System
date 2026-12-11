import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { usePreferences } from './Preferences'

export function CredentialsForm({ initialMessage = '', onEnter }: {
  initialMessage?: string
  onEnter: (login: string, password: string) => Promise<void>
}) {
  const { t } = usePreferences()
  const [login, setLogin] = useState('')
  const [step, setStep] = useState<'login' | 'password'>('login')
  const [error, setError] = useState(initialMessage)
  const [busy, setBusy] = useState(false)
  const field = useRef<HTMLInputElement>(null)
  const fieldId = useId()

  useEffect(() => { field.current?.focus() }, [step])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    setError('')
    if (step === 'login') {
      if (!login.trim()) {
        setError('Введите логин.')
        return
      }
      setLogin(login.trim())
      setStep('password')
      return
    }

    const data = new FormData(event.currentTarget)
    setBusy(true)
    try {
      await onEnter(login, String(data.get('password')))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Не удалось войти. Повторите попытку.')
    } finally {
      setBusy(false)
    }
  }

  return <form className="credentials" onSubmit={submit}>
    {step === 'password' && <input type="text" name="login" autoComplete="username" value={login} readOnly hidden />}
    <div className="credential-step" key={step}>
      {step === 'login' ? <div className="field">
        <label htmlFor={fieldId}>{t('Логин')}</label>
        <span className="prompt-line"><span aria-hidden="true">&gt;</span>
          <input ref={field} id={fieldId} name="login" autoComplete="username" autoCapitalize="none" spellCheck={false}
            value={login} onChange={event => setLogin(event.target.value)} required maxLength={254} />
        </span>
      </div> : <>
        <p className="credential-account">{t('Логин')} <strong>{login}</strong></p>
        <div className="field">
          <label htmlFor={fieldId}>{t('Пароль')}</label>
          <span className="prompt-line"><span aria-hidden="true">&gt;</span>
            <input ref={field} id={fieldId} name="password" type="password" autoComplete="current-password"
              required maxLength={256} readOnly={busy} />
          </span>
        </div>
      </>}
    </div>
    {error && <div className="error-notice" role="alert">{t(error)}</div>}
    <div className="credential-actions">
      <button className="button primary" disabled={busy}>
        {step === 'login' ? t('Продолжить') : busy ? t('Входим…') : t('Войти')}
      </button>
      {step === 'password' && <button className="button secondary" type="button" disabled={busy} onClick={() => {
        setError('')
        setStep('login')
      }}>{t('Изменить логин')}</button>}
    </div>
  </form>
}

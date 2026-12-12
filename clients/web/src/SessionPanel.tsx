import { useEffect, useRef, useState, type FormEvent, type RefObject } from 'react'
import { type AuthorizedRequest, type Lesson, type Session, timeLabel } from '@attendance/shared'
import { ErrorNotice, messageOf } from './App'
import { usePreferences } from './Preferences'

function useRemaining(session: Session | null) {
  const [elapsed, setElapsed] = useState(0)
  useEffect(() => {
    setElapsed(0)
    if (session?.state !== 'ACTIVE') return
    const start = performance.now()
    const interval = window.setInterval(() => setElapsed(performance.now() - start), 250)
    return () => window.clearInterval(interval)
  }, [session])
  if (session?.state !== 'ACTIVE') return 0
  return Math.max(0, Math.ceil((Date.parse(session.expires_at) - Date.parse(session.server_time) - elapsed) / 1000))
}

function countdown(seconds: number) {
  return `${Math.floor(seconds / 60).toString().padStart(2, '0')}:${(seconds % 60).toString().padStart(2, '0')}`
}

export function SessionPanel({ lesson, request, onUpdate, panelRef }: {
  lesson: Lesson; request: AuthorizedRequest; onUpdate: (session: Session) => void; panelRef: RefObject<HTMLElement | null>
}) {
  const { t } = usePreferences()
  const [session, setSession] = useState<Session | null>(null)
  const [ttl, setTtl] = useState(10)
  const [late, setLate] = useState(5)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const [confirmClose, setConfirmClose] = useState(false)
  const [copyMessage, setCopyMessage] = useState('')
  const projector = useRef<HTMLDialogElement>(null)
  const remaining = useRemaining(session)
  const sessionId = lesson.session_id
  const start = lesson.starts_at
  const image = remaining > 0 ? session?.qr_image : null
  const link = image ? session?.check_in_url : null
  const localLink = link && ['localhost', '127.0.0.1', '[::1]'].includes(new URL(link).hostname)

  useEffect(() => {
    if (!sessionId) return
    let ignore = false
    setBusy(true)
    setError('')
    void request<Session>(`/sessions/${sessionId}`).then(data => {
      if (ignore) return
      setSession(data)
      setLate(Math.round((Date.parse(data.late_at) - Date.parse(start)) / 60_000))
    }).catch(cause => { if (!ignore) setError(messageOf(cause)) })
      .finally(() => { if (!ignore) setBusy(false) })
    return () => { ignore = true }
  }, [sessionId, start, retry, request])

  useEffect(() => {
    if (!image && projector.current?.open) projector.current.close()
  }, [image])

  async function save(close = false) {
    setBusy(true)
    setError('')
    setCopyMessage('')
    const payload = { ttl_minutes: ttl, late_after_minutes: late }
    try {
      const data = session
        ? await request<Session>(`/sessions/${session.id}`, {
          method: 'PATCH', body: close ? { close: true } : { ...payload, renew: true },
        })
        : await request<Session>('/sessions', {
          method: 'POST', body: { ...payload, schedule_id: lesson.id, open_now: true },
        })
      setSession(data)
      onUpdate(data)
      setConfirmClose(false)
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setBusy(false)
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    void save()
  }

  const mayUpdate = (!sessionId && lesson.group_id && lesson.geozone_configured) || session !== null
  return <section className="panel session-panel" aria-busy={busy} aria-label={t('QR-код и регистрация')}
    tabIndex={-1} ref={panelRef}>
    <div className="panel-heading">
      <div><h2>{t('QR-код и регистрация')}</h2><p>{t(lesson.subject, lesson.subject_en)} · {t(lesson.group_name)}</p></div>
      {image && <span className="badge positive end">{t('Открыта')}</span>}
    </div>
    {error && <ErrorNotice message={error} />}
    {sessionId && !session && error && <button className="button secondary more" disabled={busy}
      onClick={() => setRetry(value => value + 1)}>{t('Повторить загрузку')}</button>}
    {image && <div className="qr-area">
      <div className="qr-frame"><img alt={t('QR-код для отметки на занятии')} src={image} width="212" height="212" /></div>
      <div className="qr-caption">
        <span className="timer">{countdown(remaining)}</span>
        <button className="button secondary" onClick={() => projector.current?.showModal()}>{t('На экран')}</button>
      </div>
      {link && <details className="qr-test">
        <summary>{t('Как проверить QR-код')}</summary>
        <p>{localLink
          ? t('Этот QR ведёт на localhost. На компьютере откройте ссылку в приватном окне. Для телефона выпустите QR с доступным телефону HTTPS-адресом Attendance в той же сети.')
          : t('Отсканируйте код камерой телефона или откройте ссылку в приватном окне браузера.')}</p>
        <p>{t('Войдите как студент этой группы и проверьте название пары. Для пробной отметки разрешите геолокацию в корпусе. Подтверждение появится в журнале занятия.')}</p>
        <label className="field">{t('Ссылка для студента')}<input value={link} readOnly onFocus={event => event.currentTarget.select()} /></label>
        <button className="button secondary" onClick={async () => {
          try {
            await navigator.clipboard.writeText(link)
            setCopyMessage('Ссылка скопирована.')
          } catch {
            setCopyMessage('Выделите ссылку в поле и скопируйте вручную.')
          }
        }}>{t('Скопировать ссылку')}</button>
      {copyMessage && <p role="status">{t(copyMessage)}</p>}
      </details>}
    </div>}
    {!sessionId && <div className="session-preview"><p>{!lesson.group_id
      ? t('Подключите учебную группу, чтобы открыть регистрацию.')
      : lesson.geozone_configured
      ? t('Укажите, сколько минут действует QR, и нажмите «Открыть регистрацию».')
      : t('Для корпуса занятия ещё не настроена геозона. Регистрация недоступна.')}</p></div>}
    {session && !image && <div className="session-preview">
      <p>{session.state === 'CLOSED' ? t('Регистрация завершена.') : t('Срок регистрации истёк.')}</p>
    </div>}
    {mayUpdate && <form className="session-form" onSubmit={submit}>
      <div className="form-grid">
        <label className="field">{t('Регистрация, мин.')}
          <input type="number" value={ttl} min={1} max={120} required disabled={busy}
            onChange={event => setTtl(event.target.valueAsNumber)} />
        </label>
        <label className="field">{t('Опоздание после, мин.')}
          <input type="number" value={late} min={0} max={30} required disabled={busy}
            onChange={event => setLate(event.target.valueAsNumber)} />
        </label>
      </div>
      <button className="button primary" disabled={busy}>{session ? t('Выпустить новый QR-код') : t('Открыть регистрацию')}</button>
      {image && !confirmClose && <button className="button danger" type="button" disabled={busy}
        onClick={() => setConfirmClose(true)}>{t('Завершить регистрацию')}</button>}
      {session && confirmClose && <div className="confirm" role="group" aria-label={t('Подтверждение завершения')}>
        <p>{t('После завершения студенты больше не смогут отметиться.')}</p>
        <button className="button danger" type="button" disabled={busy} onClick={() => void save(true)}>{t('Подтвердить завершение')}</button>
        <button className="button secondary" type="button" onClick={() => setConfirmClose(false)}>{t('Отмена')}</button>
      </div>}
    </form>}
    <dialog className="projector" ref={projector} aria-label={t('QR-код на проекторе')}>
      <button className="button secondary projector-close" onClick={() => projector.current?.close()}>{t('Закрыть показ')}</button>
      <h2>{t(lesson.subject, lesson.subject_en)}</h2>
      <p>{t('Группа')} {t(lesson.group_name)} · {t('до')} {session ? timeLabel(session.expires_at) : ''}</p>
      {image && <img alt={t('QR-код занятия для проектора')} src={image} />}
      <div className="timer">{countdown(remaining)}</div>
    </dialog>
  </section>
}

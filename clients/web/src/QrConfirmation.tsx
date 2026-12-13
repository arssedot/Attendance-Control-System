import { useEffect, useRef, useState } from 'react'
import { timeLabel, type AuthorizedRequest, type Mark, type QrPreview, type User } from '@attendance/shared'
import { ErrorNotice, messageOf } from './App'
import { CheckInResult } from './CheckInResult'
import { currentPosition } from './geolocation'
import { usePreferences } from './Preferences'

export function QrConfirmation({ user, token, request, locate = currentPosition, actionLabel, onAction, actionBusy = false,
  onBusyChange,
}: {
  user: User
  token: string
  request: AuthorizedRequest
  locate?: typeof currentPosition
  actionLabel?: string
  onAction?: () => void
  actionBusy?: boolean
  onBusyChange?: (busy: boolean) => void
}) {
  const { t } = usePreferences()
  const [preview, setPreview] = useState<QrPreview | null>(null)
  const [mark, setMark] = useState<Mark | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const submitting = useRef(false)

  useEffect(() => {
    let active = true
    setError('')
    void request<QrPreview>('/attendance/qr/preview', { method: 'POST', body: { token } }).then(data => {
      if (active) {
        setPreview(data)
        setMark(data.mark)
      }
    }).catch(cause => { if (active) setError(messageOf(cause)) })
    return () => { active = false }
  }, [request, token, retry])

  async function confirm() {
    if (!preview || submitting.current) return
    submitting.current = true
    setBusy(true)
    onBusyChange?.(true)
    setError('')
    try {
      const point = await locate(preview.max_accuracy_m)
      setMark(await request<Mark>('/attendance/qr', { method: 'POST', body: { token, ...point } }))
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      submitting.current = false
      setBusy(false)
      onBusyChange?.(false)
    }
  }

  return <>
    <div className="check-in-identity"><strong>{user.display_name}</strong>
      {onAction && <button className="location-link" disabled={busy || actionBusy} onClick={onAction}>{actionLabel}</button>}
    </div>
    {preview && <div className="check-in-lesson">
      <h2>{t(preview.subject, preview.subject_en)}</h2>
      <span>{timeLabel(preview.starts_at)} · {t(preview.building_name, preview.building_name_en)}
        {preview.room === '—' ? '' : ` · ${t('ауд.')} ${t(preview.room, preview.room_en)}`}</span>
    </div>}
    {mark ? <CheckInResult mark={mark} />
      : preview ? <>
        <p className="muted">{t('Для подтверждения разрешите геолокацию. Сервер проверит, что телефон находится в геозоне корпуса.')}</p>
        <button className="button primary" disabled={busy || actionBusy} onClick={() => void confirm()}>
          {busy ? t('Уточняем геопозицию…') : t('Подтвердить присутствие')}
        </button>
      </> : error ? <button className="button secondary" onClick={() => setRetry(value => value + 1)}>{t('Повторить загрузку')}</button>
        : <p role="status" className="muted">{t('Проверяем занятие…')}</p>}
    {error && <ErrorNotice message={error} />}
  </>
}

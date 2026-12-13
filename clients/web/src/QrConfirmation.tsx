import { useEffect, useState } from 'react'
import { timeLabel, type AuthorizedRequest, type Mark, type QrPreview, type User } from '@attendance/shared'
import { ErrorNotice, messageOf } from './App'
import { CheckInResult } from './CheckInResult'
import { usePreferences } from './Preferences'

export function QrConfirmation({ user, token, request, actionLabel, onAction, actionBusy = false,
  onBusyChange,
}: {
  user: User
  token: string
  request: AuthorizedRequest
  actionLabel?: string
  onAction?: () => void
  actionBusy?: boolean
  onBusyChange?: (busy: boolean) => void
}) {
  const { t } = usePreferences()
  const [preview, setPreview] = useState<QrPreview | null>(null)
  const [mark, setMark] = useState<Mark | null>(null)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    let active = true
    setBusy(true)
    onBusyChange?.(true)
    setError('')
    void request<QrPreview>('/attendance/qr/preview', { method: 'POST', body: { token } }).then(async data => {
      if (!active) return
      setPreview(data)
      const saved = data.mark ?? await request<Mark>('/attendance/qr', { method: 'POST', body: { token } })
      if (active) setMark(saved)
    }).catch(cause => { if (active) setError(messageOf(cause)) }).finally(() => {
      if (active) {
        setBusy(false)
        onBusyChange?.(false)
      }
    })
    return () => { active = false }
  }, [request, token, retry, onBusyChange])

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
      : error ? <button className="button secondary" disabled={actionBusy}
        onClick={() => setRetry(value => value + 1)}>{t('Повторить отметку')}</button>
        : <p role="status" className="muted">{t('Подтверждаем присутствие…')}</p>}
    {error && <ErrorNotice message={error} />}
  </>
}

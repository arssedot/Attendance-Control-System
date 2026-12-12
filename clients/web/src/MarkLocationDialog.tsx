import { useEffect, useId, useRef, useState } from 'react'
import type { AuthorizedRequest, MarkLocation, RosterMark } from '@attendance/shared'
import { ErrorNotice, messageOf } from './App'
import { usePreferences } from './Preferences'

export function MarkLocationDialog({ row, request, onClose }: { row: RosterMark; request: AuthorizedRequest; onClose: () => void }) {
  const { t, locale } = usePreferences()
  const coordinate = new Intl.NumberFormat(locale, { maximumFractionDigits: 6, useGrouping: false })
  const accuracy = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 })
  const dialog = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const [point, setPoint] = useState<MarkLocation | null>(null)
  const [error, setError] = useState('')
  const path = `/sessions/${row.session_id}/attendance/${row.student_id}/location`

  useEffect(() => {
    let mounted = true
    dialog.current?.showModal()
    void request<MarkLocation>(path).then(value => {
      if (mounted) setPoint(value)
    }).catch(cause => {
      if (mounted) setError(messageOf(cause))
    })
    return () => { mounted = false }
  }, [path, request])

  return <dialog className="point-dialog" ref={dialog} onClose={onClose} aria-labelledby={titleId}>
    <div className="panel-heading">
      <div><h2 id={titleId}>{t('Точка отметки')}</h2><p>{row.student_name}</p></div>
      <button className="button secondary end" aria-label={t('Закрыть точку отметки')}
        onClick={() => dialog.current?.close()}>{t('Закрыть')}</button>
    </div>
    {error ? <ErrorNotice message={error} /> : point ? <dl className="point-details">
      <div><dt>{t('Широта')}</dt><dd>{coordinate.format(point.latitude)}°</dd></div>
      <div><dt>{t('Долгота')}</dt><dd>{coordinate.format(point.longitude)}°</dd></div>
      <div><dt>{t('Погрешность')}</dt><dd>{accuracy.format(point.horizontal_accuracy)} {t('м')}</dd></div>
      <div><dt>{t('Учебный корпус')}</dt><dd>{t(point.building_name, point.building_name_en)}</dd></div>
    </dl> : <p role="status" className="empty-inline">{t('Загружаем координаты…')}</p>}
  </dialog>
}

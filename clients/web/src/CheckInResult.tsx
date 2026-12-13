import { statusLabel, timeLabel, type Mark } from '@attendance/shared'
import { usePreferences } from './Preferences'

export function CheckInResult({ mark }: { mark: Mark }) {
  const { t } = usePreferences()
  return <p className="check-in-result" role="status">
    {t('Отметка сохранена в')} {timeLabel(mark.created_at)} · {t(statusLabel(mark.status))}
  </p>
}

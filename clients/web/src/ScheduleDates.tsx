import { moscowCalendarDay, moscowDate, scheduleWeek, shiftMoscowDate } from '@attendance/shared'
import { usePreferences } from './Preferences'

export const lessonDay = (value: string, locale: string) => new Intl.DateTimeFormat(locale, {
  weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Europe/Moscow',
}).format(new Date(value))

export function schedulePath(day: string, weekly: boolean) {
  return `/schedule?date=${weekly ? scheduleWeek(day) : day}&days=${weekly ? 7 : 1}`
}

export function scheduleDateLabel(day: string, weekly: boolean, locale: string) {
  if (!weekly) return new Intl.DateTimeFormat(locale, {
    day: 'numeric', month: 'long', weekday: 'long', timeZone: 'Europe/Moscow',
  }).format(moscowCalendarDay(day))
  const start = scheduleWeek(day)
  return new Intl.DateTimeFormat(locale, {
    day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Moscow',
  }).formatRange(moscowCalendarDay(start), moscowCalendarDay(shiftMoscowDate(start, 6)))
}

export function ScheduleDates({ day, weekly, disabled, onDay, onWeekly }: {
  day: string
  weekly: boolean
  disabled?: boolean
  onDay: (day: string) => void
  onWeekly: (weekly: boolean) => void
}) {
  const { t, language, locale } = usePreferences()
  const dateLabel = new Intl.DateTimeFormat(locale, {
    day: '2-digit', month: language === 'en' ? 'short' : '2-digit', year: 'numeric', timeZone: 'Europe/Moscow',
  }).format(moscowCalendarDay(day))
  return <div className="date-controls">
    <div className="date-stepper" role="group" aria-label={t('Выбор даты')}>
      <button className="icon-button outline" onClick={() => onDay(shiftMoscowDate(day, weekly ? -7 : -1))}
        disabled={disabled} aria-label={weekly ? t('Предыдущая неделя') : t('Предыдущий день')}>‹</button>
      <div className="schedule-date">
        <input type="date" lang={locale} aria-label={t('Дата занятий')} value={day} disabled={disabled}
          min="1970-01-01" max="9998-12-31"
          onChange={event => { if (event.target.value && event.target.validity.valid) onDay(event.target.value) }} />
        <time dateTime={day} aria-hidden="true">{dateLabel}</time>
      </div>
      <button className="icon-button outline" onClick={() => onDay(shiftMoscowDate(day, weekly ? 7 : 1))}
        disabled={disabled} aria-label={weekly ? t('Следующая неделя') : t('Следующий день')}>›</button>
    </div>
    <div className="select-control">
      <select aria-label={t('Период расписания')} value={weekly ? 'week' : 'day'}
        disabled={disabled} onChange={event => onWeekly(event.target.value === 'week')}>
        <option value="week">{t('Неделя')}</option><option value="day">{t('День')}</option>
      </select>
    </div>
    <button className="button secondary" onClick={() => onDay(moscowDate())} disabled={disabled || day === moscowDate()}>{t('Сегодня')}</button>
  </div>
}

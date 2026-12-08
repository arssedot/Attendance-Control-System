import { ChevronLeft, ChevronRight } from 'lucide-react'
import { moscowDate } from '@attendance/shared'

export const currentDay = (day: string) => new Date(`${day}T12:00:00Z`)
const formatDay = new Intl.DateTimeFormat('ru-RU', {
  day: 'numeric', month: 'long', weekday: 'long', timeZone: 'Europe/Moscow',
})
const formatWeek = new Intl.DateTimeFormat('ru-RU', {
  day: 'numeric', month: 'long', timeZone: 'Europe/Moscow',
})
export const lessonDay = new Intl.DateTimeFormat('ru-RU', {
  weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Europe/Moscow',
})

function shift(day: string, delta: number) {
  const next = currentDay(day)
  next.setUTCDate(next.getUTCDate() + delta)
  return moscowDate(next)
}

export function rangeStart(day: string, weekly: boolean) {
  return weekly ? shift(day, -((currentDay(day).getUTCDay() + 6) % 7)) : day
}

export function schedulePath(day: string, weekly: boolean) {
  return `/schedule?date=${rangeStart(day, weekly)}&days=${weekly ? 7 : 1}`
}

export function scheduleDateLabel(day: string, weekly: boolean) {
  if (!weekly) return formatDay.format(currentDay(day))
  const start = rangeStart(day, true)
  return formatWeek.formatRange(currentDay(start), currentDay(shift(start, 6)))
}

export function ScheduleDates({ day, weekly, disabled, onDay, onWeekly }: {
  day: string
  weekly: boolean
  disabled?: boolean
  onDay: (day: string) => void
  onWeekly: (weekly: boolean) => void
}) {
  return <div className="date-controls">
    <select aria-label="Период расписания" value={weekly ? 'week' : 'day'}
      disabled={disabled} onChange={event => onWeekly(event.target.value === 'week')}>
      <option value="week">Неделя</option><option value="day">День</option>
    </select>
    <button className="icon-button outline" onClick={() => onDay(shift(day, weekly ? -7 : -1))}
      disabled={disabled} aria-label={weekly ? 'Предыдущая неделя' : 'Предыдущий день'}><ChevronLeft size={18} /></button>
    <input type="date" aria-label="Дата занятий" value={day} disabled={disabled} min="1970-01-01" max="9998-12-31"
      onChange={event => { if (event.target.value && event.target.validity.valid) onDay(event.target.value) }} />
    <button className="icon-button outline" onClick={() => onDay(shift(day, weekly ? 7 : 1))}
      disabled={disabled} aria-label={weekly ? 'Следующая неделя' : 'Следующий день'}><ChevronRight size={18} /></button>
    <button className="button secondary" onClick={() => onDay(moscowDate())} disabled={disabled || day === moscowDate()}>Сегодня</button>
  </div>
}

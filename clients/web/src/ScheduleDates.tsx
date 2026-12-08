import { ChevronLeft, ChevronRight } from 'lucide-react'
import { moscowCalendarDay, moscowDate, scheduleWeek, shiftMoscowDate } from '@attendance/shared'

const formatDay = new Intl.DateTimeFormat('ru-RU', {
  day: 'numeric', month: 'long', weekday: 'long', timeZone: 'Europe/Moscow',
})
const formatWeek = new Intl.DateTimeFormat('ru-RU', {
  day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Moscow',
})
export const lessonDay = new Intl.DateTimeFormat('ru-RU', {
  weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Europe/Moscow',
})

export function schedulePath(day: string, weekly: boolean) {
  return `/schedule?date=${weekly ? scheduleWeek(day) : day}&days=${weekly ? 7 : 1}`
}

export function scheduleDateLabel(day: string, weekly: boolean) {
  if (!weekly) return formatDay.format(moscowCalendarDay(day))
  const start = scheduleWeek(day)
  return formatWeek.formatRange(moscowCalendarDay(start), moscowCalendarDay(shiftMoscowDate(start, 6)))
}

export function ScheduleDates({ day, weekly, disabled, onDay, onWeekly }: {
  day: string
  weekly: boolean
  disabled?: boolean
  onDay: (day: string) => void
  onWeekly: (weekly: boolean) => void
}) {
  return <div className="date-controls">
    <div className="date-stepper" role="group" aria-label="Выбор даты">
      <button className="icon-button outline" onClick={() => onDay(shiftMoscowDate(day, weekly ? -7 : -1))}
        disabled={disabled} aria-label={weekly ? 'Предыдущая неделя' : 'Предыдущий день'}><ChevronLeft size={18} /></button>
      <input type="date" aria-label="Дата занятий" value={day} disabled={disabled} min="1970-01-01" max="9998-12-31"
        onChange={event => { if (event.target.value && event.target.validity.valid) onDay(event.target.value) }} />
      <button className="icon-button outline" onClick={() => onDay(shiftMoscowDate(day, weekly ? 7 : 1))}
        disabled={disabled} aria-label={weekly ? 'Следующая неделя' : 'Следующий день'}><ChevronRight size={18} /></button>
    </div>
    <select aria-label="Период расписания" value={weekly ? 'week' : 'day'}
      disabled={disabled} onChange={event => onWeekly(event.target.value === 'week')}>
      <option value="week">Неделя</option><option value="day">День</option>
    </select>
    <button className="button secondary" onClick={() => onDay(moscowDate())} disabled={disabled || day === moscowDate()}>Сегодня</button>
  </div>
}

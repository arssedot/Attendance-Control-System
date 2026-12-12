import type { ReactNode } from 'react'
import { lessonsByDay, moscowDate, type Lesson } from '@attendance/shared'
import { usePreferences } from './Preferences'
import { scheduleDateLabel } from './ScheduleDates'

export function ScheduleDays({ lessons, weekly, renderLesson }: {
  lessons: Lesson[]
  weekly: boolean
  renderLesson: (lesson: Lesson) => ReactNode
}) {
  const { locale } = usePreferences()
  if (!weekly) return <ul className="lesson-list">{lessons.map(renderLesson)}</ul>
  const today = moscowDate()
  return <div className="schedule-days">{lessonsByDay(lessons).map(([date, rows]) =>
    <section className="schedule-day" key={date}>
      <h3 className="schedule-day-heading"><time dateTime={date} aria-current={date === today ? 'date' : undefined}>
        {scheduleDateLabel(date, false, locale)}
      </time></h3>
      <ul className="lesson-list">{rows.map(renderLesson)}</ul>
    </section>)}</div>
}

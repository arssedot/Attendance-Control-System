import { useEffect, useState, type ReactNode } from 'react'
import { CalendarDays, ClipboardList, LogOut, MapPin, RefreshCw } from 'lucide-react'
import {
  type HistoryMark, type Lesson, type Mark, type User, methodLabel, moscowDate, readPage, readSchedule, statusLabel, timeLabel,
} from '@attendance/shared'
import { Brand, ErrorNotice, messageOf } from './App'
import { authorized } from './auth'
import { currentPosition } from './geolocation'
import { lessonDay, ScheduleDates, scheduleDateLabel, schedulePath } from './ScheduleDates'

export function StudentDashboard({ user, themeControl, onLogout }: {
  user: User
  themeControl: ReactNode
  onLogout: () => Promise<void>
}) {
  const [day, setDay] = useState(moscowDate)
  const [weekly, setWeekly] = useState(true)
  const [tab, setTab] = useState<'schedule' | 'history'>('schedule')
  const [lessons, setLessons] = useState<Lesson[]>([])
  const [marks, setMarks] = useState<HistoryMark[]>([])
  const [pending, setPending] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [hasMore, setHasMore] = useState(false)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const [notice, setNotice] = useState('')
  const [sourceMessage, setSourceMessage] = useState('')
  const path = tab === 'schedule' ? schedulePath(day, weekly) : '/student/attendance'

  useEffect(() => {
    let active = true
    setLoaded(false)
    setError('')
    setNotice('')
    setSourceMessage('')
    const request = tab === 'schedule'
      ? readSchedule(authorized, path, () => active, setSourceMessage).then(rows => {
        if (active) { setLessons(rows); setHasMore(rows.length === 50) }
      })
      : readPage<HistoryMark>(authorized, path).then(rows => {
        if (active) { setMarks(rows); setHasMore(rows.length === 50) }
      })
    void request.catch(cause => {
      if (active) {
        setError(messageOf(cause))
        setLessons([])
        setMarks([])
        setHasMore(false)
      }
    }).finally(() => { if (active) setLoaded(true) })
    return () => { active = false }
  }, [path, tab, revision])

  async function run(action: () => Promise<void>) {
    setPending(true)
    setError('')
    setNotice('')
    try { await action() } catch (cause) { setError(messageOf(cause)) } finally { setPending(false) }
  }

  async function loadMore() {
    if (tab === 'schedule') {
      const rows = await readPage<Lesson>(authorized, path, lessons.length)
      setLessons(current => [...current, ...rows])
      setHasMore(rows.length === 50)
    } else {
      const rows = await readPage<HistoryMark>(authorized, path, marks.length)
      setMarks(current => [...current, ...rows])
      setHasMore(rows.length === 50)
    }
  }

  async function register(lesson: Lesson) {
    const point = await currentPosition()
    const mark = await authorized<Mark>('/attendance/geo', {
      method: 'POST', body: { schedule_id: lesson.id, ...point },
    })
    setLessons(rows => rows.map(item => item.id === lesson.id ? { ...item, marked: true } : item))
    setNotice(`Отметка сохранена в ${timeLabel(mark.created_at)} · ${statusLabel(mark.status)}`)
  }

  return <div className="app-shell">
    <aside className="sidebar">
      <Brand />
      <nav aria-label="Кабинет студента">
        <button className={tab === 'schedule' ? 'nav-item active' : 'nav-item'} disabled={pending}
          aria-current={tab === 'schedule' ? 'page' : undefined}
          onClick={() => setTab('schedule')}><CalendarDays size={19} />Расписание</button>
        <button className={tab === 'history' ? 'nav-item active' : 'nav-item'} disabled={pending}
          aria-current={tab === 'history' ? 'page' : undefined}
          onClick={() => setTab('history')}><ClipboardList size={19} />История</button>
      </nav>
      <div className="sidebar-footer">
        <button className="nav-item" disabled={pending} onClick={() => void run(onLogout)}><LogOut size={19} />Выйти</button>
      </div>
    </aside>
    <div className="workspace">
      <header className="topbar"><span className="topbar-label">Кабинет студента</span>
        <div className="topbar-actions">{themeControl}<strong>{user.display_name}</strong></div>
      </header>
      <main className="content">
        <div className="page-heading">
          <div><h1>{tab === 'schedule' ? 'Расписание' : 'История посещаемости'}</h1>
            <p>{tab === 'schedule' ? 'Время занятий указано по Москве.' : 'Ваши сохранённые отметки.'}</p>
          </div>
          {tab === 'schedule' && <ScheduleDates day={day} weekly={weekly} disabled={pending}
            onDay={setDay} onWeekly={setWeekly} />}
        </div>
        {error && <ErrorNotice message={error} />}
        {notice && <p className="check-in-result" role="status">{notice}</p>}
        <section className="panel" aria-busy={!loaded || pending}>
          <div className="panel-heading">
            <div className="heading-icon">{tab === 'schedule' ? <CalendarDays size={20} /> : <ClipboardList size={20} />}</div>
            {tab === 'schedule' ? <div><h2>Занятия</h2><p>{scheduleDateLabel(day, weekly)}
              {lessons.some(item => item.source === 'UNN') && <> · <a href="https://rasp.unn.ru/" target="_blank" rel="noreferrer">ННГУ</a></>}
            </p></div> : <h2>Отметки</h2>}
            <button className="icon-button outline end" aria-label="Обновить" disabled={!loaded || pending}
              onClick={() => setRevision(value => value + 1)}><RefreshCw size={17} /></button>
          </div>
          {sourceMessage && <p className="empty-inline" role="status">{sourceMessage}</p>}
          {!loaded ? <p className="empty-inline" role="status">Загружаем…</p>
            : tab === 'schedule' ? (lessons.length ? <ul className="lesson-list">
              {lessons.map(lesson => <li className="lesson student-lesson" key={lesson.id}>
                <div className="lesson-time">
                  {weekly && <span>{lessonDay.format(new Date(lesson.starts_at))}</span>}
                  <strong>{timeLabel(lesson.starts_at)}</strong><span>{timeLabel(lesson.ends_at)}</span>
                </div>
                <div className="lesson-body">
                  <strong>{lesson.subject}</strong>
                  <span className="lesson-meta">{lesson.teacher_name} · {lesson.group_name}</span>
                  <span className="lesson-meta"><MapPin size={14} />{lesson.building_name}
                    {lesson.room === '—' ? '' : `, ауд. ${lesson.room}`}</span>
                </div>
                {lesson.marked ? <span className="badge positive">Отметка сохранена</span>
                  : lesson.session_state === 'ACTIVE' && <button className="button secondary" disabled={pending}
                    onClick={() => void run(() => register(lesson))}>Отметиться по геолокации</button>}
              </li>)}
            </ul> : !sourceMessage && <p className="empty-inline">На выбранный период занятий нет.</p>)
              : (marks.length ? <ul className="lesson-list">
                {marks.map(mark => <li className="lesson student-lesson" key={mark.session_id}>
                  <div className="lesson-time">
                    <span>{lessonDay.format(new Date(mark.created_at))}</span><strong>{timeLabel(mark.created_at)}</strong>
                  </div>
                  <div className="lesson-body"><strong>{mark.subject}</strong><span className="lesson-meta">{methodLabel(mark.method)}</span></div>
                  <span className="badge">{statusLabel(mark.status)}</span>
                </li>)}
              </ul> : <p className="empty-inline">Отметок пока нет.</p>)}
          {loaded && hasMore && <button className="button secondary more" disabled={pending}
            onClick={() => void run(loadMore)}>Показать ещё</button>}
        </section>
      </main>
    </div>
  </div>
}

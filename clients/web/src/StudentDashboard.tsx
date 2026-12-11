import { useEffect, useState, type ReactNode } from 'react'
import {
  type AuthorizedRequest, type HistoryMark, type Lesson, type Mark, type User,
  methodLabel, moscowDate, readPage, readSchedule, statusLabel, timeLabel,
} from '@attendance/shared'
import { Brand, ErrorNotice, messageOf } from './App'
import { authorized } from './auth'
import { currentPosition } from './geolocation'
import { lessonDay, ScheduleDates, scheduleDateLabel, schedulePath } from './ScheduleDates'
import { ScheduleDays } from './ScheduleDays'

export function StudentDashboard({
  user, themeControl, onLogout, request = authorized, locate = currentPosition, onScan, screenError,
}: {
  user: User
  themeControl: ReactNode
  onLogout: () => Promise<void>
  request?: AuthorizedRequest
  locate?: typeof currentPosition
  onScan?: () => void
  screenError?: string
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
    const loading = tab === 'schedule'
      ? readSchedule(request, path, () => active, setSourceMessage).then(rows => {
        if (active) { setLessons(rows); setHasMore(rows.length === 50) }
      })
      : readPage<HistoryMark>(request, path).then(rows => {
        if (active) { setMarks(rows); setHasMore(rows.length === 50) }
      })
    void loading.catch(cause => {
      if (active) {
        setError(messageOf(cause))
        setLessons([])
        setMarks([])
        setHasMore(false)
      }
    }).finally(() => { if (active) setLoaded(true) })
    return () => { active = false }
  }, [request, path, tab, revision])

  async function run(action: () => Promise<void>) {
    setPending(true)
    setError('')
    setNotice('')
    try { await action() } catch (cause) { setError(messageOf(cause)) } finally { setPending(false) }
  }

  async function loadMore() {
    if (tab === 'schedule') {
      const rows = await readPage<Lesson>(request, path, lessons.length)
      setLessons(current => [...current, ...rows])
      setHasMore(rows.length === 50)
    } else {
      const rows = await readPage<HistoryMark>(request, path, marks.length)
      setMarks(current => [...current, ...rows])
      setHasMore(rows.length === 50)
    }
  }

  async function register(lesson: Lesson) {
    const point = await locate(lesson.max_accuracy_m)
    const mark = await request<Mark>('/attendance/geo', {
      method: 'POST', body: { schedule_id: lesson.id, ...point },
    })
    setLessons(rows => rows.map(item => item.id === lesson.id ? { ...item, marked: true } : item))
    setNotice(`Отметка сохранена в ${timeLabel(mark.created_at)} · ${statusLabel(mark.status)}`)
  }

  const navigation = <nav aria-label="Кабинет студента">
    <button className={tab === 'schedule' ? 'nav-item active' : 'nav-item'} disabled={pending}
      aria-current={tab === 'schedule' ? 'page' : undefined}
      onClick={() => setTab('schedule')}>Расписание</button>
    <button className={tab === 'history' ? 'nav-item active' : 'nav-item'} disabled={pending}
      aria-current={tab === 'history' ? 'page' : undefined}
      onClick={() => setTab('history')}>История</button>
  </nav>
  const exit = <button className="nav-item" disabled={pending} onClick={() => void run(onLogout)}>Выйти</button>
  const dates = tab === 'schedule' && <ScheduleDates day={day} weekly={weekly} disabled={pending}
    onDay={setDay} onWeekly={setWeekly} />

  return <div className={onScan ? 'telegram-dashboard' : 'app-shell'}>
    {onScan ? <header className="telegram-dashboard-header">
      <strong className="telegram-account">{user.display_name}</strong>
      {exit}
      {navigation}
      {themeControl}
    </header> : <aside className="sidebar">
      <Brand />
      {navigation}
      <div className="sidebar-footer">{exit}</div>
    </aside>}
    <div className="workspace">
      {!onScan && <header className="topbar"><span className="topbar-label">Кабинет студента</span>
        <div className="topbar-actions">
          {themeControl}<strong>{user.display_name}</strong>
        </div>
      </header>}
      <main className="content">
        <div className="page-heading">
          <div><h1>{tab === 'schedule' ? 'Расписание' : onScan ? 'История' : 'История посещаемости'}</h1>
            {!onScan && <p>{tab === 'schedule' ? 'Время занятий указано по Москве.' : 'Ваши сохранённые отметки.'}</p>}
          </div>
          {onScan ? <button className="button primary" disabled={pending} onClick={onScan}>Сканировать QR</button> : dates}
        </div>
        {onScan && dates}
        {(error || screenError) && <ErrorNotice message={error || screenError || ''} />}
        {notice && <p className="check-in-result" role="status">{notice}</p>}
        <section className="panel" aria-busy={!loaded || pending}>
          <div className="panel-heading">
            {tab === 'schedule' ? <div><h2>Занятия</h2><p>{scheduleDateLabel(day, weekly)}{onScan && ' · МСК'}
              {lessons.some(item => item.source === 'UNN') && <> · <a href="https://rasp.unn.ru/" target="_blank" rel="noreferrer">ННГУ</a></>}
            </p></div> : <h2>Отметки</h2>}
            <button className="button secondary end" disabled={!loaded || pending}
              onClick={() => setRevision(value => value + 1)}>Обновить</button>
          </div>
          {sourceMessage && <p className="empty-inline" role="status">{sourceMessage}</p>}
          {!loaded ? <p className="empty-inline" role="status">Загружаем…</p>
            : tab === 'schedule' ? (lessons.length ? <ScheduleDays lessons={lessons} weekly={weekly}
              renderLesson={lesson => <li className="lesson student-lesson" key={lesson.id}>
                <div className="lesson-time">
                  <strong>{timeLabel(lesson.starts_at)}</strong><span>{timeLabel(lesson.ends_at)}</span>
                </div>
                <div className="lesson-body">
                  <strong>{lesson.subject}</strong>
                  <span className="lesson-meta">{lesson.teacher_name} · {lesson.group_name}</span>
                  <span className="lesson-meta">{lesson.building_name}
                    {lesson.room === '—' ? '' : `, ауд. ${lesson.room}`}</span>
                </div>
                {lesson.marked ? <span className="badge positive">Отметка сохранена</span>
                  : lesson.session_state === 'ACTIVE' && <button className="button secondary" disabled={pending}
                    onClick={() => void run(() => register(lesson))}>Отметиться по геолокации</button>}
              </li>} /> : !sourceMessage && <p className="empty-inline">На выбранный период занятий нет.</p>)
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

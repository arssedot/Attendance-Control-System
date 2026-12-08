import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  CalendarDays, ChevronRight, ClipboardList, Clock3, LogOut,
  MapPin, Pencil, Plus, RefreshCw, ScanLine, Users,
} from 'lucide-react'
import {
  type Lesson, type RosterMark, type Session, type User, methodLabel, moscowDate, readPage, readSchedule, statusLabel, timeLabel,
} from '@attendance/shared'
import { Brand, ErrorNotice, messageOf } from './App'
import { authorized } from './auth'
import { SessionPanel } from './SessionPanel'
import { MarkLocationDialog } from './MarkLocationDialog'
import { LessonEditor } from './LessonEditor'
import { lessonDay, ScheduleDates, scheduleDateLabel, schedulePath } from './ScheduleDates'

const sessionLabels = { ACTIVE: 'Регистрация открыта', EXPIRED: 'Срок истёк', CLOSED: 'Завершено' } as const
const initials = (name: string) => name.trim().split(/\s+/).slice(0, 2).map(word => word[0]).join('')

function LessonList({ lessons, selected, onSelect, onEdit, onQr, weekly }: {
  lessons: Lesson[]
  selected: string | null
  onSelect: (id: string) => void
  onEdit?: (lesson: Lesson) => void
  onQr?: (lesson: Lesson) => void
  weekly: boolean
}) {
  return <ul className="lesson-list">{lessons.map(lesson =>
    <li key={lesson.id} className="teacher-lesson">
      <button className={`lesson ${selected === lesson.id ? 'chosen' : ''}`} aria-pressed={selected === lesson.id}
        onClick={() => onSelect(lesson.id)}>
        <div className="lesson-time">
          {weekly && <span>{lessonDay.format(new Date(lesson.starts_at))}</span>}
          <strong>{timeLabel(lesson.starts_at)}</strong><span>{timeLabel(lesson.ends_at)}</span>
        </div>
        <div className="lesson-body">
          <strong>{lesson.subject}</strong>
          <span className="lesson-meta"><Users size={14} />{lesson.group_name}<span>·</span><MapPin size={14} />
            {lesson.building_name}{lesson.room === '—' ? '' : `, ауд. ${lesson.room}`}</span>
          {lesson.teacher_managed && <span className="lesson-meta">{lesson.source === 'UNN' ? 'Изменено в Attendance' : 'Добавлено вручную'}</span>}
        </div>
        <span className={`badge ${lesson.session_state === 'ACTIVE' ? 'positive' : ''}`}>
          {lesson.session_state ? sessionLabels[lesson.session_state] : 'По расписанию'}
        </span>
        <ChevronRight className="lesson-chevron" size={19} />
      </button>
      {onQr && <div className="lesson-actions">
        {!lesson.session_id && onEdit && <button className="button secondary" onClick={() => onEdit(lesson)}>
          <Pencil size={15} />Изменить занятие
        </button>}
        <button className="button secondary" onClick={() => onQr(lesson)}>
          <ScanLine size={15} />QR-код
        </button>
      </div>}
    </li>)}</ul>
}

export function Dashboard({ user, themeControl, onLogout }: {
  user: User
  themeControl: ReactNode
  onLogout: () => Promise<void>
}) {
  const [tab, setTab] = useState<'schedule' | 'attendance'>('schedule')
  const [day, setDay] = useState(moscowDate)
  const [weekly, setWeekly] = useState(true)
  const [editor, setEditor] = useState<{ lesson: Lesson | null } | null>(null)
  const [qrTarget, setQrTarget] = useState<{ id: string } | null>(null)
  const sessionPanel = useRef<HTMLElement>(null)
  const [lessons, setLessons] = useState<Lesson[]>([])
  const [selection, setSelection] = useState<string | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [hasMore, setHasMore] = useState(false)
  const [reload, setReload] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [sourceMessage, setSourceMessage] = useState('')
  const [logoutBusy, setLogoutBusy] = useState(false)
  const path = schedulePath(day, weekly)

  useEffect(() => {
    let ignore = false
    setLoaded(false)
    setError('')
    setSourceMessage('')
    void readSchedule(authorized, path, () => !ignore, setSourceMessage).then(data => {
      if (ignore) return
      setLessons(data)
      setHasMore(data.length === 50)
      setSelection(id => data.some(lesson => lesson.id === id) ? id
        : data.find(lesson => moscowDate(new Date(lesson.starts_at)) === day)?.id ?? data[0]?.id ?? null)
    }).catch(cause => {
      if (!ignore) {
        setError(messageOf(cause))
        setLessons([])
      }
    }).finally(() => { if (!ignore) setLoaded(true) })
    return () => { ignore = true }
  }, [day, path, reload])

  const visible = tab === 'schedule' ? lessons : lessons.filter(lesson => lesson.session_id)
  const lesson = visible.find(item => item.id === selection) ?? visible[0]
  useEffect(() => {
    if (!qrTarget || qrTarget.id !== lesson?.id || !loaded || !sessionPanel.current) return
    sessionPanel.current.focus({ preventScroll: true })
    sessionPanel.current.scrollIntoView({ block: 'nearest' })
    setQrTarget(null)
  }, [qrTarget, lesson?.id, loaded])
  const updateSession = (session: Session) => setLessons(data => data.map(item =>
    item.id === session.schedule_id ? { ...item, session_id: session.id, session_state: session.state } : item,
  ))

  async function loadMore() {
    setBusy(true)
    setError('')
    try {
      const next = await readPage<Lesson>(authorized, path, lessons.length)
      setLessons(data => [...data, ...next])
      setHasMore(next.length === 50)
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setBusy(false)
    }
  }

  async function signOut() {
    setLogoutBusy(true)
    try {
      await onLogout()
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setLogoutBusy(false)
    }
  }

  return <div className="app-shell">
    <aside className="sidebar">
      <Brand />
      <nav aria-label="Кабинет преподавателя">
        <button className={tab === 'schedule' ? 'nav-item active' : 'nav-item'} aria-current={tab === 'schedule' ? 'page' : undefined}
          onClick={() => setTab('schedule')}><CalendarDays size={19} />Расписание</button>
        <button className={tab === 'attendance' ? 'nav-item active' : 'nav-item'} aria-current={tab === 'attendance' ? 'page' : undefined}
          onClick={() => setTab('attendance')}><ClipboardList size={19} />Посещаемость</button>
      </nav>
      <div className="sidebar-footer">
        <button className="nav-item" onClick={() => void signOut()} disabled={logoutBusy}><LogOut size={19} />Выйти</button>
      </div>
    </aside>
    <div className="workspace">
      <header className="topbar">
        <span className="topbar-label">Кабинет преподавателя</span>
        <div className="topbar-actions">{themeControl}
          <span className="user-name">{user.display_name}</span><span className="avatar" aria-hidden="true">{initials(user.display_name)}</span>
        </div>
      </header>
      <main className="content">
        <div className="page-heading">
          <div>
            <h1>{tab === 'schedule' ? 'Расписание' : 'Посещаемость'}</h1>
            <p>{tab === 'schedule' ? 'Открывайте регистрацию на занятия и показывайте QR-код группе.' : 'Выберите занятие, чтобы посмотреть сохранённые отметки.'}</p>
          </div>
          <ScheduleDates day={day} weekly={weekly} disabled={busy} onDay={setDay} onWeekly={setWeekly} />
        </div>
        {error && <ErrorNotice message={error} />}
        <div className="dashboard-grid">
          <section className="panel schedule-panel" aria-label="Занятия за выбранный период" aria-busy={!loaded}>
            <div className="panel-heading">
              <div className="heading-icon"><CalendarDays size={20} /></div>
              <div><h2>Занятия</h2><p>{scheduleDateLabel(day, weekly)}{visible.some(item => item.source === 'UNN') && <>
                {' · '}<a href="https://rasp.unn.ru/" target="_blank" rel="noreferrer">ННГУ</a>
              </>}</p></div>
              <button className="icon-button outline end" onClick={() => setReload(value => value + 1)} disabled={!loaded || busy}
                aria-label="Обновить расписание"><RefreshCw size={17} /></button>
            </div>
            {tab === 'schedule' && <div className="schedule-actions">
              <button className="button secondary" onClick={() => setEditor({ lesson: null })}><Plus size={16} />Добавить занятие</button>
            </div>}
            {sourceMessage && <p className="empty-inline" role="status">{sourceMessage}</p>}
            {!loaded ? <p className="empty-inline" role="status">Загружаем расписание…</p> : visible.length ? (
              <LessonList lessons={visible} selected={lesson?.id ?? null} onSelect={setSelection} weekly={weekly}
                onEdit={tab === 'schedule' ? lesson => setEditor({ lesson }) : undefined}
                onQr={tab === 'schedule' ? lesson => { setSelection(lesson.id); setQrTarget({ id: lesson.id }) } : undefined} />
            ) : !sourceMessage && <div className="empty-state"><CalendarDays size={30} /><h3>{tab === 'schedule' ? 'Занятий нет' : 'Сессий пока нет'}</h3>
              <p>Выберите другую дату.</p></div>}
            {loaded && hasMore && <button className="button secondary more" disabled={busy} onClick={() => void loadMore()}>Ещё занятия</button>}
          </section>
          {loaded && lesson && tab === 'schedule'
            ? <SessionPanel key={lesson.id} panelRef={sessionPanel} lesson={lesson} onUpdate={updateSession} />
            : loaded && lesson?.session_id
              ? <div className="side-panel"><Roster key={lesson.session_id} sessionId={lesson.session_id} /></div>
              : <section className="panel empty-state side-panel"><ScanLine size={30} /><h2>Сессия занятия</h2><p>Выберите занятие в расписании.</p></section>}
          {loaded && lesson?.session_id && tab === 'schedule' && <Roster key={lesson.session_id} sessionId={lesson.session_id} />}
        </div>
        <footer className="dashboard-footer"><Clock3 size={14} />Московское время</footer>
      </main>
    </div>
    {editor && <LessonEditor lesson={editor.lesson} day={day} onClose={() => setEditor(null)} onSave={saved => {
      setEditor(null)
      setDay(moscowDate(new Date(saved.starts_at)))
      setSelection(saved.id)
      setReload(value => value + 1)
    }} />}
  </div>
}

function Roster({ sessionId }: { sessionId: string }) {
  const [rows, setRows] = useState<RosterMark[]>([])
  const [selectedPoint, setSelectedPoint] = useState<RosterMark | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(true)
  const [hasMore, setHasMore] = useState(false)
  const [revision, setRevision] = useState(0)
  const path = `/sessions/${sessionId}/attendance`

  useEffect(() => {
    let ignore = false
    setBusy(true)
    setError('')
    void readPage<RosterMark>(authorized, path).then(data => {
      if (ignore) return
      setRows(data)
      setHasMore(data.length === 50)
    }).catch(cause => { if (!ignore) setError(messageOf(cause)) })
      .finally(() => { if (!ignore) setBusy(false) })
    return () => { ignore = true }
  }, [path, revision])

  async function loadMore() {
    setBusy(true)
    setError('')
    try {
      const next = await readPage<RosterMark>(authorized, path, rows.length)
      setRows(data => [...data, ...next])
      setHasMore(next.length === 50)
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setBusy(false)
    }
  }

  return <section className="panel roster" aria-busy={busy}>
    <div className="panel-heading">
      <div className="heading-icon"><ClipboardList size={20} /></div>
      <div><h2>Отметки студентов</h2><p>{busy ? 'Обновляем список…' : `В списке: ${rows.length}`}</p></div>
      <button className="button secondary end" disabled={busy} onClick={() => setRevision(value => value + 1)}><RefreshCw size={16} />Обновить</button>
    </div>
    {error && <ErrorNotice message={error} />}
    {rows.length > 0 ? <div className="table-scroll"><table aria-label="Отметки студентов">
      <thead><tr><th>Студент</th><th>Время</th><th>Способ</th><th>Статус</th></tr></thead>
      <tbody>{rows.map(row => <tr key={row.student_id}>
        <td>{row.student_name}</td><td>{timeLabel(row.created_at)}</td><td>
          {methodLabel(row.method)}
          {row.has_location && <button className="location-link" onClick={() => setSelectedPoint(row)}>Показать точку</button>}
          {row.method === 'GEO' && !row.has_location && <span className="location-caption">Точка недоступна</span>}
        </td>
        <td><span className={`badge ${row.status === 'PRESENT' ? 'positive' : 'warning'}`}>{statusLabel(row.status)}</span></td>
      </tr>)}</tbody>
    </table></div> : !busy && !error && <p className="empty-inline">Студенты ещё не отметились.</p>}
    {hasMore && <button className="button secondary more" onClick={() => void loadMore()} disabled={busy}>Ещё отметки</button>}
    {selectedPoint && <MarkLocationDialog row={selectedPoint} onClose={() => setSelectedPoint(null)} />}
  </section>
}

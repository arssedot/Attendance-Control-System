import { useEffect, useRef, useState } from 'react'
import {
  type AuthorizedRequest, type Lesson, type RosterMark, type Session, type User,
  methodLabel, moscowDate, readPage, readSchedule, statusLabel, timeLabel,
} from '@attendance/shared'
import { Brand, ErrorNotice, messageOf } from './App'
import { authorized } from './auth'
import { SessionPanel } from './SessionPanel'
import { MarkLocationDialog } from './MarkLocationDialog'
import { LessonEditor } from './LessonEditor'
import { SettingsButton, usePreferences } from './Preferences'
import { ScheduleDates, scheduleDateLabel, schedulePath } from './ScheduleDates'
import { ScheduleDays } from './ScheduleDays'

const sessionLabels = { ACTIVE: 'Регистрация открыта', EXPIRED: 'Срок истёк', CLOSED: 'Завершено' } as const

function LessonList({ lessons, selected, onSelect, onEdit, onQr, weekly }: {
  lessons: Lesson[]
  selected: string | null
  onSelect: (id: string) => void
  onEdit?: (lesson: Lesson) => void
  onQr?: (lesson: Lesson) => void
  weekly: boolean
}) {
  const { t } = usePreferences()
  return <ScheduleDays lessons={lessons} weekly={weekly} renderLesson={lesson =>
    <li key={lesson.id} className="teacher-lesson">
      <button className={`lesson ${selected === lesson.id ? 'chosen' : ''}`} aria-pressed={selected === lesson.id}
        onClick={() => onSelect(lesson.id)}>
        <div className="lesson-time">
          <strong>{timeLabel(lesson.starts_at)}</strong><span>{timeLabel(lesson.ends_at)}</span>
        </div>
        <div className="lesson-body">
          <strong>{t(lesson.subject, lesson.subject_en)}</strong>
          <span className="lesson-meta">{t(lesson.group_name)}<span>·</span>
            {t(lesson.building_name, lesson.building_name_en)}
            {lesson.room === '—' ? '' : `, ${t('ауд.')} ${t(lesson.room, lesson.room_en)}`}</span>
          {lesson.teacher_managed && <span className="lesson-meta">{lesson.source === 'UNN' ? t('Изменено в Attendance') : t('Добавлено вручную')}</span>}
          {lesson.session_state && <span className={`badge lesson-status ${lesson.session_state === 'ACTIVE' ? 'positive' : ''}`}>
            {t(sessionLabels[lesson.session_state])}
          </span>}
        </div>
      </button>
      {onQr && <div className="lesson-actions">
        {onEdit && <button className="icon-button lesson-action" type="button" aria-label={t('Изменить занятие')}
          title={lesson.session_id ? t('Занятие можно изменить до первого выпуска QR') : t('Изменить занятие')}
          disabled={Boolean(lesson.session_id)} onClick={() => onEdit(lesson)}>
          <span className="lesson-action-dots" aria-hidden="true">⋯</span>
        </button>}
        <button className="icon-button lesson-action" type="button" aria-label={t('QR-код')}
          title={t('Открыть QR-код занятия')} onClick={() => onQr(lesson)}>
          <span className="lesson-qr-icon" aria-hidden="true"><i /><i /><i /><i /></span>
        </button>
      </div>}
    </li>} />
}

export function Dashboard({ user, onLogout, request = authorized, telegram = false }: {
  user: User
  onLogout: () => Promise<void>
  request?: AuthorizedRequest
  telegram?: boolean
}) {
  const { t, locale } = usePreferences()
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
    void readSchedule(request, path, () => !ignore, setSourceMessage).then(data => {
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
  }, [day, path, reload, request])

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
      const next = await readPage<Lesson>(request, path, lessons.length)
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

  const navigation = <nav aria-label={t('Кабинет преподавателя')}>
    <button className={tab === 'schedule' ? 'nav-item active' : 'nav-item'} aria-current={tab === 'schedule' ? 'page' : undefined}
      onClick={() => setTab('schedule')}>{t('Расписание')}</button>
    <button className={tab === 'attendance' ? 'nav-item active' : 'nav-item'} aria-current={tab === 'attendance' ? 'page' : undefined}
      onClick={() => setTab('attendance')}>{telegram ? t('Журнал') : t('Посещаемость')}</button>
  </nav>
  const exit = <button className="nav-item" onClick={() => void signOut()} disabled={logoutBusy}>{t('Выйти')}</button>
  const dates = <ScheduleDates day={day} weekly={weekly} disabled={busy} onDay={setDay} onWeekly={setWeekly} />

  return <div className={telegram ? 'telegram-dashboard' : 'app-shell'}>
    {telegram ? <header className="telegram-dashboard-header">
      <strong className="telegram-account">{user.display_name}</strong>
      <div className="telegram-account-actions"><SettingsButton />{exit}</div>
      {navigation}
    </header> : <aside className="sidebar">
      <Brand />
      {navigation}
      <div className="sidebar-footer">{exit}</div>
    </aside>}
    <div className="workspace">
      {!telegram && <header className="topbar">
        <span className="topbar-label">{t('Кабинет преподавателя')}</span>
        <div className="topbar-actions">
          <strong className="cabinet-user">{user.display_name}</strong><SettingsButton />
        </div>
      </header>}
      <main className="content">
        <div className="page-heading">
          <div>
            <h1>{tab === 'schedule' ? t('Расписание') : t('Посещаемость')}</h1>
          </div>
          {!telegram && dates}
        </div>
        {telegram && dates}
        {error && <ErrorNotice message={error} />}
        <div className="dashboard-grid">
          <section className="panel schedule-panel" aria-label={t('Занятия за выбранный период')} aria-busy={!loaded}>
            <div className="panel-heading schedule-heading">
              <div><h2>{t('Занятия')}</h2><p>{scheduleDateLabel(day, weekly, locale)}{visible.some(item => item.source === 'UNN') && <>
                {' · '}<a href="https://rasp.unn.ru/" target="_blank" rel="noreferrer">{t('ННГУ')}</a>
              </>}</p></div>
              <div className="schedule-tools">
                {tab === 'schedule' && <button className="button secondary" onClick={() => setEditor({ lesson: null })}>
                  <span className="schedule-add-mark" aria-hidden="true">+</span>{t('Добавить занятие')}
                </button>}
                <button className="button secondary" onClick={() => setReload(value => value + 1)} disabled={!loaded || busy}
                  aria-label={t('Обновить расписание')}>{t('Обновить')}</button>
              </div>
            </div>
            {sourceMessage && <p className="empty-inline" role="status">{t(sourceMessage)}</p>}
            {!loaded ? <p className="empty-inline" role="status">{t('Загружаем расписание…')}</p> : visible.length ? (
              <LessonList lessons={visible} selected={lesson?.id ?? null} onSelect={setSelection} weekly={weekly}
                onEdit={tab === 'schedule' ? lesson => setEditor({ lesson }) : undefined}
                onQr={tab === 'schedule' ? lesson => { setSelection(lesson.id); setQrTarget({ id: lesson.id }) } : undefined} />
            ) : !sourceMessage && <div className="empty-state"><h3>{tab === 'schedule' ? t('Занятий нет') : t('Сессий пока нет')}</h3>
              <p>{t('Выберите другую дату.')}</p></div>}
            {loaded && hasMore && <button className="button secondary more" disabled={busy} onClick={() => void loadMore()}>{t('Ещё занятия')}</button>}
          </section>
          {loaded && lesson && tab === 'schedule'
            ? <SessionPanel key={lesson.id} panelRef={sessionPanel} lesson={lesson} request={request} onUpdate={updateSession} />
            : loaded && lesson?.session_id
              ? <div className="side-panel"><Roster key={lesson.session_id} sessionId={lesson.session_id} request={request} /></div>
              : <section className="panel empty-state side-panel"><h2>{t('Сессия занятия')}</h2><p>{t('Выберите занятие в расписании.')}</p></section>}
          {loaded && lesson?.session_id && tab === 'schedule' && <Roster key={lesson.session_id} sessionId={lesson.session_id} request={request} />}
        </div>
        <footer className="dashboard-footer">{t('Московское время')}</footer>
      </main>
    </div>
    {editor && <LessonEditor lesson={editor.lesson} day={day} request={request} onClose={() => setEditor(null)} onSave={saved => {
      setEditor(null)
      setDay(moscowDate(new Date(saved.starts_at)))
      setSelection(saved.id)
      setReload(value => value + 1)
    }} />}
  </div>
}

function Roster({ sessionId, request }: { sessionId: string; request: AuthorizedRequest }) {
  const { t } = usePreferences()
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
    void readPage<RosterMark>(request, path).then(data => {
      if (ignore) return
      setRows(data)
      setHasMore(data.length === 50)
    }).catch(cause => { if (!ignore) setError(messageOf(cause)) })
      .finally(() => { if (!ignore) setBusy(false) })
    return () => { ignore = true }
  }, [path, revision, request])

  async function loadMore() {
    setBusy(true)
    setError('')
    try {
      const next = await readPage<RosterMark>(request, path, rows.length)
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
      <div><h2>{t('Отметки студентов')}</h2><p>{busy ? t('Обновляем список…') : `${t('В списке:')} ${rows.length}`}</p></div>
      <button className="button secondary end" disabled={busy} onClick={() => setRevision(value => value + 1)}>{t('Обновить')}</button>
    </div>
    {error && <ErrorNotice message={error} />}
    {rows.length > 0 ? <div className="table-scroll"><table aria-label={t('Отметки студентов')}>
      <thead><tr><th>{t('Студент')}</th><th>{t('Время')}</th><th>{t('Способ')}</th><th>{t('Статус')}</th></tr></thead>
      <tbody>{rows.map(row => <tr key={row.student_id}>
        <td>{row.student_name}</td><td>{timeLabel(row.created_at)}</td><td>
          {t(methodLabel(row.method))}
          {row.has_location && <button className="location-link" onClick={() => setSelectedPoint(row)}>{t('Показать точку')}</button>}
          {row.method === 'GEO' && !row.has_location && <span className="location-caption">{t('Точка недоступна')}</span>}
        </td>
        <td><span className={`badge ${row.status === 'PRESENT' ? 'positive' : 'warning'}`}>{t(statusLabel(row.status))}</span></td>
      </tr>)}</tbody>
    </table></div> : !busy && !error && <p className="empty-inline">{t('Студенты ещё не отметились.')}</p>}
    {hasMore && <button className="button secondary more" onClick={() => void loadMore()} disabled={busy}>{t('Ещё отметки')}</button>}
    {selectedPoint && <MarkLocationDialog row={selectedPoint} request={request} onClose={() => setSelectedPoint(null)} />}
  </section>
}

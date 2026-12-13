import { useEffect, useState } from 'react'
import {
  type AuthorizedRequest, type HistoryMark, type Lesson, type Mark, type User,
  methodLabel, moscowDate, readPage, readSchedule, statusLabel, timeLabel,
} from '@attendance/shared'
import { Brand, ErrorNotice, messageOf } from './App'
import { CheckInResult } from './CheckInResult'
import { authorized } from './auth'
import { currentPosition } from './geolocation'
import { SettingsButton, usePreferences } from './Preferences'
import { lessonDay, ScheduleDates, scheduleDateLabel, schedulePath } from './ScheduleDates'
import { ScheduleDays } from './ScheduleDays'

export function StudentDashboard({
  user, onLogout, request = authorized, locate = currentPosition, onScan, screenError, onGeoMark, active = true,
}: {
  user: User
  onLogout: () => Promise<void>
  request?: AuthorizedRequest
  locate?: typeof currentPosition
  onScan?: () => void
  screenError?: string
  onGeoMark?: (mark: Mark) => void
  active?: boolean
}) {
  const { t, locale } = usePreferences()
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
  const [notice, setNotice] = useState<Mark | null>(null)
  const [sourceMessage, setSourceMessage] = useState('')
  const path = tab === 'schedule' ? schedulePath(day, weekly) : '/student/attendance'

  useEffect(() => {
    if (!active) return
    let mounted = true
    setLoaded(false)
    setError('')
    setNotice(null)
    setSourceMessage('')
    const loading = tab === 'schedule'
      ? readSchedule(request, path, () => mounted, setSourceMessage).then(rows => {
        if (mounted) { setLessons(rows); setHasMore(rows.length === 50) }
      })
      : readPage<HistoryMark>(request, path).then(rows => {
        if (mounted) { setMarks(rows); setHasMore(rows.length === 50) }
      })
    void loading.catch(cause => {
      if (mounted) {
        setError(messageOf(cause))
        setLessons([])
        setMarks([])
        setHasMore(false)
      }
    }).finally(() => { if (mounted) setLoaded(true) })
    return () => { mounted = false }
  }, [request, path, tab, revision, active])

  async function run(action: () => Promise<void>) {
    setPending(true)
    setError('')
    setNotice(null)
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
    if (onGeoMark) onGeoMark(mark)
    else setNotice(mark)
  }

  const navigation = <nav aria-label={t('Кабинет студента')}>
    <button className={tab === 'schedule' ? 'nav-item active' : 'nav-item'} disabled={pending}
      aria-current={tab === 'schedule' ? 'page' : undefined}
      onClick={() => setTab('schedule')}>{t('Расписание')}</button>
    <button className={tab === 'history' ? 'nav-item active' : 'nav-item'} disabled={pending}
      aria-current={tab === 'history' ? 'page' : undefined}
      onClick={() => setTab('history')}>{t('История')}</button>
  </nav>
  const exit = <button className="nav-item" disabled={pending} onClick={() => void run(onLogout)}>{t('Выйти')}</button>
  const dates = tab === 'schedule' && <ScheduleDates day={day} weekly={weekly} disabled={pending}
    onDay={setDay} onWeekly={setWeekly} />

  return <div className={onScan ? 'telegram-dashboard' : 'app-shell'}>
    {onScan ? <header className="telegram-dashboard-header">
      <strong className="telegram-account">{user.display_name}</strong>
      <div className="telegram-account-actions"><SettingsButton />{exit}</div>
      {navigation}
    </header> : <aside className="sidebar">
      <Brand />
      {navigation}
      <div className="sidebar-footer">{exit}</div>
    </aside>}
    <div className="workspace">
      {!onScan && <header className="topbar"><span className="topbar-label">{t('Кабинет студента')}</span>
        <div className="topbar-actions">
          <strong className="cabinet-user">{user.display_name}</strong><SettingsButton />
        </div>
      </header>}
      <main className="content">
        <div className="page-heading">
          <div><h1>{tab === 'schedule' ? t('Расписание') : onScan ? t('История') : t('История посещаемости')}</h1>
          </div>
          {onScan ? <button className="button primary" disabled={pending} onClick={onScan}>{t('Сканировать QR')}</button> : dates}
        </div>
        {onScan && dates}
        {(error || screenError) && <ErrorNotice message={error || screenError || ''} />}
        {notice && <CheckInResult mark={notice} />}
        <section className="panel" aria-busy={!loaded || pending}>
          <div className="panel-heading">
            {tab === 'schedule' ? <div><h2>{t('Занятия')}</h2><p>{scheduleDateLabel(day, weekly, locale)} · {t('МСК')}
              {lessons.some(item => item.source === 'UNN') && <> · <a href="https://rasp.unn.ru/" target="_blank" rel="noreferrer">{t('ННГУ')}</a></>}
            </p></div> : <h2>{t('Отметки')}</h2>}
            <button className="button secondary end" disabled={!loaded || pending}
              onClick={() => setRevision(value => value + 1)}>{t('Обновить')}</button>
          </div>
          {sourceMessage && <p className="empty-inline" role="status">{t(sourceMessage)}</p>}
          {!loaded ? <p className="empty-inline" role="status">{t('Загружаем…')}</p>
            : tab === 'schedule' ? (lessons.length ? <ScheduleDays lessons={lessons} weekly={weekly}
              renderLesson={lesson => <li className="lesson student-lesson" key={lesson.id}>
                <div className="lesson-time">
                  <strong>{timeLabel(lesson.starts_at)}</strong><span>{timeLabel(lesson.ends_at)}</span>
                </div>
                <div className="lesson-body">
                  <strong>{t(lesson.subject, lesson.subject_en)}</strong>
                  <span className="lesson-meta">{t(lesson.teacher_name)} · {t(lesson.group_name)}</span>
                  <span className="lesson-meta">{t(lesson.building_name, lesson.building_name_en)}
                    {lesson.room === '—' ? '' : `, ${t('ауд.')} ${t(lesson.room, lesson.room_en)}`}</span>
                </div>
                {lesson.marked ? <span className="badge positive">{t('Отметка сохранена')}</span>
                  : onScan && lesson.geozone_configured && lesson.session_state === 'ACTIVE' &&
                    <button className="button secondary" disabled={pending}
                      onClick={() => void run(() => register(lesson))}>{t('Подтвердить геопозицию')}</button>}
              </li>} /> : !sourceMessage && <p className="empty-inline">{t('На выбранный период занятий нет.')}</p>)
              : (marks.length ? <ul className="lesson-list">
                {marks.map(mark => <li className="lesson student-lesson" key={mark.session_id}>
                  <div className="lesson-time">
                    <span>{lessonDay(mark.created_at, locale)}</span><strong>{timeLabel(mark.created_at)}</strong>
                  </div>
                  <div className="lesson-body"><strong>{t(mark.subject, mark.subject_en)}</strong>
                    <span className="lesson-meta">{t(methodLabel(mark.method))}</span></div>
                  <span className="badge">{t(statusLabel(mark.status))}</span>
                </li>)}
              </ul> : <p className="empty-inline">{t('Отметок пока нет.')}</p>)}
          {loaded && hasMore && <button className="button secondary more" disabled={pending}
            onClick={() => void run(loadMore)}>{t('Показать ещё')}</button>}
        </section>
      </main>
    </div>
  </div>
}

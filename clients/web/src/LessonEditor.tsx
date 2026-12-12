import { useEffect, useRef, useState, type FormEvent } from 'react'
import { moscowDate, timeLabel, type AuthorizedRequest, type Lesson } from '@attendance/shared'
import { ErrorNotice, messageOf } from './App'
import { usePreferences } from './Preferences'

interface Option { id: string; name: string; name_en?: string | null }
type Options = { groups: Option[]; buildings: Option[] }

const localInput = (iso: string) => `${moscowDate(new Date(iso))}T${timeLabel(iso)}`

export function LessonEditor({ lesson, day, request, onClose, onSave }: {
  lesson: Lesson | null
  day: string
  request: AuthorizedRequest
  onClose: () => void
  onSave: (lesson: Lesson) => void
}) {
  const { t } = usePreferences()
  const dialog = useRef<HTMLDialogElement>(null)
  const [options, setOptions] = useState<Options>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [retry, setRetry] = useState(0)
  const imported = lesson?.source === 'UNN'

  useEffect(() => { dialog.current?.showModal() }, [])
  useEffect(() => {
    let active = true
    void request<Options>('/schedule/options').then(result => { if (active) setOptions(result) })
      .catch(cause => { if (active) setError(messageOf(cause)) })
    return () => { active = false }
  }, [retry, request])

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const starts = String(form.get('starts_at'))
    const ends = String(form.get('ends_at'))
    if (ends <= starts) {
      setError('Окончание должно быть позже начала.')
      return
    }
    setBusy(true)
    setError('')
    try {
      const saved = await request<Lesson>(lesson ? `/schedule/${lesson.id}` : '/schedule', {
        method: lesson ? 'PATCH' : 'POST',
        body: {
          subject: form.get('subject'), room: form.get('room'),
          group_id: imported ? lesson.group_id : form.get('group_id') || null,
          building_id: form.get('building_id') || null,
          starts_at: `${starts}:00+03:00`, ends_at: `${ends}:00+03:00`,
        },
      })
      onSave(saved)
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setBusy(false)
    }
  }

  return <dialog className="lesson-editor" ref={dialog} onClose={onClose} onCancel={event => {
    if (busy) event.preventDefault()
  }} aria-labelledby="editor-heading">
    <div className="panel-heading">
      <h2 id="editor-heading">{lesson ? t('Изменить занятие') : t('Добавить занятие')}</h2>
      <button className="button secondary end" type="button" disabled={busy} onClick={onClose}>{t('Закрыть')}</button>
    </div>
    {error && <ErrorNotice message={error} />}
    {!options ? error ? <button className="button secondary" onClick={() => { setError(''); setRetry(value => value + 1) }}>
      {t('Повторить загрузку')}
    </button> : <p role="status">{t('Загружаем группы и корпуса…')}</p> :
      <form className="lesson-form" onSubmit={save}>
        <fieldset disabled={busy}>
          <label className="field">{t('Дисциплина')}<input name="subject" required maxLength={250} defaultValue={lesson?.subject} /></label>
          <div className="form-grid">
            <label className="field">{t('Группа')}{imported
              ? <input value={lesson.group_name} readOnly />
              : <select name="group_id" required defaultValue={lesson?.group_id ?? ''}>
                <option value="">{t('Выберите группу')}</option>
                {options.groups.map(group => <option key={group.id} value={group.id}>{group.name}</option>)}
              </select>}
            </label>
            <label className="field">{t('Аудитория')}<input name="room" required maxLength={250} defaultValue={lesson?.room} /></label>
          </div>
          <label className="field">{t('Корпус')}<select name="building_id" required={!imported || Boolean(lesson.building_id)}
            defaultValue={lesson?.building_id ?? ''}>
            <option value="">{imported ? t(lesson.building_name, lesson.building_name_en) : t('Выберите корпус')}</option>
            {options.buildings.map(building => <option key={building.id} value={building.id}>{t(building.name, building.name_en)}</option>)}
          </select></label>
          <div className="form-grid">
            <label className="field">{t('Начало')}<input type="datetime-local" name="starts_at" required
              defaultValue={lesson ? localInput(lesson.starts_at) : `${day}T09:10`} /></label>
            <label className="field">{t('Окончание')}<input type="datetime-local" name="ends_at" required
              defaultValue={lesson ? localInput(lesson.ends_at) : `${day}T10:40`} /></label>
          </div>
        </fieldset>
        {imported && <p className="muted">{t('Attendance сохранит правку при следующей синхронизации с ННГУ.')}</p>}
        <button className="button primary" disabled={busy}>{busy ? t('Сохраняем…') : t('Сохранить занятие')}</button>
      </form>}
  </dialog>
}

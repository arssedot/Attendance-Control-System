import { useEffect, useRef, useState, type FormEvent } from 'react'
import { X } from 'lucide-react'
import { moscowDate, timeLabel, type Lesson } from '@attendance/shared'
import { ErrorNotice, messageOf } from './App'
import { authorized } from './auth'

interface Option { id: string; name: string }
type Options = { groups: Option[]; buildings: Option[] }

const localInput = (iso: string) => `${moscowDate(new Date(iso))}T${timeLabel(iso)}`

export function LessonEditor({ lesson, day, onClose, onSave }: {
  lesson: Lesson | null
  day: string
  onClose: () => void
  onSave: (lesson: Lesson) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [options, setOptions] = useState<Options>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [retry, setRetry] = useState(0)
  const imported = lesson?.source === 'UNN'

  useEffect(() => { dialog.current?.showModal() }, [])
  useEffect(() => {
    let active = true
    void authorized<Options>('/schedule/options').then(result => { if (active) setOptions(result) })
      .catch(cause => { if (active) setError(messageOf(cause)) })
    return () => { active = false }
  }, [retry])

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
      const saved = await authorized<Lesson>(lesson ? `/schedule/${lesson.id}` : '/schedule', {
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
      <h2 id="editor-heading">{lesson ? 'Изменить занятие' : 'Добавить занятие'}</h2>
      <button className="icon-button end" type="button" aria-label="Закрыть" disabled={busy} onClick={onClose}><X size={20} /></button>
    </div>
    {error && <ErrorNotice message={error} />}
    {!options ? error ? <button className="button secondary" onClick={() => { setError(''); setRetry(value => value + 1) }}>
      Повторить загрузку
    </button> : <p role="status">Загружаем группы и корпуса…</p> :
      <form className="lesson-form" onSubmit={save}>
        <fieldset disabled={busy}>
          <label className="field">Дисциплина<input name="subject" required maxLength={250} defaultValue={lesson?.subject} /></label>
          <div className="form-grid">
            <label className="field">Группа{imported
              ? <input value={lesson.group_name} readOnly />
              : <select name="group_id" required defaultValue={lesson?.group_id ?? ''}>
                <option value="">Выберите группу</option>
                {options.groups.map(group => <option key={group.id} value={group.id}>{group.name}</option>)}
              </select>}
            </label>
            <label className="field">Аудитория<input name="room" required maxLength={250} defaultValue={lesson?.room} /></label>
          </div>
          <label className="field">Корпус<select name="building_id" required={!imported || Boolean(lesson.building_id)}
            defaultValue={lesson?.building_id ?? ''}>
            <option value="">{imported ? lesson.building_name : 'Выберите корпус'}</option>
            {options.buildings.map(building => <option key={building.id} value={building.id}>{building.name}</option>)}
          </select></label>
          <div className="form-grid">
            <label className="field">Начало<input type="datetime-local" name="starts_at" required
              defaultValue={lesson ? localInput(lesson.starts_at) : `${day}T09:10`} /></label>
            <label className="field">Окончание<input type="datetime-local" name="ends_at" required
              defaultValue={lesson ? localInput(lesson.ends_at) : `${day}T10:40`} /></label>
          </div>
        </fieldset>
        {imported && <p className="muted">Attendance сохранит правку при следующей синхронизации с ННГУ.</p>}
        <button className="button primary" disabled={busy}>{busy ? 'Сохраняем…' : 'Сохранить занятие'}</button>
      </form>}
  </dialog>
}

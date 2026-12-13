import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import jsQR from 'jsqr'
import type { Lesson, Session, Tokens } from '@attendance/shared'

const password = process.env.DEMO_PASSWORD
const api = '/api/v1'

async function credentialsFor(request: APIRequestContext, login: string) {
  const response = await request.post(`${api}/auth/login`, { data: { login, password } })
  expect(response.status()).toBe(200)
  return { Authorization: `Bearer ${((await response.json()) as Tokens).access_token}` }
}

async function enter(page: Page, login: string) {
  await expect(page.getByLabel('Пароль', { exact: true })).toHaveCount(0)
  await page.getByLabel('Логин', { exact: true }).fill(login)
  await page.getByRole('button', { name: 'Продолжить', exact: true }).click()
  const field = page.getByLabel('Пароль', { exact: true })
  await expect(field).toBeFocused()
  await field.fill(password!)
  await page.getByRole('button', { name: 'Войти', exact: true }).click()
}

test('преподаватель открывает QR, студенты отмечаются двумя способами, список обновляется', async ({ page, request }) => {
  expect(password, 'Set DEMO_PASSWORD for the dedicated QA instance').toBeTruthy()
  await page.goto('/')
  if (process.env.QA_SCREENSHOTS) {
    await expect(page.getByRole('heading', { name: 'Вход в кабинет' })).toBeVisible()
    await page.screenshot({ path: 'test-results/terminal-login.png', fullPage: true, animations: 'disabled' })
  }
  await enter(page, 'teacher')
  await expect(page.getByRole('heading', { name: 'Расписание', exact: true })).toBeVisible()
  await page.locator('.teacher-lesson').filter({ hasText: 'Объектно-ориентированное проектирование' })
    .getByRole('button', { name: 'QR-код', exact: true }).click()
  await page.getByRole('button', { name: 'Открыть регистрацию' }).click()
  await page.getByRole('button', { name: 'На экран' }).click()
  const image = page.getByRole('img', { name: 'QR-код занятия для проектора' })
  await expect(image).toBeVisible()
  const pixels = await image.evaluate(async (element: HTMLImageElement) => {
    await element.decode()
    const canvas = document.createElement('canvas')
    canvas.width = element.naturalWidth
    canvas.height = element.naturalHeight
    const context = canvas.getContext('2d')!
    context.drawImage(element, 0, 0)
    return { bytes: Array.from(context.getImageData(0, 0, canvas.width, canvas.height).data),
      width: canvas.width, height: canvas.height }
  })
  const code = jsQR(Uint8ClampedArray.from(pixels.bytes), pixels.width, pixels.height)
  expect(code?.data).toBeTruthy()
  await page.getByRole('button', { name: 'Закрыть показ' }).click()

  const link = new URL(code!.data)
  expect(link.protocol).toBe('https:')
  expect(link.pathname).toBe('/check-in')
  expect(link.origin).toBe(new URL(page.url()).origin)
  await page.getByText('Как проверить QR-код', { exact: true }).click()
  await expect(page.getByLabel('Ссылка для студента')).toHaveValue(link.href)
  await page.getByText('Как проверить QR-код', { exact: true }).click()
  const studentContext = await page.context().browser()!.newContext({
    ignoreHTTPSErrors: true,
    geolocation: { latitude: 56.30, longitude: 43.9833, accuracy: 8 },
    permissions: ['geolocation'],
    viewport: { width: 390, height: 844 },
  })
  try {
    const studentPage = await studentContext.newPage()
    await studentPage.goto(link.href)
    await expect(studentPage.getByRole('heading', { name: 'Подтверждение присутствия' })).toBeVisible()
    await enter(studentPage, 'student')
    await expect(studentPage.getByText('Илья Соколов')).toBeVisible()
    await expect(studentPage.getByRole('heading', { name: 'Объектно-ориентированное проектирование' })).toBeVisible()
    const confirm = studentPage.getByRole('button', { name: 'Подтвердить присутствие' })
    await confirm.click()
    await expect(studentPage.getByRole('alert')).toContainText('геозоне корпуса')
    await studentContext.setGeolocation({ latitude: 56.2955, longitude: 43.9833, accuracy: 180 })
    await confirm.click()
    await expect(studentPage.getByRole('button', { name: 'Уточняем геопозицию…' })).toBeDisabled()
    await studentContext.setGeolocation({ latitude: 56.29595, longitude: 43.9833, accuracy: 121 })
    await expect(studentPage.getByRole('status')).toContainText('Отметка сохранена')
    if (process.env.QA_SCREENSHOTS) {
      await studentPage.screenshot({ path: 'test-results/student-check-in.png', fullPage: true })
    }
  } finally {
    await studentContext.close()
  }
  const geoStudent = await credentialsFor(request, 'student2')
  const schedule = await request.get(`${api}/schedule`, { headers: geoStudent })
  expect(schedule.status()).toBe(200)
  const active = ((await schedule.json()) as Lesson[]).find(lesson => lesson.session_state === 'ACTIVE')
  expect(active).toBeTruthy()
  const geo = await request.post(`${api}/attendance/geo`, {
    headers: geoStudent, data: {
      schedule_id: active!.id, latitude: 56.2955, longitude: 43.9833, horizontal_accuracy: 8,
    },
  })
  expect(geo.status()).toBe(200)
  expect((await geo.json()).method).toBe('GEO')
  await page.getByRole('button', { name: 'Обновить', exact: true }).click()
  await expect(page.getByRole('row', { name: /Илья Соколов.*QR-код/ })).toBeVisible()
  await expect(page.getByRole('row', { name: /Мария Новикова.*Геолокация/ })).toBeVisible()
  await page.getByRole('button', { name: 'Показать точку' }).click()
  const point = page.getByRole('dialog', { name: 'Точка отметки' })
  await expect(point.getByText('56,2955°')).toBeVisible()
  await expect(point.getByText('43,9833°')).toBeVisible()
  await expect(point.getByText('8 м', { exact: true })).toBeVisible()
  await point.getByRole('button', { name: 'Закрыть точку отметки' }).click()
  if (process.env.QA_SCREENSHOTS) {
    await page.evaluate(() => window.scrollTo(0, 0))
    await page.screenshot({ path: 'test-results/attendance-desktop.png', fullPage: true })
  }
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
  if (process.env.QA_SCREENSHOTS) {
    await page.screenshot({ path: 'test-results/attendance-narrow-web.png', fullPage: true })
  }
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.getByLabel('Регистрация, мин.').fill('15')
  await page.getByRole('button', { name: 'Выпустить новый QR-код' }).click()
  await expect(page.getByRole('button', { name: 'Выпустить новый QR-код' })).toBeEnabled()
  await page.getByRole('button', { name: 'Завершить регистрацию' }).click()
  await page.getByRole('button', { name: 'Подтвердить завершение' }).click()
  await expect(page.getByText('Регистрация завершена.')).toBeVisible()
  await page.getByRole('button', { name: 'Выпустить новый QR-код' }).click()
  await expect(page.getByRole('button', { name: 'На экран' })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Расписание', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Выйти' }).click()
  await expect(page.getByRole('heading', { name: 'Вход в кабинет' })).toBeVisible()
})

test('преподаватель добавляет и редактирует занятие, студент открывает расписание в браузере', async ({ page }) => {
  expect(password, 'Set DEMO_PASSWORD for the dedicated QA instance').toBeTruthy()
  await page.goto('/')
  await page.getByRole('button', { name: 'Настройки' }).click()
  const settings = page.getByRole('dialog')
  await settings.getByRole('combobox', { name: 'Язык' }).selectOption('en')
  await settings.getByRole('button', { name: 'Done' }).click()
  await expect(page.getByLabel('Username', { exact: true })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
  await page.getByRole('button', { name: 'Settings' }).click()
  await settings.getByRole('combobox', { name: 'Language' }).selectOption('ru')
  await settings.getByRole('button', { name: 'Готово' }).click()
  await enter(page, 'teacher')
  await expect(page.locator('.schedule-day-heading time').first()).toBeVisible()
  await page.locator('.schedule-heading').getByRole('button', { name: 'Добавить занятие' }).click()
  const editor = page.getByRole('dialog')
  await editor.getByLabel('Дисциплина').fill('Практика по расписанию')
  await editor.getByLabel('Группа').selectOption({ label: 'ИВТ-301' })
  await editor.getByLabel('Корпус').selectOption({ label: 'Учебный корпус 1' })
  await editor.getByLabel('Аудитория').fill('104')
  await editor.getByRole('button', { name: 'Сохранить занятие' }).click()
  const row = page.locator('.teacher-lesson').filter({ hasText: 'Практика по расписанию' })
  await page.setViewportSize({ width: 360, height: 800 })
  const edit = row.getByRole('button', { name: 'Изменить занятие' })
  const qr = row.getByRole('button', { name: 'QR-код' })
  await expect(qr).toBeVisible()
  const editBounds = (await edit.boundingBox())!
  const qrBounds = (await qr.boundingBox())!
  expect(editBounds.x).toBe(qrBounds.x)
  expect(editBounds.y + editBounds.height).toBeLessThan(qrBounds.y)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360)
  await edit.click()
  await editor.getByLabel('Аудитория').fill('108')
  await editor.getByRole('button', { name: 'Сохранить занятие' }).click()
  await expect(page.getByRole('button', { name: /Практика по расписанию.*108/ })).toBeVisible()
  await page.getByRole('button', { name: 'Выйти' }).click()
  await enter(page, 'student')
  await expect(page.getByRole('navigation', { name: 'Кабинет студента' })).toBeVisible()
  await expect(page.getByText('Практика по расписанию', { exact: true })).toBeVisible()
  await expect(page.locator('.schedule-day-heading time').first()).toBeVisible()
  await expect(page.getByText(/ауд\. 108/)).toBeVisible()
  await page.setViewportSize({ width: 360, height: 800 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360)
  const date = page.getByLabel('Дата занятий', { exact: true })
  const dateBounds = await date.boundingBox()
  const prevBounds = await page.getByRole('button', { name: 'Предыдущая неделя' }).boundingBox()
  const nextBounds = await page.getByRole('button', { name: 'Следующая неделя' }).boundingBox()
  expect(dateBounds?.width).toBeGreaterThanOrEqual(160)
  expect(dateBounds?.y).toBe(prevBounds?.y)
  expect(dateBounds?.y).toBe(nextBounds?.y)
})

test('6.4.2 мобильный браузер обрабатывает отказ геолокации и потерю сети', async ({ browser, request }) => {
  const credentials = await credentialsFor(request, 'teacher')
  const options = await request.get(`${api}/schedule/options`, { headers: credentials })
  expect(options.ok()).toBeTruthy()
  const { groups, buildings } = await options.json()
  const group = groups.find((item: { name: string }) => item.name === 'ИВТ-301')
  expect(group).toBeTruthy()
  const now = new Date()
  const subject = 'Мобильный браузер без разрешения и сети'
  const created = await request.post(`${api}/schedule`, { headers: credentials, data: {
    subject, group_id: group.id, building_id: buildings[0].id, room: '101',
    starts_at: now.toISOString(), ends_at: new Date(now.getTime() + 55 * 60_000).toISOString(),
  } })
  expect(created.ok()).toBeTruthy()
  const opened = await request.post(`${api}/sessions`, { headers: credentials, data: {
    schedule_id: ((await created.json()) as Lesson).id, open_now: true,
  } })
  expect(opened.ok()).toBeTruthy()
  const session: Session = await opened.json()
  expect(session.check_in_url).toBeTruthy()
  const roster = `${api}/sessions/${session.id}/attendance`
  const context = await browser.newContext({
    ignoreHTTPSErrors: true,
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    geolocation: { latitude: 56.2955, longitude: 43.9833, accuracy: 8 },
    permissions: ['geolocation'],
  })
  try {
    await context.addInitScript(() => {
      const location = navigator.geolocation
      const watch = location.watchPosition.bind(location)
      location.watchPosition = (_success, error) => {
        location.watchPosition = watch
        queueMicrotask(() => error?.({
          code: 1, PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3, message: 'Permission denied',
        }))
        return 0
      }
    })
    const page = await context.newPage()
    await page.goto(session.check_in_url!)
    await enter(page, 'student')
    await expect(page.getByRole('heading', { name: subject })).toBeVisible()
    const confirm = page.getByRole('button', { name: 'Подтвердить присутствие' })
    await confirm.click()
    await expect(page.getByRole('alert')).toContainText('Разрешите точную геопозицию')
    expect(await (await request.get(roster, { headers: credentials })).json()).toEqual([])

    await context.setOffline(true)
    await confirm.click()
    await expect(page.getByRole('alert')).toContainText('Проверьте подключение к сети')
    expect(await (await request.get(roster, { headers: credentials })).json()).toEqual([])
    await context.setOffline(false)
    await confirm.click()
    await expect(page.getByRole('status')).toContainText('Отметка сохранена')
    await page.reload()
    await expect(page.getByRole('status')).toContainText('Отметка сохранена')
    expect(await (await request.get(roster, { headers: credentials })).json()).toMatchObject([
      { student_name: 'Илья Соколов', method: 'QR' },
    ])
  } finally {
    await context.close()
  }
})

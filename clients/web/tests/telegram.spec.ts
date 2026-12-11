import { createHmac } from 'node:crypto'
import { expect, test } from '@playwright/test'
import { type Lesson, type Session, type Tokens } from '@attendance/shared'

const botToken = process.env.TELEGRAM_BOT_TOKEN
const password = process.env.DEMO_PASSWORD

test('студент привязывает Telegram, отмечается по QR и видит историю', async ({ page, request }) => {
  test.skip(!botToken, 'Set a test Telegram token for the isolated QA server')
  const login = await request.post('/api/v1/auth/login', { data: { login: 'teacher', password } })
  expect(login.ok()).toBeTruthy()
  const headers = { Authorization: `Bearer ${((await login.json()) as Tokens).access_token}` }
  const options = await request.get('/api/v1/schedule/options', { headers })
  expect(options.ok()).toBeTruthy()
  const { groups, buildings } = await options.json()
  const group = groups.find((item: { name: string }) => item.name === 'ИВТ-301')
  expect(group).toBeTruthy()
  const start = new Date()
  const end = new Date(Date.now() + 55 * 60_000)
  async function openLesson(subject: string) {
    const lesson = await request.post('/api/v1/schedule', { headers, data: {
      subject, group_id: group.id, building_id: buildings[0].id, room: '101',
      starts_at: start.toISOString(), ends_at: end.toISOString(),
    } })
    expect(lesson.ok()).toBeTruthy()
    const session = await request.post('/api/v1/sessions', {
      headers, data: { schedule_id: ((await lesson.json()) as Lesson).id, open_now: true },
    })
    expect(session.ok()).toBeTruthy()
    return await session.json() as Session
  }
  const session = await openLesson('Проверка Telegram QR')
  const geoSession = await openLesson('Проверка Telegram GEO')
  const fields = [['auth_date', String(Math.floor(Date.now() / 1000))], ['user', JSON.stringify({ id: 700001 })]]
  const secret = createHmac('sha256', 'WebAppData').update(botToken!).digest()
  const hash = createHmac('sha256', secret).update(fields.map(row => row.join('=')).join('\n')).digest('hex')
  const initData = new URLSearchParams([...fields, ['hash', hash]]).toString()
  await page.route('https://telegram.org/js/telegram-web-app.js', route => route.fulfill({
    contentType: 'application/javascript',
    body: `
      window.Telegram = { WebApp: {
        initData: ${JSON.stringify(initData)}, ready() {}, close() {}, isVersionAtLeast() { return true },
        showScanQrPopup(options, read) { read(${JSON.stringify(session.check_in_url)}) },
        LocationManager: { isLocationAvailable: true, init(callback) { callback() },
          getLocation(callback) {
            callback({ latitude: 56.2955, longitude: 43.9833, horizontal_accuracy: 8 })
          }
        }
      } }
    `,
  }))
  await page.goto('/telegram')
  await expect(page.getByRole('heading', { name: 'Привязка учётной записи' })).toBeVisible()
  await page.getByLabel('Логин', { exact: true }).fill('student')
  await page.getByRole('button', { name: 'Продолжить', exact: true }).click()
  await page.getByLabel('Пароль', { exact: true }).fill(password!)
  await page.getByRole('button', { name: 'Войти', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Расписание' })).toBeVisible()
  await page.reload()
  await page.getByRole('button', { name: 'Сканировать QR' }).click()
  await expect(page.getByRole('heading', { name: 'Проверка Telegram QR' })).toBeVisible()
  await expect(page.getByText('Илья Соколов')).toBeVisible()
  await page.getByRole('button', { name: 'Подтвердить присутствие' }).click()
  await expect(page.getByRole('status')).toContainText('Отметка сохранена')
  await page.getByRole('button', { name: 'К расписанию' }).click()
  const geoLesson = page.locator('.student-lesson').filter({ hasText: 'Проверка Telegram GEO' })
  await geoLesson.getByRole('button', { name: 'Отметиться по геолокации' }).click()
  await expect(geoLesson.getByText('Отметка сохранена')).toBeVisible()
  await page.getByRole('button', { name: 'История' }).click()
  await expect(page.getByText('Проверка Telegram QR')).toBeVisible()
  await expect(page.getByText('Проверка Telegram GEO')).toBeVisible()
  const roster = await request.get(`/api/v1/sessions/${geoSession.id}/attendance`, { headers })
  expect(await roster.json()).toMatchObject([{ student_name: 'Илья Соколов', method: 'GEO', has_location: true }])
})

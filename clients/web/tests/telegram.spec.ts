import { expect, test, type Page } from '@playwright/test'
import { moscowCalendarDay, moscowDate, type Lesson, type Session, type Tokens } from '@attendance/shared'

const botToken = process.env.TELEGRAM_BOT_TOKEN
const password = process.env.DEMO_PASSWORD

async function signIn(page: Page, login: string) {
  await page.getByLabel('Логин', { exact: true }).fill(login)
  await page.getByRole('button', { name: 'Продолжить', exact: true }).click()
  await page.getByLabel('Пароль', { exact: true }).fill(password!)
  await page.getByRole('button', { name: 'Войти', exact: true }).click()
}

test('Mini App использует логин Attendance, настройки и оба кабинета', async ({ page, request }) => {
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
  await page.setViewportSize({ width: 320, height: 760 })
  await page.route('https://telegram.org/js/telegram-web-app.js', route => route.fulfill({
    contentType: 'application/javascript',
    body: `
      window.Telegram = { WebApp: {
        initData: 'launch-context', ready() {}, isVersionAtLeast() { return true },
        colorScheme: 'dark',
        onEvent(name, callback) { window.addEventListener(name, callback) },
        offEvent(name, callback) { window.removeEventListener(name, callback) },
        BackButton: {
          show() { document.documentElement.dataset.telegramBack = 'shown' },
          hide() { delete document.documentElement.dataset.telegramBack },
          onClick(callback) { window.addEventListener('fixtureBack', callback) },
          offClick(callback) { window.removeEventListener('fixtureBack', callback) }
        },
        showScanQrPopup(options, read) { read(${JSON.stringify(session.check_in_url)}) },
        LocationManager: { isLocationAvailable: true, init(callback) { callback() },
          getLocation(callback) {
            document.documentElement.dataset.fixtureLocationRequested = 'true'
            callback({ latitude: 56.2955, longitude: 43.9833, horizontal_accuracy: 8 })
          }
        }
      } }
      document.documentElement.style.setProperty('--tg-theme-secondary-bg-color', '#282e33')
      window.addEventListener('themeChanged', () => {
        window.Telegram.WebApp.colorScheme = 'light'
        document.documentElement.style.setProperty('--tg-theme-secondary-bg-color', '#e7eaed')
      })
    `,
  }))
  await page.goto('/telegram')
  await expect(page.getByRole('heading', { name: 'Вход в кабинет' })).toBeVisible()
  await expect(page.getByText('Войти через Telegram', { exact: true })).toHaveCount(0)
  const root = page.locator('html')
  const settings = page.getByRole('dialog')
  const theme = settings.getByRole('combobox', { name: 'Оформление' })
  await expect(theme).not.toBeVisible()
  await expect(root).toHaveAttribute('data-theme', 'dark')
  await expect(root).toHaveCSS('background-color', 'rgb(40, 46, 51)')
  await signIn(page, 'student')
  await expect(page.getByRole('heading', { name: 'Расписание' })).toBeVisible()
  await expect(page.getByLabel('Период расписания')).toHaveValue('week')
  expect(await root.evaluate(element => element.scrollWidth)).toBeLessThanOrEqual(320)
  expect((await page.context().cookies()).some(cookie => cookie.name === 'attendance_refresh')).toBe(false)
  await page.getByRole('button', { name: 'Настройки' }).click()
  await expect(theme).toHaveValue('system')
  await theme.selectOption('light')
  await expect(root).toHaveCSS('background-color', 'rgb(231, 229, 223)')
  await settings.getByRole('combobox', { name: 'Язык' }).selectOption('en')
  await settings.getByRole('button', { name: 'Done' }).click()
  await expect(root).toHaveAttribute('lang', 'en')
  await expect(page.getByRole('heading', { name: 'Schedule' })).toBeVisible()
  const localisedLesson = page.locator('.student-lesson').filter({ hasText: 'Object-Oriented Design' })
  await expect(localisedLesson).toContainText('Building 1')
  const selectedDate = new Intl.DateTimeFormat('en-GB', {
    day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Europe/Moscow',
  }).format(moscowCalendarDay(moscowDate()))
  await expect(page.locator('.schedule-date time')).toHaveText(selectedDate)
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
  await page.getByRole('button', { name: 'Settings' }).click()
  await expect(settings.getByRole('combobox', { name: 'Theme' })).toHaveValue('light')
  await expect(settings.getByRole('combobox', { name: 'Language' })).toHaveValue('en')
  await settings.getByRole('combobox', { name: 'Language' }).selectOption('ru')
  await expect(theme).toHaveValue('light')
  await theme.selectOption('system')
  await settings.getByRole('button', { name: 'Готово' }).click()
  await page.evaluate(() => window.dispatchEvent(new Event('themeChanged')))
  await expect(root).toHaveAttribute('data-theme', 'light')
  await expect(root).toHaveCSS('background-color', 'rgb(231, 234, 237)')
  await signIn(page, 'student')
  await page.getByRole('button', { name: 'История', exact: true }).click()
  await page.getByRole('button', { name: 'Сканировать QR' }).click()
  await expect(page.getByRole('heading', { name: 'Проверка Telegram QR' })).toBeVisible()
  const back = page.getByRole('button', { name: 'Назад', exact: true })
  await expect(back).toBeVisible()
  await expect(root).toHaveAttribute('data-telegram-back', 'shown')
  await expect(page.getByRole('status')).toContainText('Отметка сохранена')
  await expect(root).not.toHaveAttribute('data-fixture-location-requested', 'true')
  await expect(page).toHaveURL(/\/telegram$/)
  await page.evaluate(() => window.dispatchEvent(new Event('fixtureBack')))
  await expect(page.getByRole('heading', { name: 'История', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Сканировать QR' }).click()
  await expect(page.locator('.telegram-screen').getByText('Илья Соколов')).toBeVisible()
  await expect(page.getByRole('status')).toContainText('Отметка сохранена')
  await back.click()
  await expect(page.getByRole('heading', { name: 'История', exact: true })).toBeVisible()
  await expect(page.getByText('Проверка Telegram QR')).toBeVisible()
  await expect(root).not.toHaveAttribute('data-telegram-back', 'shown')
  await page.getByRole('button', { name: 'Расписание', exact: true }).click()
  const geoLesson = page.locator('.student-lesson').filter({ hasText: 'Проверка Telegram GEO' })
  await geoLesson.getByRole('button', { name: 'Подтвердить геопозицию' }).click()
  await expect(root).toHaveAttribute('data-fixture-location-requested', 'true')
  await expect(page.getByRole('status')).toContainText('Отметка сохранена')
  await back.click()
  await expect(geoLesson.getByText('Отметка сохранена')).toBeVisible()
  await page.getByRole('button', { name: 'История' }).click()
  await expect(page.getByText('Проверка Telegram QR')).toBeVisible()
  await expect(page.getByText('Проверка Telegram GEO')).toBeVisible()
  const roster = await request.get(`/api/v1/sessions/${geoSession.id}/attendance`, { headers })
  expect(await roster.json()).toMatchObject([{ student_name: 'Илья Соколов', method: 'GEO', has_location: true }])

  await page.getByRole('button', { name: 'Выйти', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Вход в кабинет' })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Вход в кабинет' })).toBeVisible()
  await signIn(page, 'teacher')
  await expect(page.getByRole('navigation', { name: 'Кабинет преподавателя' })).toBeVisible()
  const parsedQr = page.locator('.teacher-lesson').filter({ hasText: 'Проверка Telegram QR' })
  await parsedQr.getByRole('button', { name: 'QR-код', exact: true }).click()
  await expect(page.getByRole('img', { name: 'QR-код для отметки на занятии' })).toBeVisible()
  await page.getByRole('button', { name: 'Добавить занятие' }).click()
  await expect(page.getByRole('dialog').getByRole('combobox', { name: 'Группа' })).toBeVisible()
})

import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import type { Lesson, Session, Tokens } from '@attendance/shared'

const password = process.env.DEMO_PASSWORD
const api = '/api/v1'
const telegramSdk = 'https://telegram.org/js/telegram-web-app.js'

test.skip(!process.env.TELEGRAM_BOT_TOKEN, 'Set a test Telegram token for the isolated QA server')

async function signIn(page: Page) {
  await page.getByLabel('Логин', { exact: true }).fill('student')
  await page.getByRole('button', { name: 'Продолжить', exact: true }).click()
  await page.getByLabel('Пароль', { exact: true }).fill(password!)
  await page.getByRole('button', { name: 'Войти', exact: true }).click()
  await expect(page.getByRole('navigation', { name: 'Кабинет студента' })).toBeVisible()
}

async function teacherHeaders(request: APIRequestContext) {
  const login = await request.post(`${api}/auth/login`, { data: { login: 'teacher', password } })
  expect(login.ok()).toBeTruthy()
  return { Authorization: `Bearer ${((await login.json()) as Tokens).access_token}` }
}

async function openLesson(request: APIRequestContext, headers: Record<string, string>, subject: string) {
  const options = await request.get(`${api}/schedule/options`, { headers })
  expect(options.ok()).toBeTruthy()
  const { groups, buildings } = await options.json()
  const group = groups.find((item: { name: string }) => item.name === 'ИВТ-301')
  expect(group).toBeTruthy()
  const now = new Date()
  const lesson = await request.post(`${api}/schedule`, { headers, data: {
    subject, group_id: group.id, building_id: buildings[0].id, room: '101',
    starts_at: now.toISOString(), ends_at: new Date(now.getTime() + 55 * 60_000).toISOString(),
  } })
  expect(lesson.ok()).toBeTruthy()
  const session = await request.post(`${api}/sessions`, {
    headers, data: { schedule_id: ((await lesson.json()) as Lesson).id, open_now: true },
  })
  expect(session.ok()).toBeTruthy()
  return await session.json() as Session
}

async function mockTelegram(page: Page, methods = '') {
  await page.route(telegramSdk, route => route.fulfill({
    contentType: 'application/javascript',
    body: `
      window.Telegram = { WebApp: {
        initData: 'acceptance-fixture', ready() {}, isVersionAtLeast() { return true },
        colorScheme: 'light', ${methods}
      } }
    `,
  }))
}

test('6.5.3 Mini App запрашивает повторный вход после истечения сессии', async ({ page, request }) => {
  const browserSession = await teacherHeaders(request)
  await mockTelegram(page)
  await page.goto('/telegram')
  await signIn(page)
  await page.route(`**${api}/student/attendance?*`, route => route.fulfill({
    status: 401,
    json: { code: 'UNAUTHENTICATED', message: 'Войдите в свой аккаунт.', request_id: 'expiry-fixture' },
  }), { times: 1 })

  await page.getByRole('button', { name: 'История' }).click()
  await expect(page.getByRole('heading', { name: 'Вход в кабинет' })).toBeVisible()
  await expect(page.getByText('Срок входа истёк. Войдите снова.')).toBeVisible()
  await signIn(page)
  const independent = await request.get(`${api}/schedule`, { headers: browserSession })
  expect(independent.ok()).toBeTruthy()
})

test('6.5.24 сканер Mini App отклоняет посторонний QR', async ({ page, request }) => {
  const teacher = await teacherHeaders(request)
  const subject = 'Проверка постороннего QR'
  const session = await openLesson(request, teacher, subject)
  await mockTelegram(page, `
    scans: ['https://example.test/other', ${JSON.stringify(session.check_in_url)}],
    showScanQrPopup(_options, read) { read(this.scans.shift()) }
  `)
  await page.goto('/telegram')
  await signIn(page)
  const requests: string[] = []
  page.on('request', request => {
    const path = new URL(request.url()).pathname
    if (path.startsWith(`${api}/attendance/`)) requests.push(path)
  })
  const scan = page.getByRole('button', { name: 'Сканировать QR' })
  await scan.click()
  await expect(page.getByText('Этот код не распознан.', { exact: false })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Расписание' })).toBeVisible()
  expect(requests).toEqual([])

  await scan.click()
  await expect(page.getByRole('heading', { name: subject })).toBeVisible()
  await expect(page.getByRole('status')).toContainText('Отметка сохранена')
  await expect(page).toHaveURL(/\/telegram$/)
  expect(requests).toEqual([`${api}/attendance/qr/preview`, `${api}/attendance/qr`])
})

test('6.5.25 Mini App использует координаты браузера, если Telegram не сообщил точность', async ({
  page, context, request,
}) => {
  const teacher = await teacherHeaders(request)
  const subject = 'Проверка резервной геолокации'
  const session = await openLesson(request, teacher, subject)
  const location = { latitude: 56.2955, longitude: 43.9833, accuracy: 8 }
  await context.grantPermissions(['geolocation'])
  await context.setGeolocation(location)
  await mockTelegram(page, `
    LocationManager: { isLocationAvailable: true, init(callback) { callback() },
      getLocation(callback) {
        callback({ latitude: 1, longitude: 1, horizontal_accuracy: null })
      }
    }
  `)
  await page.goto('/telegram')
  await signIn(page)
  const geoRequest = page.waitForRequest(
    request => new URL(request.url()).pathname === `${api}/attendance/geo` && request.method() === 'POST',
  )
  const lesson = page.locator('.student-lesson').filter({ hasText: subject })
  await lesson.getByRole('button', { name: 'Подтвердить геопозицию' }).click()
  const expectedPoint = { latitude: location.latitude, longitude: location.longitude, horizontal_accuracy: 8 }
  expect((await geoRequest).postDataJSON()).toEqual({ schedule_id: session.schedule_id, ...expectedPoint })
  await expect(page.getByRole('status')).toContainText('Отметка сохранена')
  await page.getByRole('button', { name: 'Назад', exact: true }).click()
  await expect(lesson.getByText('Отметка сохранена')).toBeVisible()

  const rosterPath = `${api}/sessions/${session.id}/attendance`
  const roster = await request.get(rosterPath, { headers: teacher })
  expect(roster.ok()).toBeTruthy()
  const [mark] = await roster.json()
  expect(mark.has_location).toBe(true)
  const point = await request.get(`${rosterPath}/${mark.student_id}/location`, { headers: teacher })
  expect(point.ok()).toBeTruthy()
  expect(await point.json()).toMatchObject(expectedPoint)
})

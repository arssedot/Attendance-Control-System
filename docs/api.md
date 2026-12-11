# REST API Attendance v1

Префикс `/api/v1`. Тело запроса и ответа в JSON. Все даты в ISO 8601, часы в UTC. Идентификаторы ресурсов являются UUID. Авторизация `Authorization: Bearer <access_token>`. Ошибки имеют поля `code`, `message`, `request_id`. Запросы списков принимают `limit` (1–100) и `offset` (0–10000).

| Метод и путь | Доступ | Запрос | Результат |
| --- | --- | --- | --- |
| POST /auth/login | Все | `login`, `password` | `user`, `access_token`, `expires_in` и refresh JWT в HttpOnly cookie |
| POST /auth/refresh | Refresh JWT в cookie | Пустой объект | Новый access JWT в ответе и обновлённый refresh JWT в cookie |
| POST /auth/logout | Refresh JWT в cookie | Пустой объект | 204, отзыв сессии входа и очистка cookie |
| POST /auth/telegram | Данные запуска Telegram | `init_data` | `user`, `access_token`, `expires_in` для привязанного аккаунта. 404 с `TELEGRAM_NOT_LINKED`, если требуется привязка |
| POST /auth/telegram/link | Данные запуска Telegram | `init_data`, `login`, `password`, необязательное `replace_existing` | Привязка 1:1 и access JWT по роли. `replace_existing: true` меняет кабинет после проверки пароля. 409, если кабинет уже связан с другим Telegram |
| POST /auth/telegram/logout | Access JWT | — | 204, отзыв текущей сессии Mini App |
| GET /schedule | Обе роли | `date` (день по Москве, по умолчанию сегодня), `days` (1–7), пагинация | Занятия роли с источником, признаком ручной правки, геозоной и состоянием сессии |
| POST /schedule/import | Обе роли | `week` (дата в выбранной неделе) | Состояние импорта расписания учётной записи в ННГУ: `LOCAL`, `LOADING`, `READY`, `STALE` или `UNAVAILABLE` |
| GET /schedule/options | Преподаватель | — | Списки групп и корпусов для формы занятия |
| POST /schedule | Преподаватель | `subject`, `room`, `group_id`, `building_id`, `starts_at`, `ends_at` | 201 и добавленное занятие |
| PATCH /schedule/{id} | Владелец | Те же поля. Для импортированной пары группа задана источником | Обновлённое занятие. 409 после выпуска первого QR |
| POST /sessions | Преподаватель | `schedule_id`, `ttl_minutes`, `late_after_minutes`, `open_now` | 201 при создании, текущая сессия при повторе. `open_now: true` открывает сессию в выбранный момент вне зависимости от времени пары |
| GET /sessions/{id} | Владелец | — | Сессия с `qr_image` в PNG data URI и `check_in_url`, когда регистрация открыта |
| PATCH /sessions/{id} | Владелец | `ttl_minutes` и/или `late_after_minutes`, либо `close: true`. `renew: true` с `ttl_minutes` выпускает новый код, включая закрытые сессии | Обновлённая сессия с тем же журналом |
| GET /sessions/{id}/attendance | Владелец | Пагинация | Отметки с именами, идентификаторами студентов и признаком `has_location` |
| GET /sessions/{id}/attendance/{student_id}/location | Владелец | — | Координаты, погрешность в метрах и название корпуса. 404, если точка отсутствует |
| POST /attendance/qr/preview | Студент | `token` | Имя авторизованного студента, занятие и уже сохранённая отметка при наличии |
| POST /attendance/qr | Студент | `token`, `latitude`, `longitude`, `horizontal_accuracy` (м) | 200 и отметка после проверки QR и геозоны. Допустимый повтор возвращает исходную отметку |
| POST /attendance/geo | Студент | `schedule_id`, `latitude`, `longitude`, `horizontal_accuracy` (м) | 200 и отметка с временем, способом и статусом. Допустимый повтор возвращает исходную отметку |
| GET /student/attendance | Студент | Пагинация | Личная история с названиями занятий |

401 означает, что нужна действующая авторизация, 403 означает запрет для роли, 404 для отсутствующего или недоступного ресурса, 409 для неподходящего состояния, 422 для недопустимых данных, QR или геопозиции. 429 возвращает `Retry-After` для ограниченных запросов. Swagger UI доступен по `/docs`, машиночитаемый контракт по `/openapi.json`.

Telegram-авторизация принимает подписанные данные запуска возрастом до пяти минут и выдаёт access JWT на 15 минут. Mini App держит JWT в памяти. Если данные запуска истекли, пользователь открывает Mini App из бота снова. Вход и привязка доступны при настроенном Telegram. [Проверка данных запуска](https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app)

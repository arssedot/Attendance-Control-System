import type { Coordinates } from '@attendance/shared'

export function currentPosition(): Promise<Coordinates> {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error('Геолокация недоступна. Откройте ссылку в браузере по HTTPS на телефоне.'))
      return
    }
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => resolve({
        latitude: coords.latitude, longitude: coords.longitude, horizontal_accuracy: coords.accuracy,
      }),
      error => reject(new Error(error.code === 1
        ? 'Разрешите геолокацию для Attendance в настройках браузера и повторите попытку.'
        : 'Не удалось определить геопозицию. Проверьте, включена ли геолокация на телефоне.')),
      { enableHighAccuracy: true, maximumAge: 0, timeout: 12_000 },
    )
  })
}

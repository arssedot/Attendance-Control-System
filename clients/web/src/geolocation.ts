import { bestPosition, type Coordinates } from '@attendance/shared'

export function currentPosition(maxAccuracy?: number | null): Promise<Coordinates> {
  if (!navigator.geolocation) {
    return Promise.reject(new Error('Геолокация недоступна. Откройте ссылку в браузере по HTTPS на телефоне.'))
  }
  return bestPosition((report, fail) => {
    const watchId = navigator.geolocation.watchPosition(
      ({ coords }) => report({
        latitude: coords.latitude, longitude: coords.longitude, horizontal_accuracy: coords.accuracy,
      }),
      error => {
        if (error.code === error.PERMISSION_DENIED) {
          fail(new Error('Разрешите точную геопозицию для браузера и площадки Attendance.'))
        }
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 12_000 },
    )
    return () => navigator.geolocation.clearWatch(watchId)
  }, maxAccuracy)
}

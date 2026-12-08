import type { Coordinates } from './api'

type Watch = (
  onPosition: (point: Coordinates) => void,
  onError: (cause: Error) => void,
) => (() => void) | Promise<() => void>

export function bestPosition(watch: Watch, maxAccuracy: number | null | undefined): Promise<Coordinates> {
  const target = maxAccuracy ?? 150
  return new Promise((resolve, reject) => {
    let best: Coordinates | undefined
    let stop: (() => void) | undefined
    let finished = false
    function finish(error?: Error) {
      if (finished) return
      finished = true
      clearTimeout(timer)
      stop?.()
      if (error) reject(error)
      else if (best) resolve(best)
      else reject(new Error('Устройство не сообщило точную геопозицию. Проверьте настройки и попробуйте снова.'))
    }

    const timer = setTimeout(finish, 12_000)
    void Promise.resolve().then(() => watch(point => {
      const accuracy = point.horizontal_accuracy
      if (finished || !Number.isFinite(accuracy) || accuracy <= 0 || accuracy > 100_000) return
      if (!best || accuracy < best.horizontal_accuracy) best = point
      if (accuracy <= target) finish()
    }, finish)).then(cleanup => {
      if (finished) cleanup()
      else stop = cleanup
    }, () => finish(new Error('Не удалось получить геопозицию. Проверьте разрешение на точную геопозицию.')))
  })
}

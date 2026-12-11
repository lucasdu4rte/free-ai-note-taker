import { Notification } from 'electron'

// A notification nobody holds on to can be garbage-collected before the user clicks it, and the click is lost.
const onScreen = new Set<Notification>()

export function notify(title: string, body: string, onClick: () => void) {
  if (!Notification.isSupported()) return
  const notification = new Notification({ title, body })
  onScreen.add(notification)
  notification.on('close', () => onScreen.delete(notification))
  notification.on('click', () => {
    onScreen.delete(notification)
    onClick()
  })
  notification.show()
}

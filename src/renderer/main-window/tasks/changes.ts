// The meeting view and the meeting list tell here that the tasks may have changed, and the tasks view listens.
// Neither side imports the other, so there is no import cycle between the two areas.
type Listener = () => void

const listeners: Listener[] = []

export const onTasksChanged = (listener: Listener) => listeners.push(listener)

export const tasksChanged = () => listeners.forEach((listener) => listener())

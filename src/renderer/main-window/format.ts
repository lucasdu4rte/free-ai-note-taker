import { getLocale, t } from '../../shared/i18n.ts'
import type { MessageParams } from '../../shared/i18n.ts'
import type { MeetingInfo, Step } from '../../shared/types.ts'

export const stepLabel = (step: Step) => t(`step.${step}`)
export const countText = (key: string, n: number, params: MessageParams = {}) => t(n === 1 ? `${key}.one` : `${key}.many`, { n, ...params })

export const errorText = (error: unknown) => (error as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

export function formatWhen(id: string) {
  const [date, time] = id.split(' ')
  return formatDayAndHour(date, time.slice(0, 5).replace('-', ':'))
}

export function formatMoment(isoDate: string) {
  const moment = new Date(isoDate)
  return formatDayAndHour(moment.toLocaleDateString('sv'), moment.toLocaleTimeString('sv').slice(0, 5))
}

function formatDayAndHour(date: string, hour: string) {
  const today = new Date()
  const yesterday = new Date(Date.now() - 86_400_000)
  if (date === today.toLocaleDateString('sv')) return t('when.today', { time: hour })
  if (date === yesterday.toLocaleDateString('sv')) return t('when.yesterday', { time: hour })
  const day = new Date(`${date}T00:00:00`)
  return `${day.toLocaleDateString(getLocale(), { weekday: 'short', day: '2-digit', month: '2-digit' })}, ${hour}`
}

export const titleOf = (meeting: Pick<MeetingInfo, 'id' | 'title'>) => meeting.title || t('meeting.untitled', { when: formatWhen(meeting.id) })

import { t } from '../../shared/i18n.ts'
import { SUMMARY_STYLES } from '../../shared/summary-writing.ts'

export const summaryStyleName = (style: string) => t(`summaryStyle.${style}`)
export const summaryStyleOptions = () => SUMMARY_STYLES.map((style) => new Option(summaryStyleName(style), style))

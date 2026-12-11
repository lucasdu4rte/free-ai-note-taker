import { t } from '../../shared/i18n.ts'
import { $, el, icon, iconButton } from './dom.ts'

/** Shows a warning above the whole window, in every view, until the user closes it. */
export function showAppNotice(text: string) {
  const notice = el('p', { className: 'notice', innerHTML: icon('alert') })
  notice.append(
    el('span', { textContent: text }),
    iconButton('x', t('notice.dismiss'), () => notice.remove()),
  )
  $('#app-notices').append(notice)
}

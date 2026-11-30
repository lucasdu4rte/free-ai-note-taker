import { t } from './i18n.js'

const TRANSLATED_ATTRIBUTES = ['title', 'aria-label', 'placeholder']

// Only the element's own text changes, so the icons and hints nested inside it stay.
function setOwnText(node, text) {
  const textNode = [...node.childNodes].find((child) => child.nodeType === Node.TEXT_NODE && child.textContent.trim())
  if (textNode) textNode.textContent = text
  else node.append(text)
}

export function translateStatic(root) {
  for (const node of root.querySelectorAll('[data-i18n]')) setOwnText(node, t(node.dataset.i18n))
  for (const attribute of TRANSLATED_ATTRIBUTES) {
    for (const node of root.querySelectorAll(`[data-i18n-${attribute}]`)) node.setAttribute(attribute, t(node.getAttribute(`data-i18n-${attribute}`)))
  }
}

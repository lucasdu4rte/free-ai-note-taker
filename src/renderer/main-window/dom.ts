export type Line = [text: string | null, tone: string]
export type IconName = keyof typeof ICON_PATHS

export const { api } = window
export const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!

export async function withLoading<T>(button: HTMLButtonElement, task: () => Promise<T>) {
  button.disabled = true
  button.classList.add('loading')
  try {
    return await task()
  } finally {
    button.classList.remove('loading')
    button.disabled = false
  }
}

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...children: (Node | string | undefined)[]): HTMLElementTagNameMap[K] {
  const node = Object.assign(document.createElement(tag), props)
  node.append(...children.filter((child) => child !== undefined))
  return node
}

const ICON_PATHS = {
  monitor: '<rect x="3" y="4" width="18" height="12" rx="2"></rect><path d="M8 20h8M12 16v4"></path>',
  cloud: '<path d="M17.5 19H9a7 7 0 1 1 6.7-9h1.8a4.5 4.5 0 1 1 0 9Z"></path>',
  ok: '<circle cx="12" cy="12" r="9"></circle><path d="m8 12.5 2.8 2.8L16 9.5"></path>',
  alert: '<circle cx="12" cy="12" r="9"></circle><path d="M12 7.5V13M12 16.5h.01"></path>',
  key: '<circle cx="8" cy="15" r="4"></circle><path d="m11 12 9-9M16 7l3 3"></path>',
  download: '<path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M4 19h16"></path>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5"></path>',
  x: '<path d="M6 6l12 12M18 6 6 18"></path>',
  box: '<path d="M12 3 4 7v10l8 4 8-4V7l-8-4ZM4 7l8 4 8-4M12 11v10"></path>',
  bolt: '<path d="M13 2 4 14h7l-1 8 9-12h-7l1-8Z" fill="currentColor" stroke="none"></path>',
  target: '<circle cx="12" cy="12" r="9"></circle><circle cx="12" cy="12" r="4"></circle>',
}
export const icon = (name: IconName, size = 16) =>
  `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICON_PATHS[name]}</svg>`
export const iconButton = (name: IconName, label: string, onclick: () => void) =>
  el('button', { type: 'button', className: 'icon-btn', ariaLabel: label, title: label, innerHTML: icon(name), onclick })

import { latestOnly } from '../../../shared/search.ts'
import type { MeetingSearchHits } from '../../../shared/types.ts'
import { $, api } from '../dom.ts'
import { errorText } from '../format.ts'
import { showView } from '../navigation.ts'

/** What the list shows in place of the meetings while the search box has text. */
export interface ShownSearch {
  query: string
  results: MeetingSearchHits[]
  error?: string
}

const TYPING_PAUSE_MS = 200

let shownSearch: ShownSearch | undefined
let typingTimer: number | undefined
let showResults = () => {}

const box = () => $<HTMLInputElement>('#search')
const typedQuery = () => box().value.trim()

function show(search: ShownSearch | undefined) {
  shownSearch = search
  showResults()
}

const answers = latestOnly(
  (query: string) => api.searchMeetings(query),
  (query, results) => show({ query, results }),
)

export const currentSearch = () => shownSearch

/** Asks again for what is in the box, after the meetings changed. */
export function refreshSearch() {
  const query = typedQuery()
  if (!query) return
  answers.ask(query).catch((error) => show({ query, results: [], error: errorText(error) }))
}

function searchAfterTyping() {
  clearTimeout(typingTimer)
  // What is on its way answers a text the box no longer has.
  answers.cancel()
  if (typedQuery()) {
    typingTimer = setTimeout(refreshSearch, TYPING_PAUSE_MS)
    return
  }
  show(undefined)
}

function clearSearch() {
  box().value = ''
  searchAfterTyping()
}

function isFindShortcut(event: KeyboardEvent) {
  const [modifier, otherModifier] = api.platform === 'darwin' ? [event.metaKey, event.ctrlKey] : [event.ctrlKey, event.metaKey]
  return modifier && !otherModifier && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f'
}

function focusSearch() {
  showView('meetings')
  box().focus()
  box().select()
}

export function initSearch(onChange: () => void) {
  showResults = onChange
  box().oninput = searchAfterTyping
  box().onkeydown = (event) => {
    if (event.key !== 'Escape' || !box().value) return
    event.preventDefault()
    clearSearch()
  }
  window.addEventListener('keydown', (event) => {
    // Already prevented means another part of the app is reading the keys, like the shortcut being recorded.
    if (!isFindShortcut(event) || event.defaultPrevented || document.querySelector('dialog[open]')) return
    event.preventDefault()
    focusSearch()
  })
}

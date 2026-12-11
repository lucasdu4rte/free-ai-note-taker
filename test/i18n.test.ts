import assert from 'node:assert/strict'
import { test } from 'node:test'
import { getLocale, languageLabel, resolveUiLocale, setLocale, t } from '../src/shared/i18n.ts'
import { MESSAGES } from '../src/shared/messages.ts'

test('the app language follows the system unless the user picked one', () => {
  assert.equal(resolveUiLocale('system', ['pt-PT', 'en-US']), 'pt-BR')
  assert.equal(resolveUiLocale('system', ['de-DE', 'en-GB']), 'en')
  assert.equal(resolveUiLocale('system', ['de-DE']), 'en')
  assert.equal(resolveUiLocale('en', ['pt-BR']), 'en')
  assert.equal(resolveUiLocale('pt-BR', ['en-US']), 'pt-BR')
})

test('every language has the same messages and placeholders as Portuguese', () => {
  const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort()
  const portuguese: Record<string, string> = MESSAGES['pt-BR']
  for (const [locale, messages] of Object.entries(MESSAGES)) {
    assert.deepEqual(Object.keys(messages).sort(), Object.keys(MESSAGES['pt-BR']).sort(), locale)
    for (const [key, text] of Object.entries(messages)) assert.deepEqual(placeholders(text), placeholders(portuguese[key]), `${locale} ${key}`)
  }
})

test('every singular message has its plural', () => {
  const keys = Object.keys(MESSAGES['pt-BR'])
  for (const key of keys.filter((name) => name.endsWith('.one'))) assert.ok(keys.includes(key.replace(/\.one$/, '.many')), key)
})

test('messages fill their placeholders in the current language', () => {
  const previous = getLocale()
  try {
    setLocale('en')
    assert.equal(t('status.transcribingLocal', { i: 2, n: 5 }), 'Transcribing (local) 2/5')
    assert.equal(languageLabel('pt'), 'Portuguese')
    setLocale('pt-BR')
    assert.equal(t('status.transcribingLocal', { i: 2, n: 5 }), 'Transcrevendo (local) 2/5')
    assert.equal(languageLabel('en'), 'Inglês')
    assert.equal(t('missing.key'), 'missing.key')
  } finally {
    setLocale(previous)
  }
})

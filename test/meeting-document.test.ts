import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { meetingDocument, pdfFileName } from '../src/main/meetings/meeting-document.ts'
import { setLocale } from '../src/shared/i18n.ts'

setLocale('pt-BR')

const ID = '2026-11-10 14-30-00'

function meetingFixture(files: Record<string, string>) {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'free-ai-document-')), ID)
  fs.mkdirSync(dir)
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text)
  return dir
}

test('the PDF is named after the day and the title of the meeting', () => {
  assert.equal(pdfFileName(ID, 'Planejamento do trimestre'), '2026-11-10 Planejamento do trimestre.pdf')
  assert.equal(pdfFileName(ID, ''), '2026-11-10 14-30.pdf')
})

test('characters a file name cannot have are left out of it', () => {
  assert.equal(pdfFileName(ID, 'Custos: Q3/Q4 <rascunho> "final"?*|\\'), '2026-11-10 Custos Q3 Q4 rascunho final.pdf')
  assert.equal(pdfFileName(ID, '  ...  '), '2026-11-10 14-30.pdf')
  assert.equal(pdfFileName(ID, 'Linha\tcom\nquebras.'), '2026-11-10 Linha com quebras.pdf')
  assert.equal(pdfFileName(ID, 'a'.repeat(300)).length, '2026-11-10 '.length + 100 + '.pdf'.length)
})

test('the document carries the title, the date, the summary and then the transcript', () => {
  const { html, fileName } = meetingDocument(
    meetingFixture({ 'resumo.md': '# Planejamento\n\n## Decisões\n- Escopo **fechado**\n- [x] Revisar o contrato', 'transcricao.md': '[00:01] Bom dia\n[00:05] Vamos falar do contrato' }),
    ID,
  )

  assert.equal(fileName, '2026-11-10 Planejamento.pdf')

  assert.match(html, /^<!doctype html>\n<html lang="pt-BR">/)
  assert.match(html, /<title>Planejamento<\/title>/)
  assert.match(html, /<h1>Planejamento<\/h1>\n<p class="meta">terça-feira, 10 de novembro de 2026 às 14:30<\/p>\n<h2>Decisões<\/h2>/)
  assert.match(html, /<li>Escopo <strong>fechado<\/strong><\/li>/)
  assert.match(html, /<p class="task">☑ Revisar o contrato<\/p>\n<h2>Transcrição<\/h2>\n<p class="line"><span class="time">\[00:01\]<\/span> Bom dia<\/p>/)
})

test('the document keeps who said each line', () => {
  const { html } = meetingDocument(
    meetingFixture({ 'transcricao.md': '[00:01] Lucas: Bom dia\n[00:05] Participantes: Bom dia, Lucas\n[00:09] hm', 'falantes.json': '{"me":"Lucas","others":"Participantes"}' }),
    ID,
  )

  assert.match(html, /<p class="line"><span class="time">\[00:01\]<\/span> <span><strong class="speaker">Lucas:<\/strong> Bom dia<\/span><\/p>/)
  assert.match(html, /<span><strong class="speaker">Participantes:<\/strong> Bom dia, Lucas<\/span>/)
  assert.match(html, /<p class="line"><span class="time">\[00:09\]<\/span> hm<\/p>/)
})

test('the name the user gave the meeting wins over the title in the summary', () => {
  const { html, fileName } = meetingDocument(meetingFixture({ 'titulo.txt': 'Kickoff & alinhamento', 'resumo.md': '# Planejamento\n\ntexto' }), ID)

  assert.equal(fileName, '2026-11-10 Kickoff & alinhamento.pdf')
  assert.match(html, /<h1>Kickoff &amp; alinhamento<\/h1>/)
  assert.doesNotMatch(html, /Planejamento/)
})

test('a meeting that only has the raw transcript is exported with a title made from its date', () => {
  const { html, fileName } = meetingDocument(meetingFixture({ 'transcricao-bruta.md': '[00:01] Bom dia' }), ID)

  assert.equal(fileName, '2026-11-10 14-30.pdf')
  assert.match(html, /<h1>Reunião de 10\/11\/2026, 14:30<\/h1>/)
  assert.match(html, /<span class="time">\[00:01\]<\/span> Bom dia/)
})

test('the document runs no script and loads nothing from outside, whatever the meeting text says', () => {
  const { html } = meetingDocument(
    meetingFixture({
      'titulo.txt': '</title><script>alert(1)</script>',
      'resumo.md': '## <img src="https://example.com/x.png" onerror="alert(1)">\n- <link rel="stylesheet" href="https://example.com/x.css">',
      'transcricao.md': '[00:03] <script src="https://example.com/x.js"></script> & </style><script>alert(2)</script>',
    }),
    ID,
  )

  assert.match(html, /<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'" \/>/)
  assert.doesNotMatch(html, /<script|<img|<link|<iframe|javascript:/i)
  assert.equal(html.match(/<\/style>/g)?.length, 1)
  assert.equal(html.match(/<\/title>/g)?.length, 1)
  assert.match(html, /&lt;script src=&quot;https:\/\/example.com\/x.js&quot;&gt;&lt;\/script&gt; &amp; &lt;\/style&gt;/)
})

test('a meeting without summary and without transcript has nothing to export', () => {
  assert.throws(() => meetingDocument(meetingFixture({}), ID), /ainda não tem resumo nem transcrição/)
})

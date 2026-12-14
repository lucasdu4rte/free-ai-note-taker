import assert from 'node:assert/strict'
import { test } from 'node:test'
import { meetingHtml } from '../src/shared/meeting-html.ts'

const SUMMARY = `# Planejamento da sprint 42

## Resumo
O time fechou o **escopo** da sprint.

## Decisões
- Lançamento adiado para 15/11
- Contrato **renovado** por um ano

## Próximos passos
- [ ] Terminar a integração com o Teams — João, sex
- [x] Revisar o contrato — Maria`

const TRANSCRIPT = '[00:04] Bom dia.\n\nlinha sem marca\n[1:02:05] Tchau.'

test('a summary becomes a title, headings, lists, tasks with boxes and bold', () => {
  assert.equal(
    meetingHtml({ summary: SUMMARY }),
    [
      '<h1>Planejamento da sprint 42</h1>',
      '<h2>Resumo</h2>',
      '<p>O time fechou o <strong>escopo</strong> da sprint.</p>',
      '<h2>Decisões</h2>',
      '<ul><li>Lançamento adiado para 15/11</li><li>Contrato <strong>renovado</strong> por um ano</li></ul>',
      '<h2>Próximos passos</h2>',
      '<p class="task">☐ Terminar a integração com o Teams — João, sex</p>',
      '<p class="task">☑ Revisar o contrato — Maria</p>',
    ].join('\n'),
  )
})

test('a transcript becomes one paragraph per line, with its time mark', () => {
  assert.equal(
    meetingHtml({ transcript: TRANSCRIPT }),
    ['<p class="line"><span class="time">[00:04]</span> Bom dia.</p>', '<p class="line">linha sem marca</p>', '<p class="line"><span class="time">[1:02:05]</span> Tchau.</p>'].join('\n'),
  )
})

test('a line that says who spoke keeps the speaker, set apart from what was said', () => {
  const speakers = { me: 'Ana <b>', others: 'Participantes' }
  const transcript = '[00:04] Ana <b>: Bom dia.\n[00:09] Participantes: Bom dia, Ana.\n[00:12] Resumindo: nada.\nParticipantes: sem marca'

  assert.equal(
    meetingHtml({ transcript, speakers }),
    [
      '<p class="line"><span class="time">[00:04]</span> <span><strong class="speaker">Ana &lt;b&gt;:</strong> Bom dia.</span></p>',
      '<p class="line"><span class="time">[00:09]</span> <span><strong class="speaker">Participantes:</strong> Bom dia, Ana.</span></p>',
      '<p class="line"><span class="time">[00:12]</span> Resumindo: nada.</p>',
      '<p class="line">Participantes: sem marca</p>',
    ].join('\n'),
  )
  assert.equal(meetingHtml({ transcript: '[00:09] Participantes: Bom dia.' }), '<p class="line"><span class="time">[00:09]</span> Participantes: Bom dia.</p>')
})

test('a list interrupted by a paragraph starts over as a new list', () => {
  assert.equal(meetingHtml({ summary: '## Tópicos\n- um\n- dois\nparágrafo\n1. três' }), '<h2>Tópicos</h2>\n<ul><li>um</li><li>dois</li></ul>\n<p>parágrafo</p>\n<ul><li>três</li></ul>')
})

test('a whole meeting gets the given title and date, then the summary, then the transcript under its heading', () => {
  const html = meetingHtml({ title: 'Sprint 42 (renomeada)', subtitle: 'terça-feira, 10 de novembro de 2026', summary: SUMMARY, transcript: TRANSCRIPT, transcriptHeading: 'Transcrição' })
  const order = ['<h1>Sprint 42 (renomeada)</h1>', '<p class="meta">terça-feira, 10 de novembro de 2026</p>', '<h2>Resumo</h2>', '<h2>Transcrição</h2>', '<span class="time">[00:04]</span>'].map(
    (piece) => html.indexOf(piece),
  )

  assert.ok(!order.includes(-1), html)
  assert.deepEqual(
    order,
    [...order].sort((a, b) => a - b),
  )
  assert.ok(!html.includes('Planejamento da sprint 42'))
})

test('text written by the AI or heard by the speech recognition never becomes markup', () => {
  const html = meetingHtml({
    title: '<img src=x onerror=alert(1)>',
    subtitle: '"hoje" & <b>amanhã</b>',
    summary: '# ignorado\n\n## <script>alert("h2")</script>\n- **<i>negrito</i>** & Cia\n- [ ] <a href="javascript:alert(1)">tarefa</a>\ntexto com <script>alert(1)</script>',
    transcript: '[00:03] <script>alert(1)</script> & "aspas" \'simples\'\n<iframe src="https://example.com"></iframe>',
    transcriptHeading: '<Transcrição>',
  })

  assert.doesNotMatch(html, /<(?!\/?(?:h1|h2|p|ul|li|strong|span)\b)/)
  assert.doesNotMatch(html, /<[a-z0-9]+ (?!class="(?:meta|task|line|time)">)/)
  assert.match(html, /<p class="line"><span class="time">\[00:03\]<\/span> &lt;script&gt;alert\(1\)&lt;\/script&gt; &amp; &quot;aspas&quot; &#39;simples&#39;<\/p>/)
  assert.match(html, /<li><strong>&lt;i&gt;negrito&lt;\/i&gt;<\/strong> &amp; Cia<\/li>/)
  assert.match(html, /<h1>&lt;img src=x onerror=alert\(1\)&gt;<\/h1>/)
})

test('a meeting with nothing written yet gives no markup', () => {
  assert.equal(meetingHtml({}), '')
  assert.equal(meetingHtml({ summary: '', transcript: '' }), '')
})

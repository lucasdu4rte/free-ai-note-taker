# Backup no Google Drive e importação — plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Copiar cada reunião para o Google Drive do usuário, restaurar do Drive numa instalação nova e importar reuniões de uma pasta.

**Architecture:** Quatro módulos novos sem Electron dentro (testáveis com `node --test`): `meeting-import.js` (pasta → reuniões), `google-auth.js` (login OAuth de app desktop com PKCE e loopback), `drive.js` (cliente REST v3 com `fetch`) e `backup.js` (manifesto, o que mudou, rodada de backup, restauração, agendador). `main.js` só liga IPC, arquivos de estado e gatilhos; a seção nova das Configurações fica em `index.html`/`renderer.js`.

**Tech Stack:** Electron 45 (ESM, sem bundler), Node 24 `node:test`, Google Drive API v3 e OAuth 2.0 por `fetch` (sem `googleapis`).

**Spec:** `docs/superpowers/specs/2026-11-30-meetings-backup-design.md`

## Global Constraints

- Nenhuma dependência nova em `package.json`.
- Escopo OAuth único: `https://www.googleapis.com/auth/drive.file`.
- Credenciais só de `GOOGLE_OAUTH_CLIENT_ID` / `GOOGLE_OAUTH_CLIENT_SECRET` ou de `src/google-oauth.json` (no `.gitignore`); nunca no repositório.
- Refresh token guardado com `safeStorage` em `userData/google-drive.json`; access token só em memória.
- Manifesto em `userData/drive-backup.json`.
- Pasta raiz no Drive: nome `Free AI Note Taker`, `appProperties { app: 'free-ai-note-taker', role: 'root' }`; pasta de reunião: nome = id, `appProperties { meetingId, complete, title, minutes }`. Achar sempre por `appProperties`, nunca por nome.
- Upload multipart até 5 MB; acima, resumível em partes de 8 MB (múltiplo de 256 KB).
- Download e importação passam por `.<id>.part/` e só viram `<id>/` no fim.
- Nunca sobrescrever uma reunião que já existe no computador.
- Pular a reunião sendo gravada e as que estão em processamento.
- Toda string de interface nova em `src/messages.js`, pt-BR e en (o teste `every language has the same messages` cobra).
- Estilo do repo: sem comentário óbvio, early return, sem ternário aninhado, commits Conventional Commits em inglês.

## Review Focus

- Internet cai no meio do upload do `audio.wav`: a próxima rodada envia de novo sem criar um segundo `audio.wav` no Drive. Teste na Task 3 (`a resumable upload retries a chunk after a 5xx`) e na Task 4 (`a failed round leaves the meeting incomplete and the next one finishes it`).
- O usuário renomeia ou move a pasta "Free AI Note Taker" no Drive: o backup continua na mesma pasta. Teste na Task 4 (`the root folder is found by appProperties, not by name`).
- Download interrompido na restauração: nenhuma reunião pela metade aparece, e a próxima tentativa limpa o `.part`. Teste na Task 5 (`an interrupted restore leaves no meeting folder and is retried cleanly`).
- Acesso revogado no Google (`invalid_grant`): o app mostra "reconecte" e para de tentar a cada gatilho. Teste na Task 2 (`refresh reports invalid_grant`) e na Task 6 (`the scheduler stops after a reconnect error`).
- Pedidos de backup durante uma rodada em andamento: no máximo uma rodada por vez e uma pendente depois. Teste na Task 6 (`requests during a round run one more round after it`).

---

### Task 1: Importar reuniões de uma pasta

**Files:**
- Create: `src/meeting-import.js`
- Modify: `src/pipeline.js` (exportar `MEETING_ID`), `src/main.js:17` (usar o de `pipeline.js`)
- Test: `test/meeting-import.test.js`

**Interfaces:**
- Produces: `MEETING_ID` (RegExp) exportado de `src/pipeline.js`; `findMeetingFolders(sourceDir: string): string[]`; `importMeetings({ sourceDir, notesDir }): { imported: string[], existing: string[] }`; `copyMeetingAtomically(fromDir: string, notesDir: string, id: string): void` (usado também na Task 5 para o padrão `.part`).

- [ ] **Step 1: Write the failing tests** em `test/meeting-import.test.js` com diretórios de `fs.mkdtempSync`:
  - `a folder of meetings imports the new ones and skips the existing`: origem com `2026-01-01 10-00-00/` e `2026-01-02 10-00-00/` (cada uma com `resumo.md`), `notesDir` já com `2026-01-02 10-00-00/` → `{ imported: ['2026-01-01 10-00-00'], existing: ['2026-01-02 10-00-00'] }`, e o `resumo.md` existente não mudou.
  - `a single meeting folder can be picked directly`: `sourceDir` = `.../2026-01-03 09-00-00` → importa essa.
  - `other files and folders are ignored`: `notas/`, `foo.txt` e `.2026-01-01 10-00-00.part/` na origem → `findMeetingFolders` devolve `[]`.
  - `importing the app's own folder does nothing`: `sourceDir === notesDir` → `{ imported: [], existing: [] }`.
  - `a leftover .part folder is replaced`: `notesDir/.2026-01-01 10-00-00.part/lixo.txt` existe → após importar, `.part` some e a reunião não tem `lixo.txt`.
- [ ] **Step 2:** `npm test` → falham com `Cannot find module '../src/meeting-import.js'`.
- [ ] **Step 3:** Implementar. `copyMeetingAtomically` apaga `.<id>.part` se existir, `fs.cpSync(from, part, { recursive: true })`, `fs.renameSync(part, final)`. Comparar `sourceDir` e `notesDir` por `path.resolve`.
- [ ] **Step 4:** `npm test` → tudo passa.
- [ ] **Step 5:** Commit `feat(meetings): import meetings from a folder` (sem a interface ainda; ela entra na Task 7).

### Task 2: Login no Google (OAuth desktop com PKCE)

**Files:**
- Create: `src/google-auth.js`, `scripts/write-google-oauth.js`
- Modify: `package.json` (`dist:win` e `dist:mac` passam a rodar `node scripts/write-google-oauth.js && electron-builder ...`), `.github/workflows/build.yml` (env `GOOGLE_OAUTH_CLIENT_ID`/`SECRET` de `secrets.*` nos passos `npm run dist:*`), `.gitignore` (já tem `.env` e `src/google-oauth.json`)
- Test: `test/google-auth.test.js`

**Interfaces:**
- Produces:
  - `oauthCredentials({ env = process.env, file }): { clientId, clientSecret } | null` — env tem prioridade; `file` é `src/google-oauth.json`.
  - `pkcePair(): { verifier, challenge }` (S256, base64url).
  - `authUrl({ clientId, redirectUri, challenge, state }): string` para `https://accounts.google.com/o/oauth2/v2/auth` com `response_type=code`, `scope` do escopo único, `access_type=offline`, `prompt=consent`, `code_challenge_method=S256`.
  - `signIn({ credentials, openBrowser, endpoints, timeoutMs = 300_000, signal }): Promise<{ refreshToken, accessToken, expiresAt }>` — servidor em `127.0.0.1:0`, valida `state`, troca o código, responde HTML curto, fecha o servidor em sucesso, erro, cancelamento e timeout.
  - `refreshAccessToken({ credentials, refreshToken, endpoints }): Promise<{ accessToken, expiresAt }>`; em HTTP 400 `{ error: 'invalid_grant' }` lança `Error` com `code = 'reconnect'`.
  - `revokeToken(token, endpoints): Promise<void>` (erros ignorados).
  - `tokenProvider({ credentials, refreshToken, endpoints, now = Date.now }): () => Promise<string>` — reaproveita o access token até 60 s antes de `expiresAt`.
  - `endpoints` padrão: `{ auth: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token', revoke: 'https://oauth2.googleapis.com/revoke' }`.

- [ ] **Step 1: Write the failing tests** (servidor falso como `fakeApi` de `test/pipeline.test.js`):
  - `credentials come from the environment before the file`.
  - `the PKCE challenge is the base64url SHA-256 of the verifier`.
  - `sign-in exchanges the code sent to the loopback server`: `openBrowser(url)` do teste lê `redirect_uri` e `state` da URL e faz `GET redirect_uri?code=abc&state=...`; o token falso recebe `grant_type=authorization_code`, `code=abc`, `code_verifier` e `client_secret`; resultado tem `refreshToken`.
  - `a callback with the wrong state is refused`: rejeita e o servidor fecha (a porta para de aceitar conexão).
  - `sign-in gives up after the timeout` com `timeoutMs: 50`.
  - `refresh reports invalid_grant` → `error.code === 'reconnect'`.
  - `the token provider refreshes only near expiry`: duas chamadas seguidas → um pedido ao endpoint; com `now` avançado → dois.
- [ ] **Step 2:** `npm test` → falham (módulo inexistente).
- [ ] **Step 3:** Implementar `src/google-auth.js`. Token por `POST` `application/x-www-form-urlencoded`. `scripts/write-google-oauth.js`: com as duas variáveis grava `src/google-oauth.json`; sem elas apaga o arquivo se existir e avisa no console que o backup sai desligado.
- [ ] **Step 4:** `npm test` → tudo passa; `GOOGLE_OAUTH_CLIENT_ID=x GOOGLE_OAUTH_CLIENT_SECRET=y node scripts/write-google-oauth.js && cat src/google-oauth.json` mostra as duas chaves; `git status` não lista o arquivo.
- [ ] **Step 5:** Commit `feat(backup): sign in to Google with PKCE on a loopback server`.

### Task 3: Cliente do Drive

**Files:**
- Create: `src/drive.js`
- Test: `test/drive.test.js`

**Interfaces:**
- Consumes: um `getAccessToken: () => Promise<string>` (o `tokenProvider` da Task 2).
- Produces: `createDrive({ getAccessToken, baseUrl = 'https://www.googleapis.com', chunkBytes = 8 * 1024 * 1024, retries = 3 })` com:
  - `findFiles(q: string): Promise<DriveFile[]>` (segue `nextPageToken`; `fields=nextPageToken,files(id,name,md5Checksum,size,appProperties,parents)`).
  - `createFolder({ name, parentId, appProperties }): Promise<DriveFile>`.
  - `updateAppProperties(fileId, appProperties): Promise<void>`.
  - `upload({ filePath, name, parentId, fileId, onProgress }): Promise<DriveFile>` — `fileId` presente = atualizar conteúdo (`PATCH`), ausente = criar; multipart até 5 MB, resumível acima.
  - `download(fileId, destPath, onProgress): Promise<void>` (`alt=media`, stream para o arquivo).
  - `remove(fileId): Promise<void>` (404 conta como sucesso).
  - `accountEmail(): Promise<string>` (`about?fields=user(emailAddress)`).
  - `DriveFile = { id, name, md5Checksum?, size?, appProperties? }`.
  - Erros HTTP lançam `Error` com `status`; 401 depois de pedir um token novo uma vez.

- [ ] **Step 1: Write the failing tests** contra servidor falso:
  - `small files go up as one multipart request` (corpo `multipart/related` com metadados `{ name, parents }` e o conteúdo).
  - `large files go up in 8 MB chunks` com `chunkBytes: 256 * 1024` e arquivo de 600 KB: três `PUT` com `Content-Range` `bytes 0-262143/614400`, `bytes 262144-524287/614400`, `bytes 524288-614399/614400`; respostas 308, 308, 200.
  - `a resumable upload retries a chunk after a 5xx`: o segundo `PUT` recebe 503; o cliente consulta `Content-Range: bytes */614400`, recebe `Range: bytes=0-262143` e reenvia a partir de 262144; um único arquivo criado.
  - `updating a file patches it instead of creating another` (`PATCH /upload/drive/v3/files/<id>`).
  - `queries follow nextPageToken`.
  - `downloads stream to disk` e `removing a missing file is not an error`.
- [ ] **Step 2:** `npm test` → falham.
- [ ] **Step 3:** Implementar. Repetir 429/5xx com espera de `retry-after` ou 1 s × tentativa, como `postJson` em `src/llm.js`. Ler o arquivo em fatias com `fs.promises.open` + `read` (não carregar 100 MB na memória).
- [ ] **Step 4:** `npm test` → tudo passa.
- [ ] **Step 5:** Commit `feat(backup): add a Google Drive REST client`.

### Task 4: Rodada de backup

**Files:**
- Create: `src/backup.js`
- Test: `test/backup.test.js`

**Interfaces:**
- Consumes: objeto com a forma de `createDrive` (Task 3). Os testes usam um Drive falso em memória com a mesma forma.
- Produces:
  - `emptyManifest(): { rootFolderId: null, meetings: {}, deletedHere: [] }`; `loadManifest(file)`, `saveManifest(file, manifest)` (escrita atômica: `.tmp` + rename).
  - `ensureRoot(drive, manifest): Promise<string>` — usa `manifest.rootFolderId` se o Drive ainda o encontra por `appProperties`, senão busca `appProperties has { key='role' and value='root' }`, senão cria.
  - `changedFiles(meetingDir, entry, { includeAudio }): { upload: string[], remove: string[] }` — compara tamanho e `mtimeMs`; se mudou, md5 local vs `entry.files[name].md5`; `remove` = nomes do manifesto que sumiram do disco, exceto `audio.wav` com `includeAudio` desligado; com `includeAudio` desligado `audio.wav` nunca entra em `upload`.
  - `backupRound({ drive, notesDir, manifest, includeAudio, skipIds: Set<string>, onProgress, signal }): Promise<{ meetings: number, files: number }>` — para cada reunião (pasta com nome `MEETING_ID`, fora de `skipIds`): garante a pasta da reunião, envia `upload`, apaga `remove`, atualiza o manifesto após cada arquivo e, no fim da reunião, grava `appProperties { meetingId, complete: 'true', title, minutes }` (`title` de `titulo.txt` ou do `# ` do `resumo.md`, cortado para caber em 124 bytes com a chave; `minutes` pelo tamanho do `audio.wav` como `audioSeconds` em `main.js`). Primeiro erro interrompe a rodada e é relançado. `onProgress({ meeting, index, total, file, fraction })`.

- [ ] **Step 1: Write the failing tests**:
  - `a new meeting uploads every file and is marked complete`.
  - `marking a task re-uploads only the summary` (reescreve `resumo.md`; segunda rodada envia só ele).
  - `a file removed locally is removed on Drive` (`protegida.txt`).
  - `with audio off, audio.wav is neither sent nor removed`.
  - `the root folder is found by appProperties, not by name` (Drive falso tem a raiz renomeada para `Backup antigo`, manifesto vazio → usa a mesma, não cria outra).
  - `meetings being recorded or processed are skipped` (`skipIds`).
  - `a failed round leaves the meeting incomplete and the next one finishes it` (Drive falso falha no `audio.wav` uma vez; pasta sem `complete`; rodada seguinte envia só o que falta e marca `complete`).
- [ ] **Step 2:** `npm test` → falham.
- [ ] **Step 3:** Implementar. md5 com `crypto.createHash('md5')` por stream.
- [ ] **Step 4:** `npm test` → tudo passa.
- [ ] **Step 5:** Commit `feat(backup): back up meetings to Google Drive`.

### Task 5: Restaurar do Drive

**Files:**
- Modify: `src/backup.js`
- Test: `test/backup.test.js`

**Interfaces:**
- Consumes: `ensureRoot`, manifesto e Drive da Task 4; `copyMeetingAtomically` não serve aqui (origem é remota), mas o padrão `.part` é o mesmo.
- Produces:
  - `restorableMeetings({ drive, manifest, notesDir }): Promise<Array<{ id, folderId, title, minutes, bytes, deletedHere }>>` — só pastas com `complete: 'true'` e sem `<id>/` local; `deletedHere` = id em `manifest.deletedHere`; ordem do mais novo para o mais antigo.
  - `restoreMeetings({ drive, manifest, notesDir, ids, onProgress, signal }): Promise<{ restored: string[] }>` — baixa para `.<id>.part/`, renomeia, preenche `manifest.meetings[id]` com `fileId`, `md5Checksum` do Drive, tamanho e `mtimeMs` local (para não reenviar), e tira o id de `deletedHere`. Pula id que passou a existir localmente.
  - `rememberDeleted(manifest, id): void`.

- [ ] **Step 1: Write the failing tests**:
  - `only complete meetings missing here are restorable`.
  - `meetings deleted here are flagged` (`deletedHere: true`) e `a new install restores everything` (manifesto vazio → nenhum marcado).
  - `restored meetings are not uploaded again` (restaurar e rodar `backupRound` → zero arquivos enviados).
  - `an interrupted restore leaves no meeting folder and is retried cleanly` (download do segundo arquivo falha → sem `<id>/`, com `.part`; nova tentativa conclui e não sobra `.part`).
  - `an existing meeting is never overwritten`.
- [ ] **Step 2:** `npm test` → falham.
- [ ] **Step 3:** Implementar.
- [ ] **Step 4:** `npm test` → tudo passa.
- [ ] **Step 5:** Commit `feat(backup): restore missing meetings from Google Drive`.

### Task 6: Ligar no processo principal

**Files:**
- Modify: `src/backup.js` (agendador), `src/main.js`, `src/preload.cjs`
- Test: `test/backup.test.js`

**Interfaces:**
- Produces:
  - `createScheduler({ delayMs = 5000, run }): { request(): void, cancel(): void, stop(): void }` em `src/backup.js` — junta pedidos por `delayMs`; uma rodada por vez; pedido durante a rodada agenda exatamente mais uma; `run` que lança erro com `code === 'reconnect'` para o agendador até `start()` ser chamado de novo (expor `start()` também).
  - IPC (canal → retorno), todos em `main.js`:
    - `backup:status` → `{ configured, connected, email, includeAudio, needsReconnect, lastBackupAt, meetingsOnDrive, running, restorableCount, restorableBytes }`
    - `backup:connect` → status (abre o navegador via `shell.openExternal`); `backup:disconnect` → status (revoga e apaga `google-drive.json`)
    - `backup:set-audio` (boolean) → status
    - `backup:run` → `{ meetings, files }`; `backup:cancel` (send)
    - `backup:restorable` → lista de `restorableMeetings`; `backup:restore` (ids) → `{ restored }`
    - `meetings:import` → `{ imported, existing } | null` (usa `dialog.showOpenDialog(win, { properties: ['openDirectory'] })`; `null` se cancelado)
    - evento `backup:progress` para a janela com o objeto de `onProgress` + `{ phase: 'backup' | 'restore' }`; evento `backup:changed` quando o status muda
  - `api.backup.{status, connect, disconnect, setAudio, run, cancel, restorable, restore, onProgress, onChanged}` e `api.importMeetings()` em `preload.cjs`.

- [ ] **Step 1: Write the failing tests** do agendador (com `delayMs: 10`):
  - `requests close together run one round`.
  - `requests during a round run one more round after it`.
  - `the scheduler stops after a reconnect error` (depois disso `request()` não chama `run` até `start()`).
- [ ] **Step 2:** `npm test` → falham.
- [ ] **Step 3:** Implementar o agendador e a ligação em `main.js`:
  - Estado em `userData/google-drive.json`: `{ refreshToken (safeStorage, base64), email, includeAudio: true, lastBackupAt }`.
  - `skipIds` = `recording?.id` + chaves de `processing`.
  - `request()` em: `app.whenReady` (se conectado), fim com sucesso de `meeting:process`, `meeting:rename`, `meeting:lock`, `meeting:toggle-task`, `meeting:summary-language`, depois de `meetings:import` e de `backup:connect`.
  - `meeting:delete` chama `rememberDeleted` e salva o manifesto.
  - Erros de rodada: guardar a mensagem curta para o status, detalhe no console; `reconnect` vira `needsReconnect: true`.
  - Sem credenciais (`oauthCredentials` nulo): `configured: false` e todos os outros canais recusam com `t('backup.notConfigured')`.
- [ ] **Step 4:** `npm test` → tudo passa; `npm start` sobe sem erro no console com e sem `.env`.
- [ ] **Step 5:** Commit `feat(backup): run backups from the main process`.

### Task 7: Interface "Backup e importação"

**Files:**
- Modify: `src/index.html` (seção nova entre "Gravação" e "Aparência", `<dialog id="restore-dialog">`), `src/renderer.js`, `src/messages.js`, `README.md`
- Test: `test/i18n.test.js` (já cobra chaves iguais nos dois idiomas)

**Interfaces:**
- Consumes: `api.backup.*` e `api.importMeetings` da Task 6.

- [ ] **Step 1:** Adicionar as chaves em pt-BR e en (prefixos `backup.` e `import.`), incluindo: título da seção, "Google Drive", "Conectar"/"Desconectar", "Desconectado", "Conectado como {email}", "Reconecte o Google Drive", "não configurado nesta versão", "Incluir o áudio", "~115 MB por hora de reunião", "Fazer backup agora", "{n} reuniões no Drive · {when}", "Enviando {index}/{total} · {file} {percent}%", "Restaurar do Drive", "{n} reuniões que faltam aqui ({size})", "Nada para restaurar", "mostrar apagadas aqui", "Restaurar {n}", "Importar de uma pasta", "Escolher", "{imported} reuniões importadas, {existing} já existiam". `npm test` → o teste de idiomas passa.
- [ ] **Step 2:** Marcação no padrão das outras seções (`.group` > `.setting`, `data-i18n`), conforme o esboço do spec. O diálogo de restauração lista cada reunião com caixa marcada (apagadas aqui ficam escondidas até clicar em "mostrar apagadas aqui", e aí aparecem desmarcadas), título, data (`formatWhen`), duração e tamanho (`downloadSize`).
- [ ] **Step 3:** `renderer.js`: `renderBackup(status)` desenha a seção; `api.backup.onChanged(renderBackup)`; progresso por `onProgress` com botão Cancelar (`api.backup.cancel`); ao terminar restauração ou importação, `refreshList()`; `applyUiLanguage` chama `renderBackup` com o último status; após conectar, se `restorableCount > 0`, a linha de restauração fica em destaque.
- [ ] **Step 4:** Verificação manual com `npm start` e um `.env` de credenciais falsas: seção aparece, "Conectar" abre o navegador, "Importar de uma pasta" importa uma pasta de teste e a lista atualiza, troca de idioma redesenha a seção. Sem `.env`: seção mostra "não configurado".
- [ ] **Step 5:** README: parágrafo sobre backup, restauração, importação e o `scripts/setup-google-drive.sh` para quem gera o app. Commit `feat(backup): add the backup and import settings section`.

### Task 8: Teste de ponta a ponta com o Google real

Depende do mantenedor ter rodado `scripts/setup-google-drive.sh` (gera `.env`).

- [ ] **Step 1:** `set -a; source .env; set +a; npm start` com `--user-data-dir` temporário; conectar uma conta real; confirmar o e-mail na seção.
- [ ] **Step 2:** Criar uma reunião de teste (pasta com textos e um `audio.wav` de 10 MB), "Fazer backup agora"; no site do Drive, conferir a pasta `Free AI Note Taker/<id>/` com os arquivos.
- [ ] **Step 3:** Apagar `userData` temporário e a reunião local; abrir de novo, conectar, "Restaurar do Drive" → a reunião volta com o áudio tocando.
- [ ] **Step 4:** Desconectar → `google-drive.json` some e o acesso aparece revogado em myaccount.google.com/permissions.
- [ ] **Step 5:** `npm run dist:mac` com o `.env` carregado → o app instalado conecta. Apagar a reunião de teste do Drive.

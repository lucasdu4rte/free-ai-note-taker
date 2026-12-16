# Arquitetura

O app é feito em Electron, com TypeScript e sem bundler: o `tsc` gera um `.js` para cada `.ts` em `out/`, e o `scripts/build.js` copia o que não é código (HTML, ícones, áudio de exemplo).

## Os três lados

| Pasta | Onde roda | Pode usar |
| --- | --- | --- |
| `src/main/` | Processo principal (Node) | Arquivos, rede, APIs do Electron |
| `src/renderer/` | Janelas (Chromium, isoladas) | DOM e `window.api`, nada de Node |
| `src/preload/` | Ponte, carregada antes da página | `contextBridge` e `ipcRenderer` |
| `src/shared/` | Os dois lados | Só código sem Node e sem DOM |

Uma janela nunca lê arquivo nem chama a IA direto. Ela pede pelo `window.api`, a ponte repassa por IPC e um handler em `src/main/app/` responde. O contrato desse caminho inteiro é a interface `Api`, em `src/shared/api.ts`.

Cada lado tem seu `tsconfig` (`tsconfig.node.json` e `tsconfig.web.json`), então usar `fs` numa janela ou `document` no processo principal quebra o `npm run typecheck`.

## Processo principal: `src/main/`

- `main.ts` só liga as partes: registra os handlers, cria as janelas e define a ordem de inicialização.
- `app/` é a camada do Electron. Cada arquivo cuida de uma área e exporta uma função `register...` ou `start...` que o `main.ts` chama:
  - `paths.ts`: todos os caminhos (pasta das reuniões, configurações, arquivos que vão no pacote).
  - `settings-store.ts`, `secrets.ts`: ler e gravar as configurações, com as chaves de API cifradas. Um arquivo danificado é guardado ao lado e o app abre com o padrão.
  - `windows.ts`, `overlay.ts`, `tray.ts`: janela principal, barra de gravação e ícone da bandeja.
  - `recording.ts`: grava o áudio que a janela envia em pedaços. `recording-protection.ts`, `recording-watch.ts`, `stay-awake.ts` e `awake-holds.ts` cuidam do que pode estragar uma gravação: disco cheio, silêncio longo, computador dormindo.
  - `meetings.ts`: ler, renomear, proteger, excluir e processar reuniões. `processing-runs.ts` marca o processamento em andamento para retomar depois de um fechamento, `notify.ts` avisa quando termina, `transcribe-in-worker.ts` roda a transcrição local fora do processo principal.
  - `ask-ipc.ts`: perguntas sobre uma reunião e sobre todas as reuniões. `audio-import.ts`: importar arquivos de áudio ou vídeo. `meeting-pdf.ts`: exportar em PDF.
  - `log.ts`, `diagnostics-ipc.ts`: o arquivo de log e o "Copiar diagnóstico".
  - `settings-ipc.ts`, `preferences.ts`, `updates.ts`, `backup-ipc.ts`, `cli-ipc.ts`: o resto dos handlers, por assunto.
- `processing/` transforma áudio em resumo, sem depender do Electron:
  - `pipeline.ts`: as três etapas e o que cada uma grava.
  - `transcribe.ts`, `transcribe-worker.ts`, `models.ts`, `wav.ts`: transcrição local e download dos modelos.
  - `ogg-opus.ts`: grava os pacotes Opus num arquivo Ogg.
  - `speaker-labels.ts`: decide quem falou cada linha a partir da trilha de atividade.
  - `diarization.ts`, `participants.ts`: acham as vozes da gravação, cortam a linha em que a voz muda e dizem qual participante falou cada uma.
  - `voiceprints.ts`, `known-voices.ts`: medem a voz de cada participante e reconhecem as que o usuário já nomeou.
  - `llm.ts`, `anthropic.ts`: serviços de IA, com reserva e novas tentativas. `review-check.ts` recusa uma revisão que cortou ou inventou texto.
  - `summary-prompts.ts`: o que as escolhas do usuário acrescentam aos prompts (tipo de reunião, nomes e termos, instruções).
  - `ask.ts`: monta a pergunta sobre uma reunião e confere as marcações de tempo da resposta. `ask-library.ts`: escolhe as reuniões mais ligadas a uma pergunta sobre todas as reuniões e confere as citações de reunião e tempo.
- `meetings/` lê e escreve a pasta de reuniões: `meeting-files.ts` (nomes dos arquivos), `meeting-audio.ts` (qual arquivo de áudio vale e quanto dura), `audio-conversion.ts` (comprimir e descomprimir), `meeting-library.ts` (listar, buscar e reunir as tarefas), `meeting-import.ts` (importar de outra pasta), `meeting-document.ts` (a reunião como documento, para o PDF), `meeting-questions.ts` (perguntas e respostas da reunião), `library-questions.ts` (perguntas sobre todas as reuniões, guardadas na pasta do app), `meeting-moments.ts` (os momentos marcados durante a gravação), `meeting-speakers.ts` (mudar o nome de quem falou), `voice-memory.ts` (as vozes nomeadas, guardadas na pasta do app e nunca na de reuniões), `processing-mark.ts` (marca de processamento em andamento).
- `import/` transforma um arquivo de áudio ou vídeo em reunião: corta o arquivo em pedaços que a janela decodifica (`pieces.ts` e um `*-pieces.ts` por formato) e grava o resultado (`import-session.ts`, `import-naming.ts`).
- `diagnostics/` é o log sem o Electron: `logger.ts` (arquivo com rodízio), `sanitize.ts` (tira chaves e caminhos pessoais), `processing-log.ts`, `window-errors.ts`, `report.ts`.
- `backup/` faz o backup no Google Drive: `backup.ts` (o que enviar e restaurar), `backup-service.ts` (quando), `drive.ts` e `google-auth.ts` (a API do Google).
- `cli/` é o comando de terminal que os agentes de IA usam para ler as reuniões. `mcp-server.ts` atende as mesmas leituras pelo Model Context Protocol (`free-ai-notes mcp`), em JSON-RPC pela entrada e saída padrão, escrito à mão para não trazer o SDK e as dependências de servidor web dele.

`processing/`, `meetings/`, `import/`, `diagnostics/`, `backup/` e `cli/` não importam `electron`, e por isso têm testes de unidade em `test/`. Lógica nova que dá para testar sem abrir o app mora nessas pastas, e o arquivo em `app/` só faz a ligação com o Electron.

## Código dos dois lados: `src/shared/`

- `api.ts` e `types.ts`: o contrato de IPC e os tipos que atravessam a ponte.
- `messages.ts` e `i18n.ts`: todo texto da interface, em pt-BR e en. Um teste cobra que os dois idiomas tenham as mesmas chaves.
- `notes.ts`: ler resumo, tarefas, transcrição e marcações de tempo.
- `presets.ts`, `local-models.ts`: serviços suportados e valores padrão das configurações.
- `speakers.ts`, `activity-track.ts`: nomes de quem falou e a trilha que registra microfone e som do sistema.
- `summary-writing.ts`, `meeting-questions.ts`, `library-questions.ts`, `search.ts`, `meeting-html.ts`, `pcm.ts`: regras pequenas usadas pela janela e pelo processo principal.

## Janelas: `src/renderer/`

- `main-window/renderer.ts` é o início da tela principal. Ele liga cada área e depois carrega os dados, uma área por vez: se uma falhar, as outras continuam e um aviso diz qual parte não carregou.
- `main-window/recording/`: captura do microfone e do som do sistema, dispositivos, botão Gravar.
- `main-window/meetings/`: lista, busca, a reunião aberta (resumo, tarefas, transcrição, perguntas, player) e o andamento do processamento.
- `main-window/tasks/`: as tarefas de todas as reuniões.
- `main-window/ask/`: a tela Perguntar, para fazer perguntas sobre todas as reuniões.
- `main-window/import/`: decodifica os pedaços de um arquivo importado e mostra o andamento.
- `main-window/settings/`: formulário de configurações, serviços de transcrição e de IA, modelos locais, teste de conexão.
- `main-window/backup/`: backup, restauração e importação de pastas.
- Na raiz de `main-window/` ficam as peças pequenas e as que servem a várias áreas: `dom.ts`, `state.ts`, `format.ts`, `combobox.ts`, `navigation.ts`, `app-notices.ts`, `diagnostics.ts`, `updates.ts`, `shortcut.ts`, `preferences.ts`, `cli.ts`, `ui-language.ts`.
- `overlay/` é a barra que flutua sobre a chamada durante a gravação.

Regras da tela principal:

- Cada área exporta `init...` (liga botões e eventos) e, se precisar, `load...` (busca dados). Importar um módulo não faz nada sozinho.
- Sem import circular. Quando duas áreas precisam uma da outra, o `renderer.ts` passa uma função para a outra na hora de ligar.
- Estado usado por mais de uma área mora em `state.ts`. O resto fica privado no módulo da área.

## Uma reunião, do início ao fim

1. A janela captura microfone e som do sistema, mistura os dois e envia o áudio em pedaços (`recording/capture.ts`). Junto vai a trilha de atividade: o volume de cada fonte a cada 50 ms.
2. O processo principal grava `audio.wav` e `quem-falou.bin` na pasta da reunião (`app/recording.ts`).
3. Ao parar, o `processing/pipeline.ts` roda três etapas, cada uma gravando seu arquivo: transcrever (`transcricao-bruta.md`), revisar (`transcricao.md`) e resumir (`resumo.md`).
4. Uma etapa pronta não roda de novo: dá para retomar de onde parou. Se o app fechar no meio, a marca `processando.json` faz a próxima abertura continuar.
5. A janela acompanha pelo evento `meeting:progress` e mostra o resultado.

Depois de transcrita, a reunião tem o áudio comprimido. O processo principal escolhe a reunião e cuida dos arquivos (`app/audio-conversion-ipc.ts`, `meetings/audio-conversion.ts`); a janela codifica e decodifica, porque só o Chromium tem o codec (`meetings/audio-conversion.ts` na tela principal). O `audio.opus` só entra na pasta depois de decodificado e comparado com a gravação, e aí o WAV é apagado. Por isso, quando os dois existem, o WAV é o que sobra. Transcrever de novo traz o WAV de volta enquanto dura a transcrição. Só são comprimidas as reuniões listadas em `audio-to-compress.json`, na pasta de dados do app (`meetings/audio-to-compress.ts`): as que foram transcritas com a opção ligada nas configurações (`compress-audio.txt`) e as anteriores, depois que a pessoa pede (`meetings/compression.ts` na tela principal). Qualquer outra, como uma antiga restaurada do Drive, fica em WAV. Parar ou desligar a opção esvazia a lista.

Um arquivo importado entra no passo 3: o `import/` grava o `audio.wav` e a reunião segue o mesmo caminho.

Cada reunião é uma pasta em `Documentos/Free AI Note Taker/`, com o nome `AAAA-MM-DD HH-MM-SS`. Não há banco de dados: os arquivos são a fonte da verdade. Os nomes ficam todos em `FILES`, em `meetings/meeting-files.ts`:

| Arquivo | O que guarda |
| --- | --- |
| `audio.wav` | A gravação, 16 kHz mono, até ser transcrita |
| `audio.opus` | A mesma gravação comprimida (Opus, 24 kbps), que fica no lugar do WAV |
| `quem-falou.bin` | Trilha de atividade do microfone e do som do sistema |
| `transcricao-bruta.md`, `transcricao.md` | A transcrição antes e depois da revisão |
| `falantes.json` | Os nomes usados nas linhas, quando a transcrição diz quem falou |
| `resumo.md` | O resumo, com as tarefas em `- [ ]` |
| `titulo.txt`, `protegida.txt` | Título dado pelo usuário e proteção contra exclusão |
| `idioma-do-resumo.txt`, `tipo-de-reuniao.txt` | Escolhas próprias da reunião |
| `perguntas.json` | Perguntas feitas sobre a reunião e as respostas |
| `revisao-parcial.json`, `processando.json` | Estado de um processamento que não terminou |

## Testes

- `test/*.test.ts`: testes de unidade com `node --test`. O Node executa o TypeScript direto, sem compilar.
- `test/e2e/`: abre o app compilado com o Playwright numa pasta descartável (`FREE_AI_NOTE_TAKER_HOME`) e confere as telas principais. A IA é trocada por um servidor falso local.

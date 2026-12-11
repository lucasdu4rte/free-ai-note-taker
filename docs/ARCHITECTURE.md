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
- `app/` é a camada do Electron. Cada arquivo cuida de uma área e exporta uma função `register...` que o `main.ts` chama:
  - `paths.ts`: todos os caminhos (pasta das reuniões, configurações, arquivos que vão no pacote).
  - `settings-store.ts`: ler e gravar as configurações, com as chaves de API cifradas.
  - `windows.ts`, `overlay.ts`, `tray.ts`: janela principal, barra de gravação e ícone da bandeja.
  - `recording.ts`: grava o áudio que a janela envia em pedaços.
  - `meetings.ts`: ler, renomear, proteger, excluir e processar reuniões.
  - `settings-ipc.ts`, `preferences.ts`, `updates.ts`, `backup-ipc.ts`, `cli-ipc.ts`: o resto dos handlers, por assunto.
- `processing/` transforma áudio em resumo, sem depender do Electron: `pipeline.ts` (as etapas), `transcribe.ts` e `transcribe-worker.ts` (transcrição local), `llm.ts` e `anthropic.ts` (serviços de IA), `models.ts` (download dos modelos locais), `wav.ts`.
- `meetings/` lê a pasta de reuniões: `meeting-files.ts` (nomes dos arquivos), `meeting-library.ts` (listar e buscar), `meeting-import.ts`.
- `backup/` faz o backup no Google Drive: `backup.ts` (o que enviar e restaurar), `backup-service.ts` (quando), `drive.ts` e `google-auth.ts` (a API do Google).
- `cli/` é o comando de terminal que os agentes de IA usam para ler as reuniões.

`processing/`, `meetings/`, `backup/` e `cli/` não importam `electron`, e por isso têm testes de unidade em `test/`.

## Janelas: `src/renderer/`

- `main-window/renderer.ts` é o início da tela principal. Ele liga cada área e depois carrega os dados, uma área por vez: se uma falhar, as outras continuam.
- `main-window/recording/`: captura do microfone e do som do sistema, dispositivos, botão Gravar.
- `main-window/meetings/`: lista, busca, a reunião aberta (resumo, tarefas, transcrição, player) e o andamento do processamento.
- `main-window/settings/`: formulário de configurações, serviços de transcrição e de IA, modelos locais, teste de conexão.
- `main-window/backup/`: backup, restauração e importação.
- Na raiz de `main-window/` ficam as peças pequenas e as que servem a várias áreas: `dom.ts`, `state.ts`, `format.ts`, `combobox.ts`, `navigation.ts`, `updates.ts`, `shortcut.ts`, `preferences.ts`, `cli.ts`, `ui-language.ts`.
- `overlay/` é a barra que flutua sobre a chamada durante a gravação.

Regras da tela principal:

- Cada área exporta `init...` (liga botões e eventos) e, se precisar, `load...` (busca dados). Importar um módulo não faz nada sozinho.
- Sem import circular. Quando duas áreas precisam uma da outra, o `renderer.ts` passa uma função para a outra na hora de ligar.
- Estado usado por mais de uma área mora em `state.ts`. O resto fica privado no módulo da área.

## Uma reunião, do início ao fim

1. A janela captura microfone e som do sistema e envia o áudio em pedaços (`recording/capture.ts`).
2. O processo principal grava `audio.wav` na pasta da reunião (`app/recording.ts`).
3. Ao parar, o `processing/pipeline.ts` roda três etapas, cada uma gravando seu arquivo: transcrever (`transcricao-bruta.md`), revisar (`transcricao.md`) e resumir (`resumo.md`).
4. Uma etapa pronta não roda de novo: dá para retomar de onde parou.
5. A janela acompanha pelo evento `meeting:progress` e mostra o resultado.

Cada reunião é uma pasta em `Documentos/Free AI Note Taker/`, com o nome `AAAA-MM-DD HH-MM-SS`. Não há banco de dados: os arquivos são a fonte da verdade.

## Testes

- `test/*.test.ts`: testes de unidade com `node --test`. O Node executa o TypeScript direto, sem compilar.
- `test/e2e/`: abre o app compilado com o Playwright numa pasta descartável (`FREE_AI_NOTE_TAKER_HOME`) e confere as telas principais.

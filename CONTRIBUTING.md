# Como contribuir

Obrigado por querer ajudar. Este guia leva você do clone ao pull request.

## Preparar o ambiente

Requer Node 24 (`fnm use` lê o `.nvmrc`).

```bash
npm install
npm start
```

O `npm start` compila o TypeScript para `out/` e abre o app.

Para mexer sem tocar nas suas reuniões e configurações de verdade, aponte o app para uma pasta descartável:

```bash
FREE_AI_NOTE_TAKER_HOME=/tmp/note-taker npm start
```

## Antes de abrir o pull request

```bash
npm run check
npm run test:e2e
```

| Comando | O que faz |
| --- | --- |
| `npm run lint` | Formatação e lint com o Biome. `npm run format` corrige o que dá para corrigir sozinho. |
| `npm run typecheck` | Confere os tipos do processo principal, das janelas e dos testes. |
| `npm test` | Testes de unidade (`node --test`, sem abrir o app). |
| `npm run check` | Os três acima, em sequência. |
| `npm run test:e2e` | Compila, abre o app de verdade numa pasta descartável e confere as telas principais. |
| `npm run test:e2e:packaged` | Os mesmos testes no app empacotado: aponte `E2E_EXECUTABLE` para o executável dentro de `dist/`. O workflow `Build` roda isso antes de publicar. |

O workflow `CI` roda tudo isso no macOS e no Windows a cada pull request.

## Onde fica cada coisa

O mapa completo está em [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). O resumo:

- `src/main/` roda no Node, dentro do Electron: arquivos, transcrição, IA, backup.
- `src/renderer/` roda nas janelas: a tela principal e a barra de gravação.
- `src/preload/` é a ponte entre os dois.
- `src/shared/` serve aos dois lados: tipos, textos da interface, regras que não dependem do Electron.

## Combinados do código

- **TypeScript estrito, sem `any`** e sem `@ts-ignore`. Os imports levam a extensão `.ts`.
- **Código que se explica.** Prefira um bom nome a um comentário. Comentário só para o porquê de uma escolha que não é óbvia.
- **Retorno antecipado** em vez de `if` dentro de `if`. Nada de ternário aninhado.
- **Regra testável fica fora do Electron.** O que importa de `electron` não roda no `node --test`. Coloque a lógica num módulo puro, que recebe o que precisa por parâmetro, e teste esse módulo (veja `src/main/app/settings-store.ts`).
- **Texto de interface** vai em `src/shared/messages.ts`, sempre em `pt-BR` e em `en`. Um teste falha se as chaves dos dois idiomas não baterem.
- **Canal novo entre janela e processo principal** passa por três lugares: o contrato em `src/shared/api.ts`, a ponte em `src/preload/preload.cts` e o handler em `src/main/app/`.

## Commits e pull requests

- Mensagens no padrão [Conventional Commits](https://www.conventionalcommits.org): `feat(backup): ...`, `fix: ...`, `refactor: ...`.
- Um pull request por assunto, com o que mudou e como você testou.
- Mudou comportamento? Leve um teste junto.

# Qualidade e funcionalidades — roteiro e plano da base

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deixar o app mais robusto e mais útil, e o código fácil de receber contribuições: TypeScript, pastas por responsabilidade, CI em todo PR e as funcionalidades combinadas.

**Architecture:** São projetos independentes, feitos em ordem. A Fase 1 (base) vem primeiro para que cada funcionalidade já nasça tipada e no lugar certo. O código é dividido por ambiente de execução: `src/main` (Node: processo principal, worker e CLI), `src/renderer` (navegador: janela principal e flutuante), `src/preload` (ponte) e `src/shared` (código puro usado pelos dois lados, inclusive o contrato de IPC).

**Tech Stack:** Electron 45, Node 24 (`node:test` roda os `.ts` direto, sem build), TypeScript 7 (`tsc` gera `out/`, sem bundler), Biome (lint e formatação), Playwright (teste de fumaça do Electron).

## Global Constraints

- `strict: true`, `erasableSyntaxOnly` e `verbatimModuleSyntax`: o mesmo arquivo roda no Node (testes) e compila com o `tsc`.
- Imports relativos sempre com a extensão `.ts`; o `tsc` reescreve para `.js` em `out/`.
- `src/shared` não importa Node nem DOM. `src/renderer` não importa Node. O `tsconfig` de cada ambiente cobra isso.
- Os testes existentes (168) continuam passando a cada tarefa.
- Dependências de runtime não mudam; as novas são só de desenvolvimento.
- Toda string de interface nova em `src/shared/messages.ts`, pt-BR e en.
- Estilo do repo: sem comentário óbvio, early return, sem ternário aninhado, commits Conventional Commits em inglês.

## Roteiro

| Fase | Entrega | Estado |
|---|---|---|
| 1 | Base: TypeScript, pastas, CI nos PRs, lint, teste de fumaça, guia de contribuição | feito |
| 2 | Qualidade pequena: configuração quebrada não derruba o app, conferir a revisão da IA, proteger gravação e processamento, retomar e notificar | feito |
| 3 | Funcionalidade pequena: busca no texto inteiro, clicar no tempo da transcrição, copiar formatado e exportar PDF | feito |
| 4 | Log e "copiar diagnóstico" | feito |
| 5 | Separar "Eu" e "Participantes" (trilha de atividade do microfone e do som do sistema) | feito |
| 6 | Modelos de ata, vocabulário e instrução extra | feito |
| 7 | Tela de tarefas de todas as reuniões | feito |
| 8 | Importar áudio ou vídeo | feito |
| 9 | Perguntar à reunião | feito |

Ainda sem conferência: Windows, o CI rodando no GitHub e o comportamento com serviços de IA reais.

## Fase 1 — Base

### Estrutura de arquivos

```
src/
  shared/                 código puro, roda nos dois lados
    i18n.ts messages.ts notes.ts presets.ts local-models.ts
    api.ts                contrato de IPC (o que o preload expõe em window.api)
    types.ts              Settings, Meeting, configs de provedor
  main/                   lado Node
    main.ts               só liga as partes
    app/                  janelas, bandeja, atalho, atualização, configurações, handlers de IPC
    meetings/             meeting-files, meeting-library, meeting-import
    processing/           pipeline, transcribe, transcribe-worker, llm, anthropic, models, wav, sample.wav
    backup/               backup, backup-service, drive, google-auth
    cli/                  cli, cli-commands, cli-install
    icons/
  preload/preload.cts
  renderer/               lado navegador
    i18n-dom.ts
    main-window/          index.html, renderer.ts (entrada) e um módulo por área da tela
    overlay/              overlay.html, overlay.ts
test/                     *.test.ts
scripts/build.js          tsc (node + web) e cópia dos arquivos estáticos para dist/
```

### Task 1: Ferramentas e mudança de pastas

- [ ] `typescript` e `@types/node` como devDependencies; `tsconfig.base.json`, `tsconfig.node.json`, `tsconfig.web.json`, `tsconfig.test.json`.
- [ ] Mover cada arquivo para a pasta acima com extensão `.ts` (`preload.cjs` vira `preload.cts`) e ajustar os imports.
- [ ] `scripts/build.js` e scripts `build`, `typecheck`, `start` (`build` e depois `electron .`), `test`; `main` aponta para `dist/main/main.js`; `electron-builder` empacota `dist/**/*`; `write-google-oauth.js` grava em `dist/`.
- [ ] Verificar: `npm test` com 168 testes passando.

### Task 2: Tipos

- [ ] `src/shared/types.ts` e `src/shared/api.ts`; `preload.cts` implementa `Api`; `window.api` tipado no renderer.
- [ ] Tipar `shared`, depois `main`, depois `renderer`, depois `test`, até `npm run typecheck` sair limpo.
- [ ] Verificar: `npm run typecheck` e `npm test` limpos; `npm start` abre o app, lista reuniões e as páginas de configuração.

### Task 3: Dividir `main.ts` e `renderer.ts`

- [ ] `main.ts` fica só com a inicialização; cada grupo de handlers vai para `src/main/app/`.
- [ ] `renderer.ts` fica só com a inicialização; gravação, lista e detalhe de reunião, provedores, combobox, backup, atualização e dispositivos de áudio viram módulos em `src/renderer/main-window/`.
- [ ] Verificar: typecheck, testes e teste de fumaça.

### Task 4: CI, lint, teste de fumaça e guia

- [ ] `.github/workflows/ci.yml`: em `pull_request` e push na `main`, roda `npm ci`, `npm run typecheck`, `npm run lint`, `npm test` (macOS e Windows, como o `Build`).
- [ ] Biome com o estilo atual (sem ponto e vírgula, aspas simples).
- [ ] `test/e2e/smoke.test.ts` com Playwright: o app abre com uma pasta de reuniões de exemplo, a lista aparece e cada página de configuração abre.
- [ ] `CONTRIBUTING.md` e `docs/ARCHITECTURE.md`; README atualizado.

## Review Focus

- Caminhos relativos a `import.meta.dirname` (preload, HTML, worker, `cli.js`, ícones, `sample.wav`, `google-oauth.json`) mudam com as pastas: conferir cada um no app empacotado, não só no `npm start`.
- O launcher do CLI instalado aponta para o `cli.js` antigo: o app reescreve o launcher ao abrir (`refreshCliFiles`), conferir que o caminho novo vale.
- Preload em sandbox precisa continuar CommonJS.
- `renderer.ts` tem `await` no nível do módulo: ao dividir, uma falha numa área não pode impedir as outras de carregar.

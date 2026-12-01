# Backup das reuniões no Google Drive e importação

## Por quê

Quem reinstala o app ou troca de computador perde as reuniões, que só existem em `Documentos/Free AI Note Taker/`. O objetivo é ter uma cópia no Google Drive do próprio usuário e conseguir trazer as reuniões de volta numa instalação nova, seja do Drive, seja de uma pasta copiada de outro computador.

## Objetivos

- Conectar a conta do Google pelo app e manter no Drive uma cópia de cada reunião, atualizada sozinha.
- Numa instalação nova (ou a qualquer momento), restaurar do Drive as reuniões que faltam no computador.
- Importar reuniões de uma pasta: a pasta "Free AI Note Taker" de outro computador ou a pasta de uma única reunião.

## Fora do escopo

- Sincronização contínua entre dois computadores usando o app ao mesmo tempo. O computador é a fonte da verdade; o Drive é cópia.
- Apagar uma reunião no app não apaga no Drive.
- Backup das configurações e das chaves de API (estão criptografadas pelo sistema e só abrem no computador onde foram salvas).
- Importar de `.zip`. Quem tiver um zip descompacta antes.
- Outros serviços de nuvem (Dropbox, OneDrive).

## O que seria um fracasso

- Uma restauração ou importação sobrescrever uma reunião que já existe no computador.
- Uma reunião aparecer pela metade (áudio cortado, sem resumo) porque um download ou cópia foi interrompido.
- O backup enviar o áudio de uma reunião ainda sendo gravada ou processada.
- Reenviar 100 MB de áudio porque uma tarefa foi marcada.
- O token do Google ficar salvo em texto puro.

## Restrições

- Electron, módulos ES, sem bundler; dependências hoje: `@anthropic-ai/sdk`, `electron-updater`, `sherpa-onnx-node`. Não adicionar biblioteca do Google.
- `fetch` no processo principal já é o `net.fetch` do Electron (respeita proxy corporativo).
- Cada reunião é uma pasta `AAAA-MM-DD HH-MM-SS` com `audio.wav`, `transcricao-bruta.md`, `transcricao.md`, `resumo.md` e, opcionalmente, `titulo.txt`, `protegida.txt`, `idioma-do-resumo.txt`. Áudio: ~115 MB por hora.
- Interface em pt-BR e inglês via `src/messages.js` (toda string nova nos dois).
- Código no estilo do repositório: sem comentários óbvios, early returns, sem ternário aninhado.

## Abordagens consideradas

1. **Drive REST direto com `fetch` (escolhida).** Login OAuth de app desktop feito à mão, upload/download pela API v3. Sem dependência nova, envio só do que mudou, arquivos visíveis no Drive.
2. **Biblioteca `googleapis`.** Menos código, mas +10–20 MB no instalador para usar meia dúzia de chamadas.
3. **Pasta sincronizada pelo "Google Drive para computador".** Zero login, mas apagar local apaga no Drive, sincroniza o áudio pela metade durante a gravação e exige o app do Drive instalado.

O usuário escolheu a 1.

## Decisões do usuário

- Backup e restauração (não sincronização entre computadores).
- Importar tanto do Drive quanto de uma pasta.
- Falar com o Drive direto, sem biblioteca do Google.
- Reuniões apagadas neste computador ficam de fora da contagem e da sugestão de restaurar; a restauração mostra uma lista para escolher, com todas marcadas.
- O mantenedor cria o cliente no Google Cloud durante o desenvolvimento, seguindo um roteiro preparado junto com este trabalho.

## Como funciona

### Login no Google

- Cliente OAuth do tipo "App para computador" num projeto do Google Cloud do mantenedor, com a Drive API ativada. Escopo único: `https://www.googleapis.com/auth/drive.file` (o app só enxerga o que ele mesmo criou; é um escopo não sensível).
- Fluxo: servidor HTTP temporário em `127.0.0.1` numa porta livre, `shell.openExternal` para a tela de consentimento com PKCE (S256) e `state`, troca do código pelo token. O servidor fecha ao terminar, ao cancelar ou após 5 minutos. A página de retorno diz "pode fechar esta aba".
- O refresh token é guardado criptografado com `safeStorage` em `userData/google-drive.json`, junto com o e-mail da conta (de `about.get?fields=user`). Access token só em memória.
- Desconectar apaga esse arquivo e revoga o token (`https://oauth2.googleapis.com/revoke`). Não apaga nada no Drive.
- Token inválido ou revogado (`invalid_grant`): o app mostra "Reconecte o Google Drive" e para de tentar.

**Credenciais do cliente** (decisão do construtor): não entram no repositório, que é público e cujo scanner de segredos do GitHub reconhece client secrets do Google. Vêm das variáveis de ambiente `GOOGLE_OAUTH_CLIENT_ID` e `GOOGLE_OAUTH_CLIENT_SECRET`: um script antes do `electron-builder` grava `src/google-oauth.json` (no `.gitignore`), e o workflow de release as recebe dos secrets do GitHub. Em `npm start`, o app lê as mesmas variáveis direto do ambiente. Sem credenciais, a seção mostra que o backup não está configurado nesta versão. O secret vai dentro do instalador de qualquer jeito; para app desktop o Google não o trata como confidencial.

### Organização no Drive

```
Meu Drive/
└── Free AI Note Taker/            appProperties { app: 'free-ai-note-taker', role: 'root' }
    └── 2026-11-30 14-02-11/       appProperties { meetingId: '2026-11-30 14-02-11' }
        ├── audio.wav
        ├── transcricao.md
        └── ...
```

- Pastas e arquivos achados por `appProperties`, não pelo nome: o usuário pode renomear ou mover a pasta raiz no Drive.
- Numa instalação nova, a busca por `appProperties has { key='role' and value='root' }` encontra a pasta raiz criada antes (mesmo cliente OAuth = mesmos arquivos acessíveis).

### Backup

- **Quando:** ao abrir o app (se conectado), quando uma reunião termina de processar, e após renomear, proteger/desproteger, marcar tarefa ou trocar o idioma do resumo. Pedidos seguidos se juntam (espera ~5 s após o último).
- **O que pula:** a reunião sendo gravada e reuniões em processamento. Elas entram na próxima rodada.
- **Arquivos removidos** (decisão do construtor): o backup espelha a pasta da reunião, então um arquivo que sumiu no computador (ex.: `protegida.txt` ao desproteger) é apagado no Drive. Exceção: com "Incluir o áudio" desligado, o `audio.wav` que já está no Drive fica.
- **Reunião completa** (decisão do construtor): a pasta da reunião no Drive só recebe `appProperties { complete: 'true' }` depois que todos os arquivos da rodada subiram. Um backup interrompido deixa a reunião sem essa marca até a próxima rodada.
- **O que mudou:** um manifesto local em `userData/drive-backup.json` guarda, por reunião e arquivo, `fileId`, tamanho, `mtimeMs` e md5. Arquivo com tamanho e `mtime` iguais ao manifesto não é reenviado. Se mudou, calcula o md5 e compara com o do manifesto antes de enviar.
- **Envio:** arquivos pequenos por upload multipart; `audio.wav` por upload resumível em partes de 8 MB (múltiplas de 256 KB), retomando após falha de rede. Arquivo que já existe no Drive é atualizado (`PATCH`), não duplicado.
- **Áudio opcional:** opção "Incluir o áudio" (padrão: ligada). Desligada, só os textos sobem.
- Uma rodada por vez. Erros param a rodada e aparecem na seção; a próxima rodada tenta de novo.

### Restaurar do Drive

- Conta só reuniões marcadas como completas no Drive, que não existem no computador e que não foram apagadas neste computador.
- **Apagadas aqui:** ao excluir uma reunião no app, o id vai para uma lista `deletedHere` no manifesto local. Uma instalação nova começa com a lista vazia, então restaura tudo.
- Botão "Restaurar do Drive" abre uma lista dessas reuniões (título, data, duração, tamanho), todas marcadas; o usuário desmarca o que não quer e confirma. A lista também tem um link "mostrar apagadas aqui" para trazer de volta uma reunião apagada por engano.
- Baixa cada reunião para `.<id>.part/` dentro da pasta de reuniões e só renomeia para `<id>/` no fim. Uma pasta `.part` que sobrou de uma falha é apagada na próxima tentativa.
- Reunião que já existe no computador nunca é tocada.
- Não é automático: reuniões apagadas de propósito voltariam. Logo após conectar, se houver reuniões no Drive faltando no computador, a seção sugere restaurar.

### Importar de pasta

- Botão "Importar de uma pasta" abre o seletor de pasta do sistema.
- A pasta escolhida pode ser uma reunião (nome no formato de reunião) ou conter reuniões (subpastas nesse formato). Outros arquivos e pastas são ignorados.
- Copia cada reunião que ainda não existe, via `.<id>.part/` + renomear. Pula as existentes e a própria pasta de reuniões do app.
- Ao fim mostra "X reuniões importadas, Y já existiam". As importadas entram no próximo backup.

### Interface

Nova seção nas Configurações, entre "Gravação" e "Aparência":

```
Backup e importação
┌───────────────────────────────────────────────────────────────┐
│ Google Drive                                 [Conectar]        │
│ Desconectado                                                   │
├───────────────────────────────────────────────────────────────┤
│ Incluir o áudio                                        (●)     │
│ ~115 MB por hora de reunião                                    │
├───────────────────────────────────────────────────────────────┤
│ Fazer backup agora   ✓ 12 reuniões no Drive · hoje 14:32  [▶] │
├───────────────────────────────────────────────────────────────┤
│ Restaurar do Drive   3 reuniões que faltam aqui (240 MB) [▶]  │
├───────────────────────────────────────────────────────────────┤
│ Importar de uma pasta                         [Escolher]       │
└───────────────────────────────────────────────────────────────┘
```

Conectado, a primeira linha mostra o e-mail e o botão vira "Desconectar". Durante backup/restauração, a linha mostra o progresso ("Enviando 3/12 · audio.wav 40%") e um botão Cancelar.

## Fica a critério de quem constrói

- Divisão em módulos (ex.: `google-auth.js`, `drive.js`, `backup.js`, `import.js`) e nomes de IPC.
- Formato exato do manifesto e da página de retorno do login.
- Tempos de espera e número de tentativas de rede, seguindo o padrão de `postJson`.
- Teste de ponta a ponta com o cliente real (login, permissão, reinstalação achando a pasta raiz) depois que o mantenedor criar o cliente; até lá, servidor falso.
- Testes: cliente do Drive e troca de token contra servidor falso local (como `fakeApi` em `test/pipeline.test.js`); lógica de "o que mudou" e importação de pasta com diretórios temporários.

## Pendências fora do código

- O mantenedor cria o projeto no Google Cloud, ativa a Drive API, configura a tela de consentimento e cria o cliente "App para computador". Em modo "Teste", o refresh token expira em 7 dias; para uso real, publicar o app ("Em produção"), o que não exige a verificação demorada com o escopo `drive.file`.

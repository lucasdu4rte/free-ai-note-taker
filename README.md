# Free AI Note Taker

Grava reuniões do Teams (ou Meet, Zoom, qualquer áudio do PC), transcreve e gera um resumo com decisões e próximos passos. Pode rodar 100% grátis e offline, e se instala sem permissão de administrador.

## Como funciona

1. **Gravar** (ou `Ctrl+Alt+R` de qualquer janela) captura o microfone e o som do computador (WASAPI loopback no Windows), sem driver nem cabo virtual. Uma barra flutuante fica por cima do Teams com o nível do áudio, o tempo e o botão Parar. O áudio vai sendo salvo em disco enquanto você grava, então um travamento não perde a reunião.
2. Ao parar, o app separa os trechos de fala (Silero VAD) e transcreve.
3. Uma IA revisa o texto (pontuação, palavras erradas, vícios de linguagem) e escreve a ata: resumo, decisões, próximos passos com responsáveis e tópicos.

Cada reunião vira uma pasta em `Documentos\Free AI Note Taker\<data hora>\` com o áudio, `transcricao-bruta.md`, `transcricao.md` e `resumo.md` (e `titulo.txt`, se você renomear a reunião clicando no título). A reunião mostra o andamento de cada etapa (transcrição, revisão do texto e resumo). Se uma falhar (cota do plano grátis da IA, por exemplo), o erro aparece nela e **Tentar de novo** refaz só essa etapa e as seguintes, reaproveitando o que já ficou pronto. Se o app fechar no meio, ele continua de onde parou na próxima abertura e avisa quando o resumo fica pronto.

**O áudio ocupa pouco espaço:** a gravação é feita em `audio.wav` (~115 MB por hora) e, depois de transcrita, vira `audio.opus` (~11 MB por hora). O WAV só é apagado depois que o app abre o arquivo novo e confere a duração e o som. As reuniões transcritas antes de o app fazer isso continuam em WAV: se houver bastante espaço a liberar, o app pergunta uma vez, num cartão abaixo da lista, e depois dá para comprimir em Configurações > Gravação. A compressão é feita uma reunião por vez, quando o app não está gravando nem processando nada, e pode ser parada. O `.opus` toca no app, no navegador e no VLC. Para ficar com o WAV, desligue **Comprimir o áudio depois de transcrever** também em Configurações > Gravação; as reuniões já comprimidas continuam em `.opus`.

**Durante a gravação** o computador não entra em repouso, e o app avisa se o disco estiver acabando, se ficar muito tempo em silêncio ou se a gravação passar de 4 horas.

Nas configurações dá para adicionar IAs reserva, que assumem o resto da reunião se a principal falhar ou passar do tempo limite (30 s por padrão, sem limite no Ollama), e reuniões longas são resumidas em partes de uns 15 minutos que depois viram uma única ata.

## O que dá para fazer com as reuniões

- **Quem falou:** a transcrição separa as suas falas ("Eu", ou o nome que você informar em Configurações > Gravação) das falas dos outros participantes, comparando o microfone com o som do computador. Funciona melhor com fone e com a transcrição local.
- **Cada participante:** com a transcrição local, as pessoas do outro lado são separadas pela voz e aparecem como "Participante 1", "Participante 2". Clique no nome numa linha da transcrição para dizer quem é: o nome vale para todas as falas dela na reunião e entra no resumo, e dar a duas pessoas o mesmo nome junta as duas. Num arquivo importado, todas as vozes viram participantes. Os dois modelos de voz (46 MB) são baixados na primeira reunião, e dá para desligar em Configurações > Gravação. Com a transcrição na nuvem os outros continuam como um grupo só.
- **Vozes conhecidas (opcional):** ligando "Reconhecer quem você já nomeou" em Configurações > Gravação, o app guarda uma medida da voz dos participantes e, depois que você dá o nome de um deles, usa esse nome sozinho nas próximas reuniões. As medidas ficam só neste computador, fora da pasta de reuniões: não vão para o backup nem para os serviços de IA. A mesma tela mostra de quem há voz guardada e esquece uma ou todas. A voz identifica a pessoa (dado biométrico na LGPD), então avise quem participa.
- **Marcar momentos:** durante a gravação, o botão da bandeira na barra marca o momento, e dá para escrever uma anotação curta sobre ele (Enter salva, Esc dispensa). Depois, cada marca aparece na transcrição logo abaixo da fala em que foi feita, toca o áudio a partir de 15 segundos antes, e o resumo é orientado a cobrir o que foi dito perto dela.
- **Tipo de reunião:** o resumo pode ser organizado para reunião geral, 1:1, daily, cliente ou vendas, e entrevista. O padrão fica em Configurações > Revisão e resumo, e cada reunião pode ter o seu.
- **Nomes e termos:** uma lista de nomes de pessoas, empresas e siglas para a IA escrever certo, e instruções que valem para todo resumo ("liste as decisões primeiro", por exemplo).
- **Perguntar:** a aba Perguntar responde perguntas sobre a reunião aberta, só com o que foi dito nela, e mostra o momento de cada informação. A tela **Perguntar** na barra lateral faz o mesmo sobre todas as reuniões de uma vez, consultando as mais ligadas à pergunta e citando de qual reunião e de que momento veio cada informação (clicar abre a reunião direto naquele ponto).
- **Tarefas:** a tela Tarefas junta os próximos passos de todas as reuniões. Marcar uma tarefa ali marca também no resumo.
- **Busca:** a busca procura no título, no resumo e na transcrição de todas as reuniões, sem depender de acentos, e abre na linha encontrada (`Ctrl+F` ou `Cmd+F`).
- **Ouvir um trecho:** clicar no tempo de uma linha da transcrição toca o áudio a partir dali.
- **Copiar e exportar:** o botão Copiar leva o texto formatado para Teams, Outlook e Word, e a reunião pode ser salva em PDF.
- **Importar áudio ou vídeo:** um arquivo MP3, M4A, WAV, MP4, MOV ou WebM de até 6 horas vira uma reunião, transcrita e resumida. Use o botão ao lado da busca, arraste o arquivo para a lista ou vá em Configurações > Backup e importação.

**Se algo der errado:** Configurações > Sobre tem **Copiar diagnóstico** (versão, sistema e os últimos registros, sem chaves de API nem o conteúdo das reuniões) e **Abrir pasta dos logs**.

**Backup e importação:** em Configurações > Backup e importação, conecte sua conta Google e o app copia cada reunião para a pasta "Free AI Note Taker" do seu Drive, sozinho, quando ela termina de processar e quando você muda algo nela (título, proteção, tarefas, idioma do resumo). O app só enxerga no Drive os arquivos que ele mesmo criou, e o áudio é opcional (~11 MB por hora de reunião, ou ~115 MB se não for comprimido). **Restaurar do Drive** traz de volta as reuniões que faltam neste computador, por exemplo depois de formatar ou trocar de PC: você escolhe quais, e as que você apagou aqui ficam de fora até pedir para mostrá-las. **Importar de uma pasta** copia reuniões de outra pasta (uma reunião ou uma pasta com várias) sem mexer nas que já existem.

**Agentes de IA no terminal:** em Configurações > Conectar agentes de IA, ligue **Comando free-ai-notes** e o app cria o comando em `~/.local/bin` (no Windows, em `%LOCALAPPDATA%\Microsoft\WindowsApps`, que já está no PATH). Ele usa o próprio executável do app para ler as reuniões, então funciona com o app fechado e não abre nenhuma porta. **Skill do Claude Code** instala `~/.claude/skills/free-ai-notes/SKILL.md`, que ensina o Claude Code a usar o comando sozinho; outros agentes (Codex, OpenCode...) usam o mesmo comando pelo terminal. No Windows, a linha **Comando no WSL** instala o comando e a skill dentro do WSL.

**Apps de IA sem terminal (MCP):** na mesma página, **Servidor MCP** mostra a configuração para colar nas configurações de servidores MCP de apps como o Claude Desktop e o Cursor. O app de IA passa a listar, buscar e ler as reuniões e a ver as tarefas pendentes, só para leitura. O servidor é o próprio executável do app falando pela entrada e saída padrão: não abre porta, não manda nada para fora e funciona com o app fechado. Não aparece na versão portátil, cujo executável muda de lugar a cada abertura.

```sh
free-ai-notes list --json
free-ai-notes search "contrato"
free-ai-notes read "2026-11-10 14-30-00"
free-ai-notes tasks
```

## Serviços suportados

| Etapa | Opção | Custo |
| --- | --- | --- |
| Transcrição | **Local: NVIDIA Parakeet TDT 0.6B v3** (via sherpa-onnx, roda na CPU) | Grátis, offline. Baixa ~670 MB na primeira vez |
| Transcrição | Groq (Whisper large v3 turbo) | Plano grátis: ~2 h de áudio por hora |
| Transcrição | Google Gemini | Plano grátis |
| Transcrição | OpenAI (`gpt-4o-mini-transcribe`) ou qualquer API compatível | Pago |
| Revisão e resumo | Google Gemini | Plano grátis (recomendado) |
| Revisão e resumo | Anthropic Claude Haiku 5.5 (`claude-haiku-5-5`) | US$ 0,10 / 0,50 por milhão de tokens de entrada/saída: centavos por reunião |
| Revisão e resumo | Ollama (local) | Grátis, offline |
| Revisão e resumo | Groq, OpenAI ou qualquer API compatível com OpenAI | Groq tem plano grátis com limite baixo |
| Revisão e resumo | Qualquer API compatível com a da Anthropic (DeepSeek, Kimi, MiniMax...), em "Anthropic Compatível" | Depende do serviço |

As chaves de API ficam criptografadas pelo sistema (DPAPI no Windows, Keychain no macOS). O Parakeet v3 entende 25 idiomas europeus, português incluso, e detecta o idioma sozinho.

**Idiomas:** nas configurações dá para escolher o idioma do app (ou deixar igual ao do sistema; hoje há português e inglês), o idioma do áudio e o do resumo. O idioma do áudio é opcional e vale para os serviços na nuvem: o Parakeet sempre detecta sozinho. O resumo pode sair no idioma da reunião (automático) ou num idioma fixo, e cada reunião pode ter o seu: trocar na tela da reunião refaz só o resumo.

**Combinação 100% grátis e offline:** transcrição Local + resumo com Ollama. Instale o [Ollama](https://ollama.com) (o instalador não pede admin), rode `ollama pull gemma3:4b` e escolha "Ollama" nas configurações. Para reuniões longas, aumente o "Context length" nas configurações do Ollama (o padrão corta textos grandes).

## Desenvolvimento

Requer Node 24 (`fnm use`).

```bash
npm install
npm start
```

O código é TypeScript: o `npm start` compila para `out/` e abre o app. Antes de enviar uma mudança, rode `npm run check` (lint, tipos e testes) e `npm run test:e2e` (abre o app numa pasta descartável e confere as telas).

Quer contribuir? Comece pelo [CONTRIBUTING.md](CONTRIBUTING.md) e pelo mapa do código em [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

Para incluir o teste do Parakeet local, aponte `MODELS_DIR` para a pasta de modelos que o app baixou (no macOS, `~/Library/Application Support/Free AI Note Taker/models`).

**Backup no Google Drive:** quem gera o app precisa de um cliente OAuth próprio no Google Cloud. Rode `scripts/setup-google-drive.sh` uma vez: ele guia a criação do projeto e do cliente, grava `GOOGLE_OAUTH_CLIENT_ID` e `GOOGLE_OAUTH_CLIENT_SECRET` no `.env` e, se você quiser, nos secrets do GitHub que o workflow `Build` usa. O `npm run dist:win` / `dist:mac` coloca essas credenciais em `out/google-oauth.json` (fora do git); sem elas, o instalador sai com o backup desligado. No `npm start`, o app lê as duas variáveis do ambiente (`set -a; source .env; set +a; npm start`).

## Gerar o instalador do Windows

O instalador (`Free-AI-Note-Taker-Setup-x.y.z.exe`) é por usuário: instala em `%LOCALAPPDATA%\Programs` e não pede admin. Também sai uma versão portátil (`.exe` único).

**Atualização automática:** o app instalado procura versões novas nas Releases do GitHub ao abrir, baixa em segundo plano e instala quando você fecha o app (ou na hora, pelo aviso na barra lateral). A versão portátil não se atualiza sozinha. Para publicar uma versão, suba o `version` do `package.json` e crie uma tag `v*`: o workflow `Build` anexa à release os `.exe`, o `.blockmap` e o `latest.yml` que o app consulta, além do `.dmg` do Mac e do `latest-mac.yml`, que o app do Mac não usa mas verificadores de atualização como o Vorssaint leem.

- **Num PC Windows:** `npm ci` e depois `npm run dist:win`. Os arquivos ficam em `dist\`.
- **Pelo GitHub Actions:** o workflow `Build` roda no Windows e no macOS e publica os instaladores como artefato (dispare manualmente ou com uma tag `v*`).
- Gerar a partir do macOS só funciona com Rosetta instalado (o `makensis` do electron-builder é Intel).

## Gerar o instalador do macOS

No Mac, `npm ci` e depois `npm run dist:mac`. Sai um `.dmg` para o processador do Mac que gerou (o do GitHub Actions é Apple Silicon).

O app é assinado só localmente (sem certificado da Apple), então na primeira abertura o macOS pede confirmação em Ajustes > Privacidade e Segurança. Pelo mesmo motivo ele não se atualiza sozinho: o macOS só instala atualizações assinadas com um Developer ID. Quando sai uma versão com `.dmg`, o app avisa e abre a página da release para você baixar e instalar por cima.

## Cuidados no Windows

- **Som do Teams:** o loopback grava o dispositivo de saída **padrão** do Windows. Se o Teams estiver tocando num fone que não é o padrão, o áudio dos outros participantes não é gravado. Deixe o mesmo dispositivo como padrão no Windows e no Teams.
- **Microfone:** em Configurações > Privacidade > Microfone, "Permitir que aplicativos da área de trabalho acessem o microfone" precisa estar ligado (não exige admin).
- **SmartScreen:** o `.exe` não é assinado, então o Windows mostra "O Windows protegeu o computador". Clique em "Mais informações" > "Executar assim mesmo". Empresas com AppLocker/WDAC podem bloquear apps não assinados de qualquer jeito.
- **Use fone de ouvido:** com caixa de som, o microfone capta a voz dos outros de novo e a transcrição fica duplicada.
- **Consentimento:** avise os participantes de que a reunião está sendo gravada (LGPD).

## Cuidados no macOS

- **Som da reunião:** a partir do macOS 14.2 o app grava o som de todos os apps, seja qual for o fone ou caixa de som. Na primeira gravação o macOS pede a permissão **Gravação de áudio do sistema**. Se ela for negada, só o microfone é gravado e o app avisa: libere em Ajustes > Privacidade e Segurança > Gravação de tela e áudio do sistema (ou pelo botão em Configurações > Gravação > Som do Mac).
- **Microfone:** o app pede a permissão de microfone na primeira gravação. A partir da 0.17.0 o macOS guarda essa permissão e o acesso às chaves entre as atualizações. Ao atualizar de uma versão anterior, ele pergunta uma última vez: clique em **Sempre permitir** no pedido de senha das chaves. Com a tampa do MacBook fechada, o microfone embutido fica desligado. Escolha um microfone externo em Configurações > Gravação.
- **Use fone de ouvido**, pelo mesmo motivo do Windows.

No Linux, por enquanto, só o microfone é gravado.

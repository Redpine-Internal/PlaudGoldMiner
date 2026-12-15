# Homologação de acessibilidade

Em 15/12/2026, executamos o Orca 43.1 com Firefox ESR em um desktop Linux virtual. A verificação usa as mensagens de fala que o próprio Orca gera em resposta ao teclado. Os nomes da interface aparecem em português e os papéis em inglês, conforme a configuração do leitor no contêiner. O teste não grava áudio nem altera a sessão gráfica do computador.

## Reprodução

Na raiz de uma cópia de teste sem arquivos de ambiente ou credenciais, use Node.js 22, npm e Docker. O build usa dados fictícios. O Docker baixa dependências na criação da imagem e executa a verificação com rede externa desativada. O servidor local atende somente o navegador virtual, com respostas sintéticas de API.

```sh
npm ci
npm test -- components/upload
NEXT_TELEMETRY_DISABLED=1 NEXT_PUBLIC_SUPABASE_URL=https://demo.invalid NEXT_PUBLIC_SUPABASE_ANON_KEY=test-only npm run build
bash scripts/qa/a11y-orca.sh
```

O roteiro falha se faltar algum anúncio na sequência. Tab leva a **Nova Conversa**. Enter abre o diálogo com foco em **Fechar nova conversa**. O Tab seguinte anuncia o botão para selecionar o arquivo, os formatos TXT e JSON e o limite de 10 MB. Outro Tab volta a **Fechar**. Escape devolve o foco a **Nova Conversa**, confirmado também via AT-SPI. Na tela de login, Tab apresenta o e-mail obrigatório e o campo de senha.

## Verificação complementar

O teste do Chromium usa Playwright e axe-core em 1366 e 375 pixels de largura. A instalação abaixo mantém as ferramentas de teste fora das dependências do aplicativo. Se houver Chrome instalado, defina `CHROME_PATH` com o caminho do executável e pule a instalação do Chromium.

```sh
QA_DIR=$(mktemp -d)
npm install --prefix "$QA_DIR" --no-audit --no-fund playwright@1.63.0 axe-core@4.10.2
"$QA_DIR/node_modules/.bin/playwright" install chromium
NODE_PATH="$QA_DIR/node_modules" node scripts/qa/a11y-browser.mjs
```

O navegador intercepta as requisições. O roteiro verifica a mensagem de acesso negado, a hierarquia dos títulos, Tab e Shift+Tab no diálogo, o alerta de formato inválido e o foco no título após upload simulado. Ele verifica uma abertura do seletor por Enter e fornece dois arquivos sintéticos via Playwright, primeiro um PDF rejeitado e depois um TXT aceito. A árvore acessível precisa indicar o tipo selecionado. Escape deve restaurar o foco no botão inicial.

Esses cenários não cobrem o seletor nativo do sistema operacional, autenticação real, outras páginas, VoiceOver ou NVDA. O registro da fala não avalia a qualidade do áudio nem substitui uma avaliação de usabilidade com pessoas que usam leitores de tela.

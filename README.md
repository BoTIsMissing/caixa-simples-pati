# Sistema de Caixa — Render + Neon

O sistema mantém a interface em HTML e a API em PHP. Em produção, os dados ficam no PostgreSQL do Neon, fora do disco temporário do Render. O SQLite continua disponível para uso local.

## Usar o caixa

1. Em **Produtos**, cadastre o nome, o preço (por exemplo, `12,50`) e a categoria. Em **Comidas**, o preço é o de **1 kg**; Bebidas e Outros usam preço por unidade.
2. Em **Nova venda**, as **Bebidas ficam à esquerda** e as **Comidas à direita**. Toque na bebida para adicionar. Na comida, digite o peso em **gramas** no próprio cartão, confira o valor e toque em **Adicionar**. Só digitar o peso não acrescenta a comida ao pedido. Por exemplo, `350 g` de uma comida a `R$ 50,00/kg` custa `R$ 17,50`. Use **Alterar peso** para corrigir uma porção ou `+` e `−` para alterar unidades de bebidas e outros produtos. Os itens de **Outros** aparecem abaixo das duas colunas.
3. Toque em **Finalizar venda**, escolha como o pagamento foi recebido e toque em **Registrar venda**.
4. Confira as vendas em **Vendas** e os totais do dia em **Resumo**.

A interface usa tema escuro em azul-marinho, busca por nome, botões grandes com texto e uma barra de pedido no celular. As etapas **Escolha os produtos**, **Seu pedido** e **Finalizar venda** orientam o uso. A venda só é registrada na última confirmação. As opções de excluir vendas ficam em **Mais opções** e **Gerenciar histórico**.

## Adicionar uma lista de produtos por JSON

Em **Produtos**, clique em **Importar JSON** e selecione seu arquivo. A opção **Baixar modelo de JSON** fornece [produtos-exemplo.json](produtos-exemplo.json), neste formato:

```json
{
  "Comidas": [{ "nome": "Comida a quilo", "preco": 50.00 }],
  "Bebidas": [{ "nome": "Água mineral", "preco": 3.00 }],
  "Outros": [{ "nome": "Embalagem", "preco": 1.00 }]
}
```

Mantenha as três listas, mesmo que alguma esteja vazia (`[]`). Em Comidas, informe o preço por kg; nas outras categorias, o preço por unidade. Os preços podem ser números com ponto ou textos com vírgula, como `"12,50"`.

A tela mostra uma prévia antes da confirmação. Produtos novos são adicionados; os de mesmo nome e categoria são atualizados e reativados, sem duplicar a lista. Vendas anteriores mantêm os preços registrados. Arquivos inválidos são recusados por inteiro, sem importação parcial. São aceitos até 1.000 produtos e 1 MB por arquivo. O arquivo de exemplo não é importado automaticamente.

O peso fica salvo junto de cada item vendido, com arredondamento para centavos por porção. A atualização do banco acrescenta a coluna `peso_gramas` automaticamente, preservando produtos e vendas já existentes; itens antigos continuam registrados por unidade. Histórico e resumo exibem as quantidades com a unidade correspondente.

## Publicar gratuitamente

1. Crie um projeto **Free** no [Neon](https://console.neon.tech). Prefira uma região próxima de Virginia, onde o serviço do Render está configurado. Em **Connect**, copie a URL PostgreSQL, com `sslmode=require`. Ela é uma senha: não publique no GitHub.
2. **Se precisar do histórico do Railway, faça a importação descrita abaixo antes do primeiro deploy.** Se não precisar, o sistema cria os oito produtos de exemplo automaticamente.
3. O repositório é [BoTIsMissing/caixa-simples-pati](https://github.com/BoTIsMissing/caixa-simples-pati). Mantenha nele o código, incluindo `docker/`, `scripts/`, `Dockerfile` e `render.yaml`. Não envie bancos ou senhas. A verificação em **Actions** testa SQLite/PostgreSQL, a importação e a construção/inicialização do container com um banco descartável, sem usar a conexão do Neon.
4. No [Render](https://dashboard.render.com), escolha **New → Blueprint**, conecte o repositório e use o `render.yaml` da raiz. Você também pode [abrir a publicação com o repositório preenchido](https://render.com/deploy?repo=https://github.com/BoTIsMissing/caixa-simples-pati). Confira que o serviço está no plano **Free**.
5. Preencha a variável solicitada:

   | Variável | Valor |
   | --- | --- |
   | `DATABASE_URL` | URL de conexão do Neon, começando com `postgresql://` |

6. Inicie o deploy e abra a URL `https://...onrender.com` exibida pelo Render. O caixa abre diretamente, sem login ou senha. Qualquer pessoa com acesso ao endereço pode usar o sistema. O banco é inicializado automaticamente durante a subida.
7. Confira produtos, registre uma venda de teste, confira histórico e relatório e exclua essa venda. Faça um novo deploy e confirme que os dados continuam disponíveis antes de desativar o Railway.

Se preferir **New → Web Service**, selecione o mesmo repositório, ambiente **Docker**, plano **Free**, região **Virginia**, e cadastre as mesmas variáveis. Adicione `APP_ENV=production`, `APP_TIMEZONE=America/Sao_Paulo` e configure o health check como `/health.php`. O Apache escuta na porta 80, detectada pelo Render.

## Preservar produtos e vendas do Railway

Não apague nem substitua o serviço antigo antes de obter um backup. A versão anterior salva tudo no arquivo `banco.db`, na pasta de trabalho do PHP. Não há uma cópia dele nesta pasta local. Se o Railway usava disco temporário e já perdeu esse arquivo, o código sozinho não recupera os registros.

1. Pare de registrar vendas no sistema antigo durante a cópia final. Pelo terminal/SSH do serviço Railway, faça uma cópia consistente, incluindo alterações que possam estar no journal/WAL:

   ```sh
   php -r '$db = new PDO("sqlite:/var/www/html/banco.db"); $db->exec("VACUUM INTO '\''/tmp/backup-caixa.db'\''");'
   ```

   Ajuste o caminho se o banco estiver em um volume. Transfira o backup pelo acesso privado ao serviço; não exponha o banco em uma URL pública. Mantenha uma cópia segura do backup.

2. No computador, use uma instalação atual do [PHP para Windows](https://www.php.net/downloads.php?os=windows), com as extensões `pdo_sqlite` e `pdo_pgsql`. Use PHP 8.4+ com libpq 16+ para a conexão do Neon com `channel_binding=require`. O XAMPP encontrado neste computador usa libpq 11.4, que não reconhece o endereço do Neon corretamente. O container de produção instala uma biblioteca atual. Nos comandos abaixo, `php` deve apontar para a instalação atualizada.
3. Crie um projeto ou branch vazio no Neon. Antes do primeiro deploy, no PowerShell, configure a URL e execute:

   ```powershell
   $env:DATABASE_URL = Read-Host 'Cole a URL PostgreSQL do Neon'
   php scripts/importar-sqlite.php 'C:\caminho\backup-caixa.db'
   Remove-Item Env:DATABASE_URL
   ```

   O script preserva IDs, produtos desativados, vendas, itens e datas UTC. A cópia é feita em uma transação e ajusta os próximos IDs. Ele só aceita um destino vazio, recusa sobrescrever dados e não altera o backup. Se já fez deploy com produtos de exemplo, use um novo branch vazio do Neon e importe nele; depois atualize `DATABASE_URL` no Render para esse branch.

4. Use exatamente essa conexão no Render e compare a contagem de produtos e de vendas com o sistema antigo. Só então passe a usar o novo endereço.

## Custos e limites

Conferido em 15/12/2026 nas páginas oficiais:

- [Render Free](https://render.com/docs/free): o site dorme após 15 minutos sem tráfego; a próxima abertura pode levar aproximadamente um minuto. Há 750 horas gratuitas por workspace/mês e limites de tráfego e builds. O disco é temporário; por isso o banco não fica nele. O PostgreSQL gratuito do próprio Render expira em 30 dias e não é utilizado por esta configuração.
- [Neon Free](https://neon.com/pricing): gratuito sem prazo de teste e sem cartão, com cotas de armazenamento, computação e transferência. Acompanhe o consumo no painel. Planos e limites podem mudar.
- Para manter o custo zero, escolha os planos Free e confira as configurações de cobrança; não aceite uma troca automática para um plano pago. A aplicação depende da disponibilidade e das cotas de ambos os serviços.
- O [Firebase Hosting](https://firebase.google.com/docs/hosting) serve a parte estática, mas a API PHP precisaria de outro backend ou de uma reescrita. Render + Neon aproveita a aplicação existente.

## Executar localmente

Com PHP 8.2+ e `pdo_sqlite`, execute na raiz:

```powershell
& 'C:\xampp\php\php.exe' -S 127.0.0.1:8080
```

Abra `http://127.0.0.1:8080`. Sem `DATABASE_URL`, o sistema usa `banco.db` na raiz se ele já existir, ou cria `data/banco.db`. O servidor local deve ficar restrito a `127.0.0.1`.

Para usar PostgreSQL localmente, configure `DATABASE_URL`, execute `php scripts/setup.php` com a extensão `pdo_pgsql` habilitada e inicie o servidor. O arquivo `.env.example` é apenas referência: não há carregamento automático de `.env`.

## Verificação

Com Node.js 18+ e PHP disponíveis:

```powershell
$env:PHP_BIN = 'C:\xampp\php\php.exe'
node tests/integration.mjs
```

Os testes usam um SQLite temporário. Para testar PostgreSQL, também configure `TEST_DATABASE_URL` apontando **exclusivamente para um banco de teste vazio**; serão criados e excluídos registros de teste. São verificados cadastro, edição e remoção de produtos, vendas e itens, totais, filtros, relatório, persistência e importação do banco antigo.

Para testar também a interface em um navegador:

```powershell
npm ci
npx playwright install chromium
npm run test:ui
```

Os testes da interface usam um banco SQLite temporário separado e verificam cadastro com preço em vírgula, busca, categorias, quantidades, venda sem duplicação, histórico, resumo, edição, cancelamentos e falha de conexão. Conferem também o layout em larguras de 320, 390, 768 e 1440 pixels. `PHP_BIN` seleciona o PHP usado e `PLAYWRIGHT_EXECUTABLE_PATH` pode selecionar um navegador já instalado.

Na preparação desta migração, os testes passaram com SQLite e PostgreSQL local via PGlite/PDO. Também foi verificado o bloqueio de arquivos internos com Apache local. Em 16/12/2026, a conexão real ao Neon foi validada com PHP 8.4/libpq 16, as três tabelas foram criadas vazias e a gravação/leitura foi conferida em uma transação desfeita, sem deixar registros de teste. A configuração usa parâmetros nativos sem statements nomeados para compatibilidade com o pooler do Neon e respeita `channel_binding` quando especificado na URL.

O [workflow no GitHub Actions](https://github.com/BoTIsMissing/caixa-simples-pati/actions) verifica testes com PostgreSQL 16, construção e inicialização do container de produção, health check, acesso direto ao caixa e bloqueio dos arquivos internos. A publicação no Render precisa usar a versão atual do repositório para abrir sem senha.

O banco atual no Neon foi preparado vazio. Para começar, cadastre os produtos pela aba **Produtos** ou importe o backup do Railway antes de registrar novas vendas. Como as tabelas já existem, a inicialização não acrescentará produtos de exemplo automaticamente.

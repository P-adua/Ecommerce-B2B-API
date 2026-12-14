# Ecommerce-B2B-API

API REST do projeto **Ecommerce B2B**, uma loja de equipamentos de TI para comércio entre empresas.
Cuida do catálogo, da autenticação (JWT) e dos pedidos, com preço, desconto e frete calculados no servidor.

O front-end (React + TypeScript) que consome esta API está em: [Ecommerce-B2B](https://github.com/P-adua/Ecommerce-B2B).

> Status: em desenvolvimento.

## Stack

- Node.js + TypeScript (ES Modules)
- Express (servidor e rotas) e CORS
- Prisma 6 (ORM, schema e migrations)
- SQL Server 2022 rodando em container Docker
- JWT (`jsonwebtoken`), hash de senha (`bcryptjs`) e validação de entrada (Zod)

## Rotas

| Método | Rota           | Acesso       | Descrição                                                                 |
|--------|----------------|--------------|---------------------------------------------------------------------------|
| GET    | `/products`    | Público      | Lista os produtos, por ordem de nome                                      |
| POST   | `/auth/login`  | Público      | Valida e-mail e senha e devolve o token (validade de 2h) e os dados da empresa |
| GET    | `/me`          | Autenticado  | Dados da empresa dona do token                                            |
| POST   | `/orders`      | Autenticado  | Cria um pedido (preço, desconto e frete calculados no servidor)           |
| GET    | `/orders`      | Autenticado  | Lista os pedidos da empresa autenticada                                   |

Rotas autenticadas exigem o cabeçalho `Authorization: Bearer <token>`.

Códigos de status usados: **400** (dados inválidos), **401** (sem token, token inválido ou credenciais erradas), **403** (perfil sem permissão) e **409** (estoque insuficiente).

## Como rodar

**Pré-requisitos:** Node.js (versão LTS recente) e Docker Desktop.

1. Clone o repositório e instale as dependências:
   ```bash
   npm install
   ```

2. Suba o SQL Server em um container (use a mesma senha no passo seguinte):
   ```bash
   docker run -d --name sqlserver -e "ACCEPT_EULA=Y" -e "MSSQL_SA_PASSWORD=SuaSenhaForte@123" -p 1433:1433 mcr.microsoft.com/mssql/server:2022-latest
   ```
   Se o container `sqlserver` já existir, basta iniciá-lo: `docker start sqlserver`.

3. Crie o arquivo `.env` a partir do exemplo:
   ```bash
   copy .env.example .env
   ```
   (no Linux/Mac: `cp .env.example .env`)

   Depois edite o `.env`:
   - `DATABASE_URL`: troque `TROQUE_AQUI` pela senha usada no passo 2.
   - `JWT_SECRET`: gere um valor aleatório com o comando abaixo. A API **não inicia** sem ele.
     ```bash
     node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
     ```

4. Crie as tabelas e popule o banco com dados de teste:
   ```bash
   npx prisma migrate dev
   npx tsx prisma/seed.ts
   ```
   O seed apaga e recria produtos, usuários e pedidos, então pode ser executado várias vezes. Os ids dos produtos mudam a cada execução.

5. Inicie a API:
   ```bash
   npm run dev
   ```
   A API fica em `http://localhost:3333`. O CORS libera `http://localhost:5173` e `https://localhost:5173` (o front em desenvolvimento).

### Usuários de teste (apenas para desenvolvimento)

| Perfil   | E-mail                    | Senha         |
|----------|---------------------------|---------------|
| Comprador (`BUYER`) | `compras@techcorp.com.br` | `Demo@12345`  |
| Administrador (`ADMIN`) | `admin@loja.com.br`   | `Admin@12345` |

### Teste rápido

```bash
curl -X POST http://localhost:3333/auth/login -H "Content-Type: application/json" -d '{"email":"compras@techcorp.com.br","password":"Demo@12345"}'
```

Copie o `token` da resposta e use nas rotas protegidas:

```bash
curl http://localhost:3333/me -H "Authorization: Bearer SEU_TOKEN"
```

## Estrutura

```
prisma/
  schema.prisma    # modelo das tabelas
  migrations/      # histórico de alterações do banco
  seed.ts          # dados iniciais de teste (produtos e usuários)
src/
  server.ts        # servidor Express, rotas e middlewares de autenticação
  pricing.ts       # regras de desconto por volume e de frete
.env.example       # variáveis de ambiente necessárias
```

## Modelo de dados

```
User 1 ──< Order 1 ──< OrderItem >── 1 Product
```

- Cada **pedido** pertence a uma empresa (`User`) e tem vários **itens**.
- Cada item guarda uma **cópia** do SKU, do nome e do preço da hora da compra, para o pedido não mudar se o produto for alterado depois.

## Regras de negócio

- **Desconto por volume** (por linha do pedido): 5+ unidades = 5%, 10+ = 10%, 20+ = 15%.
- **Frete base por modalidade:** normal R$ 45, expresso R$ 120, transportadora R$ 250, marítimo R$ 85.
- **Frete unificado:** uma modalidade para o pedido todo. **Frete partilhado:** uma modalidade por item, com os custos somados.
- **Desconto no frete:** conforme a quantidade de itens com 5+ unidades no pedido: 1 item = 15%, 2 itens = 30%, 3 ou mais = 50%.

## Decisões técnicas

**Dados**
- **Preço em centavos (Int):** evita problemas de arredondamento com decimais. A conversão para reais acontece só na tela.
- **Specs em colunas fixas:** o Prisma não suporta o tipo JSON no SQL Server, e o formato das especificações é sempre o mesmo.
- **Índices nas chaves estrangeiras:** o SQL Server não cria índice automaticamente para elas.

**Autenticação**
- **Hash de senha com bcrypt:** a senha nunca é guardada, só o hash (com *salt*).
- **JWT de 2 horas:** o payload é só codificado (qualquer um lê), e a assinatura garante que ninguém o alterou. Por isso ele não carrega nenhum dado sensível.
- **Mesma mensagem para e-mail inexistente e senha errada**, e a comparação roda com um hash falso quando o e-mail não existe. Assim não dá para descobrir quais e-mails têm conta, nem pelo tempo de resposta.
- **401 x 403:** 401 quando a identidade não é conhecida, 403 quando é conhecida mas o perfil não tem permissão (`requireRole`).
- **Validação de entrada com Zod** antes de qualquer consulta ao banco.

**Pedidos**
- **O servidor recalcula tudo:** o cliente envia só o produto e a quantidade. Preços, descontos e frete vêm do banco e das regras do servidor. Valores enviados pelo cliente são ignorados.
- **Transação:** pedido, itens e baixa de estoque são gravados juntos. Se qualquer parte falhar, nada é gravado.
- **Estoque checado dentro do `UPDATE`** (`WHERE stock >= quantidade`): dois pedidos simultâneos não conseguem vender a mesma unidade.
- **Autorização por dono:** o `userId` do pedido vem do token, nunca do corpo da requisição, e cada empresa só lista os próprios pedidos.
- **CORS com lista de origens:** a API libera apenas os endereços do front em desenvolvimento.

## Limitações conhecidas

- Não há *refresh token*: após 2 horas, o usuário entra novamente.
- Não há limite de tentativas de login (*rate limit*).
- O seed e os usuários de teste são apenas para desenvolvimento.

## Roadmap

- [x] Autenticação com JWT e perfis (empresa compradora e administrador)
- [x] Pedidos e itens do pedido
- [x] Preços por volume e frete calculados no servidor
- [ ] Integração do front com os pedidos
- [ ] Cadastro e edição de produtos por administradores
- [ ] Relatórios de vendas em SQL
- [ ] Testes automatizados (regras de preço e frete)
- [ ] Limite de tentativas de login
- [ ] Cookie `httpOnly` + refresh token no lugar do token no `localStorage`
- [ ] Deploy
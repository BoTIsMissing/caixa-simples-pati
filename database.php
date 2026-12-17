<?php
declare(strict_types=1);

function conectarBanco(): PDO
{
    $url = getenv('DATABASE_URL');
    if ($url !== false && trim($url) !== '') {
        $partes = parse_url($url);
        if (!$partes || !in_array($partes['scheme'] ?? '', ['postgres', 'postgresql'], true)
            || empty($partes['host']) || empty($partes['path']) || !isset($partes['user'])) {
            throw new RuntimeException('DATABASE_URL deve ser uma URL PostgreSQL válida.');
        }
        parse_str($partes['query'] ?? '', $opcoes);
        $ssl = $opcoes['sslmode'] ?? 'require';
        if (!in_array($ssl, ['disable', 'allow', 'prefer', 'require', 'verify-ca', 'verify-full'], true)) {
            throw new RuntimeException('sslmode inválido.');
        }
        $host = $partes['host'];
        $nome = rawurldecode(ltrim($partes['path'], '/'));
        if (preg_match('/[;\s]/', $host . $nome)) {
            throw new RuntimeException('Host ou nome do banco inválido.');
        }
        $dsn = sprintf('pgsql:host=%s;port=%d;dbname=%s;sslmode=%s;connect_timeout=15',
            $host, $partes['port'] ?? 5432, $nome, $ssl);
        if (isset($opcoes['channel_binding'])) {
            if (!in_array($opcoes['channel_binding'], ['disable', 'prefer', 'require'], true)) {
                throw new RuntimeException('channel_binding inválido.');
            }
            $dsn .= ';channel_binding=' . $opcoes['channel_binding'];
        }
        $db = new PDO($dsn, rawurldecode($partes['user']), rawurldecode($partes['pass'] ?? ''), [
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
            PDO::ATTR_EMULATE_PREPARES => false,
            // Envia parâmetros nativos sem manter statements nomeados entre
            // conexões do pooler do Neon (compatível também com libpq < 17).
            PDO::PGSQL_ATTR_DISABLE_PREPARES => true,
        ]);
        $db->exec("SET TIME ZONE 'UTC'");
        return $db;
    }
    if (getenv('RENDER') || getenv('APP_ENV') === 'production') {
        throw new RuntimeException('Configure DATABASE_URL antes de iniciar em produção.');
    }
    $arquivo = getenv('SQLITE_PATH') ?: (is_file(__DIR__ . '/banco.db')
        ? __DIR__ . '/banco.db' : __DIR__ . '/data/banco.db');
    if (!is_dir(dirname($arquivo)) && !mkdir(dirname($arquivo), 0700, true) && !is_dir(dirname($arquivo))) {
        throw new RuntimeException('Não foi possível criar o diretório do banco.');
    }
    $db = new PDO('sqlite:' . $arquivo, null, null, [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
    ]);
    $db->exec('PRAGMA foreign_keys = ON');
    $db->exec('PRAGMA busy_timeout = 5000');
    return $db;
}

function criarTabelas(PDO $db, bool $produtosIniciais = true): void
{
    $pg = $db->getAttribute(PDO::ATTR_DRIVER_NAME) === 'pgsql';
    $db->beginTransaction();
    try {
        if ($pg) $db->exec('SELECT pg_advisory_xact_lock(728351)');
        $existia = $pg
            ? (bool) $db->query("SELECT to_regclass('public.produtos')")->fetchColumn()
            : (bool) $db->query("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'produtos'")->fetchColumn();
        $id = $pg ? 'SERIAL PRIMARY KEY' : 'INTEGER PRIMARY KEY AUTOINCREMENT';
        $dinheiro = $pg ? 'NUMERIC(12, 2)' : 'REAL';
        // Datas em UTC em ambos os bancos.
        $db->exec("CREATE TABLE IF NOT EXISTS produtos (
            id $id, nome TEXT NOT NULL, preco $dinheiro NOT NULL,
            categoria TEXT NOT NULL, ativo INTEGER DEFAULT 1,
            criado_em TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )");
        $db->exec("CREATE TABLE IF NOT EXISTS vendas (
            id $id, total $dinheiro NOT NULL, pagamento TEXT NOT NULL,
            observacao TEXT, criado_em TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )");
        $db->exec("CREATE TABLE IF NOT EXISTS venda_itens (
            id $id, venda_id INTEGER NOT NULL REFERENCES vendas(id),
            produto_nome TEXT NOT NULL, preco_unitario $dinheiro NOT NULL,
            quantidade INTEGER NOT NULL, peso_gramas INTEGER
        )");
        // Migração aditiva: itens antigos continuam vendidos por unidade.
        if ($pg) {
            $db->exec('ALTER TABLE venda_itens ADD COLUMN IF NOT EXISTS peso_gramas INTEGER');
        } else {
            $colunas = $db->query('PRAGMA table_info(venda_itens)')->fetchAll();
            if (!in_array('peso_gramas', array_column($colunas, 'name'), true)) {
                $db->exec('ALTER TABLE venda_itens ADD COLUMN peso_gramas INTEGER');
            }
        }
        $db->exec('CREATE INDEX IF NOT EXISTS vendas_criado_em_idx ON vendas (criado_em)');
        $db->exec('CREATE INDEX IF NOT EXISTS venda_itens_venda_id_idx ON venda_itens (venda_id)');
        if (!$existia && $produtosIniciais) {
            $db->exec("INSERT INTO produtos (nome, preco, categoria) VALUES
                ('Coca-Cola 350ml', 6.00, 'Bebidas'), ('Água Mineral', 3.00, 'Bebidas'),
                ('Suco de Laranja', 7.00, 'Bebidas'), ('Cerveja 600ml', 12.00, 'Bebidas'),
                ('X-Burguer', 18.00, 'Comidas'), ('Coxinha', 6.00, 'Comidas'),
                ('Pão de Queijo', 4.00, 'Comidas'), ('Pastel', 7.00, 'Comidas')");
        }
        $db->commit();
    } catch (Throwable $erro) {
        if ($db->inTransaction()) $db->rollBack();
        throw $erro;
    }
}

function inserirComId(PDO $db, string $sql, array $valores): int
{
    $pg = $db->getAttribute(PDO::ATTR_DRIVER_NAME) === 'pgsql';
    $stmt = $db->prepare($sql . ($pg ? ' RETURNING id' : ''));
    $stmt->execute($valores);
    return (int) ($pg ? $stmt->fetchColumn() : $db->lastInsertId());
}

function fusoHorario(): DateTimeZone
{
    return new DateTimeZone(getenv('APP_TIMEZONE') ?: 'America/Sao_Paulo');
}

function periodoVendas(string $filtro): array
{
    $hoje = new DateTimeImmutable('today', fusoHorario());
    switch ($filtro) {
        case 'hoje': $inicio = $hoje; $fim = $hoje->modify('+1 day'); break;
        case 'semana': $inicio = $hoje->modify('-7 days'); $fim = $hoje->modify('+1 day'); break;
        case 'mes': $inicio = $hoje->modify('first day of this month'); $fim = $inicio->modify('+1 month'); break;
        default: return ['1=1', []];
    }
    $utc = new DateTimeZone('UTC');
    return ['v.criado_em >= ? AND v.criado_em < ?', [
        $inicio->setTimezone($utc)->format('Y-m-d H:i:s'),
        $fim->setTimezone($utc)->format('Y-m-d H:i:s'),
    ]];
}

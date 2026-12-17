<?php
declare(strict_types=1);
if (PHP_SAPI !== 'cli') { http_response_code(404); exit; }
require_once dirname(__DIR__) . '/database.php';

if ($argc !== 2 || !is_file($argv[1])) {
    fwrite(STDERR, "Uso: php scripts/importar-sqlite.php caminho/para/backup.db\n");
    exit(1);
}

try {
    $origem = new PDO('sqlite:' . realpath($argv[1]), null, null, [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
    ]);
    $origem->exec('PRAGMA query_only = ON');
    $origem->beginTransaction();
    if ($origem->query('PRAGMA integrity_check')->fetchColumn() !== 'ok'
        || $origem->query('PRAGMA foreign_key_check')->fetch()) {
        throw new RuntimeException('O backup SQLite contém inconsistências. A importação foi cancelada.');
    }
    $tabelas = [
        'produtos' => ['id', 'nome', 'preco', 'categoria', 'ativo', 'criado_em'],
        'vendas' => ['id', 'total', 'pagamento', 'observacao', 'criado_em'],
        'venda_itens' => ['id', 'venda_id', 'produto_nome', 'preco_unitario', 'quantidade'],
    ];
    $colunasItens = array_column($origem->query('PRAGMA table_info(venda_itens)')->fetchAll(), 'name');
    if (in_array('peso_gramas', $colunasItens, true)) {
        $tabelas['venda_itens'][] = 'peso_gramas';
    }
    // Valida o esquema antes de tocar no destino.
    foreach ($tabelas as $tabela => $colunas) {
        $origem->query('SELECT ' . implode(', ', $colunas) . " FROM $tabela LIMIT 0");
    }
    $destino = conectarBanco();
    if ($destino->getAttribute(PDO::ATTR_DRIVER_NAME) !== 'pgsql') {
        throw new RuntimeException('Configure DATABASE_URL para o PostgreSQL de destino.');
    }
    criarTabelas($destino, false);
    $destino->beginTransaction();
    $destino->exec('LOCK TABLE produtos, vendas, venda_itens IN ACCESS EXCLUSIVE MODE');
    foreach ($tabelas as $tabela => $colunas) {
        if ((int) $destino->query("SELECT COUNT(*) FROM $tabela")->fetchColumn() !== 0) {
            throw new RuntimeException('O destino precisa estar vazio. Nenhum dado foi sobrescrito. Importe antes do primeiro deploy.');
        }
    }
    $contagens = [];
    foreach ($tabelas as $tabela => $colunas) {
        $campos = implode(', ', $colunas);
        $marcadores = implode(', ', array_fill(0, count($colunas), '?'));
        $stmt = $destino->prepare("INSERT INTO $tabela ($campos) VALUES ($marcadores)");
        $contagens[$tabela] = 0;
        foreach ($origem->query("SELECT $campos FROM $tabela ORDER BY id") as $linha) {
            $stmt->execute(array_values($linha));
            $contagens[$tabela]++;
        }
        $destino->query("SELECT setval(pg_get_serial_sequence('$tabela', 'id'),
            COALESCE(MAX(id), 1), COUNT(*) > 0) FROM $tabela");
    }
    $destino->commit();
    $origem->commit();
    echo 'Importação concluída: ' . json_encode($contagens, JSON_UNESCAPED_UNICODE) . "\n";
} catch (Throwable $erro) {
    if (isset($destino) && $destino->inTransaction()) $destino->rollBack();
    if (isset($origem) && $origem->inTransaction()) $origem->rollBack();
    $mensagem = $erro instanceof RuntimeException && !($erro instanceof PDOException)
        ? $erro->getMessage() : 'Falha na importação. Confira o backup, as extensões PDO e DATABASE_URL. Os registros não foram importados.';
    fwrite(STDERR, $mensagem . "\n");
    exit(1);
}

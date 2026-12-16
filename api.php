<?php
declare(strict_types=1);
require_once __DIR__ . '/database.php';

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');

function resposta(array $dados, int $status = 200): never
{
    http_response_code($status);
    echo json_encode($dados, JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR);
    exit;
}

function dadosEntrada(): array
{
    try {
        $dados = json_decode(file_get_contents('php://input'), true, 512, JSON_THROW_ON_ERROR);
    } catch (JsonException $erro) {
        resposta(['erro' => 'JSON inválido.'], 400);
    }
    if (!is_array($dados)) resposta(['erro' => 'Envie um objeto JSON.'], 400);
    return $dados;
}

function validarProduto(array $dados): void
{
    if (!is_string($dados['nome'] ?? null) || trim($dados['nome']) === ''
        || !is_string($dados['categoria'] ?? null) || trim($dados['categoria']) === ''
        || !isset($dados['preco']) || !is_numeric($dados['preco'])
        || !is_finite((float) $dados['preco']) || $dados['preco'] < 0) {
        resposta(['erro' => 'Preencha nome, preço e categoria corretamente.'], 400);
    }
}

function validarId($id): int
{
    $numero = filter_var($id, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]]);
    if ($numero === false) resposta(['erro' => 'ID inválido.'], 400);
    return $numero;
}

$method = $_SERVER['REQUEST_METHOD'];
$path = $_GET['rota'] ?? '';
$permitidos = ['produtos' => ['GET', 'POST', 'PUT', 'DELETE'],
    'vendas' => ['GET', 'POST', 'DELETE'], 'relatorio' => ['GET']];
if (!isset($permitidos[$path])) resposta(['erro' => 'Rota não encontrada.'], 404);
if ($method === 'OPTIONS') {
    header('Allow: ' . implode(', ', $permitidos[$path]));
    http_response_code(204);
    exit;
}
if (!in_array($method, $permitidos[$path], true)) {
    header('Allow: ' . implode(', ', $permitidos[$path]));
    resposta(['erro' => 'Método não permitido.'], 405);
}

try {
    $db = conectarBanco();
    // Localmente o SQLite pode ser inicializado com php -S.
    if ($db->getAttribute(PDO::ATTR_DRIVER_NAME) === 'sqlite') criarTabelas($db);

    if ($path === 'produtos') {
        if ($method === 'GET') {
            resposta($db->query('SELECT * FROM produtos WHERE ativo = 1 ORDER BY categoria, nome')->fetchAll());
        }
        $data = dadosEntrada();
        if ($method === 'POST') {
            validarProduto($data);
            $id = inserirComId($db, 'INSERT INTO produtos (nome, preco, categoria) VALUES (?, ?, ?)',
                [trim($data['nome']), round((float) $data['preco'], 2), trim($data['categoria'])]);
            resposta(['id' => $id, 'mensagem' => 'Produto criado']);
        }
        $id = validarId($data['id'] ?? null);
        if ($method === 'PUT') {
            validarProduto($data);
            $db->prepare('UPDATE produtos SET nome = ?, preco = ?, categoria = ? WHERE id = ?')
                ->execute([trim($data['nome']), round((float) $data['preco'], 2), trim($data['categoria']), $id]);
            resposta(['mensagem' => 'Produto atualizado']);
        }
        $db->prepare('UPDATE produtos SET ativo = 0 WHERE id = ?')->execute([$id]);
        resposta(['mensagem' => 'Produto removido']);
    }

    if ($path === 'vendas') {
        if ($method === 'GET') {
            [$where, $valores] = periodoVendas($_GET['filtro'] ?? 'hoje');
            $stmt = $db->prepare("SELECT v.* FROM vendas v WHERE $where ORDER BY v.id DESC");
            $stmt->execute($valores);
            $vendas = $stmt->fetchAll();
            $itens = $db->prepare('SELECT * FROM venda_itens WHERE venda_id = ? ORDER BY id');
            foreach ($vendas as &$venda) {
                $itens->execute([$venda['id']]);
                $venda['itens'] = $itens->fetchAll();
                $venda['criado_em'] = (new DateTimeImmutable($venda['criado_em'], new DateTimeZone('UTC')))
                    ->setTimezone(fusoHorario())->format('d/m/Y H:i');
            }
            unset($venda);
            $stmt = $db->prepare("SELECT COUNT(*) as quantidade, COALESCE(SUM(v.total), 0) as total,
                COALESCE(AVG(v.total), 0) as ticket_medio FROM vendas v WHERE $where");
            $stmt->execute($valores);
            resposta(['vendas' => $vendas, 'resumo' => $stmt->fetch()]);
        }
        $data = dadosEntrada();
        if ($method === 'POST') {
            if (empty($data['itens']) || !is_array($data['itens'])
                || !is_string($data['pagamento'] ?? null) || trim($data['pagamento']) === ''
                || (isset($data['observacao']) && !is_string($data['observacao']))) {
                resposta(['erro' => 'Campos obrigatórios: itens e pagamento.'], 400);
            }
            $totalCentavos = 0;
            foreach ($data['itens'] as $item) {
                if (!is_array($item) || !is_string($item['produto_nome'] ?? null)
                    || trim($item['produto_nome']) === '' || !is_numeric($item['preco_unitario'] ?? null)
                    || !is_finite((float) $item['preco_unitario']) || $item['preco_unitario'] < 0
                    || filter_var($item['quantidade'] ?? null, FILTER_VALIDATE_INT,
                        ['options' => ['min_range' => 1]]) === false) {
                    resposta(['erro' => 'Item de venda inválido.'], 400);
                }
                $totalCentavos += (int) round((float) $item['preco_unitario'] * 100) * (int) $item['quantidade'];
            }
            $total = $totalCentavos / 100;
            $db->beginTransaction();
            $id = inserirComId($db, 'INSERT INTO vendas (total, pagamento, observacao) VALUES (?, ?, ?)',
                [$total, $data['pagamento'], $data['observacao'] ?? '']);
            $stmt = $db->prepare('INSERT INTO venda_itens (venda_id, produto_nome, preco_unitario, quantidade) VALUES (?, ?, ?, ?)');
            foreach ($data['itens'] as $item) {
                $stmt->execute([$id, $item['produto_nome'], round((float) $item['preco_unitario'], 2), $item['quantidade']]);
            }
            $db->commit();
            resposta(['id' => $id, 'total' => $total, 'mensagem' => 'Venda registrada']);
        }
        $id = isset($data['id']) ? validarId($data['id']) : null;
        if ($id === null && ($data['tudo'] ?? false) !== true) resposta(['erro' => 'Informe id ou tudo=true.'], 400);
        $db->beginTransaction();
        if ($id !== null) {
            $db->prepare('DELETE FROM venda_itens WHERE venda_id = ?')->execute([$id]);
            $db->prepare('DELETE FROM vendas WHERE id = ?')->execute([$id]);
        } else {
            $db->exec('DELETE FROM venda_itens');
            $db->exec('DELETE FROM vendas');
        }
        $db->commit();
        resposta(['mensagem' => $id !== null ? 'Venda removida' : 'Histórico apagado']);
    }

    [$where, $valores] = periodoVendas('hoje');
    $stmt = $db->prepare("SELECT v.pagamento, COUNT(*) as qtd, SUM(v.total) as total
        FROM vendas v WHERE $where GROUP BY v.pagamento");
    $stmt->execute($valores);
    $pagamentos = $stmt->fetchAll();
    $stmt = $db->prepare("SELECT vi.produto_nome, SUM(vi.quantidade) as qtd_vendida,
        SUM(vi.preco_unitario * vi.quantidade) as receita FROM venda_itens vi
        JOIN vendas v ON v.id = vi.venda_id WHERE $where
        GROUP BY vi.produto_nome ORDER BY qtd_vendida DESC LIMIT 10");
    $stmt->execute($valores);
    resposta(['por_pagamento' => $pagamentos, 'mais_vendidos' => $stmt->fetchAll()]);
} catch (Throwable $erro) {
    if (isset($db) && $db->inTransaction()) $db->rollBack();
    error_log('Falha na API do caixa (' . get_class($erro) . '). Verifique a configuração e o banco.');
    resposta(['erro' => 'Não foi possível concluir a operação. Verifique a conexão com o banco.'], 500);
}

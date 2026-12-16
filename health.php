<?php
declare(strict_types=1);
require_once __DIR__ . '/database.php';
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
try {
    $db = conectarBanco();
    $db->query('SELECT 1 FROM produtos LIMIT 1');
    echo '{"status":"ok"}';
} catch (Throwable $erro) {
    http_response_code(503);
    echo '{"status":"indisponivel"}';
}

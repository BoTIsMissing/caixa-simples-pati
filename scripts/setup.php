<?php
declare(strict_types=1);
if (PHP_SAPI !== 'cli') { http_response_code(404); exit; }
require_once dirname(__DIR__) . '/database.php';
try {
    criarTabelas(conectarBanco());
    echo "Banco inicializado.\n";
} catch (Throwable $erro) {
    fwrite(STDERR, "Não foi possível inicializar o banco. Confira DATABASE_URL e a disponibilidade do PostgreSQL.\n");
    exit(1);
}

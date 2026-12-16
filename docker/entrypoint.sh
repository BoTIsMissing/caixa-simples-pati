#!/bin/sh
set -eu

php -r '
$user = getenv("APP_USER");
$pass = getenv("APP_PASSWORD");
if (!$user || preg_match("/[:\\r\\n]/", $user) || !$pass || strlen($pass) < 12) {
    fwrite(STDERR, "Configure APP_USER e APP_PASSWORD (pelo menos 12 caracteres).\n");
    exit(1);
}
file_put_contents("/etc/apache2/caixa.htpasswd", $user . ":" . password_hash($pass, PASSWORD_BCRYPT) . "\n");
'
chmod 640 /etc/apache2/caixa.htpasswd
chown root:www-data /etc/apache2/caixa.htpasswd

php /var/www/html/scripts/setup.php
exec docker-php-entrypoint "$@"

#!/bin/sh
set -eu

php /var/www/html/scripts/setup.php
exec docker-php-entrypoint "$@"

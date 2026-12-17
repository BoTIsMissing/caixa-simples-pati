FROM php:8.4-apache-bookworm

RUN apt-get update \
    && apt-get install -y --no-install-recommends libpq-dev libsqlite3-dev \
    && docker-php-ext-install pdo_pgsql pdo_sqlite \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /var/www/html
COPY index.html api.php database.php health.php produtos-exemplo.json ./
COPY scripts/ ./scripts/
COPY docker/apache.conf /etc/apache2/conf-enabled/caixa.conf
COPY docker/entrypoint.sh /usr/local/bin/caixa-entrypoint
RUN chmod +x /usr/local/bin/caixa-entrypoint

ENV APP_ENV=production APP_TIMEZONE=America/Sao_Paulo
EXPOSE 80
ENTRYPOINT ["caixa-entrypoint"]
CMD ["apache2-foreground"]

FROM docker.io/dunglas/frankenphp:1-php8.5

RUN install-php-extensions intl opcache pcntl pdo_pgsql zip
COPY --from=docker.io/library/composer:2 /usr/bin/composer /usr/bin/composer

WORKDIR /app
COPY composer.json composer.lock* ./
RUN composer install --no-dev --no-scripts --no-autoloader --no-interaction
COPY . .
RUN composer dump-autoload --optimize --no-dev \
  && php artisan route:cache && php artisan view:cache \
  && cp "$PHP_INI_DIR/php.ini-production" "$PHP_INI_DIR/php.ini"

ENV APP_ENV=production APP_DEBUG=false DB_CONNECTION=pgsql DB_SSLMODE=require LOG_CHANNEL=stderr

# The server listens on the port that Stacktape provides in PORT.
CMD ["sh", "-c", "exec frankenphp php-server --root public --listen :${PORT:-3000}"]

FROM public.ecr.aws/docker/library/ruby:3.4-slim AS base
WORKDIR /app
ENV RAILS_ENV=production BUNDLE_WITHOUT=development:test BUNDLE_PATH=/usr/local/bundle

FROM base AS build
RUN apt-get update && apt-get install --no-install-recommends -y build-essential libpq-dev libyaml-dev pkg-config
COPY Gemfile Gemfile.lock* ./
RUN bundle install

FROM base
RUN apt-get update && apt-get install --no-install-recommends -y libpq5 && rm -rf /var/lib/apt/lists/*
COPY --from=build /usr/local/bundle /usr/local/bundle
COPY . .
COPY --from=build /app/Gemfile.lock ./
# Puma listens on the port that Stacktape provides in PORT.
CMD ["bin/rails", "server", "-b", "0.0.0.0"]

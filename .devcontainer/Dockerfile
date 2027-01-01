# syntax=docker/dockerfile:1@sha256:572cebbc2b15e6f84c077742952674889cb63cd5e9b80abdffcbe587b6f19183
#
# Dev container for tower-backend.
#

FROM mcr.microsoft.com/devcontainers/base:2-debian13@sha256:41ff7ce12ec45f2704f27a6e091831186ad922ec8112e6339425bfefdf5a70f9

ENV PIPX_BIN_DIR=/usr/local/bin \
    PIPX_HOME=/opt/pipx

# renovate: datasource=pypi depName=aws-sam-cli versioning=pep440
ARG AWS_SAM_CLI_VERSION=1.176.0

RUN set -eux; \
    apt-get update; \
    apt-get install --yes --no-install-recommends pipx; \
    rm -rf /var/lib/apt/lists/*; \
    pipx install "aws-sam-cli==${AWS_SAM_CLI_VERSION}"; \
    sam --version

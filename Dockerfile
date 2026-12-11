# syntax=docker/dockerfile:1
#
# Copyright © 2022-2024 contains code contributed by Orange SA, authors: Denis Barbaron - Licensed under the Apache license 2.0
#

ARG UBUNTU_IMAGE=ubuntu:22.04@sha256:076e7bf82319619f28dd0aa9c02ab34b055ad37100395b4f49a2ffba04fb5e11

FROM ${UBUNTU_IMAGE} AS node-base
ARG TARGETARCH
ARG NODE_VERSION=26.13.1
RUN set -eu; \
    export DEBIAN_FRONTEND=noninteractive; \
    apt-get update; \
    apt-get -y dist-upgrade; \
    apt-get install -y --no-install-recommends ca-certificates curl xz-utils libstdc++6 libatomic1; \
    case "$TARGETARCH" in \
      amd64) node_arch=x64; stf_uid=998;; \
      arm64) node_arch=arm64; stf_uid=999;; \
      *) echo "Unsupported target architecture: $TARGETARCH" >&2; exit 1;; \
    esac; \
    cd /tmp; \
    curl -fsSLO --retry 3 "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-${node_arch}.tar.xz"; \
    curl -fsSLO --retry 3 "https://nodejs.org/dist/v${NODE_VERSION}/SHASUMS256.txt"; \
    grep " node-v${NODE_VERSION}-linux-${node_arch}.tar.xz$" SHASUMS256.txt | sha256sum -c -; \
    tar -xJf "node-v${NODE_VERSION}-linux-${node_arch}.tar.xz" --strip-components=1 -C /usr/local; \
    rm "node-v${NODE_VERSION}-linux-${node_arch}.tar.xz" SHASUMS256.txt; \
    groupadd --system --gid "$stf_uid" stf; \
    useradd --system --uid "$stf_uid" --gid stf --create-home --shell /usr/sbin/nologin stf; \
    node --version; \
    npm --version; \
    apt-get clean; \
    rm -rf /var/lib/apt/lists/*

FROM node-base AS dependencies
RUN export DEBIAN_FRONTEND=noninteractive \
    && apt-get update \
    && apt-get install -y --no-install-recommends \
      python3 build-essential pkg-config cmake ninja-build git \
      libzmq3-dev libprotobuf-dev graphicsmagick yasm nasm \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /build
RUN chown stf:stf /build
USER stf
# Install the versions package-lock.json records. A tree without the lockfile
# (an older checkout, or one that deleted it) still resolves package.json with
# npm install. prepare skips the build under both; npm pack builds the
# application after its sources have been copied.
COPY --chown=stf:stf package*.json ./
RUN --mount=type=secret,id=npmrc,mode=0444 \
    if [ -f /run/secrets/npmrc ]; then \
      export NPM_CONFIG_USERCONFIG=/run/secrets/npmrc; \
    fi; \
    if [ -f package-lock.json ]; then \
      npm ci --omit=optional --no-audit --no-fund; \
    else \
      npm install --omit=optional --no-audit --no-fund; \
    fi

FROM dependencies AS production-dependencies
RUN --mount=type=secret,id=npmrc,mode=0444 \
    if [ -f /run/secrets/npmrc ]; then \
      export NPM_CONFIG_USERCONFIG=/run/secrets/npmrc; \
    fi; \
    npm prune --omit=dev --no-audit --no-fund

FROM dependencies AS build
COPY --chown=stf:stf . .
RUN --mount=type=secret,id=npmrc,mode=0444 \
    if [ -f /run/secrets/npmrc ]; then \
      export NPM_CONFIG_USERCONFIG=/run/secrets/npmrc; \
    fi; \
    npm pack --quiet > /tmp/package-name \
    && mkdir /tmp/app \
    && tar -xzf "$(tail -n 1 /tmp/package-name)" --no-same-owner --strip-components=1 -C /tmp/app \
    && cd /tmp/app \
    && rm -rf doc .github .tx .semaphore *.md *.yaml Dockerfile* \
      .eslintrc .nvmrc .tool-versions res/.eslintrc \
    && test -s LICENSE \
    && test -s NOTICE

FROM node-base AS bundletool
ARG BUNDLETOOL_VERSION=1.2.0
ARG BUNDLETOOL_SHA256=25ef168c6f9a14acd3113d4cffb3efde7ed8c94eeac50e4203be7a71cf1ca837
RUN mkdir -p /opt/bundletool \
    && curl -fsSL --retry 3 \
      "https://github.com/google/bundletool/releases/download/${BUNDLETOOL_VERSION}/bundletool-all-${BUNDLETOOL_VERSION}.jar" \
      -o /opt/bundletool/bundletool.jar \
    && echo "${BUNDLETOOL_SHA256}  /opt/bundletool/bundletool.jar" | sha256sum -c -

FROM node-base AS scrcpy
# The scrcpy-server jar for the H.264 screen is left out by default; see
# doc/android-h264-screen.md. Build with --build-arg STF_INCLUDE_SCRCPY=true
# to bundle the checksum-verified official release.
ARG STF_INCLUDE_SCRCPY=false
ARG SCRCPY_VERSION=5.0.1
ARG SCRCPY_SHA256=764eb6f79811d5211fe9df341120882ba9994c7a61b897d7bf3fb662e53bc536
RUN set -eu; \
    mkdir -p /opt/scrcpy; \
    if [ "$STF_INCLUDE_SCRCPY" = true ]; then \
      curl -fsSL --retry 3 \
        "https://github.com/Genymobile/scrcpy/releases/download/v${SCRCPY_VERSION}/scrcpy-server-v${SCRCPY_VERSION}" \
        -o /opt/scrcpy/scrcpy-server.jar; \
      echo "${SCRCPY_SHA256}  /opt/scrcpy/scrcpy-server.jar" | sha256sum -c -; \
    fi

FROM ${UBUNTU_IMAGE} AS runtime-base
ARG TARGETARCH
# CI supplies a new value for each run attempt to refresh Ubuntu packages.
ARG SECURITY_UPDATES_REFRESH
RUN set -eu; \
    export DEBIAN_FRONTEND=noninteractive; \
    apt-get update; \
    apt-get -y dist-upgrade; \
    apt-get install -y --no-install-recommends ca-certificates libstdc++6 libatomic1 \
      graphicsmagick openjdk-8-jre-headless libzmq5 libprotobuf23; \
    case "$TARGETARCH" in \
      amd64) stf_uid=998;; \
      arm64) stf_uid=999;; \
      *) echo "Unsupported target architecture: $TARGETARCH" >&2; exit 1;; \
    esac; \
    groupadd --system --gid "$stf_uid" stf; \
    useradd --system --uid "$stf_uid" --gid stf --create-home --shell /usr/sbin/nologin stf; \
    apt-get clean; \
    rm -rf /var/lib/apt/lists/*
COPY --from=node-base /usr/local/bin/node /usr/local/bin/node
COPY --from=node-base /usr/local/LICENSE /usr/local/share/doc/nodejs/LICENSE
ENV PATH=/app/bin:$PATH
WORKDIR /app
EXPOSE 3000
USER stf
CMD ["stf", "--help"]

FROM runtime-base AS runtime
# Keep packaged files readable even when the build context uses a restrictive umask.
COPY --from=production-dependencies --chown=root:root --chmod=u=rwX,go=rX /build/node_modules/ /app/node_modules/
COPY --from=bundletool --chown=root:root --chmod=u=rwX,go=rX /opt/bundletool/ /app/bundletool/
COPY --from=build --chown=root:root --chmod=u=rwX,go=rX /tmp/app/ /app/
COPY --from=scrcpy --chown=root:root --chmod=u=rwX,go=rX /opt/scrcpy/ /app/scrcpy/

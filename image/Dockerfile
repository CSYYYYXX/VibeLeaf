ARG OVERLEAF_IMAGE=sharelatex/sharelatex:6.3.4@sha256:a5a6d4e73f23f5c4931ea7ec77af9682259ee2fa22b3fd56836521e66be97889
ARG RUNTIME_IMAGE=${OVERLEAF_IMAGE}
FROM ${OVERLEAF_IMAGE} AS frontend
WORKDIR /overleaf
COPY image/prepare.mjs /tmp/overleaf-agent/prepare.mjs
COPY image/pdf-agent-task.tsx /tmp/overleaf-agent/pdf-agent-task.tsx
RUN node /tmp/overleaf-agent/prepare.mjs frontend \
 && YARN_ENABLE_NETWORK=0 yarn install --immutable-cache --mode=skip-build
WORKDIR /overleaf/services/web
RUN nice -n 10 node /tmp/overleaf-agent/prepare.mjs webpack

FROM ${RUNTIME_IMAGE}
ENV OVERLEAF_APP_NAME=VibeLeaf OVERLEAF_NAV_TITLE=VibeLeaf OVERLEAF_HEADER_IMAGE_URL=/vibeleaf.svg
LABEL org.opencontainers.image.title="VibeLeaf" org.opencontainers.image.licenses="AGPL-3.0-only"
WORKDIR /overleaf
COPY image/prepare.mjs /tmp/overleaf-agent/prepare.mjs
COPY image/agent-tasks.mjs /overleaf/services/web/modules/agent-tasks/index.mjs
COPY image/task-policy.mjs image/locale.mjs image/language.mjs /overleaf/services/web/modules/agent-tasks/
COPY image/locale.mjs /overleaf/services/web/public/vibeleaf-locale.mjs
COPY image/agent-connections.mjs /overleaf/services/web/modules/agent-tasks/agent-connections.mjs
COPY image/agent-connections.pug /overleaf/services/web/app/views/user/agent-connections.pug
COPY image/research/ /overleaf/services/web/modules/agent-tasks/research/
COPY image/mobile/ /overleaf/services/web/modules/agent-tasks/mobile/
COPY workbench/pdfjs/ /opt/paper-pdfjs/
COPY dist/vibeleaf-connector.tar.gz dist/vibeleaf-source.tar.gz /opt/vibeleaf/
COPY image/brand/ /tmp/vibeleaf/
COPY dist/icons/ /overleaf/services/web/public/
RUN node /tmp/overleaf-agent/prepare.mjs server && node /tmp/vibeleaf/install.mjs
COPY --from=frontend /overleaf/services/web/public/js/ /overleaf/services/web/public/js/
COPY --from=frontend /overleaf/services/web/public/stylesheets/ /overleaf/services/web/public/stylesheets/
COPY --from=frontend /overleaf/services/web/public/static/ /overleaf/services/web/public/static/
COPY --from=frontend /overleaf/services/web/public/manifest.json /overleaf/services/web/public/manifest.json

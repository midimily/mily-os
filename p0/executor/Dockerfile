ARG P0_BASE
FROM ${P0_BASE} AS compiler
USER root
RUN apt-get update && apt-get install -y --no-install-recommends gcc libc6-dev && rm -rf /var/lib/apt/lists/*
COPY executor/launch.c /tmp/launch.c
RUN gcc -O2 -Wall -Wextra -Werror -Wno-misleading-indentation /tmp/launch.c -o /tmp/mily-executor-launch
FROM ${P0_BASE}
USER root
WORKDIR /opt/workshop
COPY . .
COPY --from=compiler /tmp/mily-executor-launch /usr/local/bin/mily-executor-launch
RUN chmod -R a+rX /opt/workshop && chmod 755 /usr/local/bin/mily-executor-launch
USER node
ENV P0_WORKERD=/probe/node_modules/workerd/bin/workerd
CMD ["node", "/opt/workshop/boot.mjs"]

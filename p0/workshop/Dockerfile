ARG P0_BASE
FROM ${P0_BASE}
USER root
WORKDIR /opt/workshop
COPY . .
RUN chmod -R a+rX /opt/workshop
USER node
ENV P0_WORKERD=/probe/node_modules/workerd/bin/workerd
CMD ["node", "/opt/workshop/boot.mjs"]

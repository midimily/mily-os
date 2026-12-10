using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [
    (name = "probe", worker = (
      modules = [(name = "probe.js", esModule = embed "probe.js")],
      compatibilityDate = "2026-09-04",
      compatibilityFlags = ["allow_irrevocable_stub_storage"],
      bindings = [
        (name = "STATE", durableObjectNamespace = "Probe"),
        (name = "LOADER", workerLoader = (id = "p0-loader"))
      ],
      durableObjectNamespaces = [(className = "Probe", uniqueKey = "mily-p0-probe-v1", enableSql = true)],
      durableObjectStorage = (localDisk = "state"),
      globalOutbound = "deny"
    )),
    (name = "state", disk = (path = "state", writable = true)),
    (name = "deny", network = (allow = []))
  ],
  sockets = [(name = "http", address = "127.0.0.1:8787", http = (), service = "probe")]
);

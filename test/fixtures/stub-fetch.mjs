// Preloaded with --import, so that the command runs without the network.
const body = [{ version: "v26.14.0", lts: "Lithium" }];
globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => body });

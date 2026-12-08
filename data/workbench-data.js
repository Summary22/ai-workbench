/* 首启空种子：不包含任何真实会话、路径、额度或凭据。采集完成后会覆盖。 */
window.WB_DATA = {
  generatedAt: "",
  config: { oneapiConfigured: false, demo: true },
  oneapi: {
    configured: false, source: "demo", mode: "none", needsConnect: true,
    error: "", detailAvailable: false, logCount: 0, logTruncated: false,
    summary: { today: {}, d7: {}, d30: {}, billing: {} },
    series: [], byModel: [], byChannel: [], byUser: [], recent: [], account: {}
  },
  agents: [], sessions: [], projects: [],
  knowledge: { count: 0, tags: [], items: [] }
};

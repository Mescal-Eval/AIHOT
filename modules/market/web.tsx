// The market module's web socket: navigation entries, the homepage quote strip and the agent page's
// part. The module's own page lives at web/page.tsx (module.ts). Everything reader-facing here only
// reads the module's public API; no model runs and nothing is fetched upstream on a page load.
import { defineWebModule } from "@aihot/web/modules";
import { IconChart } from "@aihot/web/components/icons";
import { QuoteStrip } from "./web/QuoteStrip";

export default defineWebModule({
  name: "market",
  sidebar: { section: "行情", items: [{ to: "/market", label: "行情", icon: IconChart }] },
  tabs: [{ key: "market", to: "/market", label: "行情", icon: IconChart }],
  tools: [{ to: "/market", label: "行情与关键点", icon: <IconChart size={18} /> }],
  root: { Top: QuoteStrip },
  agent: () => import("./web/agent-part"),
  report: () => import("./web/report-block"),
  cardMark: () => import("./web/card-mark"),
  itemPanel: () => import("./web/item-panel"),
});

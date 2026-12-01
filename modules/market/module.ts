// The market module's addresses: one public page (/market) and the paths the api process answers.
// Registered for the site via site/modules/index.ts.
import { defineModule } from "@aihot/contracts/modules";

export const marketModule = defineModule({
  name: "market",
  pages: [{ path: "market", file: "web/page.tsx" }],
  apiPaths: [/^\/api\/v1\/market\//, /^\/feed\/market\.xml$/],
});

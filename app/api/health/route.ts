import { healthRoute } from "@kaperkunde/next-kit";
import { one } from "../../../lib/core/db";
export const dynamic = "force-dynamic";
export const GET = healthRoute({
  checks: {
    sqlite: async () => {
      one("SELECT 1");
    },
  },
});

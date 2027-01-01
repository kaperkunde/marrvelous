import { auth } from "../../../lib/auth";
import { discoveryRoute } from "@kaperkunde/auth/preset";
export const { GET, OPTIONS } = discoveryRoute(async (req) =>
  (await auth()).handler(req),
);

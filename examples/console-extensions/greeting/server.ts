import type { Activate } from "@mothership/console-sdk/server";
import type extension from "./extension";

export const activate: Activate<typeof extension> = () => ({
  services: {
    formatter: {
      render({ actor, input }) {
        return { text: `${input.text} · ${actor.userId}` };
      },
    },
  },
});

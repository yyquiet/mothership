import type { Activate } from "@mothership/console-sdk/server";
import type extension from "./extension";

export const activate: Activate<typeof extension> = () => ({
  services: {
    formatter: {
      async render({ services, input }) {
        const { userId } = await services.session.current({});
        return { text: `${input.text} · ${userId}` };
      },
    },
  },
});

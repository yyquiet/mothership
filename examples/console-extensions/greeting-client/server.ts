import type { Activate } from "@mothership/console-sdk/server";
import type extension from "./extension";

export const activate: Activate<typeof extension> = () => ({
  handlers: {
    preview: ({ input, services }) => services.greeting?.render(input, { timeoutMs: 2000 }) ?? { text: input.text },
  },
});

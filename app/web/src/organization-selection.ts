import { MessageError } from "@mothership/ui/i18n";
import type { QueryClient } from "@tanstack/react-query";
import type { Organization } from "@mothership/identity/web";

/** Commits a freshly authorized list only after discard approval, cancelling older results before replacement. */
export async function prepareOrganizationSelection(client: QueryClient, id: string, load: () => Promise<Organization[]>,
  requestLeave: () => Promise<boolean>, isCurrent: () => boolean = () => true) {
  const organizations = await load();
  if (!isCurrent()) return;
  const target = organizations.find(item => item.id === id && item.active);
  if (!target) throw new MessageError("console.targetOrganizationDisabledOrInaccessible");
  if (!await requestLeave() || !isCurrent()) return;
  await client.cancelQueries({ queryKey: ["organizations"], exact: true });
  if (!isCurrent()) return;
  client.setQueryData(["organizations"], organizations);
  return { target };
}

const namespace = "agent-default-model";
const stock = { provider: "deepseek-official", model: "deepseek-flash" };

function same(left, right) {
  return left?.provider === right.provider && left.model === right.model;
}

/** Identifies versioned gateway providers owned by Mothership. */
const isManagedModel = ({ provider }) => /^enterprise-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(provider);

/** Checks whether an unavailable selection is eligible for an automatic gateway default. */
export const shouldCheckGatewayDefault = (selection, candidate) => isManagedModel(selection) || !!candidate && same(selection, stock);

/** Uses native settings revisions to seed or repair the default without replacing personal selections. */
export async function synchronizeGatewayDefault(settings, selection, available, candidate) {
  if (available || !shouldCheckGatewayDefault(selection, candidate)) return;

  const setting = settings.describe().find(({ ns }) => ns === namespace);
  if (!setting || !same(setting.value, selection)) return;
  if (!isManagedModel(selection) && Object.keys(setting.user).length) return;
  await settings.replace(namespace, candidate ?? {}, setting.revision);
}

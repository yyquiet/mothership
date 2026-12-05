/** Register removal immediately after Docker allocates the unique QA container, before starting it can fail. */
export async function startPluginTestContainer(
  cleanup: AsyncDisposableStack,
  docker: (...args: string[]) => Promise<string>,
  args: string[],
) {
  const id = (await docker("create", ...args)).trim();
  cleanup.defer(async () => {
    await docker("rm", "-f", id);
  });
  await docker("start", id);
}

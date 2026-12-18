/** Return a status projection only. A blank key during edits preserves the existing secret. */
export function activate() {
  return { handlers: {
    async status({ config }) {
      const { values, configured, revision } = await config.read();
      return { project: values.project ?? "", configured: configured.includes("secretKey"), revision };
    },
    async settings({ input, config }) {
      const { project, secretKey, revision } = input;
      return { revision: await config.update(revision, secretKey ? { project, secretKey } : { project }) };
    },
  } };
}

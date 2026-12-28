/** Return a status projection only. A blank key during edits preserves the existing secret. */
export function activate() {
  return { handlers: {
    async status({ config }) {
      const { values, configured, revision } = await config.read();
      return { project: values.project ?? "", configured: configured.includes("secretKey"), revision };
    },
  } };
}

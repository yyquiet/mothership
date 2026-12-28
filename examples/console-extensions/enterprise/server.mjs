/** Use the platform-authorized template version, never a browser-supplied definition. */
export function activate() {
  return { resources: {
    report({ protocol, definition, input }) {
      if (protocol !== 1) throw new Error("Unsupported report protocol");
      return definition.template.replaceAll("{period}", () => input.period);
    },
  } };
}

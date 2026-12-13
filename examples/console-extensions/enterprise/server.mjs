/** Use the platform-authorized template version, never a browser-supplied definition. */
export function activate() {
  return { resources: {
    report({ definition, input }) {
      return definition.template.replaceAll("{period}", () => input.period);
    },
  } };
}

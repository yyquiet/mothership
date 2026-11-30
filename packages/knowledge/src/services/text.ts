/** Removes resource URLs rather than distributing anonymous native capabilities to members. */
export function safeKnowledgeText(value: string): string {
  return value.replace(/!\[([^\]]*)\]\([^\n)]*\)/g, "$1").replace(/\[([^\]]*)\]\((?:https?:|resource:|local:|s3:|cos:)[^\n)]*\)/gi, "$1")
    .replace(/(?:https?:\/\/|resource:\/\/|local:\/\/|s3:\/\/|cos:\/\/)[^\s<>"')]+/gi, "[资源链接已移除]");
}

type Level = "debug" | "info" | "warn" | "error";

export function log(
  level: Level,
  message: string,
  fields: Record<string, boolean | number | string | null | undefined> = {},
): void {
  const entry = JSON.stringify({
    timestamp: new Date().toISOString(),
    level,
    message,
    ...fields,
  });
  if (level === "error") console.error(entry);
  else if (level === "warn") console.warn(entry);
  else console.log(entry);
}

export function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "UnknownError";
}

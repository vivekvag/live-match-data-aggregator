export const providers = ["provider-a", "provider-b"] as const;
export type Provider = (typeof providers)[number];

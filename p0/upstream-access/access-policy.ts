// P0 private deployment: no runtime or admin override.
// Replace with scoped authorization only after Workspace business binding is verified.
export function denyMilySharing(): void {
  throw new Error("MILY_PRIVATE_DEPLOYMENT");
}
